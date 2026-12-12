import {
  createCodebuddyAcpStreamEnd,
  createCodebuddyPermissionModeFrame,
  createCodebuddyUnsettledToolResult,
  isCodebuddyHistoryFrame,
  normalizeCodebuddyAcpUpdate,
  readCodebuddyAcpCurrentMode,
  readCodebuddyAvailableCommands,
  readCodebuddyHistoryReplay,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import {
  applyCodebuddyTeamUpdate,
  readCodebuddyAgentPhase,
  readCodebuddyAgentSpawn,
  readCodebuddyMemberEvent,
  readCodebuddyTeamUpdate,
  readCodebuddyTurnFence,
  type CodebuddyTeamState,
  type CodebuddyTurnFence,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.js';
import {
  createCodebuddyPermissionBridge,
  type CodebuddyPermissionBridge,
  type CodebuddyPermissionPolicyOptions,
  type CodebuddyPermissionRequest,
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
  readUpdateBody,
  readUpdateSessionId,
  resolveCodebuddyUpdateSession,
  settleTurn,
  trackToolFrames,
  type ActiveTurn,
  type CodebuddyReplayReading,
  type CodebuddyResidentSessionReading,
  type PendingLaunch,
  type ResidentSession,
  type TurnOutcome,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import {
  awaitCodebuddyLiveMode,
  recordCodebuddyLiveMode,
} from '@/modules/providers/list/codebuddy/host/codebuddy-live-mode.js';
import { resolveLiveHostFor } from '@/modules/providers/shared/base/live-host-resolution.js';
import { runResidentTurn } from '@/modules/providers/shared/base/resident-turn-run.js';
import type { SessionHostManager } from '@/modules/session-hosts/index.js';
import { buildCodebuddyPromptBlocks } from '@/modules/providers/list/codebuddy/host/codebuddy-turn-attachments.js';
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
  SubagentInfo,
} from '@/shared/types.js';
import {
  AppError,
  createCompleteMessage,
  createNormalizedMessage,
  errorMessage,
  isRecord,
} from '@/shared/utils.js';

/**
 * CodeBuddy's resident ACP host driver: one `codebuddy --acp` process per app
 * session, conversation held across turns. Process lifetime, session identity,
 * turn settlement and the replay boundary live here; the wire vocabulary lives
 * in `acp/`.
 *
 * Three protocol facts: `multiplexedHost = false` because concurrent prompts on
 * one process silently drop one (§2.9); `session/cancel` is a notification with
 * no reply (§2.8); and a second prompt while one is in flight is refused with a
 * visible busy error rather than queued (§2.9).
 */

/**
 * The manager face this driver needs to open a session's own process.
 *
 * `openTurn`/`openUnattendedRun` are optional so a rig (and a composition that
 * predates the run registry) can still bind a host; when neither is installed a
 * self-initiated turn keeps the old behaviour — its frames stay with the last
 * writer and no run is invented.
 */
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

export class CodebuddyHostDriver implements IProviderHostDriver {
  readonly multiplexedHost = false;

  private readonly createConnection: (launch: CodebuddyAcpLaunch) => CodebuddyAcpConnection;
  private readonly driverLaunch: CodebuddyAcpLaunch;
  private readonly hostPort: CodebuddyResidentHostPort | null;
  private readonly interruptGraceMs: number;
  private readonly turnIdleTimeoutMs: number;
  private readonly modeReadbackTimeoutMs: number;
  private readonly maxImageBytes: number | undefined;
  private readonly onReplay: CodebuddyHostDriverOptions['onReplay'] | null;
  private readonly recordAvailableModels: CodebuddyModelRecorder | null;
  /** The ACP permission bridge: shared approval protocol + unattended policy. */
  readonly permissions: CodebuddyPermissionBridge;
  private readonly sessions = new Map<string, ResidentSession>();
  private readonly connections = new Map<string, CodebuddyAcpConnection>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly pendingLaunches = new Map<string, PendingLaunch>();
  private readonly hostLaunches = new Map<string, CodebuddyAcpLaunch>();
  private readonly closedHostIds = new Set<string>();
  private host: ProcessHost | null = null;
  private sink: IProviderHostDriverSink | null = null;

  constructor(options: CodebuddyHostDriverOptions = {}) {
    this.createConnection = options.createConnection ?? ((launch) => new CodebuddyAcpConnection({
      launch,
      ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    }));
    this.driverLaunch = options.launch ?? {};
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
  }

  /** Starts the process and reports its pid on the host record. */
  async startHost(host: ProcessHost, sink: IProviderHostDriverSink): Promise<ProcessHost> {
    this.closedHostIds.delete(host.hostId);
    this.host = host;
    this.sink = sink;
    const pending = this.pendingLaunchForHost(host);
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
    const connection = this.connectionFor(host.hostId);
    await connection.initialize();
    host.pid = connection.pid;
    return host;
  }

  /** Records the ACP session this binding will adopt, when the caller knows one. */
  async bind(host: ProcessHost, binding: SessionBinding): Promise<void> {
    const pending = this.pendingLaunches.get(binding.appSessionId);
    this.pendingLaunches.delete(binding.appSessionId);
    if (this.sessions.has(binding.appSessionId)) {
      return;
    }
    this.sessions.set(binding.appSessionId, createResidentSession({
      appSessionId: binding.appSessionId,
      hostId: host.hostId,
      sessionId: binding.providerSessionId ?? pending?.providerSessionId ?? null,
      cwd: pending?.cwd ?? '',
    }));
    // Answer permission requests while no turn is in flight too.
    this.connectionFor(host.hostId);
  }

  /** Delivers one turn with no writer (the `IProviderHostDriver` surface). */
  async submit(host: ProcessHost, appSessionId: string, turn: HostTurnInput): Promise<void> {
    await this.dispatchTurn(host, appSessionId, turn, null);
  }

  /** The resident turn entry `provider-runtime.service` dispatches to. */
  async run(
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<unknown> {
    return runResidentTurn({
      providerLabel: 'Codebuddy',
      notStartedErrorCode: 'CODEBUDDY_HOST_NOT_STARTED',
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
   * Stops the turn in flight with `session/cancel` (a notification).
   *
   * The server sends no reply to a cancel, so the in-flight prompt is the
   * terminal signal; after the grace the cancel itself is terminal. The process
   * survives either way — that is the difference from `closeHost`.
   */
  async interrupt(host: ProcessHost, appSessionId: string): Promise<boolean> {
    void host;
    const session = this.sessions.get(appSessionId);
    const active = this.activeTurns.get(appSessionId);
    if (!session || !active || !session.sessionId) {
      return false;
    }
    const connection = this.connections.get(session.hostId);
    if (!connection?.isAlive()) {
      return false;
    }
    active.cancelIssued = true;
    connection.notify('session/cancel', { sessionId: session.sessionId });
    const timer = setTimeout(() => {
      settleTurn(active, {
        stopReason: 'cancelled',
        outcome: null,
        error: null,
        cancelledByUser: true,
      });
    }, this.interruptGraceMs);
    try {
      await active.outcome;
    } finally {
      clearTimeout(timer);
    }
    return true;
  }

  /** Applies a model/mode change to the live ACP session; effort defers. */
  async reconfigure(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<'live' | 'next-turn'> {
    const session = this.sessions.get(appSessionId);
    const connection = this.connections.get(host.hostId);
    if (host.mode !== 'resident' || !session?.sessionId || !connection?.isAlive()) {
      return 'next-turn';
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
    return applied ? 'live' : 'next-turn';
  }

  /** Detaches one session without stopping the process. */
  async unbind(host: ProcessHost, appSessionId: string, reason: HostCloseReason): Promise<void> {
    void host;
    void reason;
    if (this.sessions.has(appSessionId)) {
      this.settleSessionTurn(appSessionId, {
        stopReason: null,
        outcome: null,
        error: { message: 'Session unbound.' },
        cancelledByUser: false,
      });
      await this.permissions.settleSession(appSessionId);
      this.sessions.delete(appSessionId);
    }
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
      this.settleSessionTurn(session.appSessionId, {
        stopReason: null,
        outcome: null,
        error: { message: 'Host closed.' },
        cancelledByUser: false,
      });
      this.sessions.delete(session.appSessionId);
    }
    await this.permissions.settleAll();
    this.connections.delete(host.hostId);
    this.hostLaunches.delete(host.hostId);
    await connection?.close();
  }

  /** Opens this session's own resident process, with no turn behind it. */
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
        'CodebuddyHostDriver.startResidentSession needs the session-host manager (the `host` option).',
        { code: 'CODEBUDDY_HOST_PORT_MISSING', statusCode: 500 },
      );
    }
    const options = launch.options ?? {};
    const cwd = typeof options.cwd === 'string'
      ? options.cwd
      : (typeof options.projectPath === 'string' ? options.projectPath : '');
    this.pendingLaunches.set(appSessionId, {
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
      launch: this.driverLaunch,
      cwd,
    });
    try {
      const host = await hostPort.openHost({
        provider: 'codebuddy',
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

  /** The reading a criterion prints: identity, pid and last stop reason. */
  readSession(appSessionId: string): CodebuddyResidentSessionReading {
    const session = this.requireSession(appSessionId);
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
    const replay = this.requireSession(appSessionId).lastReplay;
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
  private advanceSegment(appSessionId: string, active: ActiveTurn): void {
    active.writer?.send(createCodebuddyAcpStreamEnd({
      sessionId: appSessionId,
      providerSessionId: active.providerSessionId,
      blockKey: active.blockKey,
    }));
    active.segmentSerial += 1;
    active.blockKey = `${active.turnKey}-${active.segmentSerial}`;
  }

  /** Opens the connection (and so, lazily, the process) for one host, once. */
  private connectionFor(hostId: string): CodebuddyAcpConnection {
    this.requireOpenHost(hostId);
    const existing = this.connections.get(hostId);
    if (existing) {
      return existing;
    }
    const connection = this.createConnection(this.hostLaunches.get(hostId) ?? this.driverLaunch);
    this.connections.set(hostId, connection);
    connection.onExit((reason) => this.handleExit(hostId, reason));
    connection.onNotification((method, params) => {
      if (method === 'session/update') {
        this.handleUpdate(hostId, params);
      }
    });
    connection.onServerRequest((id, method, params) => {
      if (method !== 'session/request_permission') {
        return false;
      }
      this.permissions.handlePermissionRequest(
        hostId,
        id,
        (isRecord(params) ? params : {}) as CodebuddyPermissionRequest,
        (result) => connection.respondToServerRequest(id, result),
      );
      return true;
    });
    return connection;
  }

  /**
   * Routes one `session/update`.
   *
   * Writes are `params.update`; the replay bracket and history marker are
   * checked BEFORE active-turn forwarding, because a replayed chunk and the
   * live turn are concurrent on the wire.
   */
  private handleUpdate(hostId: string, params: unknown): void {
    const providerSessionId = readUpdateSessionId(params);
    const update = readUpdateBody(params);
    const session = resolveCodebuddyUpdateSession(this.sessions.values(), hostId, providerSessionId);
    if (!session || !update) {
      return;
    }
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';

    // Team frames are control, not transcript rows, and they arrive with no
    // turn in flight (team_created/team_busy/team_idle). Reading them BEFORE
    // the guards is what keeps a team roster visible while the lead is idle.
    this.observeTeamUpdate(session, update);
    const memberEvent = readCodebuddyMemberEvent(update);
    const spawn = readCodebuddyAgentSpawn(update);
    const spawnToolCallId = spawn && typeof update.toolCallId === 'string' ? update.toolCallId : null;
    if (spawn?.memberName && spawnToolCallId) {
      // The join key a member's own frames name (`memberEvent`) → the tool call
      // that spawned it. Recorded before the frame is forwarded so the Agent
      // container and the member's frames arrive in the same order they are
      // drawn.
      session.memberToolCalls.set(spawn.memberName, spawnToolCallId);
      session.memberSpawns.set(spawn.memberName, {
        toolCallId: spawnToolCallId,
        subagentType: spawn.subagentType,
        description: spawn.description,
        toolInput: update.rawInput ?? update.input ?? update.args,
      });
    }

    if (kind === 'available_commands_update') {
      const advertised = readCodebuddyAvailableCommands(update);
      if (advertised) {
        session.availableCommands = advertised;
      }
      return;
    }

    // The ACP server is the authority on the session's live permission mode:
    // `session/set_mode` answers `{}`, so the mode is read back from
    // `current_mode_update` / `config_option_update`. Read BEFORE the replay and
    // active-turn guards for the same reason the commands frame is: the
    // confirmation can arrive between the set_mode reply and the prompt, and it
    // must land in `readSession()` even when no turn is forwarding frames.
    const reportedMode = readCodebuddyAcpCurrentMode(update);
    if (
      reportedMode
      // Only `current_mode_update` is the measured `set_mode` announcement; a
      // `config_option_update` can be a late echo of the PREVIOUS state.
      && recordCodebuddyLiveMode(session, reportedMode, kind === 'current_mode_update')
    ) {
      this.emitPermissionMode(session, reportedMode);
    }

    const replayMarker = readCodebuddyHistoryReplay(update);
    if (replayMarker?.kind === 'start') {
      session.replay = { active: true, totalItems: replayMarker.totalItems, messages: [] };
    }
    const inReplay = session.replay?.active === true || isCodebuddyHistoryFrame(update);
    if (inReplay) {
      this.captureReplayFrame(session, update);
    }
    if (replayMarker?.kind === 'end') {
      this.finishReplay(session);
      return;
    }
    if (inReplay) {
      return;
    }

    // A turn the process began by itself (a teammate woke the lead) has no
    // prompt result of ours, so the host must open a run to carry its frames
    // and settle it at the turn's terminal signal. The fence is the primary
    // reading; the measured 2.190.0 build emits no fence, so the agent phase
    // (`idle` terminal, any other word running) and a member-tagged frame are
    // the fallbacks that make the real wake visible. With a prompt in flight
    // every one of these belongs to that turn and nothing is opened.
    const fence = readCodebuddyTurnFence(update);
    const phase = readCodebuddyAgentPhase(update);
    const memberActivity = Boolean(memberEvent) && (
      kind === 'agent_message_chunk'
      || kind === 'agent_thought_chunk'
      || kind === 'tool_call'
      || kind === 'tool_call_update'
      || kind === 'user_message_chunk'
    );
    if (!this.activeTurns.has(session.appSessionId)) {
      if (fence?.phase === 'started' || (phase !== null && phase !== 'idle') || memberActivity) {
        this.openUnattendedTurn(session, fence ?? {
          phase: 'started', turnId: null, promptId: null, sessionEnd: false,
        });
      }
    }
    const active = this.activeTurns.get(session.appSessionId);
    if (fence?.phase === 'ended' || (phase === 'idle' && active?.unattended)) {
      if (active?.unattended) {
        this.finishUnattendedTurn(session.appSessionId, active);
      }
      return;
    }
    if (!active?.writer) {
      return;
    }
    // A tool frame is the boundary between two text segments.
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.advanceSegment(session.appSessionId, active);
    }
    const parentToolUseId = this.memberParent(session, memberEvent);
    const messages = normalizeCodebuddyAcpUpdate(update, {
      sessionId: session.appSessionId,
      providerSessionId: session.sessionId,
      blockKey: active.blockKey,
      parentToolUseId,
      subagent: spawn?.memberName
        ? this.buildSubagent(session, spawn, spawnToolCallId)
        : null,
      onDropped: (dropped) => {
        console.debug('[CodebuddyAcpNormalize] Dropping unmapped session/update', dropped);
      },
    });
    for (const message of messages) {
      active.writer.send(message);
    }
    trackToolFrames(active, messages);
    if (messages.length > 0) {
      this.sink?.activity(session.appSessionId);
    }
  }

  /** Folds one team signal into the session's roster reading. */
  private observeTeamUpdate(session: ResidentSession, update: Record<string, unknown>): void {
    const teamUpdate = readCodebuddyTeamUpdate(update);
    if (!teamUpdate) return;
    session.team = applyCodebuddyTeamUpdate(session.team, teamUpdate);
    // The measured order can be Agent-spawn → roster snapshot, so a container
    // that was forwarded before its member's colour/status was known is
    // refreshed in place (same toolId, client upsert).
    if (teamUpdate.type === 'member_status_change') {
      this.refreshTeamContainers(session);
    }
    // A busy/created/member frame is real work; an idle or delete signal is the
    // end of it, so it must not move `lastActivityAt` (the dock would read the
    // session as fresh forever).
    if (teamUpdate.type !== 'team_idle' && teamUpdate.type !== 'team_deleted') {
      this.sink?.activity(session.appSessionId);
    }
    // A live teammate is background work that outlives the lead's turn: hold a
    // `background-task` lease so the quiet-close policy cannot reap the process
    // while the worker is still running, and release it at team_idle/deleted.
    const busy = session.team?.busy === true;
    if (busy && !session.teamLeaseHeld) {
      session.teamLeaseHeld = true;
      this.sink?.leaseAdded(session.appSessionId, {
        kind: 'background-task',
        id: `codebuddy-team:${session.team?.teamName ?? 'team'}`,
        since: Date.now(),
      });
    } else if (!busy && session.teamLeaseHeld) {
      session.teamLeaseHeld = false;
      this.sink?.leaseRemoved(session.appSessionId, 'background-task');
    }
  }

  /** Re-emits each spawned member's container with the roster's colour/status. */
  private refreshTeamContainers(session: ResidentSession): void {
    const active = this.activeTurns.get(session.appSessionId);
    if (!active?.writer || !session.team) return;
    for (const member of session.team.members) {
      const spawn = session.memberSpawns.get(member.name);
      if (!spawn) continue;
      active.writer.send(createNormalizedMessage({
        provider: 'codebuddy',
        sessionId: session.appSessionId,
        id: spawn.toolCallId,
        kind: 'tool_use',
        toolId: spawn.toolCallId,
        toolName: 'Agent',
        toolInput: spawn.toolInput,
        subagent: this.buildSubagent(session, {
          memberName: member.name,
          subagentType: spawn.subagentType,
          description: spawn.description,
        }, spawn.toolCallId),
      }));
    }
  }

  /** The tool call a member's own frame hangs under, when the frame is one. */
  private memberParent(
    session: ResidentSession,
    memberEvent: ReturnType<typeof readCodebuddyMemberEvent>,
  ): string | null {
    if (!memberEvent) return null;
    if (memberEvent.parentToolCallId) return memberEvent.parentToolCallId;
    if (memberEvent.memberName) {
      return session.memberToolCalls.get(memberEvent.memberName) ?? null;
    }
    return null;
  }

  /** The container identity an `Agent` spawn row carries. */
  private buildSubagent(
    session: ResidentSession,
    spawn: NonNullable<ReturnType<typeof readCodebuddyAgentSpawn>>,
    toolCallId: string | null,
  ): SubagentInfo {
    const member = spawn.memberName
      ? session.team?.members.find((entry) => entry.name === spawn.memberName) ?? null
      : null;
    const terminal = member?.status === 'completed'
      || member?.status === 'failed'
      || member?.status === 'killed';
    return {
      id: spawn.memberName ?? toolCallId ?? 'teammate',
      ...(spawn.memberName ? { name: spawn.memberName } : {}),
      ...(spawn.subagentType ? { type: spawn.subagentType } : {}),
      ...(spawn.description ? { description: spawn.description } : {}),
      ...(member?.color ? { color: member.color } : {}),
      status: terminal ? (member?.status === 'completed' ? 'completed' : 'failed') : 'running',
    };
  }

  /**
   * Opens a run for a turn the process began by itself, through the installed
   * seam. `null` (no seam, or the registry already holds a run) keeps the old
   * behaviour: the frames stay with the last writer and no run is fabricated.
   */
  private openUnattendedTurn(session: ResidentSession, fence: CodebuddyTurnFence): void {
    if (this.activeTurns.has(session.appSessionId)) {
      return;
    }
    const port = this.hostPort;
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
    if (!handle) {
      return;
    }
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
    this.activeTurns.set(session.appSessionId, active);
    handle.writer.setSessionId?.(session.sessionId ?? session.appSessionId);
    this.sink?.activity(session.appSessionId);
  }

  /** Settles one unattended turn at its fence, sending its terminal frames once. */
  private finishUnattendedTurn(appSessionId: string, active: ActiveTurn): void {
    if (active.settled) return;
    const writer = active.writer;
    settleTurn(active, {
      stopReason: 'end_turn',
      outcome: null,
      error: null,
      cancelledByUser: false,
    });
    if (this.activeTurns.get(appSessionId) === active) {
      this.activeTurns.delete(appSessionId);
    }
    const session = this.sessions.get(appSessionId);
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

  /** Forwards a live mode to the turn in flight (no writer, no frame). */
  private emitPermissionMode(session: ResidentSession, modeId: string): void {
    this.activeTurns.get(session.appSessionId)?.writer?.send(createCodebuddyPermissionModeFrame({
      sessionId: session.appSessionId,
      modeId,
      permissionMode: modeId,
    }));
  }

  /** Adds one replayed frame to the history channel, never the live writer. */
  private captureReplayFrame(session: ResidentSession, update: Record<string, unknown>): void {
    session.replay ??= { active: true, totalItems: null, messages: [] };
    const messages = normalizeCodebuddyAcpUpdate(update, {
      sessionId: session.appSessionId,
      providerSessionId: session.sessionId,
      // Replay has no live stream to settle; the key is namespaced so it can
      // never collide with a live block key.
      blockKey: `codebuddy-replay-${session.appSessionId}`,
    });
    for (const message of messages) {
      // Title/phase frames normalize to a status row; they are control, not
      // history messages the app would render twice.
      if (message.kind !== 'status') {
        session.replay.messages.push(message);
      }
    }
  }

  /** Closes one replay bracket and publishes its reading. */
  private finishReplay(session: ResidentSession): void {
    const replay = session.replay;
    if (!replay) {
      session.replay = { active: false, totalItems: null, messages: [] };
      session.lastReplay = { totalItems: null, messages: [] };
      return;
    }
    replay.active = false;
    session.lastReplay = { totalItems: replay.totalItems, messages: [...replay.messages] };
    this.onReplay?.({
      appSessionId: session.appSessionId,
      totalItems: replay.totalItems,
      messages: [...replay.messages],
    });
  }

  /** Runs one turn to its terminal signal and forwards its frames to `writer`. */
  private async dispatchTurn(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<void> {
    const session = this.requireSession(appSessionId);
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
      const connection = this.connectionFor(host.hostId);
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

  /** Settles the in-flight turn of one session, if any. */
  private settleSessionTurn(appSessionId: string, outcome: TurnOutcome): void {
    const active = this.activeTurns.get(appSessionId);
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
      if (this.activeTurns.get(appSessionId) === active) {
        this.activeTurns.delete(appSessionId);
      }
    }
  }

  private handleExit(hostId: string, reason: string): void {
    for (const session of this.sessions.values()) {
      if (session.hostId !== hostId) continue;
      this.settleSessionTurn(session.appSessionId, {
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

  private pendingLaunchForHost(host: ProcessHost): PendingLaunch | null {
    for (const appSessionId of host.bindings.keys()) {
      const pending = this.pendingLaunches.get(appSessionId);
      if (pending) {
        return pending;
      }
    }
    return null;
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

  private requireSession(appSessionId: string): ResidentSession {
    const session = this.sessions.get(appSessionId);
    if (!session) {
      throw new AppError(`No codebuddy resident session is bound for "${appSessionId}".`, {
        code: 'CODEBUDDY_SESSION_NOT_BOUND',
        statusCode: 409,
      });
    }
    return session;
  }

  private requireOpenHost(hostId: string): void {
    if (this.closedHostIds.has(hostId)) {
      throw new AppError('codebuddy resident host is closed.', {
        code: 'CODEBUDDY_ACP_UNAVAILABLE',
        statusCode: 409,
      });
    }
  }
}
