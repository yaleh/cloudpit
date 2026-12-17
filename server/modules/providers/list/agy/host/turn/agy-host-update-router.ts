/**
 * The agy wire-to-stream seam: the ACP client/connection for a host, the
 * `session/update` router that turns frames into transcript blocks, turn
 * dispatch and the interrupt seam.
 *
 * WHY THIS IS ITS OWN FILE. A turn's identity is two-level (turn, then segment
 * at every tool frame), and every input — chunks, tool frames, mode
 * announcements, commands, cancels — arrives on the same channel. The router and
 * dispatch bodies moved here so the facade keeps only the hooks.
 *
 * WHAT STAYS BEHIND. Model/mode application is `agy-host-model-mode.ts`;
 * process lifetime, the session maps and the lifecycle hooks are the driver's.
 */
import { AgyAcpClient, type AgyAcpSessionResult } from '@/modules/providers/list/agy/acp/agy-acp-client.js';
import {
  AgyAcpConnection,
  type AgyAcpLaunch,
} from '@/modules/providers/list/agy/acp/agy-acp-connection.js';
import {
  createAgyAcpStreamEnd, createAgyInterruptedToolResult,
  normalizeAgyAcpUpdate,
  readAgyAcpAvailableCommands,
  readAgyAcpCurrentMode,
} from '@/modules/providers/list/agy/acp/agy-acp-normalize.js';
import type { AgyPermissionBroker } from '@/modules/providers/list/agy/acp/agy-acp-permissions.js';
import type { AgyResidentSession } from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import {
  beginAgyTurn, drainAgyOpenToolCalls, findAgyResidentSession, findAgyUnadoptedHostSession,
  setAgyAvailableCommands, setAgyCancelling, setAgyLiveMode, settleAgyTurn, trackAgyToolFrame,
  waitForAgyCancellation,
} from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import { createAgyTurnKeyMinter } from '@/modules/providers/list/agy/acp/agy-turn-step-anchor.js';
import { agyResidentModel } from '@/modules/providers/list/agy/host/resident/agy-resident-launch.js';
import { emitAgyPermissionModeFrame } from '@/modules/providers/list/agy/host/turn/agy-turn-settings.js';
import {
  applyAgyTurnSettings, type AgyModelModeCallbacks,
} from '@/modules/providers/list/agy/host/turn/agy-host-model-mode.js';
import {
  agyFailureFrameExtras, agyTurnFailure, formatAgyPromptFailure,
} from '@/modules/providers/list/agy/host/turn/agy-turn-failure.js';
import type { HostTurnInput, ProcessHost, ProviderRuntimeWriter } from '@/shared/types.js';
import { createCompleteMessage } from '@/shared/utils.js';

/** What one dispatched turn keeps while it is in flight. */
export type AgyActiveTurn = {
  writer: ProviderRuntimeWriter | null;
  /** The turn's own identity, stable for every segment of it. */
  turnKey: string;
  /** The block key of the segment currently being streamed. */
  blockKey: string;
  /** Serial of the segment named by `blockKey`; the first segment is 1. */
  segmentSerial: number;
  providerSessionId: string | null;
};

/** What the update router needs from the driver that owns the maps. */
export type AgyUpdateRouterDeps = AgyModelModeCallbacks & {
  sessions: Map<string, AgyResidentSession>;
  clients: Map<string, AgyAcpClient>;
  connections: Map<string, AgyAcpConnection>;
  activeTurns: Map<string, AgyActiveTurn>;
  createConnection: (launch: AgyAcpLaunch) => AgyAcpConnection;
  hostLaunchFor(hostId: string): AgyAcpLaunch;
  requireOpenHost(hostId: string): void;
  requireBoundSession(appSessionId: string): AgyResidentSession;
  handleExit(hostId: string, reason: string): void;
  permissions: AgyPermissionBroker;
  clientOptions: { cancelGraceMs?: number; cancelledPromptRetryDelayMs?: number };
  interruptGraceMs: number;
  gatewayAuthFor(hostId: string): boolean;
  activity(appSessionId: string): void;
  holdTurnLease(session: AgyResidentSession, runId: string): void;
  releaseTurnLease(session: AgyResidentSession): void;
  ensureProviderSession(
    client: AgyAcpClient,
    session: AgyResidentSession,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<string>;
};

/**
 * The frames a `session/new` reply can be followed by before its id is adopted.
 *
 * Each describes the conversation's control state, not a turn, and each is read
 * before the active-turn guard. A transcript frame never qualifies: it still
 * requires a live turn's writer.
 */
const PRE_ADOPT_CONTROL_UPDATES = new Set([
  'available_commands_update',
  'current_mode_update',
  'config_option_update',
]);

/** One driver instance's wire-to-stream routing. */
export class AgyHostUpdateRouter {
  /** Mints `agy-<appSession>-<durable step anchor>`; see `agy-turn-anchor.ts`. */
  private readonly mintTurnKey = createAgyTurnKeyMinter();

  constructor(private readonly deps: AgyUpdateRouterDeps) {}

  /** Opens the client (and so, lazily, the process) for one host, once. */
  clientFor(hostId: string): AgyAcpClient {
    const { clients, sessions, activeTurns } = this.deps;
    this.deps.requireOpenHost(hostId);
    const existing = clients.get(hostId);
    if (existing) return existing;
    const client = new AgyAcpClient(this.connectionFor(hostId), this.deps.clientOptions);
    client.onUpdate(({ sessionId, update }) => {
      if (!update) return;
      const updateKind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
      // The `session/new` reply and the first control frame can share one stdout
      // chunk: readline dispatches the frame before the reply's continuation
      // adopts the ACP id, so the exact-id lookup misses. One process carries
      // one session (`multiplexedHost: false`), so the host's single unadopted
      // binding owns the frame — no chunk-timing bet, and transcript frames
      // never take this fallback.
      const session = findAgyResidentSession(sessions.values(), sessionId)
        ?? (PRE_ADOPT_CONTROL_UPDATES.has(updateKind)
          ? findAgyUnadoptedHostSession(sessions.values(), hostId)
          : null);
      if (!session) return;
      // Commands arrive right after `session/new`, before any turn: keep them.
      if (updateKind === 'available_commands_update') {
        const advertised = readAgyAcpAvailableCommands(update);
        if (advertised) setAgyAvailableCommands(session, advertised);
      }
      // `set_mode` answers `{}`; the real mode arrives in `current_mode_update`
      // (or a `config_option_update`). Read before the active-turn guard.
      const reportedMode = readAgyAcpCurrentMode(update);
      if (reportedMode && setAgyLiveMode(session, reportedMode)) {
        emitAgyPermissionModeFrame(session, activeTurns.get(session.appSessionId)?.writer ?? null);
      }
      const active = activeTurns.get(session.appSessionId);
      if (!active?.writer) return;
      // A tool frame closes the live text segment; later chunks stream anew.
      if (updateKind === 'tool_call' || updateKind === 'tool_call_update') {
        this.advanceSegment(session.appSessionId, active);
      }
      const messages = normalizeAgyAcpUpdate(update, {
        sessionId: session.appSessionId,
        providerSessionId: session.sessionId,
        blockKey: active.blockKey,
        onDropped: (kind) => {
          console.debug('[AgyAcpNormalize] Dropping unmapped session/update', kind);
        },
      });
      for (const message of messages) {
        active.writer.send(message);
        trackAgyToolFrame(session.pending, message);
      }
      if (messages.length > 0) this.deps.activity(session.appSessionId);
    });
    client.onPermissionRequest((id, request) => {
      this.deps.permissions.handlePermissionRequest(
        hostId, id, request, (result) => client.respondPermissionResult(id, result),
      );
    });
    clients.set(hostId, client);
    return client;
  }

  /** Runs one turn to its terminal signal and forwards its frames to `writer`. */
  async dispatchTurn(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<void> {
    const { activeTurns } = this.deps;
    const session = this.deps.requireBoundSession(appSessionId);
    // ACP runs one prompt at a time: wait for the turn in flight, then for the
    // agent to finish cancelling after a timeout/cancel.
    while (session.pending) await session.pending.promise;
    await waitForAgyCancellation(session);
    const client = this.clientFor(host.hostId);
    const acpSessionId = await this.deps.ensureProviderSession(client, session, turn, writer);
    const serviceProfileId = typeof turn.options?.serviceProfileId === 'string' ? turn.options.serviceProfileId : null;
    if (!await applyAgyTurnSettings({
      client,
      session,
      acpSessionId,
      turn,
      writer,
      appSessionId,
      gateway: this.deps.gatewayAuthFor(host.hostId),
      serviceProfileId,
      resolveBuiltinModel: this.deps.resolveBuiltinModel,
      recordResolvedModel: this.deps.recordResolvedModel,
      invalidateProfileCatalog: this.deps.invalidateProfileCatalog,
    })) {
      return;
    }
    // A turn's stream identity carries two levels: the turn, then the segment.
    // The turn half is the durable step anchor both sides read from the
    // transcript (see `turnKeyFor`), not this process's own count.
    const turnKey = this.mintTurnKey(session);
    const turnState: AgyActiveTurn = {
      writer,
      turnKey,
      blockKey: `${turnKey}-1`,
      segmentSerial: 1,
      providerSessionId: acpSessionId,
    };
    activeTurns.set(appSessionId, turnState);
    this.deps.holdTurnLease(session, `agy-turn-${session.appSessionId}-${session.turnSerial + 1}`);
    this.deps.activity(appSessionId);
    const { pending, outcome } = beginAgyTurn(session, turnKey);
    // The prompt reply AND the interrupt path settle the same turn; first wins.
    void client.prompt({ sessionId: acpSessionId, text: turn.command })
      .then((result) => {
        settleAgyTurn(session, { stopReason: result.stopReason ?? null, error: null });
      })
      .catch((error: unknown) => {
        const failure = agyTurnFailure(error);
        console.error(formatAgyPromptFailure(failure));
        // A timed-out turn is cancelled, not finished; arm the gate before the
        // local settle so a parked dispatch cannot slip its prompt in.
        if (failure.code === 'AGY_ACP_REQUEST_TIMEOUT') {
          setAgyCancelling(session, client.pendingCancellation(acpSessionId));
        }
        settleAgyTurn(session, { stopReason: null, error: failure });
      });
    const finalOutcome = await outcome;
    // Compared by turn identity, not block key: segments advance while it runs.
    const stillThisTurn = activeTurns.get(appSessionId) === turnState;
    if (stillThisTurn) {
      this.deps.releaseTurnLease(session);
      activeTurns.delete(appSessionId);
    }
    if (writer) {
      // A turn can stop between a `tool_call` and its update (abort/timeout/exit): settle each open call first.
      for (const tool of drainAgyOpenToolCalls(pending)) {
        writer.send(createAgyInterruptedToolResult({ sessionId: appSessionId, toolId: tool.toolId, toolName: tool.toolName }));
      }
      writer.send(createAgyAcpStreamEnd({
        sessionId: appSessionId,
        providerSessionId: acpSessionId,
        // The state object is this turn's own: settle exactly the segment still open.
        blockKey: turnState.blockKey,
      }));
      const aborted = finalOutcome.stopReason === 'cancelled';
      if (finalOutcome.error) {
        const failure = finalOutcome.error;
        writer.send({
          kind: 'error',
          sessionId: acpSessionId,
          provider: 'agy',
          content: failure.message,
          timestamp: new Date().toISOString(),
          ...agyFailureFrameExtras(failure),
        });
      }
      writer.send(createCompleteMessage({
        provider: 'agy',
        sessionId: appSessionId,
        actualSessionId: acpSessionId,
        exitCode: finalOutcome.error ? 1 : 0,
        aborted,
      }));
    }
  }

  /** Closes the turn's current text segment and opens the next one. */
  private advanceSegment(appSessionId: string, active: AgyActiveTurn): void {
    active.writer?.send(createAgyAcpStreamEnd({
      sessionId: appSessionId,
      providerSessionId: active.providerSessionId,
      blockKey: active.blockKey,
    }));
    active.segmentSerial += 1;
    active.blockKey = `${active.turnKey}-${active.segmentSerial}`;
  }

  private connectionFor(hostId: string): AgyAcpConnection {
    const { connections } = this.deps;
    const existing = connections.get(hostId);
    if (existing) return existing;
    const connection = this.deps.createConnection(this.deps.hostLaunchFor(hostId));
    connections.set(hostId, connection);
    connection.onExit((reason) => this.deps.handleExit(hostId, reason));
    return connection;
  }
}
