import { AgyAcpClient } from '@/modules/providers/list/agy/acp/agy-acp-client.js';
import {
  AgyAcpConnection,
  type AgyAcpLaunch,
} from '@/modules/providers/list/agy/acp/agy-acp-connection.js';
import {
  createAgyPermissionBroker,
  type AgyPermissionBroker,
} from '@/modules/providers/list/agy/acp/agy-acp-permissions.js';
import type { ApprovalRequestsService } from '@/modules/providers/shared/base/approval-requests.service.js';
import { AcpResidentHostDriverCore } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import type { AcpInFlightTurn, AcpLiveHostSnapshotPort } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import {
  agyDefaultBuiltinModel,
  agyResidentCwd,
  agyResidentLaunchFacts,
  agyResidentProfileLaunch,
  type AgyResidentProfileResolution,
} from '@/modules/providers/list/agy/host/resident/agy-resident-launch.js';
import {
  adoptAgyResidentSession,
  findAgyResidentSession,
  markAgyProcessExited,
  readAgyResidentSessionSnapshot,
  setAgyCancelling,
  settleAgyTurn,
  waitForAgyCancellation,
  type AgyResidentSession,
  type AgyResidentSessionReading,
} from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import type { AgyResolvedModelFallback } from '@/modules/providers/list/agy/host/turn/agy-turn-model-resolution.js';
import {
  applyAgyReconfigurePatch,
  closeAgyProviderSession,
  ensureAgyProviderSession,
} from '@/modules/providers/list/agy/host/turn/agy-host-model-mode.js';
import {
  AgyHostUpdateRouter,
  type AgyActiveTurn,
} from '@/modules/providers/list/agy/host/turn/agy-host-update-router.js';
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
import { AppError } from '@/shared/utils.js';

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
  /** Maps a requested id onto a built-in the live session advertises (fallback, not failure). */
  resolveBuiltinModel?: (modelId: string, route: 'official' | 'gateway') => string | null;
  /** Resolves a persisted service profile into its child-only launch facts. */
  resolveProfileLaunch?: (options: Record<string, unknown>) => AgyResidentProfileResolution;
  /** Injected by the composition root; a rejected/failed repair never blocks the turn. */
  recordResolvedModel?: (fallback: AgyResolvedModelFallback) => unknown;
  /** Drops one profile's stale catalog after an unadvertised model; optional hint. */
  invalidateProfileCatalog?: (serviceProfileId: string | null) => void;
};

/** How long `interrupt` waits for a cancel to surface before settling locally. */
const DEFAULT_INTERRUPT_GRACE_MS = 2_000;

/** How a close/unbind waits for `session/close` before killing the group. */
const DEFAULT_CLOSE_REQUEST_MS = 2_000;

/** Child-env switch that makes `authenticate({methodId:"gateway"})` available. */
const AGY_GATEWAY_ENABLE_AUTH_ENV = 'AGY_ACP_ENABLE_GATEWAY_AUTH';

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
export class AgyHostDriver
  extends AcpResidentHostDriverCore<AgyResidentSession, PendingLaunch, AgyAcpLaunch, AgyResidentSessionReading>
  implements IProviderHostDriver {
  readonly multiplexedHost = false;

  protected readonly providerLabel = 'Agy';
  protected readonly notStartedErrorCode = 'AGY_HOST_NOT_STARTED';
  protected readonly interruptGraceMs: number;

  /**
   * The ACP permission bridge: the client protocol is shared with Claude and
   * Codex, and the per-session state it needs is this driver's own (which turn
   * is in flight, which writer delivers it, whether anyone is watching).
   */
  readonly permissions: AgyPermissionBroker;

  private readonly createConnection: (launch: AgyAcpLaunch) => AgyAcpConnection;
  private readonly hostPort: AgyAcpResidentHostPort | null;
  private readonly closeRequestMs: number;
  private readonly clientOptions: { cancelGraceMs?: number; cancelledPromptRetryDelayMs?: number };
  private readonly resolveBuiltinModel: (modelId: string, route: 'official' | 'gateway') => string | null;
  private readonly resolveProfileLaunch: (options: Record<string, unknown>) => AgyResidentProfileResolution;
  private readonly recordResolvedModel: ((fallback: AgyResolvedModelFallback) => unknown) | null;
  private readonly invalidateProfileCatalog: ((serviceProfileId: string | null) => void) | null;
  private readonly connections = new Map<string, AgyAcpConnection>();
  private readonly clients = new Map<string, AgyAcpClient>();
  private readonly activeTurns = new Map<string, AgyActiveTurn>();
  private readonly hostAuthMethods = new Map<string, 'oauth-personal' | 'gateway'>();
  private readonly updateRouter: AgyHostUpdateRouter;

  constructor(options: AgyHostDriverOptions = {}) {
    super(options.launch ?? {});
    this.createConnection = options.createConnection ?? ((launch) => new AgyAcpConnection({ launch }));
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
    this.updateRouter = new AgyHostUpdateRouter({
      sessions: this.sessions,
      clients: this.clients,
      connections: this.connections,
      activeTurns: this.activeTurns,
      createConnection: this.createConnection,
      hostLaunchFor: (hostId) => this.hostLaunchFor(hostId),
      requireOpenHost: (hostId) => this.requireOpenHost(hostId),
      requireBoundSession: (appSessionId) => this.requireBoundSession(appSessionId),
      handleExit: (hostId, reason) => this.handleExit(hostId, reason),
      permissions: this.permissions,
      clientOptions: this.clientOptions,
      interruptGraceMs: this.interruptGraceMs,
      gatewayAuthFor: (hostId) => this.gatewayAuthFor(hostId),
      activity: (appSessionId) => this.sink?.activity(appSessionId),
      holdTurnLease: (session, runId) => this.holdTurnLease(session, runId),
      releaseTurnLease: (session) => this.releaseTurnLease(session),
      ensureProviderSession: (client, session, turn, writer) =>
        ensureAgyProviderSession(client, session, turn, writer, () => this.sink?.activity(session.appSessionId)),
      resolveBuiltinModel: this.resolveBuiltinModel,
      recordResolvedModel: this.recordResolvedModel,
      invalidateProfileCatalog: this.invalidateProfileCatalog,
    });
  }

  /** Wires the host launch facts `startHost` recorded before the process starts. */
  protected async onHostStart(host: ProcessHost, pending: PendingLaunch | null): Promise<void> {
    if (pending) {
      this.hostLaunches.set(host.hostId, pending.launch);
      this.hostAuthMethods.set(host.hostId, pending.authMethod);
    } else {
      // A directly opened or legacy host without a pending profile is the
      // Google Official route; authenticate it explicitly as well.
      this.hostAuthMethods.set(host.hostId, 'oauth-personal');
    }
  }

  /** Starts the ACP client, authenticates the chosen route and reports its pid. */
  protected async openHostProcess(host: ProcessHost): Promise<number | null> {
    const client = this.updateRouter.clientFor(host.hostId);
    await client.initialize();
    // agy 1.5.26 can answer Authentication required to session/new after
    // silent OAuth sign-in fails. Gateway auth is also not advertised by
    // initialize, so both profiles explicitly authenticate before any session
    // create/load request.
    await client.authenticate(this.hostAuthMethods.get(host.hostId) ?? 'oauth-personal');
    return client.pid;
  }

  /** Records the ACP session this binding will adopt, when the caller already knows one. */
  protected adoptBinding(
    host: ProcessHost,
    binding: SessionBinding,
    pending: PendingLaunch | null,
  ): boolean {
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
    return true;
  }

  /** Answers permission requests while no turn is in flight too. */
  protected ensureClient(hostId: string): void {
    this.updateRouter.clientFor(hostId);
  }

  protected inFlightTurnFor(appSessionId: string): AcpInFlightTurn | null {
    const session = this.sessions.get(appSessionId);
    const pending = session?.pending;
    if (!session || !pending || !session.sessionId) return null;
    const client = this.clients.get(session.hostId);
    if (!client) return null;
    const acpSessionId = session.sessionId;
    return {
      requestCancel: () => {
        // The cancel is a notification; its acceptance is only observable
        // through the in-flight prompt's reply, tracked as the next gate.
        const cancellation = client.cancelAndTrack(acpSessionId, this.interruptGraceMs);
        setAgyCancelling(session, cancellation);
      },
      // The grace elapsed with no reply: settle the turn for this caller.
      settleCancelled: () => {
        if (session.pending === pending) {
          settleAgyTurn(session, { stopReason: 'cancelled', error: null });
        }
      },
      awaitTerminal: () => pending.promise.then(() => undefined),
      waitForCancellationGate: () => waitForAgyCancellation(session),
    };
  }

  protected async applyReconfigurePatch(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<boolean> {
    return applyAgyReconfigurePatch({
      clients: this.clients,
      sessions: this.sessions,
      hostId: host.hostId,
      appSessionId,
      patch,
      writerFor: (id) => this.activeTurns.get(id)?.writer ?? null,
      gateway: this.gatewayAuthFor(host.hostId),
      resolveBuiltinModel: this.resolveBuiltinModel,
      recordResolvedModel: this.recordResolvedModel,
      invalidateProfileCatalog: this.invalidateProfileCatalog,
    });
  }

  protected async detachSession(
    host: ProcessHost,
    session: AgyResidentSession,
    _message: string,
  ): Promise<void> {
    await this.permissions.settleSession(session.appSessionId, true);
    settleAgyTurn(session, { stopReason: null, error: { message: 'Session unbound.' } });
    await closeAgyProviderSession(this.clients, host.hostId, session, this.closeRequestMs);
    this.sessions.delete(session.appSessionId);
    this.activeTurns.delete(session.appSessionId);
    // A detached binding has no reader; the group is stopped by `closeHost`
    // when this was the last session on the host.
  }

  protected async closeOneSession(
    host: ProcessHost,
    session: AgyResidentSession,
    message: string,
  ): Promise<void> {
    await this.permissions.settleSession(session.appSessionId, true);
    settleAgyTurn(session, { stopReason: null, error: { message } });
    await closeAgyProviderSession(this.clients, host.hostId, session, this.closeRequestMs);
    this.sessions.delete(session.appSessionId);
    this.activeTurns.delete(session.appSessionId);
  }

  protected hasHostResources(hostId: string): boolean {
    return this.connections.has(hostId);
  }

  /** Drops the host's protocol resources and ends the process group. */
  protected async closeHostResources(hostId: string): Promise<void> {
    const connection = this.connections.get(hostId);
    this.connections.delete(hostId);
    this.clients.delete(hostId);
    this.hostLaunches.delete(hostId);
    this.hostAuthMethods.delete(hostId);
    await connection?.close();
  }

  protected sessionNotBoundError(appSessionId: string): AppError {
    return new AppError(`No agy resident session is bound for "${appSessionId}".`, {
      code: 'AGY_SESSION_NOT_BOUND',
      statusCode: 409,
    });
  }

  protected hostClosedError(): AppError {
    return new AppError('agy resident host is closed.', {
      code: 'AGY_ACP_UNAVAILABLE',
      statusCode: 409,
    });
  }

  protected snapshotPort(): AcpLiveHostSnapshotPort | null {
    return this.hostPort;
  }

  protected residentHostPort(): unknown | null {
    return this.hostPort;
  }

  protected hostPortMissingError(): AppError {
    return new AppError(
      'AgyHostDriver.startResidentSession needs the session-host manager (the `host` option).',
      { code: 'AGY_HOST_PORT_MISSING', statusCode: 500 },
    );
  }

  protected prepareResidentLaunch(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): PendingLaunch {
    const options = launch.options ?? {};
    const sessionOptions = { ...options, cwd: agyResidentCwd(options) };
    // Resolve (and validate) the persisted profile BEFORE anything is spawned:
    // a deleted/malformed profile or a missing credential must refuse the
    // launch, not fail the gateway authentication on a host that is already up.
    const profile = this.resolveProfileLaunch(sessionOptions);
    const facts = profile.gateway
      ? agyResidentLaunchFacts(sessionOptions, { endpointEnv: {}, profileEnv: profile.environment })
      : agyResidentLaunchFacts(sessionOptions);
    return {
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
      launch: { ...facts, ...this.driverLaunch },
      cwd: agyResidentCwd(sessionOptions),
      authMethod: profile.authMethod,
    };
  }

  protected async openResidentHost(appSessionId: string): Promise<ProcessHost> {
    return this.hostPort!.openHost({
      provider: 'agy',
      mode: 'resident',
      appSessionId,
      driver: this,
    });
  }

  /** The reading the M2 criterion prints: identity, pid and last stop reason. */
  readSession(appSessionId: string): AgyResidentSessionReading {
    const session = this.requireBoundSession(appSessionId);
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
  /** Whether this host's child was launched on the native gateway route. */
  private gatewayAuthFor(hostId: string): boolean {
    const launch = this.hostLaunchFor(hostId);
    return launch.env?.[AGY_GATEWAY_ENABLE_AUTH_ENV] === '1';
  }

  /** Runs one turn to its terminal signal and forwards its frames to `writer`. */
  protected dispatchTurn(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<void> {
    return this.updateRouter.dispatchTurn(host, appSessionId, turn, writer);
  }

  private handleExit(hostId: string, reason: string): void {
    for (const session of this.sessions.values()) {
      if (session.hostId !== hostId) continue;
      void this.permissions.settleSession(session.appSessionId, true);
      settleAgyTurn(session, { stopReason: null, error: { message: `agy acp exited (${reason}).` } });
      this.releaseTurnLease(session);
      this.activeTurns.delete(session.appSessionId);
      markAgyProcessExited(session);
    }
    if (this.host?.hostId === hostId) {
      this.sink?.exited({ hostId, detail: 'error' });
    }
  }

  private sessionForProviderSession(providerSessionId: string | undefined): AgyResidentSession | null {
    return findAgyResidentSession(this.sessions.values(), providerSessionId);
  }

}

// Re-exported so the provider mount and the criterion can name the session
// reading without importing the state module directly.
export type { AgyResidentSession } from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
