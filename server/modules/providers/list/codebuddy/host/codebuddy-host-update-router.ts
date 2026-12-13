/**
 * The CodeBuddy update router: one `session/update` frame routed to the team
 * roster, the replay bracket, the live-mode reading or the live turn's writer.
 *
 * WHY THIS IS ITS OWN FILE. The replay bracket is checked BEFORE active-turn
 * forwarding: a replayed chunk and the live turn are concurrent on the wire.
 */
import {
  createCodebuddyAcpStreamEnd,
  createCodebuddyPermissionModeFrame,
  isCodebuddyHistoryFrame,
  normalizeCodebuddyAcpUpdate,
  readCodebuddyAcpCurrentMode,
  readCodebuddyAvailableCommands,
  readCodebuddyHistoryReplay,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import {
  CodebuddyAcpConnection,
  type CodebuddyAcpLaunch,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js';
import {
  readCodebuddyAgentPhase,
  readCodebuddyAgentSpawn,
  readCodebuddyMemberEvent,
  readCodebuddyTurnFence,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.js';
import type {
  CodebuddyPermissionBridge,
  CodebuddyPermissionRequest,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.js';
import type { AcpInFlightTurn } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type { NormalizedMessage } from '@/shared/types.js';
import { isRecord } from '@/shared/utils.js';

import {
  readUpdateBody,
  readUpdateSessionId,
  resolveCodebuddyUpdateSession,
  settleTurn,
  trackToolFrames,
  type ActiveTurn,
  type ResidentSession,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import { recordCodebuddyLiveMode } from '@/modules/providers/list/codebuddy/host/codebuddy-live-mode.js';
import {
  buildCodebuddySubagent,
  codebuddyMemberParent,
  observeCodebuddyTeamUpdate,
  recordCodebuddySpawn,
  type CodebuddyTeamDeps,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-team.js';
import {
  finishCodebuddyUnattendedTurn,
  openCodebuddyUnattendedTurn,
  type CodebuddyUnattendedTurnDeps,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-unattended-turn.js';

/** What the router needs from the driver that owns the maps. */
export type CodebuddyUpdateRouterDeps = {
  sessions: () => Iterable<ResidentSession>;
  activeTurns: Map<string, ActiveTurn>;
  connections: Map<string, CodebuddyAcpConnection>;
  createConnection: (launch: CodebuddyAcpLaunch) => CodebuddyAcpConnection;
  hostLaunchFor: (hostId: string) => CodebuddyAcpLaunch;
  requireOpenHost: (hostId: string) => void;
  handleExit: (hostId: string, reason: string) => void;
  permissions: CodebuddyPermissionBridge;
  sink: () => IProviderHostDriverSink | null;
  onReplay: ((event: {
    appSessionId: string;
    totalItems: number | null;
    messages: NormalizedMessage[];
  }) => void) | null;
  team: CodebuddyTeamDeps;
  unattended: CodebuddyUnattendedTurnDeps;
};

export class CodebuddyHostUpdateRouter {
  constructor(private readonly deps: CodebuddyUpdateRouterDeps) {}

  /** Opens the connection (and so, lazily, the process) for one host, once. */
  connectionFor(hostId: string): CodebuddyAcpConnection {
    this.deps.requireOpenHost(hostId);
    const existing = this.deps.connections.get(hostId);
    if (existing) return existing;
    const connection = this.deps.createConnection(this.deps.hostLaunchFor(hostId));
    this.deps.connections.set(hostId, connection);
    connection.onExit((reason) => this.deps.handleExit(hostId, reason));
    connection.onNotification((method, params) => {
      if (method === 'session/update') this.handleUpdate(hostId, params);
    });
    connection.onServerRequest((id, method, params) => {
      if (method !== 'session/request_permission') return false;
      this.deps.permissions.handlePermissionRequest(
        hostId,
        id,
        (isRecord(params) ? params : {}) as CodebuddyPermissionRequest,
        (result) => connection.respondToServerRequest(id, result),
      );
      return true;
    });
    return connection;
  }

  /** The turn in flight for an app session, or null when nothing can be stopped. */
  inFlightTurnFor(appSessionId: string): AcpInFlightTurn | null {
    const session = [...this.deps.sessions()].find((entry) => entry.appSessionId === appSessionId);
    const active = this.deps.activeTurns.get(appSessionId);
    if (!session || !active || !session.sessionId) return null;
    const connection = this.deps.connections.get(session.hostId);
    if (!connection?.isAlive()) return null;
    const acpSessionId = session.sessionId;
    return {
      requestCancel: () => {
        active.cancelIssued = true;
        connection.notify('session/cancel', { sessionId: acpSessionId });
      },
      settleCancelled: () => {
        settleTurn(active, {
          stopReason: 'cancelled', outcome: null, error: null, cancelledByUser: true,
        });
      },
      awaitTerminal: () => active.outcome.then(() => undefined),
      waitForCancellationGate: async () => undefined,
    };
  }

  private handleUpdate(hostId: string, params: unknown): void {
    const providerSessionId = readUpdateSessionId(params);
    const update = readUpdateBody(params);
    const session = resolveCodebuddyUpdateSession(this.deps.sessions(), hostId, providerSessionId);
    if (!session || !update) return;
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';

    observeCodebuddyTeamUpdate(this.deps.team, session, update);
    recordCodebuddySpawn(session, update);

    if (kind === 'available_commands_update') {
      const advertised = readCodebuddyAvailableCommands(update);
      if (advertised) session.availableCommands = advertised;
      return;
    }
    // The server is the authority on the live permission mode; read it back
    // from `current_mode_update`/`config_option_update` before the guards.
    const reportedMode = readCodebuddyAcpCurrentMode(update);
    if (reportedMode && recordCodebuddyLiveMode(session, reportedMode, kind === 'current_mode_update')) {
      this.emitPermissionMode(session, reportedMode);
    }

    const replayMarker = readCodebuddyHistoryReplay(update);
    if (replayMarker?.kind === 'start') {
      session.replay = { active: true, totalItems: replayMarker.totalItems, messages: [] };
    }
    const inReplay = session.replay?.active === true || isCodebuddyHistoryFrame(update);
    if (inReplay) this.captureReplayFrame(session, update);
    if (replayMarker?.kind === 'end') {
      this.finishReplay(session);
      return;
    }
    if (inReplay) return;

    // A turn the process began by itself has no prompt result of ours. The
    // fence is primary; the agent phase and a member frame are fallbacks.
    const fence = readCodebuddyTurnFence(update);
    const phase = readCodebuddyAgentPhase(update);
    const memberEvent = readCodebuddyMemberEvent(update);
    const memberActivity = Boolean(memberEvent) && (
      kind === 'agent_message_chunk'
      || kind === 'agent_thought_chunk'
      || kind === 'tool_call'
      || kind === 'tool_call_update'
      || kind === 'user_message_chunk'
    );
    if (!this.deps.activeTurns.has(session.appSessionId)) {
      if (fence?.phase === 'started' || (phase !== null && phase !== 'idle') || memberActivity) {
        openCodebuddyUnattendedTurn(this.deps.unattended, session, fence ?? {
          phase: 'started', turnId: null, promptId: null, sessionEnd: false,
        });
      }
    }
    const active = this.deps.activeTurns.get(session.appSessionId);
    if (fence?.phase === 'ended' || (phase === 'idle' && active?.unattended)) {
      if (active?.unattended) finishCodebuddyUnattendedTurn(this.deps.unattended, session.appSessionId, active);
      return;
    }
    if (!active?.writer) return;
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.advanceSegment(session.appSessionId, active);
    }
    const spawn = readCodebuddyAgentSpawn(update);
    const messages = normalizeCodebuddyAcpUpdate(update, {
      sessionId: session.appSessionId,
      providerSessionId: session.sessionId,
      blockKey: active.blockKey,
      parentToolUseId: codebuddyMemberParent(session, memberEvent),
      subagent: spawn?.memberName
        ? buildCodebuddySubagent(session, spawn, typeof update.toolCallId === 'string' ? update.toolCallId : null)
        : null,
      onDropped: (dropped) => {
        console.debug('[CodebuddyAcpNormalize] Dropping unmapped session/update', dropped);
      },
    });
    for (const message of messages) active.writer.send(message);
    trackToolFrames(active, messages);
    if (messages.length > 0) this.deps.sink()?.activity(session.appSessionId);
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

  /** Forwards a live mode to the turn in flight (no writer, no frame). */
  private emitPermissionMode(session: ResidentSession, modeId: string): void {
    this.deps.activeTurns.get(session.appSessionId)?.writer?.send(createCodebuddyPermissionModeFrame({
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
      // Replay has no live stream; a namespaced key cannot collide with one.
      blockKey: `codebuddy-replay-${session.appSessionId}`,
    });
    for (const message of messages) {
      // Title/phase frames are control, not history rows the app renders twice.
      if (message.kind !== 'status') session.replay.messages.push(message);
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
    this.deps.onReplay?.({
      appSessionId: session.appSessionId,
      totalItems: replay.totalItems,
      messages: [...replay.messages],
    });
  }
}
