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
import {
  createAgyPermissionBroker,
  type AgyPermissionBroker,
} from '@/modules/providers/list/agy/acp/agy-acp-permissions.js';
import type { ApprovalRequestsService } from '@/modules/providers/shared/base/approval-requests.service.js';
import { resolveLiveHostFor } from '@/modules/providers/shared/base/live-host-resolution.js';
import { runResidentTurn } from '@/modules/providers/shared/base/resident-turn-run.js';
import {
  agyDefaultBuiltinModel,
  agyResidentCwd,
  agyResidentLaunchFacts,
  agyResidentModel,
  agyResidentProfileLaunch,
  type AgyResidentProfileResolution,
} from '@/modules/providers/list/agy/host/agy-resident-launch.js';
import {
  adoptAgyResidentSession,
  beginAgyTurn,
  findAgyResidentSession,
  markAgyProcessExited,
  readAgyResidentSessionSnapshot,
  setAgyAvailableCommands,
  setAgyCancelling,
  setAgyLiveMode,
  settleAgyTurn, drainAgyOpenToolCalls, trackAgyToolFrame,
  waitForAgyCancellation,
  type AgyResidentSession,
  type AgyResidentSessionReading,
} from '@/modules/providers/list/agy/host/agy-resident-state.js';
import {
  applyAgyTurnMode,
  applyAgyTurnModeForTurn,
  applyAgyTurnModel,
  emitAgyPermissionModeFrame,
} from '@/modules/providers/list/agy/host/agy-turn-settings.js';
import {
  agyFailureFrameExtras, agyTurnFailure, formatAgyPromptFailure,
} from '@/modules/providers/list/agy/host/agy-turn-failure.js';
import {
  type AgyResolvedModelFallback,
  agyModelErrorFrame,
  normalizeAgyAdvertisedModels,
} from '@/modules/providers/list/agy/host/agy-turn-model-resolution.js';
import type { SessionHostManager } from '@/modules/session-hosts/index.js';
import type { IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostCloseReason,
  HostReconfigurePatch,
  HostResidentLaunch,
  HostResidentStartResult,
  HostTurnInput,
  ProcessHost,
  ProviderCommand,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import { AppError, createCompleteMessage } from '@/shared/utils.js';

/**
 * The manager face this driver needs to open a session's own process.
 *
 * Narrowed to the two verbs it uses, so a driver cannot reach into the manager's
 * state machine. Type-only, so evaluating this module does not pull the service in.
 */
export type AgyAcpResidentHostPort = Pick<SessionHostManager, 'openHost' | 'snapshot'>;

export type AgyHostDriverOptions = {
  /** Builds the connection; the criterion injects an in-memory transport. */
  createConnection?: (launch: AgyAcpLaunch) => AgyAcpConnection;
  /** Driver-wide launch facts; a per-session start overrides them. */
  launch?: AgyAcpLaunch;
  /** The session-host manager, when this driver opens resident hosts itself. */
  host?: AgyAcpResidentHostPort;
  /** How long `interrupt` waits for a cancel before settling the turn locally. */
  interruptGraceMs?: number;
  /** How long `session/close` may take before the group kill proceeds. */
  closeRequestMs?: number;
  /**
   * Fallback window for the agent's cancellation, and the delay before the one
   * retry of a prompt refused while a previous turn is still cancelling.
   *
   * The defaults are the client's production constants; a criterion drives them
   * short instead of snapping the timers.
   */
  cancelGraceMs?: number;
  cancelledPromptRetryDelayMs?: number;
  /** Browsers connected right now; 0 (the default) means every permission request is unattended. */
  connectedClientCount?: () => number;
  /** Client approval wait ceiling; defaults to the shared approval timeout. */
  approvalTimeoutMs?: number;
  /** The shared pending-approval registry; injectable for an isolated test owner. */
  approvalRequests?: ApprovalRequestsService;
  /**
   * Maps a requested model id onto a built-in model the resident ACP server
   * advertises, falling back to the catalog default.
   *
   * The resident runtime has no per-run `--model`; the only selectable ids are
   * the ones `session/new` advertises, and `session/set_model` answers
   * `-32602 Unknown model ID` for anything else. A legacy session (or a picker
   * selection made before the A decision) can still carry a custom id, and the
   * contract is to fall back with a visible warning rather than fail the turn.
   * `AgyProvider` injects its catalog-backed resolver; the default reads the
   * measured built-in constant, which is what an isolated criterion has.
   */
  resolveBuiltinModel?: (modelId: string, route: 'official' | 'gateway') => string | null;
  /**
   * Resolves a session's persisted service profile into its child-only launch
   * facts. Defaults to the settings-document read; injectable so a criterion
   * can drive a gateway profile without a real `~/.config/cloudpit`.
   */
  resolveProfileLaunch?: (options: Record<string, unknown>) => AgyResidentProfileResolution;
  /** Injected by the composition root; a rejected/failed repair never blocks the turn. */
  recordResolvedModel?: (fallback: AgyResolvedModelFallback) => unknown;
  /**
   * Drops one service profile's cached catalog after a turn met a model the live
   * session did not advertise, so the picker rediscovers the current list
   * instead of serving the stale one until its TTL expires.
   *
   * Injected by `AgyProvider` (which wires it to the model adapter); a driver
   * built without it still falls back — only the refresh hint is skipped. A null
   * profile (the implicit Google Official route) is passed through so the
   * adapter can decide it caches nothing.
   */
  invalidateProfileCatalog?: (serviceProfileId: string | null) => void;
};

/** How long `interrupt` waits for a cancel to surface before settling locally. */
const DEFAULT_INTERRUPT_GRACE_MS = 2_000;

/** How a close/unbind waits for `session/close` before killing the group. */
const DEFAULT_CLOSE_REQUEST_MS = 2_000;

/**
 * The child-environment switch that makes `authenticate({methodId:"gateway"})`
 * available (owner: `agy-profile-catalog.ts`; restated because this driver
 * reads the launch it was handed, and a launch's environment is its only
 * channel).
 */
const AGY_GATEWAY_ENABLE_AUTH_ENV = 'AGY_ACP_ENABLE_GATEWAY_AUTH';

/** What one dispatched turn keeps while it is in flight. */
type ActiveTurn = {
  writer: ProviderRuntimeWriter | null;
  /**
   * The turn's own identity, stable for every segment of it.
   *
   * It is what `dispatchTurn` compares to know whether the turn that just
   * settled is still the one this driver is tracking; the stream block key is
   * NOT usable for that any more, because a turn now has several of them.
   */
  turnKey: string;
  /**
   * The block key of the segment currently being streamed.
   *
   * A turn's text arrives as several segments — one per run of chunks between
   * tool frames — and each segment is the unit the client settles and the
   * history read reproduces (`agy-assistant-<step>`). Advancing it at a tool
   * boundary is what makes the live row-per-segment shape equal the persisted
   * row-per-step shape.
   */
  blockKey: string;
  /** Serial of the segment named by `blockKey`; the first segment is 1. */
  segmentSerial: number;
  providerSessionId: string | null;
};

/** The per-session launch carried from `startResidentSession` to `bind`. */
type PendingLaunch = {
  providerSessionId: string | null;
  launch: AgyAcpLaunch;
  cwd: string;
  /** ACP authentication method selected by the persisted service profile. */
  authMethod: 'oauth-personal' | 'gateway';
};

/**
 * agy's resident host driver: one `agy acp` process per app session, with the
 * ACP conversation held across turns.
 *
 * Process lifetime, session identity and turn settlement are owned here. The
 * wire vocabulary lives in `acp/`; this class only decides when a process is
 * opened, which ACP session it serves, what a turn's terminal signal is, and
 * how the group is stopped.
 *
 * `multiplexedHost = false` is load-bearing: ACP is one conversation per
 * process, so the manager must not place a second session here.
 */
export class AgyHostDriver implements IProviderHostDriver {
  readonly multiplexedHost = false;

  /**
   * The ACP permission bridge: the client protocol is shared with Claude and
   * Codex, and the per-session state it needs is this driver's own (which turn
   * is in flight, which writer delivers it, whether anyone is watching).
   */
  readonly permissions: AgyPermissionBroker;

  private readonly createConnection: (launch: AgyAcpLaunch) => AgyAcpConnection;
  private readonly driverLaunch: AgyAcpLaunch;
  private readonly hostPort: AgyAcpResidentHostPort | null;
  private readonly interruptGraceMs: number;
  private readonly closeRequestMs: number;
  private readonly clientOptions: { cancelGraceMs?: number; cancelledPromptRetryDelayMs?: number };
  private readonly resolveBuiltinModel: (modelId: string, route: 'official' | 'gateway') => string | null;
  private readonly resolveProfileLaunch: (options: Record<string, unknown>) => AgyResidentProfileResolution;
  private readonly recordResolvedModel: ((fallback: AgyResolvedModelFallback) => unknown) | null;
  private readonly invalidateProfileCatalog: ((serviceProfileId: string | null) => void) | null;
  private readonly sessions = new Map<string, AgyResidentSession>();
  private readonly connections = new Map<string, AgyAcpConnection>();
  private readonly clients = new Map<string, AgyAcpClient>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly pendingLaunches = new Map<string, PendingLaunch>();
  private readonly hostLaunches = new Map<string, AgyAcpLaunch>();
  private readonly hostAuthMethods = new Map<string, 'oauth-personal' | 'gateway'>();
  private readonly closedHostIds = new Set<string>();
  private host: ProcessHost | null = null;
  private sink: IProviderHostDriverSink | null = null;

  constructor(options: AgyHostDriverOptions = {}) {
    this.createConnection = options.createConnection ?? ((launch) => new AgyAcpConnection({ launch }));
    this.driverLaunch = options.launch ?? {};
    this.hostPort = options.host ?? null;
    this.interruptGraceMs = options.interruptGraceMs ?? DEFAULT_INTERRUPT_GRACE_MS;
    this.closeRequestMs = options.closeRequestMs ?? DEFAULT_CLOSE_REQUEST_MS;
    this.clientOptions = {
      ...(options.cancelGraceMs !== undefined ? { cancelGraceMs: options.cancelGraceMs } : {}),
      ...(options.cancelledPromptRetryDelayMs !== undefined
        ? { cancelledPromptRetryDelayMs: options.cancelledPromptRetryDelayMs }
        : {}),
    };
    this.resolveBuiltinModel = options.resolveBuiltinModel ?? agyDefaultBuiltinModel;
    this.resolveProfileLaunch = options.resolveProfileLaunch ?? agyResidentProfileLaunch;
    this.recordResolvedModel = options.recordResolvedModel ?? null;
    this.invalidateProfileCatalog = options.invalidateProfileCatalog ?? null;
    this.permissions = createAgyPermissionBroker({
      resolveAppSession: (providerSessionId, hostId) => {
        const session = this.sessionForProviderSession(providerSessionId);
        if (session) {
          return session.appSessionId;
        }
        // ACP names the session on every measured request, but a request that
        // omits it still has exactly one owner on a multiplexedHost=false host.
        const onHost = [...this.sessions.values()].filter((candidate) => candidate.hostId === hostId);
        return onHost.length === 1 ? onHost[0].appSessionId : null;
      },
      writerFor: (appSessionId) => this.activeTurns.get(appSessionId)?.writer ?? null,
      sessionPermissionMode: (appSessionId) => this.sessions.get(appSessionId)?.permissionMode ?? null,
      // 0 connected clients (the default) makes every permission unattended.
      connectedClientCount: options.connectedClientCount ?? (() => 0),
      approvalTimeoutMs: options.approvalTimeoutMs,
      approvalRequests: options.approvalRequests,
    });
  }

  /** Starts the process and reports its pid on the host record. */
  async startHost(host: ProcessHost, sink: IProviderHostDriverSink): Promise<ProcessHost> {
    this.closedHostIds.delete(host.hostId);
    this.host = host;
    this.sink = sink;
    const pending = this.pendingLaunchForHost(host);
    if (pending) {
      this.hostLaunches.set(host.hostId, pending.launch);
      this.hostAuthMethods.set(host.hostId, pending.authMethod);
    } else {
      // A directly opened or legacy host without a pending profile is the
      // Google Official route; authenticate it explicitly as well.
      this.hostAuthMethods.set(host.hostId, 'oauth-personal');
    }
    const client = this.clientFor(host.hostId);
    await client.initialize();
    // agy 1.5.26 can answer Authentication required to session/new after
    // silent OAuth sign-in fails. Gateway auth is also not advertised by
    // initialize, so both profiles explicitly authenticate before any session
    // create/load request.
    await client.authenticate(this.hostAuthMethods.get(host.hostId) ?? 'oauth-personal');
    host.pid = client.pid;
    return host;
  }

  /** Records the ACP session this binding will adopt, when the caller already knows one. */
  async bind(host: ProcessHost, binding: SessionBinding): Promise<void> {
    const pending = this.pendingLaunches.get(binding.appSessionId);
    this.pendingLaunches.delete(binding.appSessionId);
    const existing = this.sessions.get(binding.appSessionId);
    const cwd = pending?.cwd ?? agyResidentCwd({});
    // `modelId` stays the ACP session's own reading (set by `session/new` or
    // `session/load`), never the intended launch model: the first turn must
    // still issue `session/set_model` when the bound model differs.
    adoptAgyResidentSession(this.sessions, {
      appSessionId: binding.appSessionId,
      hostId: host.hostId,
      sessionId: binding.providerSessionId ?? pending?.providerSessionId ?? null,
      cwd: existing?.cwd ?? cwd,
    });
    // Answer permission requests while no turn is in flight too, so a server
    // request that races the turn's start cannot park the agent.
    this.clientFor(host.hostId);
  }

  /** Delivers one turn with no writer (the `IProviderHostDriver` surface). */
  async submit(host: ProcessHost, appSessionId: string, turn: HostTurnInput): Promise<void> {
    await this.dispatchTurn(host, appSessionId, turn, null);
  }

  /**
   * The resident turn entry `provider-runtime.service` dispatches to.
   *
   * Cold dispatch opens this session's own host first; a warm one writes into
   * the process already holding the conversation.
   */
  async run(
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<unknown> {
    return runResidentTurn({
      providerLabel: 'Agy',
      notStartedErrorCode: 'AGY_HOST_NOT_STARTED',
      appSessionId,
      turn,
      writer,
      context,
      liveHostFor: (id) => this.liveHostFor(id),
      startResidentSession: (id, launch) => this.startResidentSession(id, launch),
      dispatchTurn: (host, id, input, turnWriter) => this.dispatchTurn(host, id, input, turnWriter),
      readSession: (id) => this.readSession(id),
    });
  }

  /**
   * Stops the turn in flight with `session/cancel`.
   *
   * The ACP server sends no JSON-RPC reply to a cancel (measured on 1.5.25), so
   * "stopped" cannot be defined as "the cancel was answered". The in-flight
   * `session/prompt` is the turn's terminal signal; if it does not settle within
   * the grace, the driver treats the cancel itself as terminal. The process,
   * session and pid are untouched either way — that is the difference from
   * `closeHost`.
   */
  async interrupt(host: ProcessHost, appSessionId: string): Promise<boolean> {
    void host;
    const session = this.sessions.get(appSessionId);
    const pending = session?.pending;
    if (!session || !pending || !session.sessionId) {
      return false;
    }
    const client = this.clients.get(session.hostId);
    if (!client) {
      return false;
    }
    // The cancel is a notification, so the agent's acceptance of it is only
    // observable through the in-flight prompt's reply. Track it as a gate the
    // next dispatch must wait behind, exactly like a timeout's cancellation.
    const cancellation = client.cancelAndTrack(session.sessionId, this.interruptGraceMs);
    setAgyCancelling(session, cancellation);
    if (session.pending === pending) {
      const timer = setTimeout(() => {
        if (session.pending === pending) {
          settleAgyTurn(session, { stopReason: 'cancelled', error: null });
        }
      }, this.interruptGraceMs);
      void pending.promise.finally(() => clearTimeout(timer));
    }
    await pending.promise;
    // The turn is settled for this caller; the conversation is not free until
    // the agent has actually stopped, which the next prompt's gate waits for.
    await waitForAgyCancellation(session);
    return true;
  }

  /**
   * Applies a model/mode change to the live ACP session.
   *
   * Model and permission mode have measured live verbs (`session/set_model`,
   * `session/set_mode`); effort is a launch-time choice for this milestone, so
   * it is reported as deferred rather than silently dropped.
   */
  async reconfigure(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<'live' | 'next-turn'> {
    if (host.mode !== 'resident') {
      return 'next-turn';
    }
    const session = this.sessions.get(appSessionId);
    const client = this.clients.get(host.hostId);
    if (!session?.sessionId || !client?.isAlive()) {
      return 'next-turn';
    }
    let applied = false;
    if (patch.model && patch.model !== session.modelId) {
      // The live advertised list decides whether the requested id can be selected.
      const before = session.modelId;
      const writer = this.activeTurns.get(appSessionId)?.writer ?? null;
      await applyAgyTurnModel({
        client,
        session,
        acpSessionId: session.sessionId,
        requestedModel: patch.model,
        writer,
        gateway: this.gatewayAuthFor(host.hostId),
        serviceProfileId: null,
        resolveBuiltinModel: this.resolveBuiltinModel,
        recordResolvedModel: this.recordResolvedModel,
        invalidateProfileCatalog: this.invalidateProfileCatalog,
      });
      applied = session.modelId !== before;
    }
    if (patch.permissionMode) {
      // The same step the turn path uses: a mode the session already reports
      // is already in effect, and `session/set_mode` is not sent again.
      await applyAgyTurnMode(client, session, session.sessionId, patch.permissionMode, null);
      applied = true;
    }
    return applied ? 'live' : 'next-turn';
  }

  /** Detaches one session without stopping the process; the host closes if it was the last. */
  async unbind(host: ProcessHost, appSessionId: string, reason: HostCloseReason): Promise<void> {
    void reason;
    const session = this.sessions.get(appSessionId);
    if (session) {
      await this.permissions.settleSession(appSessionId, true);
      settleAgyTurn(session, { stopReason: null, error: { message: 'Session unbound.' } });
      await this.closeProviderSession(host.hostId, session);
      this.sessions.delete(appSessionId);
      this.activeTurns.delete(appSessionId);
    }
    // A detached binding has no reader; the group is stopped by `closeHost`
    // when this was the last session on the host.
  }

  /** Ends the process group; only after that does the host count as closed. */
  async closeHost(host: ProcessHost, reason: HostCloseReason): Promise<void> {
    void reason;
    const sessions = [...this.sessions.values()].filter((session) => session.hostId === host.hostId);
    const connection = this.connections.get(host.hostId);
    if (this.closedHostIds.has(host.hostId) && sessions.length === 0 && !connection) {
      return;
    }
    this.closedHostIds.add(host.hostId);
    for (const session of sessions) {
      await this.permissions.settleSession(session.appSessionId, true);
      settleAgyTurn(session, { stopReason: null, error: { message: 'Host closed.' } });
      await this.closeProviderSession(host.hostId, session);
      this.sessions.delete(session.appSessionId);
      this.activeTurns.delete(session.appSessionId);
    }
    this.connections.delete(host.hostId);
    this.clients.delete(host.hostId);
    this.hostLaunches.delete(host.hostId);
    this.hostAuthMethods.delete(host.hostId);
    await connection?.close();
  }

  /**
   * Opens this session's own resident process, with no turn behind it.
   * Idempotent: an already-live host is answered rather than duplicated.
   */
  async startResidentSession(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): Promise<HostResidentStartResult> {
    const existing = this.liveHostFor(appSessionId);
    if (existing) {
      return { hostId: existing.hostId, pid: existing.pid };
    }
    const hostPort = this.hostPort;
    if (!hostPort) {
      throw new AppError(
        'AgyHostDriver.startResidentSession needs the session-host manager (the `host` option).',
        { code: 'AGY_HOST_PORT_MISSING', statusCode: 500 },
      );
    }
    const options = launch.options ?? {};
    const sessionOptions = { ...options, cwd: agyResidentCwd(options) };
    // Resolve (and validate) the persisted profile BEFORE anything is spawned:
    // a deleted/malformed profile or a missing credential must refuse the
    // launch, not fail the gateway authentication on a host that is already up.
    const profile = this.resolveProfileLaunch(sessionOptions);
    const facts = profile.gateway
      ? agyResidentLaunchFacts(sessionOptions, { endpointEnv: {}, profileEnv: profile.environment })
      : agyResidentLaunchFacts(sessionOptions);
    this.pendingLaunches.set(appSessionId, {
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
      launch: { ...facts, ...this.driverLaunch },
      cwd: agyResidentCwd(sessionOptions),
      authMethod: profile.authMethod,
    });
    try {
      const host = await hostPort.openHost({
        provider: 'agy',
        mode: 'resident',
        appSessionId,
        driver: this,
      });
      return { hostId: host.hostId, pid: host.pid };
    } catch (error) {
      this.pendingLaunches.delete(appSessionId);
      throw error;
    }
  }

  /** The reading the M2 criterion prints: identity, pid and last stop reason. */
  readSession(appSessionId: string): AgyResidentSessionReading {
    const session = this.requireSession(appSessionId);
    return readAgyResidentSessionSnapshot(session, this.connections.get(session.hostId)?.pid ?? null);
  }

  /** The live current/advertised model facts for the read-side problem report. */
  readModelSelectionHint(appSessionId: string): AgyResidentSessionReading | null {
    return this.sessions.has(appSessionId) ? this.readSession(appSessionId) : null;
  }

  /**
   * The advertised commands of every bound resident session.
   *
   * The provider's `commands` facet merges this reading into the slash menu;
   * a session whose runtime advertised nothing yet reports `null`, which
   * contributes no entries rather than an error.
   */
  readAvailableCommands(): Array<{ appSessionId: string; commands: ProviderCommand[] | null }> {
    return [...this.sessions.values()].map((session) => ({
      appSessionId: session.appSessionId,
      commands: session.availableCommands,
    }));
  }

  /**
   * Closes the turn's current text segment and opens the next one.
   *
   * Called when a tool frame arrives. The `stream_end` names the segment that
   * just ended, so the client settles that row in place exactly as it settles
   * the turn's last segment when the turn ends; the next chunk then streams
   * into a fresh block. The segment is closed even when nothing streamed into
   * it — a settle with no row to find is a no-op on the client, while skipping
   * the boundary would merge two persisted steps back into one live row.
   */
  private advanceSegment(appSessionId: string, active: ActiveTurn): void {
    active.writer?.send(createAgyAcpStreamEnd({
      sessionId: appSessionId,
      providerSessionId: active.providerSessionId,
      blockKey: active.blockKey,
    }));
    active.segmentSerial += 1;
    active.blockKey = `${active.turnKey}-${active.segmentSerial}`;
  }

  /** Opens the client (and so, lazily, the process) for one host, once. */
  private clientFor(hostId: string): AgyAcpClient {
    this.requireOpenHost(hostId);
    const existing = this.clients.get(hostId);
    if (existing) {
      return existing;
    }
    const connection = this.connectionFor(hostId);
    const client = new AgyAcpClient(connection, this.clientOptions);
    client.onUpdate(({ sessionId, update }) => {
      const session = this.sessionForProviderSession(sessionId);
      if (!session || !update) {
        return;
      }
      const updateKind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
      // The ACP server advertises the session's slash commands in a frame that
      // arrives right after `session/new` — BEFORE any turn exists. Reading it
      // here, ahead of the active-turn guard below, is what keeps the provider's
      // own commands from being discarded: at this moment there is no writer to
      // forward them to, and they are not transcript rows anyway.
      if (updateKind === 'available_commands_update') {
        const advertised = readAgyAcpAvailableCommands(update);
        if (advertised) {
          setAgyAvailableCommands(session, advertised);
        }
      }
      // `session/set_mode` is answered with `{}` and the real mode arrives in a
      // `current_mode_update` (measured), or inside a `config_option_update`'s
      // mode option. The ACP server is the authority: record what it reports,
      // and when a turn's writer is live forward the reading so the page can
      // warn if the mode it shows disagrees. Read before the active-turn guard
      // below for the same reason the commands frame is: it can arrive between
      // the set_mode reply and the prompt.
      const reportedMode = readAgyAcpCurrentMode(update);
      if (reportedMode && setAgyLiveMode(session, reportedMode)) {
        emitAgyPermissionModeFrame(session, this.activeTurns.get(session.appSessionId)?.writer ?? null);
      }
      const active = this.activeTurns.get(session.appSessionId);
      if (!active?.writer) {
        return;
      }
      // A tool frame is the boundary between two text segments: the narration
      // before it is a step of its own in the persisted transcript, so settle
      // the live segment here and let the chunks after it stream into a new
      // block. Without this, one turn's whole text accumulated into a single
      // row whose text never equals any single history row, and the refreshed
      // transcript drew the body a second time.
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
      if (messages.length > 0) {
        this.sink?.activity(session.appSessionId);
      }
    });
    client.onPermissionRequest((id, request) => {
      this.permissions.handlePermissionRequest(
        hostId,
        id,
        request,
        (result) => client.respondPermissionResult(id, result),
      );
    });
    this.clients.set(hostId, client);
    return client;
  }

  /** Whether this host's child was launched on the native gateway route. */
  private gatewayAuthFor(hostId: string): boolean {
    const launch = this.hostLaunches.get(hostId) ?? this.driverLaunch;
    return launch.env?.[AGY_GATEWAY_ENABLE_AUTH_ENV] === '1';
  }

  private connectionFor(hostId: string): AgyAcpConnection {
    const existing = this.connections.get(hostId);
    if (existing) {
      return existing;
    }
    const connection = this.createConnection(this.hostLaunches.get(hostId) ?? this.driverLaunch);
    this.connections.set(hostId, connection);
    connection.onExit((reason) => this.handleExit(hostId, reason));
    return connection;
  }

  /** Runs one turn to its terminal signal and forwards its frames to `writer`. */
  private async dispatchTurn(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<void> {
    const session = this.requireSession(appSessionId);
    // ACP runs one prompt at a time. A second dispatch waits for the turn in
    // flight rather than writing a prompt the agent would reject — and, after a
    // timeout/cancel, for the agent to finish cancelling: the local settlement
    // above reports the failure to the user, but the conversation is not free
    // until the agent says so ("the running prompt is being cancelled").
    while (session.pending) {
      await session.pending.promise;
    }
    await waitForAgyCancellation(session);
    const client = this.clientFor(host.hostId);
    const acpSessionId = await this.ensureProviderSession(client, session, turn, writer);
    // The mode belongs to the conversation and is applied AFTER it exists
    // (`session/new` or `session/load`) and BEFORE the prompt that would run
    // under it. A failure is terminal for the turn (see the helper): prompting
    // anyway would run an explicit Default/Plan selection under whatever mode
    // the runtime is still in — the cosmetic-mode defect this closes.
    const requestedMode = typeof turn.options?.permissionMode === 'string' && turn.options.permissionMode
      ? turn.options.permissionMode
      : null;
    if (!await applyAgyTurnModeForTurn({
      client, session, acpSessionId, requestedMode, writer, appSessionId,
    })) {
      return;
    }
    const requestedModel = agyResidentModel(turn.options ?? {});
    const serviceProfileId = typeof turn.options?.serviceProfileId === 'string' ? turn.options.serviceProfileId : null;
    // The live session's advertised list is the authority: an id it did not
    // advertise is never handed to `session/set_model`.
    const resolution = await applyAgyTurnModel({
      client,
      session,
      acpSessionId,
      requestedModel,
      writer,
      gateway: this.gatewayAuthFor(host.hostId),
      serviceProfileId,
      resolveBuiltinModel: this.resolveBuiltinModel,
      recordResolvedModel: this.recordResolvedModel,
      invalidateProfileCatalog: this.invalidateProfileCatalog,
    });
    if (resolution.action === 'error') {
      writer?.send(agyModelErrorFrame({ sessionId: acpSessionId, ...resolution, serviceProfileId }));
      writer?.send(createCompleteMessage({ provider: 'agy', sessionId: appSessionId, actualSessionId: acpSessionId, exitCode: 1 }));
      return;
    }

    // A turn's stream identity carries two levels: the turn, then the segment.
    // `advanceSegment` bumps the segment at every tool frame, so the block key
    // the client settles (and the history row it is replaced by) names the same
    // step on both sides. The serial is THIS session's own count, not the driver's.
    const turnKey = `agy-${appSessionId}-${++session.turnSerial}`;
    const turnState: ActiveTurn = {
      writer,
      turnKey,
      blockKey: `${turnKey}-1`,
      segmentSerial: 1,
      providerSessionId: acpSessionId,
    };
    this.activeTurns.set(appSessionId, turnState);
    this.addTurnLease(session);
    this.sink?.activity(appSessionId);
    const { pending, outcome } = beginAgyTurn(session, turnKey);
    // The prompt reply AND the interrupt path both settle the same turn; the
    // first settlement wins, and this await is what makes a cancel terminal
    // without waiting for a reply the server never sends.
    void client.prompt({ sessionId: acpSessionId, text: turn.command })
      .then((result) => {
        settleAgyTurn(session, { stopReason: result.stopReason ?? null, error: null });
      })
      .catch((error: unknown) => {
        // Keep the machine-readable half for the frame below and the log line.
        const failure = agyTurnFailure(error);
        console.error(formatAgyPromptFailure(failure));
        // A timed-out turn is cancelled, not finished. Record the gate the next
        // dispatch waits behind BEFORE settling this one, so a dispatch already
        // parked on `session.pending` cannot slip its prompt into the window.
        if (failure.code === 'AGY_ACP_REQUEST_TIMEOUT') {
          setAgyCancelling(session, client.pendingCancellation(acpSessionId));
        }
        settleAgyTurn(session, { stopReason: null, error: failure });
      });
    const finalOutcome = await outcome;
    // Compared by the turn's identity, not by a block key: this turn may have
    // advanced through several segments by the time it settles, and the key it
    // started on no longer names the segment still open.
    const stillThisTurn = this.activeTurns.get(appSessionId) === turnState;
    if (stillThisTurn) {
      this.removeTurnLease(session);
      this.activeTurns.delete(appSessionId);
    }
    if (writer) {
      // A turn can stop between a `tool_call` and its update (abort/timeout/exit): settle each open call first.
      for (const tool of drainAgyOpenToolCalls(pending)) {
        writer.send(createAgyInterruptedToolResult({ sessionId: appSessionId, toolId: tool.toolId, toolName: tool.toolName }));
      }
      writer.send(createAgyAcpStreamEnd({
        sessionId: appSessionId,
        providerSessionId: acpSessionId,
        // The state object is this turn's own, even when a later turn has
        // already replaced it in the map: settle exactly the segment still open.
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
          // The non-flattened half rides the frame; no null-valued keys.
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

  /** Creates or restores the ACP conversation on first use. */
  private async ensureProviderSession(
    client: AgyAcpClient,
    session: AgyResidentSession,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<string> {
    const cwd = agyResidentCwd(turn.options ?? {}) || session.cwd;
    session.cwd = cwd;

    if (session.sessionId && !session.providerSessionLoaded) {
      // A restored row names a conversation this process has never spoken to.
      // ACP's restore verb is `session/load`; prompting first is what the real
      // server rejects. A failed load is NOT a fresh conversation: clearing the
      // id here would silently swap the app session's history for an empty one,
      // so the error surfaces and the row's id is preserved for a later repair.
      const loaded = await client.loadSession({ sessionId: session.sessionId, cwd });
      this.adoptSessionResult(session, loaded);
    }
    if (session.sessionId) {
      return session.sessionId;
    }

    const result = await client.newSession({ cwd });
    const sessionId = this.adoptSessionResult(session, result);
    if (writer) {
      writer.send({
        kind: 'session_created',
        newSessionId: sessionId,
        sessionId,
        provider: 'agy',
        timestamp: new Date().toISOString(),
      });
    }
    this.sink?.activity(session.appSessionId);
    return sessionId;
  }

  /** Records what `session/new` or `session/load` said about the conversation. */
  private adoptSessionResult(session: AgyResidentSession, result: AgyAcpSessionResult): string {
    const sessionId = typeof result.sessionId === 'string' && result.sessionId
      ? result.sessionId
      : session.sessionId;
    if (!sessionId) {
      throw new AppError('agy ACP returned no sessionId.', {
        code: 'AGY_ACP_NO_SESSION_ID',
        statusCode: 502,
      });
    }
    session.sessionId = sessionId;
    session.providerSessionLoaded = true;
    const currentModelId = result.models?.currentModelId;
    if (typeof currentModelId === 'string' && !session.modelId) {
      session.modelId = currentModelId;
    }
    // The conversation's own mode, as `session/new`/`session/load` reported it.
    // It seeds the dedupe key so the first turn only sends `set_mode` when it
    // actually changes the mode the conversation is already in.
    const currentModeId = result.modes?.currentModeId;
    if (typeof currentModeId === 'string' && currentModeId) {
      session.modeId = currentModeId;
    }
    // The live advertised list is the dispatch-time authority; it is re-captured
    // on every new/load so a catalog rename cannot leave a stale id set.
    session.availableModels = normalizeAgyAdvertisedModels(result.models?.availableModels);
    return sessionId;
  }

  /** Best-effort `session/close`; the group kill is what actually guarantees exit. */
  private async closeProviderSession(hostId: string, session: AgyResidentSession): Promise<void> {
    const client = this.clients.get(hostId);
    if (!client?.isAlive() || !session.sessionId) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        client.closeSession(session.sessionId),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.closeRequestMs);
        }),
      ]);
    } catch {
      // The group stop below is the terminal answer; a failed close RPC is not.
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private addTurnLease(session: AgyResidentSession): void {
    this.removeTurnLease(session);
    const runId = `agy-turn-${session.appSessionId}-${session.turnSerial + 1}`;
    session.turnLeaseRunId = runId;
    this.sink?.leaseAdded(session.appSessionId, { kind: 'turn', runId });
  }

  private removeTurnLease(session: AgyResidentSession): void {
    if (!session.turnLeaseRunId) {
      return;
    }
    session.turnLeaseRunId = null;
    this.sink?.leaseRemoved(session.appSessionId, 'turn');
  }

  private handleExit(hostId: string, reason: string): void {
    for (const session of this.sessions.values()) {
      if (session.hostId !== hostId) continue;
      void this.permissions.settleSession(session.appSessionId, true);
      settleAgyTurn(session, { stopReason: null, error: { message: `agy acp exited (${reason}).` } });
      this.removeTurnLease(session);
      this.activeTurns.delete(session.appSessionId);
      markAgyProcessExited(session);
    }
    if (this.host?.hostId === hostId) {
      this.sink?.exited({ hostId, detail: 'error' });
    }
  }

  private pendingLaunchForHost(host: ProcessHost): PendingLaunch | null {
    for (const appSessionId of host.bindings.keys()) {
      const pending = this.pendingLaunches.get(appSessionId);
      if (pending) {
        return pending;
      }
    }
    return null;
  }

  private sessionForProviderSession(providerSessionId: string | undefined): AgyResidentSession | null {
    return findAgyResidentSession(this.sessions.values(), providerSessionId);
  }

  private liveHostFor(appSessionId: string): ProcessHost | null {
    return resolveLiveHostFor({
      appSessionId,
      own: this.host,
      closedHostIds: this.closedHostIds,
      sessions: this.sessions,
      hostPort: this.hostPort,
    });
  }

  private requireSession(appSessionId: string): AgyResidentSession {
    const session = this.sessions.get(appSessionId);
    if (!session) {
      throw new AppError(`No agy resident session is bound for "${appSessionId}".`, {
        code: 'AGY_SESSION_NOT_BOUND',
        statusCode: 409,
      });
    }
    return session;
  }

  private requireOpenHost(hostId: string): void {
    if (this.closedHostIds.has(hostId)) {
      throw new AppError('agy resident host is closed.', {
        code: 'AGY_ACP_UNAVAILABLE',
        statusCode: 409,
      });
    }
  }
}

// Re-exported so the provider mount and the criterion can name the session
// reading without importing the state module directly.
export type { AgyResidentSession } from '@/modules/providers/list/agy/host/agy-resident-state.js';
