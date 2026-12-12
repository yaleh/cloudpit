/**
 * The Agent Teams wire vocabulary Cloudpit consumes (Phase 1 observation and
 * Phase 2 turn fences).
 *
 * Measured from the shipped `@tencent-ai/codebuddy-code` 2.190.0 sources
 * (`AcpTeamBridge`, `DetachedSseBridge`, `InFlightTurnTracker`):
 *
 *   · `session_info_update._meta["codebuddy.ai/teamUpdate"]` carries
 *     `{type, teamName, members?, isAutoTeam?, hasLiveMembers?}` with
 *     `TeamMemberStatus` rows.
 *   · `_meta["codebuddy.ai/memberEvent"]` = the teammate nickname, and
 *     `_meta["codebuddy.ai/parentToolCallId"]` = an explicit parent call.
 *   · `_meta["codebuddy.ai/turn"] = {phase, turnId, promptId?}` fences a turn
 *     the process started by itself; `session_end` closes it.
 *   · `<teammate-message teammate_id summary>` envelopes are the lead's inbox.
 *   · `toolCall._meta` names `isTeamMember`/`memberName`/`agentColor`.
 *
 * The readers are pure and live in `acp/` beside the normalizer that consumes
 * them, so the wire vocabulary points one way (root → host → acp).
 */

/* -------------------------------------------------------------------------- */
/* Team protocol readings (Phase 1)                                           */
/* -------------------------------------------------------------------------- */

/** The one update kind CodeBuddy puts every team signal on. */
const TEAM_UPDATE_KIND = 'session_info_update';

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** The closed set of `codebuddy.ai/teamUpdate.type` values (2.190.0 schema). */
export const CODEBUDDY_TEAM_UPDATE_TYPES = [
  'team_created',
  'team_deleted',
  'member_status_change',
  'team_idle',
  'team_busy',
] as const;

export type CodebuddyTeamUpdateType = (typeof CODEBUDDY_TEAM_UPDATE_TYPES)[number];

/** One row of `TeamMemberStatus` (2.190.0 ACP schema). */
export type CodebuddyTeamMemberStatus = {
  name: string;
  agentType: string | null;
  color: string | null;
  description: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'killed';
  taskId: string | null;
  sessionId: string | null;
};

/** One decoded `codebuddy.ai/teamUpdate` frame. */
export type CodebuddyTeamUpdate = {
  type: CodebuddyTeamUpdateType;
  teamName: string | null;
  members: CodebuddyTeamMemberStatus[] | null;
  isAutoTeam: boolean | null;
  hasLiveMembers: boolean | null;
};

/**
 * The team state one resident session carries.
 *
 * `members` is the roster snapshot the last `member_status_change` carried;
 * `busy` is the last `team_busy`/`team_idle` signal. Both are readings, never
 * inferences: the dock's busy flag reads `busy`, and a `member_status_change`
 * with live members counts as busy until the CLI says otherwise.
 */
export type CodebuddyTeamState = {
  teamName: string;
  isAutoTeam: boolean;
  members: CodebuddyTeamMemberStatus[];
  hasLiveMembers: boolean;
  busy: boolean;
};

function readTeamMember(value: unknown): CodebuddyTeamMemberStatus | null {
  const record = readRecord(value);
  if (!record) return null;
  const name = readNonEmptyString(record.name);
  if (!name) return null;
  const rawStatus = readNonEmptyString(record.status);
  const status = rawStatus === 'pending' || rawStatus === 'running'
    || rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'killed'
    ? rawStatus
    : 'running';
  return {
    name,
    agentType: readNonEmptyString(record.agentType),
    color: readNonEmptyString(record.color),
    description: readNonEmptyString(record.description),
    status,
    taskId: readNonEmptyString(record.taskId),
    sessionId: readNonEmptyString(record.sessionId),
  };
}

/**
 * Decodes `_meta["codebuddy.ai/teamUpdate"]` from one `session/update`.
 *
 * The frame is a `session_info_update` with no title: before this reading it
 * normalized to nothing and the team was invisible. `null` means "not a team
 * frame" (or a type this build does not know), so the driver can call it for
 * every update.
 */
export function readCodebuddyTeamUpdate(
  update: Record<string, unknown>,
): CodebuddyTeamUpdate | null {
  if (update.sessionUpdate !== TEAM_UPDATE_KIND) return null;
  const meta = readRecord(update._meta);
  const body = meta ? readRecord(meta['codebuddy.ai/teamUpdate']) : null;
  if (!body) return null;
  const type = readNonEmptyString(body.type);
  if (!type || !(CODEBUDDY_TEAM_UPDATE_TYPES as readonly string[]).includes(type)) {
    return null;
  }
  const rawMembers = Array.isArray(body.members) ? body.members : null;
  return {
    type: type as CodebuddyTeamUpdateType,
    teamName: readNonEmptyString(body.teamName),
    members: rawMembers
      ? rawMembers.map(readTeamMember).filter((member): member is CodebuddyTeamMemberStatus => Boolean(member))
      : null,
    isAutoTeam: readBoolean(body.isAutoTeam),
    hasLiveMembers: readBoolean(body.hasLiveMembers),
  };
}

/**
 * Folds one team signal into the session's roster reading.
 *
 * Pure: returns the next state rather than mutating the caller's. A
 * `team_deleted` is the only signal that clears the roster (null); every other
 * signal either replaces the member snapshot or moves the busy flag. A frame
 * that only says `team_busy` keeps the last roster, which is what lets the dock
 * stay busy while members are working.
 */
export function applyCodebuddyTeamUpdate(
  previous: CodebuddyTeamState | null,
  update: CodebuddyTeamUpdate,
): CodebuddyTeamState | null {
  if (update.type === 'team_deleted') {
    return null;
  }
  const teamName = update.teamName ?? previous?.teamName ?? null;
  if (!teamName) {
    return previous;
  }
  const sameTeam = previous?.teamName === teamName;
  const members = update.members
    ?? (sameTeam ? previous?.members ?? [] : []);
  const isAutoTeam = update.isAutoTeam ?? (sameTeam ? previous?.isAutoTeam ?? false : false);
  const hasLiveMembers = update.hasLiveMembers
    ?? members.some((member) => member.status === 'pending' || member.status === 'running');
  const busy = update.type === 'team_busy'
    ? true
    : update.type === 'team_idle'
      ? false
      // A roster change with live members is work in flight even before the
      // dedicated busy signal lands.
      : update.type === 'member_status_change'
        ? hasLiveMembers
        : (sameTeam ? previous?.busy ?? false : false);
  return { teamName, isAutoTeam, members, hasLiveMembers, busy };
}

/* -------------------------------------------------------------------------- */
/* Turn fence (Phase 2)                                                       */
/* -------------------------------------------------------------------------- */

/** One `_meta["codebuddy.ai/turn"]` reading. */
export type CodebuddyTurnFence = {
  phase: 'started' | 'ended';
  turnId: number | null;
  promptId: string | null;
  /** True when the terminal signal was the `session_end` update, not a fence. */
  sessionEnd: boolean;
};

/**
 * Decodes the turn fence CodeBuddy emits around a turn nobody dispatched.
 *
 * Two measured shapes carry it: `session_info_update` with
 * `_meta["codebuddy.ai/turn"] = {phase, turnId, promptId?}` (the prompt id also
 * rides `_meta["codebuddy.ai/conversationRequestId"]`), and the `session_end`
 * update that closes the conversation's turn when no prompt result will ever
 * answer an unattended run.
 */
export function readCodebuddyTurnFence(
  update: Record<string, unknown>,
): CodebuddyTurnFence | null {
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
  if (kind === 'session_end') {
    return { phase: 'ended', turnId: null, promptId: null, sessionEnd: true };
  }
  const meta = readRecord(update._meta);
  const fence = meta ? readRecord(meta['codebuddy.ai/turn']) : null;
  if (!fence) return null;
  const phase = fence.phase === 'started' ? 'started' : fence.phase === 'ended' ? 'ended' : null;
  if (!phase) return null;
  return {
    phase,
    turnId: typeof fence.turnId === 'number' ? fence.turnId : null,
    promptId: readNonEmptyString(fence.promptId)
      ?? readNonEmptyString(meta?.['codebuddy.ai/conversationRequestId']),
    sessionEnd: false,
  };
}

/* -------------------------------------------------------------------------- */
/* Agent phase (Phase 2 fallback)                                             */
/* -------------------------------------------------------------------------- */

/**
 * The `codebuddy.ai/agentPhase.phase` word, when the frame carries one.
 *
 * Measured on the real 2.190.0 wire: a turn the process starts by itself emits
 * `preparing → model_requesting → model_streaming → model_done → tool_executing…
 * → idle` on the lead's session even when the build emits no
 * `codebuddy.ai/turn` fence. `idle` is the terminal word; every other word means
 * a turn is running. Reading it is what lets the host open/settle an unattended
 * run against the real build, while the fence remains the primary signal.
 */
export function readCodebuddyAgentPhase(
  update: Record<string, unknown>,
): string | null {
  if (update.sessionUpdate !== TEAM_UPDATE_KIND) return null;
  const meta = readRecord(update._meta);
  const phase = meta ? readRecord(meta['codebuddy.ai/agentPhase']) : null;
  return phase ? readNonEmptyString(phase.phase) : null;
}

/* -------------------------------------------------------------------------- */
/* Member events (Phase 1)                                                    */
/* -------------------------------------------------------------------------- */

/** The member attribution one forwarded frame carries. */
export type CodebuddyMemberEvent = {
  /** The teammate whose work this frame is; `codebuddy.ai/memberEvent`. */
  memberName: string | null;
  /** The explicit parent tool call; `codebuddy.ai/parentToolCallId`. */
  parentToolCallId: string | null;
  /** The member transcript row; `codebuddy.ai/memberHistoryItemId`. */
  historyItemId: string | null;
};

/**
 * Reads the teammate marker a member frame carries.
 *
 * Cloudpit's live fold groups rows by `parentToolUseId`; this reading is what
 * lets the driver stamp that parent on a teammate's tool/text/thinking frames
 * instead of letting them draw as the lead's own work. `null` means the frame
 * came off the lead's own path.
 */
export function readCodebuddyMemberEvent(
  update: Record<string, unknown>,
): CodebuddyMemberEvent | null {
  const meta = readRecord(update._meta);
  if (!meta) return null;
  const memberName = readNonEmptyString(meta['codebuddy.ai/memberEvent']);
  const parentToolCallId = readNonEmptyString(meta['codebuddy.ai/parentToolCallId']);
  const historyItemId = readNonEmptyString(meta['codebuddy.ai/memberHistoryItemId']);
  if (!memberName && !parentToolCallId && !historyItemId) return null;
  return { memberName, parentToolCallId, historyItemId };
}

/* -------------------------------------------------------------------------- */
/* Agent spawn (Phase 1)                                                      */
/* -------------------------------------------------------------------------- */

/** One `Agent` tool call that spawned a team member. */
export type CodebuddyAgentSpawn = {
  memberName: string | null;
  subagentType: string | null;
  description: string | null;
};

/**
 * Reads the team member an `Agent` tool call spawns.
 *
 * The measured frame carries `_meta["codebuddy.ai/memberName"]` (the nickname),
 * `codebuddy.ai/subagentType` and `codebuddy.ai/description`. The member's own
 * frames name the same nickname in `memberEvent`, which is the join key the
 * driver uses to hang them under this container.
 */
export function readCodebuddyAgentSpawn(
  update: Record<string, unknown>,
): CodebuddyAgentSpawn | null {
  if (update.sessionUpdate !== 'tool_call') return null;
  const meta = readRecord(update._meta);
  if (!meta) return null;
  const memberName = readNonEmptyString(meta['codebuddy.ai/memberName']);
  if (!memberName) return null;
  return {
    memberName,
    subagentType: readNonEmptyString(meta['codebuddy.ai/subagentType']),
    description: readNonEmptyString(meta['codebuddy.ai/description']),
  };
}

/* -------------------------------------------------------------------------- */
/* Teammate message envelopes (Phase 1)                                       */
/* -------------------------------------------------------------------------- */

/** One decoded `<teammate-message …>` user chunk. */
export type CodebuddyTeammateMessage = {
  /** The teammate id the envelope names; the lead's inbox sender. */
  from: string;
  summary: string | null;
  /** The prose the teammate sent (payload `text`, else the raw inner body). */
  content: string;
};

/** The inner body of the envelope, or null when this is not one. */
function readTeammateMessageInner(text: string): string | null {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('<teammate-message')) return null;
  const close = trimmed.lastIndexOf('</teammate-message>');
  if (close < 0) return null;
  const open = trimmed.indexOf('>');
  if (open < 0 || open > close) return null;
  return trimmed.slice(open + 1, close).trim();
}

function readEnvelopeAttribute(head: string, name: string): string | null {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(head);
  return match ? match[1] : null;
}

/**
 * Reads a `<teammate-message teammate_id="…" summary="…">` user chunk.
 *
 * A teammate waking the lead writes its message into the lead's inbox as a
 * user chunk. Rendered as a person's turn it would be indistinguishable from
 * something the reader typed, so the normalizer marks it with the sender and
 * summary instead. The payload is JSON when the envelope was produced by the
 * agent-home formatter (`{text, summary?}`), and falls back to the raw inner
 * body when a build sends plain prose.
 */
export function parseCodebuddyTeammateMessage(text: string): CodebuddyTeammateMessage | null {
  const inner = readTeammateMessageInner(text);
  if (inner === null) return null;
  const head = text.trimStart().slice(0, text.trimStart().indexOf('>'));
  const from = readEnvelopeAttribute(head, 'teammate_id')
    ?? readEnvelopeAttribute(head, 'teammate_name')
    ?? 'teammate';
  let summary = readEnvelopeAttribute(head, 'summary');
  let content = inner;
  if (inner.startsWith('{')) {
    try {
      const payload = readRecord(JSON.parse(inner));
      if (payload) {
        const payloadText = typeof payload.text === 'string' ? payload.text.trim() : '';
        if (payloadText) content = payloadText;
        if (!summary && typeof payload.summary === 'string' && payload.summary.trim()) {
          summary = payload.summary.trim();
        }
      }
    } catch {
      // Not the JSON payload form: the raw body is the message.
    }
  }
  if (!content.trim()) return null;
  return { from, summary, content };
}

/* -------------------------------------------------------------------------- */
/* Teammate transcripts (Phase 1)                                             */
/* -------------------------------------------------------------------------- */

/**
 * Whether one transcript is a teammate's own conversation.
 *
 * The member's session-meta states one of three markers: `parentSessionId`
 * (it belongs to a parent conversation), `isTeamMember === true`, or a
 * `teamContext` object. Indexing such a file would put every worker in the
 * sidebar as if it were a separate conversation; the lead's transcript already
 * forwards the member's frames, so the file is redundant.
 */
export function isCodebuddyTeammateTranscript(rows: ReadonlyArray<unknown>): boolean {
  for (const row of rows) {
    const record = readRecord(row);
    if (!record || record.type !== 'session-meta') continue;
    const meta = readRecord(record.meta);
    if (!meta) continue;
    if (readNonEmptyString(meta.parentSessionId)) return true;
    if (meta.isTeamMember === true) return true;
    if (meta.teamContext !== undefined && meta.teamContext !== null) return true;
  }
  return false;
}
