import {
  createCodebuddyAcpStreamEnd,
  createCodebuddyUnsettledToolResult,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import {
  createCodebuddyPermissionBridge,
  type CodebuddyPermissionBridge,
  type CodebuddyPermissionPolicyOptions,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.js';
import {
  CodebuddyAcpConnection,
  resolveCodebuddyTurnIdleTimeoutMs,
  type CodebuddyAcpLaunch,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js';
import {
  adoptCodebuddySessionResult,
  applyCodebuddyTurnSelection,
  type CodebuddyCatalogSource, type CodebuddyModelRecorder,
} from '@/modules/providers/list/codebuddy/host/codebuddy-model-recording.js';
import {
  closeRejectedToolCall,
  createActiveTurn,
  createDeferred,
  createResidentSession,
  drainOpenToolCalls,
  findCodebuddySessionForPermission,
  readPromptOutcome,
  readSessionResultId,
  settleTurn,
  type ActiveTurn,
  type CodebuddyReplayReading,
  type CodebuddyResidentSessionReading,
  type PendingLaunch,
  type ResidentSession,
  type TurnOutcome,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import { awaitCodebuddyLiveMode } from '@/modules/providers/list/codebuddy/host/codebuddy-live-mode.js';
import { AcpResidentHostDriverCore } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import type { AcpInFlightTurn, AcpLiveHostSnapshotPort } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import type { SessionHostManager } from '@/modules/session-hosts/index.js';
import { buildCodebuddyPromptBlocks } from '@/modules/providers/list/codebuddy/host/codebuddy-turn-attachments.js';
import { CodebuddyHostUpdateRouter } from '@/modules/providers/list/codebuddy/host/codebuddy-host-update-router.js';
import { settleCodebuddySessionTurn, type CodebuddyUnattendedTurnDeps } from '@/modules/providers/list/codebuddy/host/codebuddy-host-unattended-turn.js';
import type { IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostCloseReason,
  HostReconfigurePatch,
  HostResidentLaunch,
  HostResidentStartResult,
  HostTurnInput,
  NormalizedMessage,
  ProcessHost,
  ProviderCommand,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import { AppError, createCompleteMessage, errorMessage, isRecord } from '@/shared/utils.js';

/**
 * CodeBuddy's resident ACP host driver: one `codebuddy --acp` process per app
 * session, conversation held across turns. The wire vocabulary is split into
 * `codebuddy-host-update-router.ts`, `codebuddy-host-team.ts` and
 * `codebuddy-host-unattended-turn.ts`; this facade keeps the hooks.
 *
 * Three protocol facts: `multiplexedHost = false` because concurrent prompts on
 * one process silently drop one (§2.9); `session/cancel` is a notification with
 * no reply (§2.8); and a second prompt while one is in flight is refused with a
 * visible busy error rather than queued (§2.9).
 */

/** The manager face this driver needs to open a session's own process. */
export type CodebuddyResidentHostPort = Pick<SessionHostManager, 'openHost' | 'snapshot'>
  & Partial<Pick<SessionHostManager, 'openTurn' | 'openUnattendedRun'>>;

export type CodebuddyHostDriverOptions = {
  /** Builds the connection; a criterion injects a counting transport. */
  createConnection?: (launch: CodebuddyAcpLaunch) => CodebuddyAcpConnection;
  /** Driver-wide launch facts; a per-session start overrides them. */
  launch?: CodebuddyAcpLaunch;
  /** The session-host manager, when this driver opens resident hosts itself. */
  host?: CodebuddyResidentHostPort;
  /** How long `interrupt` waits for a cancel before settling the turn locally. */
  interruptGraceMs?: number;
  /** Per-request ceiling handed to the default connection. */
  requestTimeoutMs?: number;
  /**
   * How long a prompt may go without a `session/update` before the turn is
   * treated as dead. This is an IDLE window, not a total ceiling: a turn that
   * keeps producing progress may outlive it. Defaults to
   * `CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_MS` (else the shipped 10-minute default).
   */
  turnIdleTimeoutMs?: number;
  /**
   * How long a turn waits for the ACP server's live-mode reading after
   * `session/set_mode`. The verb replies `{}`, so the reading is the only
   * evidence of what mode the session actually holds; a silent runtime falls
   * back to the requested value after this window. Defaults to
   * {@link DEFAULT_CODEBUDDY_MODE_READBACK_TIMEOUT_MS}.
   */
  modeReadbackTimeoutMs?: number;
  /**
   * Per-image byte ceiling for prompt image blocks; defaults to the shared
   * upload limit. A criterion injects a small value to drive the over-limit arm.
   */
  maxImageBytes?: number;
  /** Called when one replay bracket closes, with the history it carried. */
  onReplay?: (event: {
    appSessionId: string;
    totalItems: number | null;
    messages: NormalizedMessage[];
  }) => void;
  /**
   * The browser/approval policy for permission requests. The default (no
   * browsers, no auto-allow) makes every request unattended, so a driver that
   * was not wired at the composition root refuses rather than hangs.
   */
  permission?: CodebuddyPermissionPolicyOptions;
  /** Records the `models` block a session result carries (wired by the provider). */
  recordAvailableModels?: CodebuddyModelRecorder;
};

const DEFAULT_INTERRUPT_GRACE_MS = 2_000;
/** How long a `session/load` reply without an id waits for the envelope to teach it. */
const DEFAULT_LOAD_IDENTITY_WINDOW_MS = 250;
/**
 * How long one turn waits for the live-mode reading after `session/set_mode`.
 *
 * The measured server pushes `current_mode_update` immediately after the reply,
 * so this window only covers a slow link; it is not a turn ceiling.
 */
const DEFAULT_CODEBUDDY_MODE_READBACK_TIMEOUT_MS = 2_000;

export class CodebuddyHostDriver
  extends AcpResidentHostDriverCore<ResidentSession, PendingLaunch, CodebuddyAcpLaunch, CodebuddyResidentSessionReading>
  implements IProviderHostDriver {
  readonly multiplexedHost = false;

  protected readonly providerLabel = 'Codebuddy';
  protected readonly notStartedErrorCode = 'CODEBUDDY_HOST_NOT_STARTED';
  protected readonly interruptGraceMs: number;

  private readonly createConnection: (launch: CodebuddyAcpLaunch) => CodebuddyAcpConnection;
  private readonly hostPort: CodebuddyResidentHostPort | null;
  private readonly turnIdleTimeoutMs: number;
  private readonly modeReadbackTimeoutMs: number;
  private readonly maxImageBytes: number | undefined;
  private readonly onReplay: CodebuddyHostDriverOptions['onReplay'] | null;
  private readonly recordAvailableModels: CodebuddyModelRecorder | null;
  /** The ACP permission bridge: shared approval protocol + unattended policy. */
  readonly permissions: CodebuddyPermissionBridge;
  private readonly connections = new Map<string, CodebuddyAcpConnection>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly updateRouter: CodebuddyHostUpdateRouter;

  constructor(options: CodebuddyHostDriverOptions = {}) {
    super(options.launch ?? {});
    this.createConnection = options.createConnection ?? ((launch) => new CodebuddyAcpConnection({
      launch,
      ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    }));
    this.hostPort = options.host ?? null;
    this.interruptGraceMs = options.interruptGraceMs ?? DEFAULT_INTERRUPT_GRACE_MS;
    this.turnIdleTimeoutMs = resolveCodebuddyTurnIdleTimeoutMs(options.turnIdleTimeoutMs);
    this.modeReadbackTimeoutMs = options.modeReadbackTimeoutMs
      ?? DEFAULT_CODEBUDDY_MODE_READBACK_TIMEOUT_MS;
    this.maxImageBytes = options.maxImageBytes;
    this.onReplay = options.onReplay ?? null;
    this.recordAvailableModels = options.recordAvailableModels ?? null;
    this.permissions = createCodebuddyPermissionBridge({
      ...(options.permission ?? {}),
      resolveAppSession: (providerSessionId, hostId) =>
        findCodebuddySessionForPermission(this.sessions.values(), providerSessionId, hostId),
      writerFor: (appSessionId) => this.activeTurns.get(appSessionId)?.writer ?? null,
      settleRejectedTool: (rejected) => {
        const active = this.activeTurns.get(rejected.appSessionId);
        if (active) closeRejectedToolCall(active, rejected);
      },
    });
    this.updateRouter = new CodebuddyHostUpdateRouter({
      sessions: () => this.sessions.values(),
      activeTurns: this.activeTurns,
      connections: this.connections,
      createConnection: this.createConnection,
      hostLaunchFor: (hostId) => this.hostLaunchFor(hostId),
      requireOpenHost: (hostId) => this.requireOpenHost(hostId),
      handleExit: (hostId, reason) => this.handleExit(hostId, reason),
      permissions: this.permissions,
      sink: () => this.sink,
      onReplay: this.onReplay,
      team: { activeTurns: this.activeTurns, sink: () => this.sink },
      unattended: this.unattendedDeps(),
    });
  }

  /** The unattended-turn/abandon seam (`codebuddy-host-unattended-turn.ts`). */
  private unattendedDeps(): CodebuddyUnattendedTurnDeps {
    return {
      sessions: this.sessions,
      activeTurns: this.activeTurns,
      hostPort: this.hostPort,
      sink: () => this.sink,
    };
  }

  /** Wires the host launch facts `startHost` recorded before the process starts. */
  protected onHostStart(
    host: ProcessHost,
    pending: PendingLaunch | null,
  ): void {
    if (pending) {
      // The session's project directory is the process's cwd, not only the
      // `session/new` parameter: CodeBuddy writes its transcript under
      // `~/.codebuddy/projects/<slug-of-PROCESS-cwd>/`, and the app's
      // synchronizer reads it by the session's project slug. Spawning from the
      // server's own cwd would file every project's conversation under the
      // install directory and the transcript would never be indexed (measured
      // by the M5 real-app run: jsonl_path stayed null).
      this.hostLaunches.set(
        host.hostId,
        pending.cwd ? { ...pending.launch, cwd: pending.cwd } : pending.launch,
      );
    }
  }

  protected async openHostProcess(host: ProcessHost): Promise<number | null> {
    const connection = this.updateRouter.connectionFor(host.hostId);
    await connection.initialize();
    return connection.pid;
  }

  /** Records the ACP session this binding will adopt; false when it was already known. */
  protected adoptBinding(
    host: ProcessHost,
    binding: SessionBinding,
    pending: PendingLaunch | null,
  ): boolean {
    if (this.sessions.has(binding.appSessionId)) {
      return false;
    }
    this.sessions.set(binding.appSessionId, createResidentSession({
      appSessionId: binding.appSessionId,
      hostId: host.hostId,
      sessionId: binding.providerSessionId ?? pending?.providerSessionId ?? null,
      cwd: pending?.cwd ?? '',
    }));
    return true;
  }

  /** Answers permission requests while no turn is in flight too. */
  protected ensureClient(hostId: string): void {
    this.updateRouter.connectionFor(hostId);
  }

  protected inFlightTurnFor(appSessionId: string): AcpInFlightTurn | null {
    return this.updateRouter.inFlightTurnFor(appSessionId);
  }

  protected async applyReconfigurePatch(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<boolean> {
    const session = this.sessions.get(appSessionId);
    const connection = this.connections.get(host.hostId);
    if (!session?.sessionId || !connection?.isAlive()) {
      return false;
    }
    let applied = false;
    if (patch.model) {
      await connection.request('session/set_model', {
        sessionId: session.sessionId,
        modelId: patch.model,
      });
      applied = true;
    }
    if (patch.permissionMode) {
      await connection.request('session/set_mode', {
        sessionId: session.sessionId,
        modeId: patch.permissionMode,
      });
      applied = true;
    }
    return applied;
  }

  protected async detachSession(
    _host: ProcessHost,
    session: ResidentSession,
    message: string,
  ): Promise<void> {
    settleCodebuddySessionTurn(this.unattendedDeps(), session.appSessionId, {
      stopReason: null,
      outcome: null,
      error: { message },
      cancelledByUser: false,
    });
    await this.permissions.settleSession(session.appSessionId);
    this.sessions.delete(session.appSessionId);
  }

  protected async closeOneSession(
    _host: ProcessHost,
    session: ResidentSession,
    message: string,
  ): Promise<void> {
    settleCodebuddySessionTurn(this.unattendedDeps(), session.appSessionId, {
      stopReason: null,
      outcome: null,
      error: { message },
      cancelledByUser: false,
    });
    this.sessions.delete(session.appSessionId);
  }

  protected hasHostResources(hostId: string): boolean {
    return this.connections.has(hostId);
  }

  protected async closeHostResources(hostId: string): Promise<void> {
    await this.permissions.settleAll();
    const connection = this.connections.get(hostId);
    this.connections.delete(hostId);
    this.hostLaunches.delete(hostId);
    await connection?.close();
  }

  protected sessionNotBoundError(appSessionId: string): AppError {
    return new AppError(`No codebuddy resident session is bound for "${appSessionId}".`, {
      code: 'CODEBUDDY_SESSION_NOT_BOUND',
      statusCode: 409,
    });
  }

  protected hostClosedError(): AppError {
    return new AppError('codebuddy resident host is closed.', {
      code: 'CODEBUDDY_ACP_UNAVAILABLE',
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
      'CodebuddyHostDriver.startResidentSession needs the session-host manager (the `host` option).',
      { code: 'CODEBUDDY_HOST_PORT_MISSING', statusCode: 500 },
    );
  }

  protected prepareResidentLaunch(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): PendingLaunch {
    const options = launch.options ?? {};
    const cwd = typeof options.cwd === 'string'
      ? options.cwd
      : (typeof options.projectPath === 'string' ? options.projectPath : '');
    return {
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
      launch: this.driverLaunch,
      cwd,
    };
  }

  protected async openResidentHost(appSessionId: string): Promise<ProcessHost> {
    return this.hostPort!.openHost({
      provider: 'codebuddy',
      mode: 'resident',
      appSessionId,
      driver: this,
    });
  }

  /** The reading a criterion prints: identity, pid and last stop reason. */
  readSession(appSessionId: string): CodebuddyResidentSessionReading {
    const session = this.requireBoundSession(appSessionId);
    return {
      appSessionId,
      hostId: session.hostId,
      pid: this.connections.get(session.hostId)?.pid ?? null,
      sessionId: session.sessionId,
      // A team with live members is work in flight even when no prompt of ours
      // is open: the lead's teammate is running, so the session is not idle.
      busy: this.activeTurns.has(appSessionId) || session.team?.busy === true,
      lastStopReason: session.lastStopReason,
      lastOutcome: session.lastOutcome,
      availableCommands: session.availableCommands,
      replayedMessages: session.lastReplay.messages.length,
      modelId: session.modelId,
      permissionMode: session.permissionMode,
      modeId: session.permissionMode,
      team: session.team,
    };
  }

  /** The history the last `session/load` replay carried. */
  readReplay(appSessionId: string): CodebuddyReplayReading {
    const replay = this.requireBoundSession(appSessionId).lastReplay;
    return { totalItems: replay.totalItems, messages: [...replay.messages] };
  }

  /** The advertised commands of every bound resident session. */
  readAvailableCommands(): Array<{ appSessionId: string; commands: ProviderCommand[] | null }> {
    return [...this.sessions.values()].map((session) => ({
      appSessionId: session.appSessionId,
      commands: session.availableCommands,
    }));
  }

  /** Closes the turn's current text segment and opens the next one. */
  /** Runs one turn to its terminal signal and forwards its frames to `writer`. */
  protected async dispatchTurn(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<void> {
    const session = this.requireBoundSession(appSessionId);
    // The check and the map write are synchronous, so two concurrent callers
    // cannot both pass. Do NOT queue: ACP drops concurrent prompts silently.
    if (this.activeTurns.has(appSessionId)) {
      throw new AppError(
        'A CodeBuddy turn is already in flight for this session; a second prompt is refused rather than queued (ACP drops concurrent prompts silently).',
        { code: 'CODEBUDDY_ACP_BUSY', statusCode: 409 },
      );
    }
    const deferred = createDeferred<TurnOutcome>();
    const turnKey = `codebuddy-${appSessionId}-${++session.turnSerial}`;
    const active = createActiveTurn({
      writer, turnKey, blockKey: `${turnKey}-1`, providerSessionId: session.sessionId,
      outcome: deferred.promise, settle: deferred.resolve,
    });
    this.activeTurns.set(appSessionId, active);
    // What an unattended run needs when no round is left to ask: who to report
    // to, and what to call the session. Read from the writer/turn that is here
    // now, because by the time a teammate wakes the lead that round is gone.
    session.lastUserId = writer?.userId ?? session.lastUserId;
    const summaryName = turn.options?.sessionSummary;
    if (typeof summaryName === 'string' && summaryName) {
      session.lastSessionName = summaryName;
    }
    this.sink?.activity(appSessionId);
    let providerSessionId = session.sessionId;

    try {
      const connection = this.updateRouter.connectionFor(host.hostId);
      providerSessionId = await this.ensureProviderSession(connection, session, turn, writer);
      active.providerSessionId = providerSessionId;
      await applyCodebuddyTurnSelection(
        (method, params) => connection.request(method, params),
        session,
        turn.options ?? {},
        writer,
        {
          // `set_mode` replies `{}`; the confirmation is the live-mode reading
          // the server pushes after it. A rejected verb (or a disagreement)
          // throws, so the catch below reports the turn as failed and its
          // prompt is never written.
          awaitModeReadback: (sinceSerial) =>
            awaitCodebuddyLiveMode(session, sinceSerial, this.modeReadbackTimeoutMs),
        },
      );
      // Attachments become real ACP content blocks (proposal §2.1; file
      // resources measured 2026-12-11). A refusal is terminal and visible: an
      // unreadable attachment must never be silently dropped to text-only.
      const prompt = await buildCodebuddyPromptBlocks(
        turn.command,
        turn.options ?? {},
        session.cwd,
        this.maxImageBytes !== undefined ? { maxImageBytes: this.maxImageBytes } : {},
      );
      if (!prompt.ok) {
        throw new AppError(prompt.error.message, {
          code: `CODEBUDDY_${prompt.error.code}`,
          statusCode: 400,
          details: { path: prompt.error.path },
        });
      }
      void connection.request('session/prompt', {
        sessionId: providerSessionId,
        prompt: prompt.blocks,
      }, {
        // The turn's ceiling is progress, not wall-clock: every `session/update`
        // this conversation emits re-arms the window, so a long but healthy turn
        // is never mistaken for a hung one.
        idleTimeoutMs: this.turnIdleTimeoutMs,
        progressSessionId: providerSessionId,
      }).then((result) => {
        const record = isRecord(result) ? result : {};
        settleTurn(active, {
          stopReason: typeof record.stopReason === 'string' ? record.stopReason : null,
          outcome: readPromptOutcome(result),
          error: null,
          cancelledByUser: active.cancelIssued,
        });
      }).catch((error: unknown) => {
        console.error(`[codebuddy] prompt failed session=${appSessionId}: ${errorMessage(error)}`);
        const idleTimeout = error instanceof AppError && error.code === 'CODEBUDDY_TURN_IDLE_TIMEOUT';
        if (idleTimeout) {
          // The process is healthy and the conversation is stalled. Cancel the
          // turn so the server stops working on it before the next prompt
          // addresses the same ACP session; a cancel is notification-only.
          try {
            connection.notify('session/cancel', { sessionId: providerSessionId });
          } catch {
            // A process that went away in this window is reported by its exit
            // path; the settle below still runs.
          }
        }
        settleTurn(active, {
          stopReason: null,
          outcome: null,
          error: idleTimeout
            ? { message: errorMessage(error), code: 'CODEBUDDY_TURN_IDLE_TIMEOUT' }
            : { message: errorMessage(error) },
          cancelledByUser: false,
        });
      });

      const finalOutcome = await active.outcome;
      session.lastStopReason = finalOutcome.stopReason;
      session.lastOutcome = finalOutcome.outcome;
      if (writer) {
        writer.send(createCodebuddyAcpStreamEnd({
          sessionId: appSessionId,
          providerSessionId,
          blockKey: active.blockKey,
        }));
        // Whatever the turn's final wording (SUCCESS, CANCELLED or the leaked
        // CANCELLED turn after a reject), a call with no result is closed here.
        for (const open of drainOpenToolCalls(active)) {
          writer.send(createCodebuddyUnsettledToolResult({
            sessionId: appSessionId,
            toolId: open.toolId,
            toolName: open.toolName,
          }));
        }
        if (finalOutcome.error) {
          writer.send({
            kind: 'error',
            ...(finalOutcome.error.code ? { code: finalOutcome.error.code } : {}),
            sessionId: appSessionId,
            provider: 'codebuddy',
            content: finalOutcome.error.message,
            timestamp: new Date().toISOString(),
          });
        }
        writer.send(createCompleteMessage({
          provider: 'codebuddy',
          sessionId: appSessionId,
          actualSessionId: providerSessionId,
          exitCode: finalOutcome.error ? 1 : 0,
          aborted: finalOutcome.cancelledByUser,
        }));
      }
    } catch (error) {
      // Setup failures (auth, missing session, load refusal) are terminal too:
      // a run must always settle.
      settleTurn(active, {
        stopReason: null,
        outcome: null,
        error: { message: errorMessage(error) },
        cancelledByUser: false,
      });
      session.lastStopReason = null;
      session.lastOutcome = null;
      if (writer) {
        // A refused attachment (or any setup failure) names its machine-readable
        // code so the client can render an actionable error rather than a bare
        // sentence, and the code survives the normalized frame as an extra field.
        const failureCode = error instanceof AppError ? error.code : null;
        writer.send(createCodebuddyAcpStreamEnd({
          sessionId: appSessionId,
          providerSessionId: session.sessionId,
          blockKey: active.blockKey,
        }));
        writer.send({
          kind: 'error',
          ...(failureCode ? { code: failureCode } : {}),
          sessionId: appSessionId,
          provider: 'codebuddy',
          content: errorMessage(error),
          timestamp: new Date().toISOString(),
        });
        writer.send(createCompleteMessage({
          provider: 'codebuddy',
          sessionId: appSessionId,
          actualSessionId: session.sessionId,
          exitCode: 1,
        }));
      }
    } finally {
      if (this.activeTurns.get(appSessionId) === active) {
        this.activeTurns.delete(appSessionId);
      }
    }
  }

  /** Creates or restores the ACP conversation on first use. */
  private async ensureProviderSession(
    connection: CodebuddyAcpConnection,
    session: ResidentSession,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<string> {
    const options = turn.options ?? {};
    const cwd = typeof options.cwd === 'string'
      ? options.cwd
      : (typeof options.projectPath === 'string' ? options.projectPath : session.cwd);
    if (cwd) {
      session.cwd = cwd;
    }

    if (session.sessionId && !session.loaded) {
      // A restored row names a conversation this process never spoke to. The
      // restore-with-history verb is `session/load` (`session/resume` replays
      // nothing). A failed load is NOT a fresh conversation: clearing the id
      // would silently swap history for an empty one.
      session.loading = true;
      session.replay = { active: false, totalItems: null, messages: [] };
      const identity = createDeferred<void>();
      session.identityResolve = identity.resolve;
      try {
        const loaded = await connection.request('session/load', {
          sessionId: session.sessionId,
          cwd: session.cwd,
          mcpServers: [],
        });
        if (!readSessionResultId(loaded)) {
          // The measured reply omits `sessionId`; the first replay envelope
          // names the loaded conversation. Wait a bounded moment so the prompt
          // addresses the conversation the server opened.
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, DEFAULT_LOAD_IDENTITY_WINDOW_MS);
            void identity.promise.then(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        this.adoptSessionResult(session, loaded, 'session-load');
      } finally {
        session.identityResolve = null;
        session.loading = false;
      }
    }
    if (session.sessionId) {
      return session.sessionId;
    }

    const result = await connection.request('session/new', {
      cwd: session.cwd,
      mcpServers: [],
    });
    const sessionId = this.adoptSessionResult(session, result, 'session-new');
    if (writer) {
      writer.send({
        kind: 'session_created',
        newSessionId: sessionId,
        sessionId,
        provider: 'codebuddy',
        timestamp: new Date().toISOString(),
      });
    }
    this.sink?.activity(session.appSessionId);
    return sessionId;
  }

  /** Records what `session/new` or `session/load` said about the conversation. */
  private adoptSessionResult(session: ResidentSession, result: unknown, source: CodebuddyCatalogSource): string {
    return adoptCodebuddySessionResult(session, result, this.recordAvailableModels, source);
  }

  private handleExit(hostId: string, reason: string): void {
    for (const session of this.sessions.values()) {
      if (session.hostId !== hostId) continue;
      settleCodebuddySessionTurn(this.unattendedDeps(), session.appSessionId, {
        stopReason: null,
        outcome: null,
        error: { message: `codebuddy --acp exited (${reason}).` },
        cancelledByUser: false,
      });
    }
    if (this.host?.hostId === hostId) {
      this.sink?.exited({ hostId, detail: 'error' });
    }
  }

}
