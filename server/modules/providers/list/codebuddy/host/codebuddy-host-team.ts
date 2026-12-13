/**
 * The CodeBuddy team seam: folding `teamUpdate`/member/spawn frames into one
 * session's roster, refreshing spawned `Agent` containers when the roster
 * learns a member's colour/status, and building the `SubagentInfo` identity a
 * member's frames hang under.
 *
 * WHY THIS IS ITS OWN FILE. Team frames are control, not transcript rows, and
 * they arrive with no turn in flight; their bookkeeping (`memberToolCalls`,
 * `memberSpawns`, the `background-task` lease) is provider-private protocol
 * adaptation, not lifecycle. Before the split it sat in the driver's update
 * router; moving it here leaves the router routing.
 */
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type { SubagentInfo } from '@/shared/types.js';
import { createNormalizedMessage } from '@/shared/utils.js';

import {
  applyCodebuddyTeamUpdate,
  readCodebuddyAgentSpawn,
  readCodebuddyMemberEvent,
  readCodebuddyTeamUpdate,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.js';
import type { ActiveTurn, ResidentSession } from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';

/** What the team seam needs from the driver that owns the maps. */
export type CodebuddyTeamDeps = {
  activeTurns: Map<string, ActiveTurn>;
  /** The manager's sink; read lazily because it is bound at `startHost`. */
  sink(): IProviderHostDriverSink | null;
};

/**
 * Records the member→tool-call join and the spawn facts a member's frames need.
 *
 * The join key a member's own frames name (`memberEvent`) → the tool call that
 * spawned it. Recorded before the frame is forwarded so the Agent container and
 * the member's frames arrive in the same order they are drawn.
 */
export function recordCodebuddySpawn(session: ResidentSession, update: Record<string, unknown>): void {
  const spawn = readCodebuddyAgentSpawn(update);
  const spawnToolCallId = spawn && typeof update.toolCallId === 'string' ? update.toolCallId : null;
  if (!spawn?.memberName || !spawnToolCallId) return;
  session.memberToolCalls.set(spawn.memberName, spawnToolCallId);
  session.memberSpawns.set(spawn.memberName, {
    toolCallId: spawnToolCallId,
    subagentType: spawn.subagentType,
    description: spawn.description,
    toolInput: update.rawInput ?? update.input ?? update.args,
  });
}

/** Folds one team signal into the session's roster reading. */
export function observeCodebuddyTeamUpdate(
  deps: CodebuddyTeamDeps,
  session: ResidentSession,
  update: Record<string, unknown>,
): void {
  const teamUpdate = readCodebuddyTeamUpdate(update);
  if (!teamUpdate) return;
  session.team = applyCodebuddyTeamUpdate(session.team, teamUpdate);
  // The measured order can be Agent-spawn → roster snapshot, so a container
  // forwarded before its member's colour/status was known is refreshed in place.
  if (teamUpdate.type === 'member_status_change') {
    refreshCodebuddyTeamContainers(deps.activeTurns, session);
  }
  // A busy/created/member frame is real work; an idle or delete signal is the
  // end of it, so it must not move `lastActivityAt`.
  if (teamUpdate.type !== 'team_idle' && teamUpdate.type !== 'team_deleted') {
    deps.sink()?.activity(session.appSessionId);
  }
  // A live teammate is background work that outlives the lead's turn: hold a
  // `background-task` lease so the quiet-close policy cannot reap the process,
  // and release it at team_idle/deleted.
  const busy = session.team?.busy === true;
  if (busy && !session.teamLeaseHeld) {
    session.teamLeaseHeld = true;
    deps.sink()?.leaseAdded(session.appSessionId, {
      kind: 'background-task',
      id: `codebuddy-team:${session.team?.teamName ?? 'team'}`,
      since: Date.now(),
    });
  } else if (!busy && session.teamLeaseHeld) {
    session.teamLeaseHeld = false;
    deps.sink()?.leaseRemoved(session.appSessionId, 'background-task');
  }
}

/** Re-emits each spawned member's container with the roster's colour/status. */
export function refreshCodebuddyTeamContainers(
  activeTurns: Map<string, ActiveTurn>,
  session: ResidentSession,
): void {
  const active = activeTurns.get(session.appSessionId);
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
      subagent: buildCodebuddySubagent(session, {
        memberName: member.name,
        subagentType: spawn.subagentType,
        description: spawn.description,
      }, spawn.toolCallId),
    }));
  }
}

/** The tool call a member's own frame hangs under, when the frame is one. */
export function codebuddyMemberParent(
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
export function buildCodebuddySubagent(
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
