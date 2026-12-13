/**
 * The CodeBuddy turn-settlement seam: turns the process began by itself
 * (`openUnattendedTurn`/`finishUnattendedTurn`) and the abandon path the host
 * uses when it goes away (`settleSessionTurn`).
 *
 * WHY THIS IS ITS OWN FILE. An unattended turn has no `session/prompt` result
 * of ours to settle it; its terminal signal is the turn fence / `session_end`,
 * and it must open a real run through the manager's installed seam so its
 * frames are not left with the last writer. That is a distinct state machine
 * from the dispatched prompt, and before the split it lived on the facade.
 *
 * WHAT STAYS BEHIND. The routed `session/update` channel is
 * `codebuddy-host-update-router.ts`; the team roster is `codebuddy-host-team.ts`.
 */
import {
  createCodebuddyAcpStreamEnd,
  createCodebuddyUnsettledToolResult,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import type { CodebuddyTurnFence } from '@/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.js';
import type {
  ActiveTurn,
  ResidentSession,
  TurnOutcome,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import {
  createActiveTurn,
  createDeferred,
  drainOpenToolCalls,
  settleTurn,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import type { SessionHostManager } from '@/modules/session-hosts/index.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type { ProviderRuntimeWriter } from '@/shared/types.js';
import { createCompleteMessage } from '@/shared/utils.js';

/** What the settlement seam needs from the driver that owns the maps. */
export type CodebuddyUnattendedTurnDeps = {
  sessions: Map<string, ResidentSession>;
  activeTurns: Map<string, ActiveTurn>;
  hostPort: Partial<Pick<SessionHostManager, 'openTurn' | 'openUnattendedRun'>> | null;
  sink: () => IProviderHostDriverSink | null;
};

/**
 * Opens a run for a turn the process began by itself, through the installed
 * seam. `null` (no seam, or the registry already holds a run) keeps the old
 * behaviour: the frames stay with the last writer and no run is fabricated.
 */
export function openCodebuddyUnattendedTurn(
  deps: CodebuddyUnattendedTurnDeps,
  session: ResidentSession,
  fence: CodebuddyTurnFence,
): void {
  if (deps.activeTurns.has(session.appSessionId)) return;
  const port = deps.hostPort;
  let handle: { writer: ProviderRuntimeWriter; runId?: string } | null = null;
  if (port?.openTurn) {
    handle = port.openTurn({
      provider: 'codebuddy',
      appSessionId: session.appSessionId,
      providerSessionId: session.sessionId,
      userId: session.lastUserId,
      sessionName: session.lastSessionName,
      kind: 'unattended',
    });
  } else if (port?.openUnattendedRun) {
    // The older, writer-shaped seam names no run; the reading still records
    // that this turn was the process's own.
    handle = port.openUnattendedRun({
      provider: 'codebuddy',
      appSessionId: session.appSessionId,
      providerSessionId: session.sessionId,
      userId: session.lastUserId,
      sessionName: session.lastSessionName,
    });
  }
  if (!handle) return;
  const deferred = createDeferred<TurnOutcome>();
  const turnKey = `codebuddy-${session.appSessionId}-${++session.turnSerial}`;
  const active = createActiveTurn({
    writer: handle.writer,
    turnKey,
    blockKey: `${turnKey}-1`,
    providerSessionId: session.sessionId,
    outcome: deferred.promise,
    settle: deferred.resolve,
  });
  active.unattended = { runId: handle.runId ?? '(unattended)', turnId: fence.turnId };
  deps.activeTurns.set(session.appSessionId, active);
  handle.writer.setSessionId?.(session.sessionId ?? session.appSessionId);
  deps.sink()?.activity(session.appSessionId);
}

/** Settles one unattended turn at its fence, sending its terminal frames once. */
export function finishCodebuddyUnattendedTurn(
  deps: CodebuddyUnattendedTurnDeps,
  appSessionId: string,
  active: ActiveTurn,
): void {
  if (active.settled) return;
  const writer = active.writer;
  settleTurn(active, {
    stopReason: 'end_turn', outcome: null, error: null, cancelledByUser: false,
  });
  if (deps.activeTurns.get(appSessionId) === active) {
    deps.activeTurns.delete(appSessionId);
  }
  const session = deps.sessions.get(appSessionId);
  if (session) {
    session.lastStopReason = 'end_turn';
    session.lastOutcome = null;
  }
  if (!writer) return;
  writer.send(createCodebuddyAcpStreamEnd({
    sessionId: appSessionId,
    providerSessionId: active.providerSessionId,
    blockKey: active.blockKey,
  }));
  for (const open of drainOpenToolCalls(active)) {
    writer.send(createCodebuddyUnsettledToolResult({
      sessionId: appSessionId,
      toolId: open.toolId,
      toolName: open.toolName,
    }));
  }
  writer.send(createCompleteMessage({
    provider: 'codebuddy',
    sessionId: appSessionId,
    actualSessionId: active.providerSessionId,
    exitCode: 0,
    aborted: false,
  }));
}

/** Settles the in-flight turn of one session, if any. */
export function settleCodebuddySessionTurn(
  deps: CodebuddyUnattendedTurnDeps,
  appSessionId: string,
  outcome: TurnOutcome,
): void {
  const active = deps.activeTurns.get(appSessionId);
  if (!active) return;
  // An unattended run has no dispatcher left to close its stream. The host is
  // going away, so its terminal frame says `aborted` rather than claiming an
  // exit the turn never had — otherwise the run would stay open forever.
  const abandonedUnattended = Boolean(active.unattended) && !active.settled;
  settleTurn(active, outcome);
  if (abandonedUnattended && active.writer) {
    active.writer.send(createCodebuddyAcpStreamEnd({
      sessionId: appSessionId,
      providerSessionId: active.providerSessionId,
      blockKey: active.blockKey,
    }));
    active.writer.send(createCompleteMessage({
      provider: 'codebuddy',
      sessionId: appSessionId,
      actualSessionId: active.providerSessionId,
      exitCode: 1,
      aborted: true,
    }));
    if (deps.activeTurns.get(appSessionId) === active) {
      deps.activeTurns.delete(appSessionId);
    }
  }
}
