import { CodexAppServerConnection } from '@/modules/providers/list/codex/app-server/codex-app-server.connection.js';
import { CodexBackgroundProcesses } from '@/modules/providers/list/codex/host/codex-background-processes.js';
import {
  createCodexApprovalBroker,
  type CodexApprovalBroker,
  type CodexApprovalDriverOptions,
  type CodexResidentSessionReading,
} from '@/modules/providers/list/codex/host/codex-approval-broker.js';
import { CodexHostConnectionRegistry } from '@/modules/providers/list/codex/host/codex-host-connection-registry.js';
import { CodexHostSessionRegistry } from '@/modules/providers/list/codex/host/codex-host-session-registry.js';
import { CodexHostTurnLifecycle } from '@/modules/providers/list/codex/host/codex-host-turn-lifecycle.js';
import { CodexHostTurnRunner } from '@/modules/providers/list/codex/host/codex-host-turn-runner.js';
import {
  residentThreadDefaults,
  type CodexHostDriverOptions,
  type CodexResidentHostPort,
  type CodexThreadDefaults,
} from '@/modules/providers/list/codex/host/codex-host-driver.contract.js';
import { pendingLaunchForHost, residentLaunchForOptions } from '@/modules/providers/list/codex/host/codex-resident-provider-launch.js';
import {
  createCodexLiveSettings,
  type CodexLiveSettings,
  type CodexSettingsCapabilities,
  type CodexTurnSettingsPatch,
  type HostReconfigureOutcome,
} from '@/modules/providers/list/codex/host/codex-live-settings.js';
import type { CodexResidentFrameRelay } from '@/modules/providers/list/codex/host/codex-resident-normalize.js';
import { CodexResidentQueue } from '@/modules/providers/list/codex/host/codex-resident-queue.js';
import {
  steerCurrentTurn,
  type CodexSteerResult,
} from '@/modules/providers/list/codex/host/codex-resident-steer.js';
import type { IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  HostCloseReason,
  HostPendingQueuedInputs,
  HostQueuedInputCancelResult,
  HostReconfigurePatch,
  HostResidentLaunch,
  HostResidentStartResult,
  HostTurnInput,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/** How long `reconfigure` waits for its `thread/settings/updated` before deferring. */
const DEFAULT_SETTINGS_NOTIFICATION_TIMEOUT_MS = 5_000;

/** Ceiling for the one-shot `experimentalFeature/list` capability probe. */
const DEFAULT_CAPABILITY_PROBE_TIMEOUT_MS = 5_000;

/**
 * Codex's resident host driver: one long-lived `codex app-server` process per
 * app session, with thread identity, pid and an in-flight turn surviving across
 * turns.
 *
 * This class is a facade. Each axis that changes independently has its own
 * collaborator and a typed contract: the app-server connection per host
 * (`codex-host-connection-registry.ts`), the session rows and pending launches
 * (`codex-host-session-registry.ts`), the turn settlement point
 * (`codex-host-turn-lifecycle.ts`), the turn entry and frame dispatch
 * (`codex-host-turn-runner.ts`), approvals (`codex-approval-broker.ts`), the
 * busy-input queue (`codex-resident-queue.ts`), live settings
 * (`codex-live-settings.ts`) and background leases
 * (`codex-background-processes.ts`). The facade composes them, implements the
 * provider host interface and owns only the host-level lifecycle verbs.
 * Consumed by the criteria in `tests/`, which inject an in-memory transport
 * through `createConnection`.
 */

export type {
  CodexBackgroundProcessSpec,
  CodexHostDriverOptions,
  CodexResidentHostPort,
  CodexThreadDefaults,
  CodexTurnStatus,
} from '@/modules/providers/list/codex/host/codex-host-driver.contract.js';
/** The reading AC-438 widens with `threadStatus`/`activeFlags`/pending approvals. */
export type { CodexResidentSessionReading, CodexApprovalDriverOptions };
/** Re-exported so callers of the driver never reach into the helper module. */
export type { CodexSettingsCapabilities, CodexTurnSettingsPatch, CodexSteerResult };

/**
 * What one address-addressed delivery answered.
 *
 * `ok` names the session the bridge resolved the address to, and echoes the
 * address verbatim so a caller can prove the copy and the queue recipient were
 * the same string. The two refusals are the ownership/liveness gates, one each:
 * a thread this driver does not host, and a thread it hosts but cannot deliver
 * to right now.
 */
export type CodexAddressDelivery =
  | { ok: true; appSessionId: string; address: string }
  | { ok: false; reason: 'thread-not-hosted' | 'thread-not-deliverable' };

/**
 * One app session owns one app-server: `multiplexedHost = false` keeps the
 * manager from placing a second conversation on this process.
 */
export class CodexHostDriver implements IProviderHostDriver {
  readonly multiplexedHost = false;

  private readonly threadDefaults: CodexThreadDefaults;
  private readonly hostPort: CodexResidentHostPort | null;
  /** Owns the app-server connections per host: the transport seam. */
  private readonly transport: CodexHostConnectionRegistry;
  /** Owns the session rows and pending launches: the session/state seam. */
  private readonly sessions: CodexHostSessionRegistry;
  /** Owns the turn settlement point and the blocked-turn ledger: the lifecycle seam. */
  private readonly turns: CodexHostTurnLifecycle;
  /** Executes resident turns and dispatches their frames: the turn-execution seam. */
  private readonly runner: CodexHostTurnRunner;
  /** The `process/*` verbs and the `background-task` leases they report. */
  readonly background: CodexBackgroundProcesses;
  /** The last reason the manager relayed to `closeHost`, publicly read-only. */
  private lastCloseReasonValue: HostCloseReason | null = null;
  /** The last reason the manager relayed to `unbind`, publicly read-only. */
  private lastUnbindReasonValue: HostCloseReason | null = null;
  private readonly settingsNotificationTimeoutMs: number;
  private readonly capabilityProbeTimeoutMs: number;
  /** The live-setting verbs; the waiters and the probe cache live in the helper. */
  private readonly liveSettings: CodexLiveSettings;
  /** Owns the approval writers, pending requests, notifications and thread status. */
  private readonly approvals: CodexApprovalBroker;
  private host: ProcessHost | null = null;
  private sink: IProviderHostDriverSink | null = null;

  constructor(options: CodexHostDriverOptions & CodexApprovalDriverOptions = {}) {
    this.threadDefaults = options.thread ?? {};
    this.hostPort = options.host ?? null;
    this.settingsNotificationTimeoutMs = options.settingsNotificationTimeoutMs
      ?? DEFAULT_SETTINGS_NOTIFICATION_TIMEOUT_MS;
    this.capabilityProbeTimeoutMs = options.capabilityProbeTimeoutMs ?? DEFAULT_CAPABILITY_PROBE_TIMEOUT_MS;
    this.approvals = createCodexApprovalBroker({
      sessionForThread: (threadId) => this.sessions.forThread(threadId)?.appSessionId ?? null,
      // 0 connected clients (the default) makes every approval unattended.
      connectedClientCount: options.connectedClientCount ?? (() => 0),
      approvalTimeoutMs: options.approvalTimeoutMs,
    });
    this.liveSettings = createCodexLiveSettings({
      notificationTimeoutMs: this.settingsNotificationTimeoutMs,
      capabilityProbeTimeoutMs: this.capabilityProbeTimeoutMs,
    });
    this.transport = new CodexHostConnectionRegistry({
      createConnection: options.createConnection
        ?? ((launch) => new CodexAppServerConnection({ launch })),
      defaultLaunch: options.launch ?? {},
      onNotification: (method, params) => this.runner.handleNotification(method, params),
      onExit: (reason) => this.handleExit(reason),
      onCreated: (connection) => this.approvals.attach(connection),
    });
    this.sessions = new CodexHostSessionRegistry({
      queueFor: (hostId, appSessionId) => new CodexResidentQueue({
        connection: () => this.transport.connectionFor(hostId),
        threadId: () => this.sessions.get(appSessionId)?.threadId ?? null,
        closed: () => this.transport.isClosed(hostId),
        activity: () => this.sink?.activity(appSessionId),
      }),
    });
    this.turns = new CodexHostTurnLifecycle({ sink: () => this.sink });
    this.background = new CodexBackgroundProcesses({
      connection: () => this.transport.requireAlive(),
      requireSession: (appSessionId) => {
        this.sessions.require(appSessionId);
      },
      boundSessions: () => this.sessions.ids(),
      sink: () => this.sink,
      now: options.now,
    });
    this.runner = new CodexHostTurnRunner({
      transport: this.transport,
      sessions: this.sessions,
      turns: this.turns,
      approvals: this.approvals,
      background: this.background,
      liveSettings: this.liveSettings,
      threadDefaults: this.threadDefaults,
      sink: () => this.sink,
      ownHost: () => this.host,
      hostPort: this.hostPort,
      startResidentSession: (appSessionId, launch) => this.startResidentSession(appSessionId, launch),
      readSession: (appSessionId) => this.readSession(appSessionId),
    });
  }

  /**
   * The reason the manager last told this driver to close the host.
   *
   * Null means no `closeHost` was ever relayed, which is the reading a process
   * that went away on its own must keep.
   */
  get lastCloseReason(): HostCloseReason | null {
    return this.lastCloseReasonValue;
  }

  /** The reason the manager last relayed to `unbind`; null when none was relayed. */
  get lastUnbindReason(): HostCloseReason | null {
    return this.lastUnbindReasonValue;
  }

  /** Starts the process and reports its pid on the host record. */
  async startHost(host: ProcessHost, sink: IProviderHostDriverSink): Promise<ProcessHost> {
    // `closeHost` is terminal for one host, not for this instance.
    this.transport.reopen(host.hostId);
    this.host = host;
    this.sink = sink;
    // The connection (and so the process) is created before `bind` runs, so the
    // pending per-session launch has to move onto the host id first.
    const pendingLaunch = pendingLaunchForHost(host, this.sessions.pending);
    if (pendingLaunch) {
      this.transport.registerHostLaunch(host.hostId, pendingLaunch);
    }
    const connection = this.transport.connectionFor(host.hostId);
    await connection.initialize();
    host.pid = connection.pid;
    return host;
  }

  /** Remembers the session's native thread id, when the session already has one. */
  async bind(host: ProcessHost, binding: SessionBinding): Promise<void> {
    // Consume the launch `startResidentSession` carried in: the provider-native
    // id a restore must adopt can only come from the launch context, and the
    // binding's own value (a caller that already knew it) still wins.
    const launch = this.sessions.takePending(binding.appSessionId);
    if (this.sessions.has(binding.appSessionId)) {
      return;
    }
    this.sessions.bind({
      appSessionId: binding.appSessionId,
      hostId: host.hostId,
      // A restored binding carries the provider-native id. A thread that never
      // ran a turn has no rollout yet, which is what makes resume fail and the
      // zero-turn fallback reachable.
      threadId: binding.providerSessionId ?? launch?.providerSessionId ?? null,
      threadDefaults: launch?.threadDefaults ?? {},
    });
  }

  /** Delivers one turn and resolves only when that turn reaches a terminal state. */
  async submit(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer?: ProviderRuntimeWriter,
    frames?: CodexResidentFrameRelay,
  ): Promise<void> {
    return this.runner.submit(host, appSessionId, turn, writer, frames);
  }

  /**
   * Stops the turn in flight with `turn/interrupt`.
   *
   * The turn is stopped at the protocol level: the process, its thread and its
   * pid are untouched, which is the difference from `closeHost`.
   */
  async interrupt(host: ProcessHost, appSessionId: string): Promise<boolean> {
    void host;
    const session = this.sessions.get(appSessionId);
    if (!session || session.turnStatus !== 'inProgress' || !session.threadId || !session.activeTurnId) {
      return false;
    }
    const connection = this.transport.connectionFor(host.hostId);
    const pending = session.pending;
    const { threadId, activeTurnId } = session;
    // Settle parked approvals first, while the socket is still open: an
    // unanswered request would trade a stopped turn for a parked server.
    await this.approvals.settleSession(appSessionId);
    await connection.request('turn/interrupt', { threadId, turnId: activeTurnId });
    if (pending) {
      await pending.promise;
    }
    return true;
  }

  /** Rewrites the turn in flight with `turn/steer`; the protocol face lives in `codex-resident-steer.ts`. */
  async steer(host: ProcessHost, appSessionId: string, turn: HostTurnInput): Promise<CodexSteerResult> {
    return steerCurrentTurn(this.transport.connectionFor(host.hostId), this.sessions.require(appSessionId), turn);
  }

  /**
   * Applies model/effort/permission to the live thread with
   * `thread/settings/update`, for both an idle and an active turn.
   *
   * Only the matching `thread/settings/updated` notification confirms the change
   * (the RPC result is `{}`); a timeout, RPC error or closed connection defers to
   * the next turn. The matching and the bounded wait live in `codex-live-settings.ts`.
   */
  async reconfigure(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<'live' | 'next-turn'> {
    if (host.mode !== 'resident') {
      return 'next-turn';
    }
    const connection = this.transport.liveConnectionFor(host.hostId);
    const session = this.sessions.get(appSessionId);
    if (!connection || !session?.threadId) {
      return 'next-turn';
    }
    return this.liveSettings.reconfigure(connection, session.threadId, patch);
  }

  /**
   * What this connection can change live: `threadSettings` always, `turnSettings`
   * only with the `step_model_switching` feature (probed once per connection).
   */
  async settingsCapabilities(host: ProcessHost, appSessionId: string): Promise<CodexSettingsCapabilities> {
    void appSessionId;
    if (host.mode !== 'resident') {
      return { threadSettings: false, turnSettings: false };
    }
    const connection = this.transport.liveConnectionFor(host.hostId);
    if (!connection) {
      return { threadSettings: false, turnSettings: false };
    }
    return this.liveSettings.capabilities(connection);
  }

  /**
   * Applies a model/effort change to the turn in flight, but only when the
   * capability probe says the feature is on.
   *
   * `step_model_switching` is disabled in the locked 0.153.4 build, so the
   * refusal is a real branch: nothing is sent and the caller reads `unsupported`.
   */
  async reconfigureTurn(
    host: ProcessHost,
    appSessionId: string,
    patch: CodexTurnSettingsPatch,
  ): Promise<HostReconfigureOutcome> {
    const capabilities = await this.settingsCapabilities(host, appSessionId);
    if (!capabilities.threadSettings || !capabilities.turnSettings) {
      return 'unsupported';
    }
    const connection = this.transport.liveConnectionFor(host.hostId);
    const session = this.sessions.get(appSessionId);
    if (!connection || !session?.threadId || !session.activeTurnId) {
      return 'next-turn';
    }
    return this.liveSettings.reconfigureTurn(connection, session.threadId, session.activeTurnId, patch);
  }

  /** Detaches the session without touching the process. */
  async unbind(host: ProcessHost, appSessionId: string, reason: HostCloseReason): Promise<void> {
    void host;
    this.lastUnbindReasonValue = reason;
    const session = this.sessions.get(appSessionId);
    if (session) {
      if (session.pending) {
        this.turns.settle(session, 'failed');
      }
      // A queued run has no reader once the binding is gone; end it here rather
      // than leave a promise nobody can observe settling.
      session.queue.settleAll();
    }
    // A detached binding has no reader for its holds; drop them before the
    // session leaves `sessions` so closeHost's sweep cannot miss them.
    this.background.releaseSession(appSessionId);
    // Requests parked on this binding are answered before its writer and thread
    // mapping are dropped, or `settleSession` could no longer name them.
    await this.approvals.detachSession(appSessionId);
    this.turns.clearSession(appSessionId);
    this.sessions.delete(appSessionId);
  }

  /** Terminates one host's process; only the sessions it served are forgotten. Idempotent. */
  async closeHost(host: ProcessHost, reason: HostCloseReason): Promise<void> {
    this.lastCloseReasonValue = reason;
    const sessions = this.sessions.forHost(host.hostId);
    const connection = this.transport.get(host.hostId);
    if (this.transport.isClosed(host.hostId) && sessions.length === 0 && !connection) {
      return;
    }
    this.transport.markClosed(host.hostId);
    this.liveSettings.settleAll();
    // Answer while this socket is still open; after `close()` the answer is
    // dropped by design. Only this host's sessions are detached: another host's
    // writer, thread mapping, queue and holds must survive its sibling closing.
    for (const session of sessions) {
      if (session.pending) {
        this.turns.settle(session, 'failed');
      }
      session.queue.settleAll();
      this.background.releaseSession(session.appSessionId);
      await this.approvals.detachSession(session.appSessionId);
      this.turns.clearSession(session.appSessionId);
      this.sessions.delete(session.appSessionId);
      this.sessions.deletePending(session.appSessionId);
    }
    this.transport.forget(host.hostId);
  }

  /**
   * Opens *this session's own* resident process, with no turn behind it.
   *
   * Idempotent: a session that already has a live host answers with that host
   * rather than opening a second process. A cold launch carries the
   * provider-native id the session must adopt (from `launch.context`) into the
   * binding `openHost` creates, so a restored conversation resumes its own
   * thread; `launch.options` supplies the `thread/start` defaults otherwise.
   */
  async startResidentSession(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): Promise<HostResidentStartResult> {
    const existing = this.sessions.liveHostFor({
      appSessionId,
      own: this.host,
      closedHostIds: this.transport.closed,
      hostPort: this.hostPort,
    });
    if (existing) {
      return { hostId: existing.hostId, pid: existing.pid };
    }

    const hostPort = this.hostPort;
    if (!hostPort) {
      throw new AppError(
        'CodexHostDriver.startResidentSession needs the session-host manager (the `host` option).',
        { code: 'CODEX_HOST_PORT_MISSING', statusCode: 500 },
      );
    }

    this.sessions.setPending(appSessionId, {
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
      threadDefaults: residentThreadDefaults(launch.options),
      // Compile BEFORE opening the host: a session bound to a provider the
      // registry no longer defines must fail readably here (no process, no
      // silent fall-back to Codex's `openai`), not on the first turn.
      launch: residentLaunchForOptions(launch.options, this.transport.defaultLaunch),
    });
    try {
      const host = await hostPort.openHost({
        provider: 'codex',
        mode: 'resident',
        appSessionId,
        driver: this,
      });
      return { hostId: host.hostId, pid: host.pid };
    } catch (error) {
      this.sessions.deletePending(appSessionId);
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
    return this.runner.run(appSessionId, turn, writer, context);
  }

  /** The session reading the criterion prints; also useful to a manager-side caller. */
  readSession(appSessionId: string): CodexResidentSessionReading {
    return this.approvals.readingFor(this.sessions.require(appSessionId), appSessionId);
  }

  /** The app uuid of the most recent submission still in the server's queue, read off the mirror. */
  queuedInputUuid(appSessionId: string): string | null {
    return this.sessions.get(appSessionId)?.queue.latestInputUuid() ?? null;
  }

  /** How much the app-server's own queue still holds, from the `thread/queue/list` mirror. */
  pendingQueuedInputs(appSessionId: string): HostPendingQueuedInputs | null {
    return this.sessions.get(appSessionId)?.queue.pending() ?? null;
  }

  /**
   * Whether this driver is hosting a live, queue-capable app-server thread for
   * `threadId`.
   *
   * The address facet's only input. Three facts must hold together: the thread
   * belongs to a session THIS driver bound (ownership), that session's host was
   * not closed (liveness), and the connection negotiated the experimental
   * `thread/queue/*` group (deliverability). `thread/resume` succeeding proves
   * none of them — a rollout on disk has no listener — so it is deliberately
   * absent from this reading.
   */
  isThreadDeliverable(threadId: string): boolean {
    if (!threadId) {
      return false;
    }
    const session = this.sessions.forThread(threadId);
    if (!session) {
      return false;
    }
    if (this.transport.isClosed(session.hostId)) {
      return false;
    }
    const connection = this.transport.liveConnectionFor(session.hostId);
    return connection !== null && connection.isExperimentalApiAvailable();
  }

  /**
   * Queues one cross-session delivery into the thread the copied address names.
   *
   * The bridge is the official resident path (`run` → queue when busy, `submit`
   * when idle), never a direct `thread/queue/add` from the sender: a raw queue
   * write would prove only that the API accepted a string, not that the hosted
   * thread started a turn or that Cloudpit can replay it. Ownership is checked
   * before anything is written, so an address naming another app-server's
   * same-named thread is refused instead of landing in this session's queue.
   */
  async deliverByAddress(
    address: string,
    prompt: string,
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<CodexAddressDelivery> {
    const session = this.sessions.forThread(address);
    if (!session) {
      return { ok: false, reason: 'thread-not-hosted' };
    }
    if (!this.isThreadDeliverable(address)) {
      return { ok: false, reason: 'thread-not-deliverable' };
    }
    await this.run(session.appSessionId, { command: prompt, options: {} }, writer, context);
    return { ok: true, appSessionId: session.appSessionId, address };
  }

  /**
   * Withdraws one queued submission by the app uuid it was queued with. The
   * verdict (`withdrawn` / `already-started` / `unknown`) is computed from the
   * `thread/queue/list` truth, never from a local counter.
   */
  async cancelQueuedInput(
    appSessionId: string,
    messageUuid: string,
  ): Promise<HostQueuedInputCancelResult> {
    const session = this.sessions.get(appSessionId);
    return session ? session.queue.cancel(messageUuid) : 'unknown';
  }

  /** The `action_required` events this driver emitted for the session, in order. */
  readApprovalNotifications(appSessionId: string): AnyRecord[] {
    return this.approvals.notificationsFor(appSessionId);
  }

  /**
   * The fail-closed reading AC-436's busy-input path will gate on: whether this
   * session's connection can serve experimental (`thread/queue/*`) calls now.
   *
   * False for an unbound session, a connection that is not live and initialized,
   * and a capability that was not declared or has been refused. This task
   * provides and pins the reading; nothing here consumes it yet.
   */
  experimentalApiAvailable(appSessionId: string): boolean {
    const session = this.sessions.get(appSessionId);
    if (!session || this.transport.isClosed(session.hostId)) {
      return false;
    }
    const connection = this.transport.get(session.hostId);
    if (!connection || !connection.isInitialized || !connection.isAlive()) {
      return false;
    }
    return connection.isExperimentalApiAvailable();
  }

  /** The process went away on its own: settle in-flight turns and report the exit. */
  private handleExit(reason: string): void {
    void reason;
    this.liveSettings.settleAll();
    // The process is gone, so its requests can never be answered: settle the
    // waits (the writes are dropped) and forget the writers.
    this.approvals.discardAll();
    for (const session of this.sessions.values()) {
      if (session.pending) {
        this.turns.settle(session, 'failed');
      }
      session.queue.settleAll();
      // The process is gone, so every hold it represented is over. Report the
      // removal but never re-add a survivor: there are none.
      this.background.releaseSession(session.appSessionId);
    }
    const hostId = this.host?.hostId;
    if (hostId) {
      this.sink?.exited({ hostId, detail: 'error' });
    }
  }
}
