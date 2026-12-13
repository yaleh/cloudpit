/**
 * The DSH turn watchdog: one `session/prompt` written behind the cancellation
 * gate, its bounded refusal retry, and the turn settlement that follows.
 *
 * WHY THIS IS ITS OWN FILE. The prompt is the only request DSH writes on the
 * user's behalf, and its watchdog rules are load-bearing: a timed-out turn is
 * settled locally but NOT free — the agent is still unwinding it — so the next
 * prompt waits behind the cancellation gate, and a prompt the agent refuses in
 * that window (`-32602 session is already active`) gets exactly one bounded
 * re-send. Before the split those rules lived on `DshHostDriver` beside the
 * process/host facade; this module now owns the turn, and the facade delegates
 * its `dispatchTurn`/`inFlightTurnFor` hooks here.
 *
 * WHAT STAYS BEHIND. The process and host maps, the owner-scoped `startHost`,
 * and the session establishment (`dsh-config-options.ts`) are the driver's.
 */
import type { AcpInFlightTurn } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import type { HostTurnInput, ProcessHost, ProviderRuntimeWriter } from '@/shared/types.js';
import { AppError, createCompleteMessage, createNormalizedMessage, isRecord, readOptionalString } from '@/shared/utils.js';

import { createDshAcpStreamEnd } from './normalizer.js';
import {
  DSH_ACP_TIMEOUT_CODE,
  type DshAcpHost,
  type DshAcpRequestHooks,
} from './host.js';
import type { DshPermissionBridge } from './approval-bridge.js';
import type { DshHostEntry as HostEntry } from './driver-contracts.js';
import { cwdMismatch, delay, resolveTurnCwd, turnFailure } from './driver-contracts.js';
import {
  DshSessionState,
  isDshSessionActiveError,
  type DshResidentSession,
} from './session-state.js';
import {
  cancelTimedOutPrompt,
  settleLateReplyForTurn,
  type DshLateTurnRegistry,
} from './late-reply.js';

/** What the turn watchdog needs from the driver that owns the maps. */
export type DshPromptWatchdogDeps = {
  state: DshSessionState;
  permissions: Pick<DshPermissionBridge, 'settleSession'>;
  lateTurns: DshLateTurnRegistry;
  cancelGraceMs: number;
  cancelledPromptRetryDelayMs: number;
  requireHost(hostId: string): HostEntry;
  /** Binds (or resumes) the conversation this turn will prompt. */
  ensureProviderSession(
    process: DshAcpHost,
    session: DshResidentSession,
    cwd: string,
    writer: ProviderRuntimeWriter | null,
  ): Promise<string>;
};

/** What the interrupt seam needs from the driver's maps. */
export type DshInFlightTurnInput = {
  state: DshSessionState;
  processFor(hostId: string): DshAcpHost | undefined;
  permissions: Pick<DshPermissionBridge, 'settleSession'>;
  cancelGraceMs: number;
  appSessionId: string;
};

/** The turn in flight for an app session, or null when nothing can be stopped. */
export function dshInFlightTurn(input: DshInFlightTurnInput): AcpInFlightTurn | null {
  const { state, permissions, cancelGraceMs, appSessionId } = input;
  const session = state.get(appSessionId);
  const turn = session?.activeTurn;
  const process = session ? input.processFor(session.hostId) : undefined;
  if (!session || !turn || !session.providerSessionId || !process?.isAlive()) {
    return null;
  }
  const providerSessionId = session.providerSessionId;
  let cancellation: { settle(): void } | null = null;
  return {
    requestCancel: () => {
      process.notify('session/cancel', { sessionId: providerSessionId });
      turn.cancelled = true;
      // The cancel is a notification, so the agent's acceptance of it is only
      // observable through the in-flight prompt's reply. Track it as a gate the
      // next dispatch must wait behind, exactly like a timeout's cancellation.
      cancellation = state.beginCancellation(session, cancelGraceMs);
      // A prompt parked on an approval must not wait out the approval timeout:
      // the person's cancel is the answer, and it is a cancellation, not a rejection.
      void permissions.settleSession(appSessionId);
    },
    // The grace elapsed with no reply: settle the turn for this caller.
    settleCancelled: () => {
      state.settleTurn(appSessionId, { stopReason: 'cancelled', error: null });
    },
    awaitTerminal: () => turn.prompt.then(() => undefined),
    // The agent's own reply is the terminal signal that the cancel completed.
    onTerminal: () => {
      cancellation?.settle();
    },
    waitForCancellationGate: () => state.waitForCancellation(session),
  };
}

/** Runs one turn to its terminal `session/prompt` reply. */
export async function dispatchDshTurn(
  deps: DshPromptWatchdogDeps,
  host: ProcessHost,
  appSessionId: string,
  turn: HostTurnInput,
  writer: ProviderRuntimeWriter | null,
): Promise<void> {
  const session = deps.state.require(appSessionId);
  const entry = deps.requireHost(host.hostId);
  const requestedCwd = resolveTurnCwd(turn.options ?? {}, session.cwd);

  // ACP's cwd is the conversation's identity: an already-loaded conversation
  // may not be moved, and a resumed one lets the server answer the mismatch.
  if (session.cwd !== null && session.cwd !== requestedCwd && session.providerSessionLoaded) {
    throw cwdMismatch(session, requestedCwd);
  }
  session.cwd ??= requestedCwd;

  session.turnSerial += 1;
  const blockKey = `dsh-${appSessionId}-${session.turnSerial}-1`;
  const turnState = deps.state.beginTurn(appSessionId, writer, blockKey);
  const runId = `dsh-turn-${appSessionId}-${session.turnSerial}`;

  entry.sink?.leaseAdded(appSessionId, { kind: 'turn', runId });
  entry.sink?.activity(appSessionId);

  let failure: unknown = null;
  try {
    const providerSessionId = await deps.ensureProviderSession(
      entry.process,
      session,
      requestedCwd,
      writer,
    );
    turnState.providerSessionId = providerSessionId;
    requestDshPrompt(deps, entry.process, session, providerSessionId, turn.command, {
      // The reply may land after the client window fired (a long turn, or the
      // cancellation completing): it settles the late segment instead of
      // being reported as an unknown id.
      onLateReply: (settlement) =>
        settleLateReplyForTurn(deps.lateTurns, appSessionId, turnState, settlement,
          () => deps.state.get(appSessionId)?.cancelling?.settle()),
    })
      .then((result) => {
        const stopReason = isRecord(result) ? readOptionalString(result.stopReason) ?? null : null;
        deps.state.settleTurn(appSessionId, { stopReason, error: null });
      }).catch((error: unknown) => {
        // A timed-out prompt is cancelled, not finished: keep the conversation
        // closed until the agent's own cancellation completes (its late reply
        // settles the gate early; otherwise the bounded grace does). Arm the
        // gate BEFORE settling this turn so a dispatch already waiting on the
        // gate cannot slip its prompt into the cancelling window.
        if (error instanceof AppError && error.code === DSH_ACP_TIMEOUT_CODE) {
          // The late segment must exist before the local settle.
          deps.lateTurns.begin(appSessionId, turnState);
          deps.state.beginCancellation(session, deps.cancelGraceMs);
          void deps.permissions.settleSession(appSessionId);
          cancelTimedOutPrompt(entry.process, providerSessionId);
        }
        deps.state.settleTurn(appSessionId, { stopReason: null, error: turnFailure(error) });
      });
  } catch (error) {
    failure = error;
    deps.state.settleTurn(appSessionId, { stopReason: null, error: turnFailure(error) });
  }

  const outcome = await turnState.prompt;
  entry.sink?.leaseRemoved(appSessionId, 'turn');
  const stillCurrent = deps.state.get(appSessionId)?.activeTurn === turnState;
  if (stillCurrent) {
    deps.state.settleTurn(appSessionId, outcome);
  }

  if (writer && turnState.providerSessionId) {
    writer.send(createDshAcpStreamEnd({
      sessionId: appSessionId,
      blockKey: turnState.blockKey,
    }));
    if (outcome.error) {
      writer.send(createNormalizedMessage({
        provider: 'dsh',
        sessionId: appSessionId,
        kind: 'error',
        content: outcome.error.message,
        ...(outcome.error.code ? { code: outcome.error.code } : {}),
      }));
    }
    writer.send(createCompleteMessage({
      provider: 'dsh',
      sessionId: appSessionId,
      actualSessionId: turnState.providerSessionId,
      exitCode: outcome.error ? 1 : 0,
      aborted: outcome.stopReason === 'cancelled' || turnState.cancelled,
    }));
  }

  if (failure) throw failure;
}

/**
 * Writes one `session/prompt`, serialized behind any cancellation in flight.
 *
 * ACP is one prompt at a time. After a timeout/abort the previous prompt is
 * settled locally but the agent may still be unwinding it; writing here would
 * draw `-32602 session is already active`. The gate is awaited first. If the
 * agent still refuses (its cancellation outlived the bounded grace), the
 * refused prompt was never accepted, so exactly one bounded re-send is safe:
 * it cannot duplicate the user's row or this turn's terminal frame.
 */
async function requestDshPrompt(
  deps: DshPromptWatchdogDeps,
  process: DshAcpHost,
  session: DshResidentSession,
  providerSessionId: string,
  command: string,
  hooks?: DshAcpRequestHooks,
): Promise<unknown> {
  await deps.state.waitForCancellation(session);
  try {
    return await process.request('session/prompt', {
      sessionId: providerSessionId,
      prompt: [{ type: 'text', text: command }],
    }, undefined, hooks);
  } catch (error) {
    if (!isDshSessionActiveError(error)) throw error;
    await deps.state.waitForCancellation(session);
    await delay(deps.cancelledPromptRetryDelayMs);
    return process.request('session/prompt', {
      sessionId: providerSessionId,
      prompt: [{ type: 'text', text: command }],
    }, undefined, hooks);
  }
}
