import type { IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  HostCloseReason,
  HostReconfigurePatch,
  HostResidentLaunch,
  HostResidentStartResult,
  HostTurnInput,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import {
  AppError,
  createCompleteMessage,
  createNormalizedMessage,
  isRecord,
  readOptionalString,
} from '@/shared/utils.js';

import {
  createDshPermissionBridge,
  type DshPermissionBridge,
} from './approval-bridge.js';
import {
  DSH_ACP_TIMEOUT_CODE,
  DshAcpHost,
  isDshAcpCwdMismatch,
  prepareDshAcpLaunch,
  type DshAcpProfileSnapshot,
  type DshAcpRequestHooks,
  type DshPermissionDecision,
  type DshPermissionResponder,
} from './host.js';
import {
  createDshAcpStreamEnd,
  createDshPermissionResolvedMessage,
  normalizeDshAcpUpdate,
} from './normalizer.js';
import { DshLateTurnRegistry, cancelTimedOutPrompt, settleDshLateTurn } from './late-reply.js';
import type { DshAcpPermissionRequest } from './permission-bridge.js';
import {
  DEFAULT_CLOSE_REQUEST_MS,
  DEFAULT_INTERRUPT_GRACE_MS,
  DEFAULT_MODEL_PROVIDER_ID,
  DSH_ACP_CWD_MISMATCH_CODE,
  DSH_ACP_NO_SESSION_ID_CODE,
  DSH_HOST_NOT_FOUND_CODE,
  DSH_HOST_NOT_STARTED_CODE,
  DSH_HOST_PORT_MISSING_CODE,
  DSH_SERVICE_PROFILE_UNKNOWN_CODE,
  cwdMismatch,
  delay,
  readModelProviderId,
  resolveTurnCwd,
  turnFailure,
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
  isDshSessionActiveError,
  type DshActiveTurn,
  type DshResidentSession,
  type DshResidentSessionReading,
  type DshTurnOutcome,
} from './session-state.js';

/**
 * The resident DSH ACP host driver (M2).
 *
 * One `dsh --profile acp` process serves many conversations
 * (`multiplexedHost = true`, measured in M0: two `session/new` calls on one
 * child pid). The driver owns the process, the app-session → ACP-session map,
 * the one-prompt-at-a-time rule, live `set_config_option` reconfiguration, the
 * id-less cancel notification and bounded process-group shutdown.
 *
 * What it deliberately does NOT own yet: the permission approval bridge
 * (M2b). A `session/request_permission` is answered with the construction-time
 * decision, whose default is `reject-once`, so an unbridged request fails
 * closed without parking the turn.
 */

export class DshHostDriver implements IProviderHostDriver {
  /**
   * Load-bearing: the manager may place a second conversation on this host
   * instead of opening a second process, which is the M0-measured shape.
   */
  readonly multiplexedHost = true;

  /**
   * The ACP permission bridge: the shared Cloudpit approval protocol plus the
   * fail-closed unattended/timeout policy. Owned by this driver because it is
   * the one object that knows which turn is in flight, which writer delivers
   * it, and whether anyone is watching.
   */
  readonly permissions: DshPermissionBridge;

  private readonly dshHome: string;
  private readonly readProfile: ((ownerUserId: number) => DshAcpProfileSnapshot) | null;
  private readonly launch: DshHostDriverLaunchOptions;
  private readonly hostPort: DshHostPort | null;
  private readonly permissionDecision: DshPermissionDecision;
  private readonly explicitPermissionDecision: boolean;
  private readonly recordConfigOptions: ((configOptions: unknown[], ownerUserId: number) => void) | null;
  private readonly requestTimeoutMs: number;
  private readonly promptIdleTimeoutMs: number | undefined;
  private readonly promptCeilingMs: number | undefined;
  private readonly interruptGraceMs: number;
  private readonly cancelGraceMs: number;
  private readonly cancelledPromptRetryDelayMs: number;
  private readonly closeRequestMs: number;
  private readonly closeGraceMs: number | undefined;
  private readonly closeKillMs: number | undefined;
  private readonly defaultModelProviderId: string;

  private readonly sessions = new DshSessionState();
  private readonly hosts = new Map<string, HostEntry>();
  private readonly pendingLaunches = new Map<string, PendingLaunch>();
  private readonly hostIdByAppSession = new Map<string, string>();
  private readonly createdSessionIds = new Set<string>();
  private readonly closedHostIds = new Set<string>();
  /** Timed-out turns whose agent has not yet sent its terminal reply. */
  private readonly lateTurns = new DshLateTurnRegistry();

  constructor(options: DshHostDriverOptions) {
    this.dshHome = options.dshHome;
    this.readProfile = options.readProfile ?? null;
    this.launch = options.launch ?? {};
    this.hostPort = options.hostPort ?? null;
    this.permissionDecision = options.permissionDecision ?? 'reject-once';
    this.explicitPermissionDecision = options.permissionDecision !== undefined;
    this.permissions = createDshPermissionBridge({
      resolveAppSession: (providerSessionId, hostId) => {
        const session = this.sessions.forProviderSessionId(providerSessionId);
        if (session) {
          return session.appSessionId;
        }
        // ACP names the session on every measured request, but a request that
        // omits it still has an unambiguous owner when this host serves one.
        const onHost = this.sessions.forHost(hostId);
        return onHost.length === 1 ? onHost[0].appSessionId : null;
      },
      writerFor: (appSessionId) => this.sessions.get(appSessionId)?.activeTurn?.writer ?? null,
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

  /** Starts the one process behind `host`, or returns the process already started for it. */
  async startHost(host: ProcessHost, sink: IProviderHostDriverSink): Promise<ProcessHost> {
    this.closedHostIds.delete(host.hostId);
    for (const appSessionId of host.bindings.keys()) {
      this.hostIdByAppSession.set(appSessionId, host.hostId);
    }
    const existing = this.hosts.get(host.hostId);
    if (existing) {
      existing.host = host;
      existing.sink = sink;
      host.pid = existing.process.pid;
      return host;
    }

    const scopeKey = host.scopeKey;
    const ownerMatch = typeof scopeKey === 'string' ? /^dsh-user:([1-9][0-9]*)$/.exec(scopeKey) : null;
    if (!ownerMatch || !this.readProfile) {
      throw new AppError('DSH host start requires an owner-scoped profile source.', {
        code: 'DSH_SESSION_OWNER_REQUIRED', statusCode: 409,
      });
    }
    const ownerId = Number(ownerMatch[1]);
    if (!Number.isSafeInteger(ownerId)) {
      throw new AppError('DSH host owner scope is invalid.', { code: 'DSH_SESSION_OWNER_REQUIRED', statusCode: 409 });
    }
    const profile = this.readProfile(ownerId);
    const facts = await prepareDshAcpLaunch({
      dshHome: profile.dshHome || this.dshHome,
      profile,
      command: this.launch.command,
      commandArgs: this.launch.commandArgs,
      env: this.launch.env,
      patchPath: this.launch.patchPath,
    });
    const process = new DshAcpHost({
      launch: facts,
      requestTimeoutMs: this.requestTimeoutMs,
      promptIdleTimeoutMs: this.promptIdleTimeoutMs,
      promptCeilingMs: this.promptCeilingMs,
      permissionDecision: this.permissionDecision,
      // An explicit construction-time decision means "do not ask" (the M2 test
      // seam); otherwise every request goes through the approval bridge.
      ...(this.explicitPermissionDecision
        ? {}
        : {
          permissionHandler: (
            requestId: number | string,
            request: DshAcpPermissionRequest,
            respond: DshPermissionResponder,
          ) => this.permissions.handlePermissionRequest(host.hostId, requestId, request, respond),
        }),
      onUpdate: (params) => this.handleUpdate(host.hostId, params),
      onExit: (reason) => this.handleExit(host.hostId, reason),
    });

    try {
      process.start();
      await process.initialize();
    } catch (error) {
      await process.stop();
      throw error;
    }

    this.hosts.set(host.hostId, { host, process, sink, ownerUserId: ownerId });
    host.pid = process.pid;
    return host;
  }

  /** Records the application session on this host; the ACP conversation opens on its first turn. */
  async bind(host: ProcessHost, binding: SessionBinding): Promise<void> {
    this.requireHost(host.hostId);
    const pending = this.pendingLaunches.get(binding.appSessionId);
    this.pendingLaunches.delete(binding.appSessionId);
    // A restarted host resumes the conversation the session row already owns;
    // only a session with no stored native id opens a new one.
    const providerSessionId = binding.providerSessionId ?? pending?.providerSessionId ?? null;
    this.sessions.bind({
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
  }

  /** Delivers one turn with no writer (the `IProviderHostDriver` surface). */
  async submit(host: ProcessHost, appSessionId: string, turn: HostTurnInput): Promise<void> {
    await this.dispatchTurn(host, appSessionId, turn, null);
  }

  /**
   * The resident turn entry `provider-runtime.service` dispatches to.
   *
   * A cold dispatch opens the session's own host first; a warm one writes into
   * the process already holding the conversation.
   */
  async run(
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<DshResidentSessionReading> {
    let host = this.liveHostFor(appSessionId);
    if (!host) {
      await this.startResidentSession(appSessionId, { options: turn.options ?? {}, context });
      host = this.liveHostFor(appSessionId);
    }
    if (!host) {
      throw new AppError('DSH host driver was asked to run a turn before a host was started.', {
        code: DSH_HOST_NOT_STARTED_CODE,
        statusCode: 409,
      });
    }
    await this.dispatchTurn(host, appSessionId, turn, writer);
    return this.readSession(appSessionId);
  }

  /**
   * Stops the turn in flight with the measured id-less `session/cancel`.
   *
   * ACP sends no reply to the notification, so the in-flight `session/prompt`
   * is the terminal signal. If it does not settle inside the grace, the driver
   * treats its own cancel as terminal; the process and conversation are
   * untouched either way.
   */
  async interrupt(host: ProcessHost, appSessionId: string): Promise<boolean> {
    const session = this.sessions.get(appSessionId);
    const turn = session?.activeTurn;
    const entry = this.hosts.get(host.hostId);
    if (!session || !turn || !session.providerSessionId || !entry?.process.isAlive()) {
      return false;
    }
    entry.process.notify('session/cancel', { sessionId: session.providerSessionId });
    turn.cancelled = true;
    // The cancel is a notification, so the agent's acceptance of it is only
    // observable through the in-flight prompt's reply. Track it as a gate the
    // next dispatch must wait behind, exactly like a timeout's cancellation.
    const cancellation = this.sessions.beginCancellation(session, this.cancelGraceMs);
    // A prompt parked on an approval must not wait out the approval timeout: the
    // person's cancel is the answer, and it is a cancellation, not a rejection.
    void this.permissions.settleSession(appSessionId);
    const settled = await Promise.race([
      turn.prompt.then(() => true),
      delay(this.interruptGraceMs).then(() => false),
    ]);
    if (!settled) {
      this.sessions.settleTurn(appSessionId, { stopReason: 'cancelled', error: null });
    } else {
      // The agent's own reply is the terminal signal that the cancel completed.
      cancellation.settle();
    }
    // The turn is settled for this caller; the conversation is not free until
    // the agent has actually stopped, which the next prompt's gate waits for.
    await this.sessions.waitForCancellation(session);
    return true;
  }

  /**
   * Applies a model/effort change through the measured `session/set_config_option`.
   *
   * Both are live verbs: the measured result is the complete `configOptions`
   * array, which replaces the session's cache. `permissionMode` has no measured
   * ACP verb in this milestone, so a patch naming only that is `next-turn`.
   */
  async reconfigure(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<'live' | 'next-turn'> {
    if (host.mode !== 'resident') return 'next-turn';
    const session = this.sessions.get(appSessionId);
    const entry = this.hosts.get(host.hostId);
    if (!session?.providerSessionId || !session.providerSessionLoaded || !entry?.process.isAlive()) {
      return 'next-turn';
    }

    let applied = false;
    if (patch.model) {
      const providerId = readModelProviderId(session) ?? this.defaultModelProviderId;
      await this.applyConfigOption(entry.process, session, 'model', JSON.stringify([providerId, patch.model]));
      applied = true;
    }
    if (patch.effort) {
      await this.applyConfigOption(entry.process, session, 'reasoning_effort', patch.effort);
      applied = true;
    }
    return applied ? 'live' : 'next-turn';
  }

  /** Detaches one conversation without stopping the process. */
  async unbind(host: ProcessHost, appSessionId: string, reason: HostCloseReason): Promise<void> {
    void reason;
    const session = this.sessions.get(appSessionId);
    if (!session) return;
    const entry = this.hosts.get(host.hostId);
    this.sessions.settleTurn(appSessionId, {
      stopReason: null,
      error: { message: 'Session unbound.' },
    });
    // A request nobody can answer any more is settled as a cancellation rather
    // than left to time out against a writer that is going away.
    await this.permissions.settleSession(appSessionId);
    if (entry && session.providerSessionId) {
      await this.closeProviderSession(entry.process, session.providerSessionId);
      this.createdSessionIds.delete(session.providerSessionId);
    }
    this.sessions.remove(appSessionId);
    this.hostIdByAppSession.delete(appSessionId);
    this.lateTurns.clear(appSessionId);
  }

  /** Ends the conversation(s) and the process group; bound is the configured grace. */
  async closeHost(host: ProcessHost, reason: HostCloseReason): Promise<void> {
    void reason;
    const entry = this.hosts.get(host.hostId);
    if (!entry) {
      this.closedHostIds.add(host.hostId);
      return;
    }
    this.closedHostIds.add(host.hostId);
    this.hosts.delete(host.hostId);

    for (const session of this.sessions.forHost(host.hostId)) {
      this.sessions.settleTurn(session.appSessionId, {
        stopReason: null,
        error: { message: 'Host closed.' },
      });
      await this.permissions.settleSession(session.appSessionId);
      if (session.providerSessionId) {
        await this.closeProviderSession(entry.process, session.providerSessionId);
        this.createdSessionIds.delete(session.providerSessionId);
      }
      this.sessions.remove(session.appSessionId);
      this.hostIdByAppSession.delete(session.appSessionId);
      this.lateTurns.clear(session.appSessionId);
    }
    await entry.process.stop();
  }

  /**
   * Opens this conversation's own process on demand. Idempotent: a live host is
   * answered rather than duplicated.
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
        'DshHostDriver.startResidentSession needs the session-host manager (the `hostPort` option).',
        { code: DSH_HOST_PORT_MISSING_CODE, statusCode: 500 },
      );
    }
    const ownerId = launch.context.resolveSessionOwnerId?.(appSessionId);
    const scopeKey = launch.scopeKey ?? (ownerId === null || ownerId === undefined ? null : `dsh-user:${ownerId}`);
    if (scopeKey === null || !/^dsh-user:[1-9][0-9]*$/.test(scopeKey)) {
      throw new AppError('DSH resident launch requires the persisted session owner.', {
        code: 'DSH_SESSION_OWNER_REQUIRED', statusCode: 409,
      });
    }
    const options = launch.options ?? {};
    this.pendingLaunches.set(appSessionId, {
      cwd: resolveTurnCwd(options, null),
      // The app session row is the source of truth for the ACP conversation id;
      // a host restart must resume it rather than mint a new one.
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
    });
    try {
      const bound = await hostPort.bindSession({
        provider: 'dsh',
        mode: 'resident',
        appSessionId,
        driver: this,
        scopeKey,
      });
      if (!bound.ok) {
        throw new AppError(`DSH session could not bind to its owner-scoped host (${bound.code}).`, {
          code: 'DSH_HOST_BIND_REFUSED', statusCode: 409,
        });
      }
      const host = hostPort.liveHostForSession(appSessionId);
      if (!host || host.hostId !== bound.hostId) {
        throw new AppError('DSH host manager did not return the newly bound owner-scoped host.', {
          code: DSH_HOST_NOT_STARTED_CODE, statusCode: 409,
        });
      }
      return { hostId: host.hostId, pid: host.pid };
    } catch (error) {
      this.pendingLaunches.delete(appSessionId);
      throw error;
    }
  }

  /**
   * The guarded wire entry: typed verbs use it, and anything outside the
   * measured method list is refused by {@link DshAcpHost.request} before a
   * frame is written.
   */
  async requestAcp(hostId: string, method: string, params?: unknown): Promise<unknown> {
    const entry = this.hosts.get(hostId);
    if (!entry) {
      throw new AppError(`No live DSH ACP host "${hostId}".`, {
        code: DSH_HOST_NOT_FOUND_CODE,
        statusCode: 409,
      });
    }
    return entry.process.request(method, params);
  }

  /** The reading the M2 criterion prints: identity, cwd, config options and turn state. */
  readSession(appSessionId: string): DshResidentSessionReading {
    const session = this.sessions.require(appSessionId);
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
    const hostId = this.hostIdByAppSession.get(appSessionId);
    const entry = hostId ? this.hosts.get(hostId) : undefined;
    if (!entry || this.closedHostIds.has(entry.host.hostId)) return null;
    return entry.process.isAlive() ? entry.host : null;
  }

  /** Runs one turn to its terminal `session/prompt` reply. */
  private async dispatchTurn(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<void> {
    const session = this.sessions.require(appSessionId);
    const entry = this.requireHost(host.hostId);
    const requestedCwd = resolveTurnCwd(turn.options ?? {}, session.cwd);

    // ACP's cwd is the conversation's identity: an already-loaded conversation
    // may not be moved, and a resumed one lets the server answer the mismatch.
    if (session.cwd !== null && session.cwd !== requestedCwd && session.providerSessionLoaded) {
      throw cwdMismatch(session, requestedCwd);
    }
    session.cwd ??= requestedCwd;

    session.turnSerial += 1;
    const blockKey = `dsh-${appSessionId}-${session.turnSerial}-1`;
    const turnState = this.sessions.beginTurn(appSessionId, writer, blockKey);
    const runId = `dsh-turn-${appSessionId}-${session.turnSerial}`;

    entry.sink?.leaseAdded(appSessionId, { kind: 'turn', runId });
    entry.sink?.activity(appSessionId);

    let failure: unknown = null;
    try {
      const providerSessionId = await this.ensureProviderSession(entry.process, session, requestedCwd, writer);
      turnState.providerSessionId = providerSessionId;
      this.requestPrompt(entry.process, session, providerSessionId, turn.command, {
        // The reply may land after the client window fired (a long turn, or the
        // cancellation completing): it settles the late segment instead of
        // being reported as an unknown id.
        onLateReply: (settlement) => this.handleLateReply(appSessionId, turnState, settlement),
      })
        .then((result) => {
          const stopReason = isRecord(result) ? readOptionalString(result.stopReason) ?? null : null;
          this.sessions.settleTurn(appSessionId, { stopReason, error: null });
        }).catch((error: unknown) => {
          // A timed-out prompt is cancelled, not finished: keep the conversation
          // closed until the agent's own cancellation completes (its late reply
          // settles the gate early; otherwise the bounded grace does). Arm the
          // gate BEFORE settling this turn so a dispatch already waiting on the
          // gate cannot slip its prompt into the cancelling window.
          if (error instanceof AppError && error.code === DSH_ACP_TIMEOUT_CODE) {
            // The late segment must exist before the local settle.
            this.lateTurns.begin(appSessionId, turnState);
            this.sessions.beginCancellation(session, this.cancelGraceMs);
            void this.permissions.settleSession(appSessionId);
            cancelTimedOutPrompt(entry.process, providerSessionId);
          }
          this.sessions.settleTurn(appSessionId, { stopReason: null, error: turnFailure(error) });
        });
    } catch (error) {
      failure = error;
      this.sessions.settleTurn(appSessionId, { stopReason: null, error: turnFailure(error) });
    }

    const outcome = await turnState.prompt;
    entry.sink?.leaseRemoved(appSessionId, 'turn');
    const stillCurrent = this.sessions.get(appSessionId)?.activeTurn === turnState;
    if (stillCurrent) {
      this.sessions.settleTurn(appSessionId, outcome);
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
  private async requestPrompt(
    process: DshAcpHost,
    session: DshResidentSession,
    providerSessionId: string,
    command: string,
    hooks?: DshAcpRequestHooks,
  ): Promise<unknown> {
    await this.sessions.waitForCancellation(session);
    try {
      return await process.request('session/prompt', {
        sessionId: providerSessionId,
        prompt: [{ type: 'text', text: command }],
      }, undefined, hooks);
    } catch (error) {
      if (!isDshSessionActiveError(error)) throw error;
      await this.sessions.waitForCancellation(session);
      await delay(this.cancelledPromptRetryDelayMs);
      return process.request('session/prompt', {
        sessionId: providerSessionId,
        prompt: [{ type: 'text', text: command }],
      }, undefined, hooks);
    }
  }

  /** Creates or resumes the ACP conversation on first use. */
  private async ensureProviderSession(
    process: DshAcpHost,
    session: DshResidentSession,
    cwd: string,
    writer: ProviderRuntimeWriter | null,
  ): Promise<string> {
    if (session.providerSessionId) {
      if (session.providerSessionLoaded) return session.providerSessionId;
      let result: unknown;
      try {
        result = await process.request('session/resume', {
          sessionId: session.providerSessionId,
          cwd,
          mcpServers: [],
        });
      } catch (error) {
        if (isDshAcpCwdMismatch(error)) {
          // Fail closed: a mismatched cwd must not silently open a NEW
          // conversation in its place, which would swap this app session's
          // history for an empty one.
          throw cwdMismatch(session, cwd);
        }
        throw error;
      }
      session.providerSessionLoaded = true;
      session.cwd = cwd;
      this.adoptConfigOptions(session, result);
      return session.providerSessionId;
    }

    const result = await process.request('session/new', { cwd, mcpServers: [] });
    const sessionId = isRecord(result) ? readOptionalString(result.sessionId) : null;
    if (!sessionId) {
      throw new AppError('DSH ACP session/new returned no sessionId.', {
        code: DSH_ACP_NO_SESSION_ID_CODE,
        statusCode: 502,
      });
    }
    session.providerSessionLoaded = true;
    session.cwd = cwd;
    this.sessions.attachProviderSession(session, sessionId);
    this.createdSessionIds.add(sessionId);
    this.adoptConfigOptions(session, result);
    writer?.send({
      kind: 'session_created',
      newSessionId: sessionId,
      sessionId: session.appSessionId,
      provider: 'dsh',
      timestamp: new Date().toISOString(),
    });
    this.hosts.get(session.hostId)?.sink?.activity(session.appSessionId);
    return sessionId;
  }

  /** Replaces the session's config cache from the server's complete array. */
  private adoptConfigOptions(session: DshResidentSession, result: unknown): void {
    if (!isRecord(result) || !Array.isArray(result.configOptions)) return;
    const options = result.configOptions.filter((entry): entry is AnyRecord => isRecord(entry));
    session.configOptions = options;
    const ownerUserId = this.hosts.get(session.hostId)?.ownerUserId;
    if (ownerUserId !== undefined) this.recordConfigOptions?.(options, ownerUserId);
  }

  private async applyConfigOption(
    process: DshAcpHost,
    session: DshResidentSession,
    configId: 'model' | 'reasoning_effort',
    value: string,
  ): Promise<void> {
    if (!session.providerSessionId) {
      throw new AppError('DSH ACP conversation has no sessionId for a config change.', {
        code: DSH_ACP_NO_SESSION_ID_CODE,
        statusCode: 502,
      });
    }
    const result = await process.request('session/set_config_option', {
      sessionId: session.providerSessionId,
      configId,
      value,
    });
    this.adoptConfigOptions(session, result);
  }

  /** Best-effort `session/close`; the group stop is what actually guarantees exit. */
  private async closeProviderSession(process: DshAcpHost, providerSessionId: string): Promise<void> {
    if (!process.isAlive()) return;
    try {
      await Promise.race([
        process.request('session/close', { sessionId: providerSessionId }),
        delay(this.closeRequestMs),
      ]);
    } catch {
      // The process stop is the terminal answer; a failed close RPC is not.
    }
  }

  /**
   * Settles the late segment when the agent's terminal reply lands; the
   * turn-level `error`/`complete` frames the timeout already sent keep their
   * meaning.
   */
  private handleLateReply(
    appSessionId: string,
    turn: DshActiveTurn,
    settlement: { result?: unknown; error?: Error },
  ): void {
    const late = this.lateTurns.take(appSessionId, turn);
    if (!late) return;
    // The agent's terminal reply IS the cancellation completing: open the
    // serialization gate now instead of waiting out the bounded grace.
    this.sessions.get(appSessionId)?.cancelling?.settle();
    settleDshLateTurn(late, settlement);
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
    if (!params.update) return;
    const session = this.sessions.forProviderSessionId(params.sessionId);
    if (!session || session.hostId !== hostId) return;
    const turn = session.activeTurn;
    // A timed-out turn's agent may keep working: its updates go to the late block.
    const late = turn ? null : this.lateTurns.current(session.appSessionId);
    const writer = turn?.writer ?? late?.writer ?? null;
    const blockKey = turn?.blockKey ?? late?.blockKey;
    if (!writer || !blockKey) return;

    const messages = normalizeDshAcpUpdate(params.update, {
      sessionId: session.appSessionId,
      blockKey,
      onDropped: (kind) => {
        // The kind name only; never the frame body.
        console.debug('[DshAcpNormalize] Dropping unmapped session/update', kind);
      },
    });
    for (const message of messages) {
      writer.send(message);
    }
    if (messages.length > 0) {
      this.hosts.get(hostId)?.sink?.activity(session.appSessionId);
    }
  }

  private handleExit(hostId: string, reason: string): void {
    for (const session of this.sessions.forHost(hostId)) {
      this.sessions.settleTurn(session.appSessionId, {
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
