import type { IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  HostCloseReason,
  HostReconfigurePatch,
  HostResidentLaunch,
  HostResidentStartResult,
  HostTurnInput,
  ProcessHost,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { AcpResidentHostDriverCore } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import type { AcpInFlightTurn } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import {
  createDshPermissionBridge,
  type DshPermissionBridge,
} from './approval-bridge.js';
import {
  type DshAcpProfileSnapshot,
  type DshPermissionDecision,
} from './host.js';
import { createDshPermissionResolvedMessage } from './normalizer.js';
import { DshLateTurnRegistry } from './late-reply.js';
import {
  DEFAULT_CLOSE_REQUEST_MS,
  DEFAULT_INTERRUPT_GRACE_MS,
  DEFAULT_MODEL_PROVIDER_ID,
  DSH_HOST_NOT_FOUND_CODE,
  DSH_HOST_NOT_STARTED_CODE,
  DSH_HOST_PORT_MISSING_CODE,
  resolveTurnCwd,
  type DshHostDriverLaunchOptions,
  type DshHostDriverOptions,
  type DshHostEntry as HostEntry,
  type DshHostPort,
  type DshPendingLaunch as PendingLaunch,
} from './driver-contracts.js';
export {
  DSH_ACP_CWD_MISMATCH_CODE,
  DSH_ACP_NO_SESSION_ID_CODE,
  DSH_HOST_NOT_FOUND_CODE,
  DSH_HOST_NOT_STARTED_CODE,
  DSH_HOST_PORT_MISSING_CODE,
  DSH_SERVICE_PROFILE_UNKNOWN_CODE,
} from './driver-contracts.js';
export type { DshHostDriverLaunchOptions, DshHostPort } from './driver-contracts.js';
import {
  DshSessionState,
  dshCancelGraceMs,
  dshCancelledPromptRetryDelayMs,
  type DshResidentSession,
  type DshResidentSessionReading,
} from './session-state.js';
import {
  closeDshProviderSession,
  ensureDshProviderSession,
  applyDshReconfigurePatch,
  type DshConversationDeps,
} from './dsh-config-options.js';
import { dshInFlightTurn, dispatchDshTurn, type DshPromptWatchdogDeps } from './dsh-prompt-watchdog.js';
import { routeDshUpdate } from './dsh-late-reply.js';
import {
  closeDshHostResources,
  liveDshHost,
  requestDshAcp,
  startDshHost,
  type DshHostLifecycleDeps,
} from './dsh-host-lifecycle.js';

/**
 * The resident DSH ACP host driver (M2).
 *
 * One `dsh --profile acp` process serves many conversations
 * (`multiplexedHost = true`); this facade keeps the process/host hooks, the
 * conversation map and the turn hooks. Process admission lives in
 * `dsh-host-lifecycle.ts`, conversation configuration in
 * `dsh-config-options.ts`, the prompt watchdog in `dsh-prompt-watchdog.ts` and
 * late-aware update routing in `dsh-late-reply.ts`.
 */

export class DshHostDriver
  extends AcpResidentHostDriverCore<DshResidentSession, PendingLaunch, DshHostDriverLaunchOptions, DshResidentSessionReading>
  implements IProviderHostDriver {
  /** Load-bearing: a second conversation shares this process (M0-measured). */
  readonly multiplexedHost = true;

  protected readonly providerLabel = 'Dsh';
  protected readonly notStartedErrorCode = DSH_HOST_NOT_STARTED_CODE;
  protected readonly interruptGraceMs: number;

  /** The ACP approval bridge: shared protocol + fail-closed unattended policy. */
  readonly permissions: DshPermissionBridge;

  private readonly dshHome: string;
  private readonly readProfile: ((ownerUserId: number) => DshAcpProfileSnapshot) | null;
  private readonly hostPort: DshHostPort | null;
  private readonly permissionDecision: DshPermissionDecision;
  private readonly explicitPermissionDecision: boolean;
  private readonly recordConfigOptions: ((configOptions: unknown[], ownerUserId: number) => void) | null;
  private readonly requestTimeoutMs: number;
  private readonly promptIdleTimeoutMs: number | undefined;
  private readonly promptCeilingMs: number | undefined;
  private readonly cancelGraceMs: number;
  private readonly cancelledPromptRetryDelayMs: number;
  private readonly closeRequestMs: number;
  private readonly closeGraceMs: number | undefined;
  private readonly closeKillMs: number | undefined;
  private readonly defaultModelProviderId: string;

  private readonly state = new DshSessionState();
  private readonly hosts = new Map<string, HostEntry>();
  private readonly hostIdByAppSession = new Map<string, string>();
  private readonly createdSessionIds = new Set<string>();
  /** Timed-out turns whose agent has not yet sent its terminal reply. */
  private readonly lateTurns = new DshLateTurnRegistry();

  constructor(options: DshHostDriverOptions) {
    super(options.launch ?? {});
    this.dshHome = options.dshHome;
    this.readProfile = options.readProfile ?? null;
    this.hostPort = options.hostPort ?? null;
    this.permissionDecision = options.permissionDecision ?? 'reject-once';
    this.explicitPermissionDecision = options.permissionDecision !== undefined;
    this.permissions = createDshPermissionBridge({
      resolveAppSession: (providerSessionId, hostId) => {
        const session = this.state.forProviderSessionId(providerSessionId);
        if (session) {
          return session.appSessionId;
        }
        // ACP names the session on every measured request, but a request that
        // omits it still has an unambiguous owner when this host serves one.
        const onHost = this.state.forHost(hostId);
        return onHost.length === 1 ? onHost[0].appSessionId : null;
      },
      writerFor: (appSessionId) => this.state.get(appSessionId)?.activeTurn?.writer ?? null,
      // 0 connected clients (the default) makes every request unattended.
      connectedClientCount: options.connectedClientCount ?? (() => 0),
      approvalTimeoutMs: options.approvalTimeoutMs,
      approvalRequests: options.approvalRequests,
      onResolved: ({ appSessionId, record, writer }) => {
        // The shared approval service already published `permission_resolved`;
        // this frame adds WHERE the decision came from (allow / reject / cancel /
        // timeout / unattended), which the wire reply cannot express.
        try {
          writer?.send(createDshPermissionResolvedMessage({
            sessionId: appSessionId,
            requestId: record.requestId,
            toolCallId: record.toolCallId,
            toolName: record.toolName,
            action: record.action,
            outcome: record.outcome,
            decidedBy: record.decidedBy,
            optionIds: record.optionIds,
            selectedOptionId: record.selectedOptionId,
          }));
        } catch {
          // A closed writer is not a reason to lose the recorded settlement.
        }
      },
    });
    this.recordConfigOptions = options.recordConfigOptions ?? null;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
    // The prompt watchdog windows are resolved inside the host from these
    // explicit values, then the env overrides, then the shipped defaults.
    this.promptIdleTimeoutMs = options.promptIdleTimeoutMs;
    this.promptCeilingMs = options.promptCeilingMs;
    this.interruptGraceMs = options.interruptGraceMs ?? DEFAULT_INTERRUPT_GRACE_MS;
    this.cancelGraceMs = dshCancelGraceMs();
    this.cancelledPromptRetryDelayMs = dshCancelledPromptRetryDelayMs();
    this.closeRequestMs = options.closeRequestMs ?? DEFAULT_CLOSE_REQUEST_MS;
    this.closeGraceMs = options.closeGraceMs;
    this.closeKillMs = options.closeKillMs;
    this.defaultModelProviderId = options.defaultModelProviderId ?? DEFAULT_MODEL_PROVIDER_ID;
  }

  /** The conversation/configuration seam (`dsh-config-options.ts`). */
  private conversationDeps(): DshConversationDeps {
    return {
      attachProviderSession: (session, providerSessionId) =>
        this.state.attachProviderSession(session, providerSessionId),
      createdSessionIds: this.createdSessionIds,
      activity: (session) => this.hosts.get(session.hostId)?.sink?.activity(session.appSessionId),
      recordConfigOptions: this.recordConfigOptions,
      ownerUserIdFor: (hostId) => this.hosts.get(hostId)?.ownerUserId,
      defaultModelProviderId: this.defaultModelProviderId,
    };
  }

  /** The turn-watchdog seam (`dsh-prompt-watchdog.ts`). */
  private promptWatchdogDeps(): DshPromptWatchdogDeps {
    return {
      state: this.state,
      permissions: this.permissions,
      lateTurns: this.lateTurns,
      cancelGraceMs: this.cancelGraceMs,
      cancelledPromptRetryDelayMs: this.cancelledPromptRetryDelayMs,
      requireHost: (hostId) => this.requireHost(hostId),
      ensureProviderSession: (process, session, cwd, writer) =>
        ensureDshProviderSession(this.conversationDeps(), process, session, cwd, writer),
    };
  }

  /** The process seam (`dsh-host-lifecycle.ts`). */
  private hostLifecycleDeps(): DshHostLifecycleDeps {
    return {
      dshHome: this.dshHome,
      readProfile: this.readProfile,
      driverLaunch: this.driverLaunch,
      requestTimeoutMs: this.requestTimeoutMs,
      promptIdleTimeoutMs: this.promptIdleTimeoutMs,
      promptCeilingMs: this.promptCeilingMs,
      permissionDecision: this.permissionDecision,
      explicitPermissionDecision: this.explicitPermissionDecision,
      permissions: this.permissions,
      hosts: this.hosts,
      hostIdByAppSession: this.hostIdByAppSession,
      closedHostIds: this.closedHostIds,
      clearClosedHost: (hostId) => this.clearClosedHost(hostId),
      onUpdate: (hostId, params) => this.handleUpdate(hostId, params),
      onExit: (hostId, reason) => this.handleExit(hostId, reason),
    };
  }

  /** Starts the one process behind `host`, or returns the process already started for it. */
  async startHost(host: ProcessHost, sink: IProviderHostDriverSink): Promise<ProcessHost> {
    return startDshHost(this.hostLifecycleDeps(), host, sink);
  }

  /** Records the binding on the driver's owner-scoped session state. */
  protected adoptBinding(
    host: ProcessHost,
    binding: SessionBinding,
    pending: PendingLaunch | null,
  ): boolean {
    this.requireHost(host.hostId);
    // A restarted host resumes the conversation the session row already owns;
    // only a session with no stored native id opens a new one.
    const providerSessionId = binding.providerSessionId ?? pending?.providerSessionId ?? null;
    this.state.bind({
      appSessionId: binding.appSessionId,
      hostId: host.hostId,
      providerSessionId,
      // A conversation this same process created already is loaded; one named
      // only by a persisted row must still be resumed.
      providerSessionLoaded: providerSessionId !== null
        && this.createdSessionIds.has(providerSessionId),
      cwd: pending?.cwd ?? null,
    });
    this.hostIdByAppSession.set(binding.appSessionId, host.hostId);
    return true;
  }

  /** The DSH process exists from `startHost`; `bind` opens no second client. */
  protected ensureClient(): void {}

  /** DSH's session rows live in `DshSessionState`, not the base map. */
  protected sessionByAppId(appSessionId: string): DshResidentSession | null {
    return this.state.get(appSessionId) ?? null;
  }

  protected sessionsOnHost(hostId: string): DshResidentSession[] {
    return this.state.forHost(hostId);
  }

  protected inFlightTurnFor(appSessionId: string): AcpInFlightTurn | null {
    return dshInFlightTurn({
      state: this.state,
      processFor: (hostId) => this.hosts.get(hostId)?.process,
      permissions: this.permissions,
      cancelGraceMs: this.cancelGraceMs,
      appSessionId,
    });
  }

  protected async applyReconfigurePatch(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<boolean> {
    const session = this.state.get(appSessionId);
    const entry = this.hosts.get(host.hostId);
    if (!session || !entry) {
      return false;
    }
    return applyDshReconfigurePatch(this.conversationDeps(), entry.process, session, patch);
  }

  /** Detaches one conversation without stopping the process. */
  protected async detachSession(
    _host: ProcessHost,
    session: DshResidentSession,
    message: string,
  ): Promise<void> {
    const entry = this.hosts.get(session.hostId);
    this.state.settleTurn(session.appSessionId, {
      stopReason: null,
      error: { message },
    });
    // A request nobody can answer any more is settled as a cancellation rather
    // than left to time out against a writer that is going away.
    await this.permissions.settleSession(session.appSessionId);
    if (entry && session.providerSessionId) {
      await closeDshProviderSession(entry.process, session.providerSessionId, this.closeRequestMs);
      this.createdSessionIds.delete(session.providerSessionId);
    }
    this.state.remove(session.appSessionId);
    this.hostIdByAppSession.delete(session.appSessionId);
    this.lateTurns.clear(session.appSessionId);
  }

  /** Closes one conversation of a host that is going away. */
  protected async closeOneSession(
    _host: ProcessHost,
    session: DshResidentSession,
    message: string,
  ): Promise<void> {
    const entry = this.hosts.get(session.hostId);
    this.state.settleTurn(session.appSessionId, {
      stopReason: null,
      error: { message },
    });
    await this.permissions.settleSession(session.appSessionId);
    if (entry && session.providerSessionId) {
      await closeDshProviderSession(entry.process, session.providerSessionId, this.closeRequestMs);
      this.createdSessionIds.delete(session.providerSessionId);
    }
    this.state.remove(session.appSessionId);
    this.hostIdByAppSession.delete(session.appSessionId);
    this.lateTurns.clear(session.appSessionId);
  }

  protected hasHostResources(hostId: string): boolean {
    return this.hosts.has(hostId);
  }

  /** Ends the process group; only after every conversation is closed. */
  protected async closeHostResources(hostId: string): Promise<void> {
    return closeDshHostResources(this.hostLifecycleDeps(), hostId);
  }

  protected sessionNotBoundError(appSessionId: string): AppError {
    return new AppError(`No DSH resident session is bound for "${appSessionId}".`, {
      code: DSH_HOST_NOT_STARTED_CODE, statusCode: 409,
    });
  }

  protected hostClosedError(): AppError {
    return new AppError('DSH resident host is closed.', {
      code: DSH_HOST_NOT_FOUND_CODE, statusCode: 409,
    });
  }

  protected residentHostPort(): unknown | null {
    return this.hostPort;
  }

  protected hostPortMissingError(): AppError {
    return new AppError(
      'DshHostDriver.startResidentSession needs the session-host manager (the `hostPort` option).',
      { code: DSH_HOST_PORT_MISSING_CODE, statusCode: 500 },
    );
  }

  protected prepareResidentLaunch(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): PendingLaunch {
    const ownerId = launch.context.resolveSessionOwnerId?.(appSessionId);
    const scopeKey = launch.scopeKey ?? (ownerId === null || ownerId === undefined ? null : `dsh-user:${ownerId}`);
    if (scopeKey === null || !/^dsh-user:[1-9][0-9]*$/.test(scopeKey)) {
      throw new AppError('DSH resident launch requires the persisted session owner.', {
        code: 'DSH_SESSION_OWNER_REQUIRED', statusCode: 409,
      });
    }
    const options = launch.options ?? {};
    return {
      cwd: resolveTurnCwd(options, null),
      // The app session row is the source of truth for the ACP conversation id;
      // a host restart must resume it rather than mint a new one.
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
    };
  }

  protected async openResidentHost(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): Promise<ProcessHost> {
    const ownerId = launch.context.resolveSessionOwnerId?.(appSessionId);
    const scopeKey = launch.scopeKey ?? (ownerId === null || ownerId === undefined ? null : `dsh-user:${ownerId}`);
    const bound = await this.hostPort!.bindSession({
      provider: 'dsh',
      mode: 'resident',
      appSessionId,
      driver: this,
      // `prepareResidentLaunch` validated this same scope immediately before.
      scopeKey: scopeKey as string,
    });
    if (!bound.ok) {
      throw new AppError(`DSH session could not bind to its owner-scoped host (${bound.code}).`, {
        code: 'DSH_HOST_BIND_REFUSED', statusCode: 409,
      });
    }
    const host = this.hostPort!.liveHostForSession(appSessionId);
    if (!host || host.hostId !== bound.hostId) {
      throw new AppError('DSH host manager did not return the newly bound owner-scoped host.', {
        code: DSH_HOST_NOT_STARTED_CODE, statusCode: 409,
      });
    }
    return host;
  }

  /**
   * The guarded wire entry: typed verbs use it, and anything outside the
   * measured method list is refused by `DshAcpHost.request` before a frame is
   * written.
   */
  async requestAcp(hostId: string, method: string, params?: unknown): Promise<unknown> {
    return requestDshAcp(this.hostLifecycleDeps(), hostId, method, params);
  }

  /** The reading the M2 criterion prints: identity, cwd, config options and turn state. */
  readSession(appSessionId: string): DshResidentSessionReading {
    const session = this.state.require(appSessionId);
    return {
      appSessionId: session.appSessionId,
      hostId: session.hostId,
      providerSessionId: session.providerSessionId,
      cwd: session.cwd,
      configOptions: session.configOptions.map((option) => ({ ...option })),
      active: session.activeTurn !== null,
      cancelling: session.cancelling !== null,
      turnSerial: session.turnSerial,
    };
  }

  /** The live host record serving an application session, or null. */
  liveHostFor(appSessionId: string): ProcessHost | null {
    return liveDshHost(this.hostLifecycleDeps(), appSessionId);
  }

  /** Runs one turn to its terminal `session/prompt` reply. */
  protected dispatchTurn(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<void> {
    return dispatchDshTurn(this.promptWatchdogDeps(), host, appSessionId, turn, writer);
  }

  /**
   * Streams one `session/update` through the normalizer.
   *
   * Tool calls, tool results and assistant text all become transcript rows;
   * frames the vocabulary does not own are dropped without a log of their
   * payload (an update can carry tool input, which may hold secrets).
   */
  private handleUpdate(
    hostId: string,
    params: { sessionId?: string; update?: AnyRecord },
  ): void {
    routeDshUpdate({
      state: this.state,
      lateTurns: this.lateTurns,
      activity: (sourceHostId, appSessionId) =>
        this.hosts.get(sourceHostId)?.sink?.activity(appSessionId),
    }, hostId, params);
  }

  private handleExit(hostId: string, reason: string): void {
    for (const session of this.state.forHost(hostId)) {
      this.state.settleTurn(session.appSessionId, {
        stopReason: null,
        error: { message: `DSH ACP process exited (${reason}).` },
      });
      this.lateTurns.clear(session.appSessionId);
    }
    // The wire is gone, so every outstanding approval is a cancellation; the
    // waits must not stay armed until their timeout.
    void this.permissions.settleAll();
    const entry = this.hosts.get(hostId);
    this.hosts.delete(hostId);
    entry?.sink?.exited({ hostId, detail: 'error' });
  }

  private requireHost(hostId: string): HostEntry {
    const entry = this.hosts.get(hostId);
    if (!entry || this.closedHostIds.has(hostId)) {
      throw new AppError(`No live DSH ACP host "${hostId}".`, {
        code: DSH_HOST_NOT_FOUND_CODE,
        statusCode: 409,
      });
    }
    return entry;
  }
}
