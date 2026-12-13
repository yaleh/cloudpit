/**
 * The turn-execution seam of the Codex resident host driver: the resident turn
 * entry (`submit`/`run`) and the app-server frame dispatch that drives it.
 *
 * WHY THIS IS ITS OWN FILE. `submit` and `run` are the two methods that turn an
 * app-server frame into a session state transition, and together with
 * `handleNotification` they accounted for a third of `CodexHostDriver`'s
 * outgoing call edges. Their bodies reach transport, session rows, approvals,
 * the live-settings waiters, the background ledger and the turn state machine —
 * exactly the collaborators this task extracts — so leaving the bodies on the
 * facade kept the facade's fan-out high even after the state moved out. The
 * facade now delegates: it implements the provider interface and composes the
 * seams, while the turn engine lives here.
 *
 * NO BEHAVIOUR SURFACE. Every branch, ordering and comment below is the
 * pre-split code moved verbatim; the tests in `tests/codex-*.test.ts` pin the
 * protocol order (session_created before turn/start, lease before turn/start,
 * approvals settled before a caller reads the session).
 */
import type { CodexAppServerConnection } from '@/modules/providers/list/codex/app-server/codex-app-server.connection.js';
import type { CodexApprovalBroker } from '@/modules/providers/list/codex/host/codex-approval-broker.js';
import type { CodexResidentSessionReading } from '@/modules/providers/list/codex/host/codex-approval-broker.js';
import type { CodexHostConnectionRegistry } from '@/modules/providers/list/codex/host/codex-host-connection-registry.js';
import type { CodexHostSessionRegistry } from '@/modules/providers/list/codex/host/codex-host-session-registry.js';
import type { CodexHostTurnLifecycle } from '@/modules/providers/list/codex/host/codex-host-turn-lifecycle.js';
import type { CodexBackgroundProcesses } from '@/modules/providers/list/codex/host/codex-background-processes.js';
import type { CodexLiveSettings } from '@/modules/providers/list/codex/host/codex-live-settings.js';
import {
  ensureThread,
  normalizeTurnStatus,
  readTurnId,
  turnParams,
  type CodexResidentHostPort,
  type CodexThreadDefaults,
} from '@/modules/providers/list/codex/host/codex-host-driver.contract.js';
import { readTurnErrorMessage } from '@/modules/providers/list/codex/host/codex-resident-blocked-events.js';
import { createCodexResidentFrameRelay, type CodexResidentFrameRelay } from '@/modules/providers/list/codex/host/codex-resident-normalize.js';
import { codexResidentInput, codexResidentPrompt } from '@/modules/providers/list/codex/host/codex-resident-input.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostResidentLaunch,
  HostResidentStartResult,
  HostTurnInput,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';
import { AppError, isRecord } from '@/shared/utils.js';

/** What the turn runner needs from the driver that owns it. */
export type CodexHostTurnRunnerDeps = {
  /** The transport seam. */
  transport: CodexHostConnectionRegistry;
  /** The session/state seam. */
  sessions: CodexHostSessionRegistry;
  /** The turn lifecycle seam. */
  turns: CodexHostTurnLifecycle;
  /** The approval broker (writers, parked requests, notifications). */
  approvals: CodexApprovalBroker;
  /** The `process/*` verbs, for `process/exited`. */
  background: CodexBackgroundProcesses;
  /** The live-settings waiters, for `thread/settings/updated`. */
  liveSettings: CodexLiveSettings;
  /** The driver-wide `thread/start` defaults. */
  threadDefaults: CodexThreadDefaults;
  /** The manager's sink; null before `startHost`. */
  sink: () => IProviderHostDriverSink | null;
  /** The host record the driver's `startHost` was handed, for live-host resolution. */
  ownHost: () => ProcessHost | null;
  /** The driver's manager face, if it has one. */
  hostPort: CodexResidentHostPort | null;
  /** Opens this session's own process when `run` finds none. */
  startResidentSession: (
    appSessionId: string,
    launch: HostResidentLaunch,
  ) => Promise<HostResidentStartResult>;
  /** The reading a run resolves to. */
  readSession: (appSessionId: string) => CodexResidentSessionReading;
};

/**
 * The resident turn engine of one driver instance.
 *
 * All state is reached through the seams passed in; this class holds none of
 * its own, so two drivers in one process stay independent.
 */
export class CodexHostTurnRunner {
  constructor(private readonly deps: CodexHostTurnRunnerDeps) {}

  /** Delivers one turn and resolves only when that turn reaches a terminal state. */
  async submit(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer?: ProviderRuntimeWriter,
    frames?: CodexResidentFrameRelay,
  ): Promise<void> {
    const connection = this.deps.transport.connectionFor(host.hostId);
    const session = this.deps.sessions.require(appSessionId);
    const threadId = await ensureThread(connection, session, this.deps.threadDefaults);
    // The per-run runtime announces the provider-native id through `session_created`;
    // the resident driver must do the same, or the session row never records its
    // thread id and the transcript reader finds no messages on reopen. Idempotent
    // on the writer's side (same id is captured once).
    if (writer && threadId) {
      writer.send({ kind: 'session_created', newSessionId: threadId, sessionId: threadId, provider: 'codex' });
    }
    const pending = this.deps.turns.begin(session, threadId);
    // Reported before `turn/start` so the manager derives `busy` from the same
    // frame that starts the work; a lease added later could miss that moment.
    this.deps.turns.addLease(session);
    try {
      const started = await connection.request('turn/start', turnParams(threadId, turn));
      const turnId = readTurnId(started);
      if (turnId) {
        pending.turnId = pending.turnId ?? turnId;
        if (session.turnStatus === null || session.turnStatus === 'inProgress') {
          session.turnStatus = 'inProgress';
          session.activeTurnId = turnId;
        }
      }
      this.deps.sink()?.activity(appSessionId);
      if (pending.turnId) frames?.bindTurn(pending.turnId); // frames of other turns are dropped by the relay
      await pending.promise;
      // Approvals still parked on this turn must be answered before the caller
      // reads the session, or they would outlive the turn that asked for them.
      await this.deps.approvals.settleSession(appSessionId);
    } catch (error) {
      // A rejected `turn/start` never became a turn, so its lease must not
      // outlive the request: release it here, before rethrowing, or the host
      // would stay `busy` with nothing running.
      this.deps.turns.removeLease(session);
      if (session.pending === pending) {
        session.pending = null;
      }
      throw error;
    }
  }

  /**
   * The resident turn entry (`provider-runtime.service`'s `ResidentTurnEntry`).
   *
   * Runs one turn through the same submit path and forwards the app-server
   * frames belonging to this session's thread, normalized into app message
   * shapes by `codex-resident-normalize.ts`.
   */
  async run(
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<unknown> {
    // Cold dispatch is per-session: the driver is a singleton (multiplexedHost=false),
    // so the own host may hold another session's host. A host is opened only when
    // THIS session has none of its own.
    let host = this.liveHostFor(appSessionId);
    if (!host) {
      await this.deps.startResidentSession(appSessionId, { options: turn.options ?? {}, context });
      host = this.liveHostFor(appSessionId);
    }
    if (!host) {
      throw new AppError('CodexHostDriver.run was called before a host was started.', {
        code: 'CODEX_HOST_NOT_STARTED',
        statusCode: 409,
      });
    }
    const session = this.deps.sessions.require(appSessionId);
    const connection = this.deps.transport.connectionFor(host.hostId);
    this.deps.approvals.recordWriter(appSessionId, writer);
    const prompt = codexResidentPrompt(turn);
    const frames = createCodexResidentFrameRelay(writer, { transcript: { appSessionId, prompt } });
    const unsubscribe = connection.onNotification((method, params) => {
      if (isRecord(params) && params.threadId === session.threadId) {
        frames.forward(method, params);
      }
    });
    try {
      // Busy input is queued, never refused: the run stays pending until the
      // submission it wrote reaches a terminal turn (or is withdrawn).
      if (session.pending !== null || session.turnStatus === 'inProgress') {
        frames.queue();
        await session.queue.enqueueAndWait(connection, prompt, writer, (turnId) => frames.bindTurn(turnId), codexResidentInput(turn));
        return this.deps.readSession(appSessionId);
      }
      await this.submit(host, appSessionId, turn, writer, frames);
    } finally {
      unsubscribe();
    }
    return this.deps.readSession(appSessionId);
  }

  /** One app-server notification, dispatched to the collaborator that owns its meaning. */
  handleNotification(method: string, params: unknown): void {
    // Process frames carry `processHandle`, never `threadId`, so this dispatch
    // has to run before the thread gate below or the exit would be dropped.
    if (method === 'process/exited') {
      this.deps.background.handleExited(params);
      return;
    }
    // The live-settings confirmation carries `threadId` but is not a turn frame.
    if (method === 'thread/settings/updated') {
      this.deps.liveSettings.handleNotification(params);
      return;
    }
    if (!isRecord(params) || typeof params.threadId !== 'string') {
      return;
    }
    const session = this.deps.sessions.forThread(params.threadId);
    if (!session) {
      return;
    }
    // The queue is the process's; this notification is its own account of a
    // change, so refresh the mirror (bursts coalesce into one serialized read).
    if (method === 'thread/queue/changed') {
      void session.queue.requestRefresh();
      return;
    }
    if (this.deps.approvals.observeNotification(session.appSessionId, method, params)) {
      return;
    }
    const turn = isRecord(params.turn) ? params.turn : {};
    const turnId = typeof turn.id === 'string' ? turn.id : null;
    if (method === 'turn/started') {
      this.deps.turns.handleStarted(session, turnId);
      this.deps.sink()?.activity(session.appSessionId);
      return;
    }
    if (method === 'turn/completed' || method === 'turn/failed' || method === 'turn/interrupted') {
      const status = method === 'turn/failed'
        ? 'failed'
        : method === 'turn/interrupted'
          ? 'interrupted'
          : normalizeTurnStatus(typeof turn.status === 'string' ? turn.status : 'completed');
      this.deps.turns.settle(session, status, turnId, readTurnErrorMessage(turn));
      this.deps.sink()?.activity(session.appSessionId);
      // A normal completion drains the queue by itself; an interrupt does not
      // (E2 vs E3 on 0.153.4), so only the interrupted path pushes the next one.
      if (status === 'interrupted') {
        session.queue.startNextAfterInterrupt();
      }
      // A terminal turn can arrive while an approval is parked (the server
      // failed or interrupted the turn itself); those requests must not
      // outlive it.
      void this.deps.approvals.settleSession(session.appSessionId);
    }
  }

  /** The live host serving this session, as this driver can see it. */
  private liveHostFor(appSessionId: string): ProcessHost | null {
    return this.deps.sessions.liveHostFor({
      appSessionId,
      own: this.deps.ownHost(),
      closedHostIds: this.deps.transport.closed,
      hostPort: this.deps.hostPort,
    });
  }
}
