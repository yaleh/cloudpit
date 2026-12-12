import type { CodebuddyAcpLaunch } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js';
import type { CodebuddyAdvertisedModel } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import type { CodebuddyTeamState } from '@/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.js';
import type { CodebuddyLiveModeState } from '@/modules/providers/list/codebuddy/host/codebuddy-live-mode.js';
import { createCodebuddyDeniedToolResult } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import { mergeAcpAvailableCommands } from '@/modules/providers/shared/base/acp-update.js';
import type { NormalizedMessage, ProviderCommand, ProviderRuntimeWriter } from '@/shared/types.js';
import { isRecord } from '@/shared/utils.js';

/**
 * The per-session state and pure protocol readers of the CodeBuddy resident
 * host driver.
 *
 * Kept out of `codebuddy-host-driver.ts` so the driver stays inside the
 * module-size ratchet; nothing here touches a process, a socket or the driver's
 * maps — these are the shapes and the one-shot readers the driver composes.
 */

export type ActiveTurn = {
  writer: ProviderRuntimeWriter | null;
  /**
   * Whether this turn was opened on the process's own initiative.
   *
   * A turn the CLI began by itself (a teammate woke the lead) has no prompt
   * result to settle it; its terminal signal is the turn fence / `session_end`.
   * A dispatched turn keeps settling on its prompt result exactly as before.
   */
  unattended?: { runId: string; turnId: number | null };
  /** Stable identity of the turn (the block key changes per segment). */
  turnKey: string;
  blockKey: string;
  segmentSerial: number;
  providerSessionId: string | null;
  /** Resolves exactly once; a cancel and a reply race here. */
  outcome: Promise<TurnOutcome>;
  settle: (outcome: TurnOutcome) => void;
  settled: boolean;
  /** Whether this driver asked the agent to cancel this turn. */
  cancelIssued: boolean;
  /**
   * Tool calls this turn opened and has not settled, by `toolCallId` → tool
   * name. A `tool_call` adds, any `tool_result` removes, and whatever is left
   * when the turn ends is swept with a failed "no result recorded" row — so a
   * rejected, aborted or crashed turn can never leave a row Running forever.
   */
  openToolCalls: Map<string, string>;
};

/** Builds the per-turn state with its open-call set; the driver owns the maps. */
export function createActiveTurn(input: {
  writer: ProviderRuntimeWriter | null;
  turnKey: string;
  blockKey: string;
  providerSessionId: string | null;
  outcome: Promise<TurnOutcome>;
  settle: (outcome: TurnOutcome) => void;
}): ActiveTurn {
  return {
    ...input,
    segmentSerial: 1,
    settled: false,
    cancelIssued: false,
    openToolCalls: new Map(),
  };
}

/**
 * Applies one normalized frame's effect on the turn's open-tool set.
 *
 * `tool_call`/`tool_call_update` frames that still describe a tool open it; a
 * terminal update (completed/failed/error/cancelled) normalizes to a
 * `tool_result` and closes it. Called for every frame the turn forwards, so the
 * set is always the calls this turn still owes a result.
 */
export function trackToolFrames(active: ActiveTurn, messages: NormalizedMessage[]): void {
  for (const message of messages) {
    if (!message.toolId) continue;
    if (message.kind === 'tool_use') {
      active.openToolCalls.set(message.toolId, message.toolName ?? 'tool');
    } else if (message.kind === 'tool_result') {
      active.openToolCalls.delete(message.toolId);
    }
  }
}

/** The calls still open when the turn ends; drained so a sweep writes once. */
export function drainOpenToolCalls(active: ActiveTurn): Array<{ toolId: string; toolName: string }> {
  const open = [...active.openToolCalls].map(([toolId, toolName]) => ({ toolId, toolName }));
  active.openToolCalls.clear();
  return open;
}

/**
 * Settles the tool call a rejected permission named, at the decision.
 *
 * The row is addressed to the turn that owns the request, so turn 2 can never
 * inherit turn 1's denial; closing the call here also keeps the turn-end sweep
 * from writing a second row for a tool the person already answered.
 */
export function closeRejectedToolCall(
  active: ActiveTurn,
  rejected: {
    appSessionId: string;
    toolCallId: string | null;
    toolName: string;
  },
): void {
  if (!active.writer) {
    return;
  }
  if (rejected.toolCallId) {
    active.openToolCalls.delete(rejected.toolCallId);
  }
  active.writer.send(createCodebuddyDeniedToolResult({
    sessionId: rejected.appSessionId,
    toolCallId: rejected.toolCallId,
    toolName: rejected.toolName,
  }));
}

export type TurnOutcome = {
  stopReason: string | null;
  /** `_meta["codebuddy.ai/outcome"]`; separates a permission reject from a cancel. */
  outcome: string | null;
  /**
   * The terminal failure, if any. `code` is the machine-readable reason when the
   * driver has one (an idle timeout must be readable from the UI, not only from
   * the sentence), so the error frame can carry it beside the message.
   */
  error: { message: string; code?: string } | null;
  cancelledByUser: boolean;
};

export type ReplayState = {
  active: boolean;
  totalItems: number | null;
  messages: NormalizedMessage[];
};

export type CodebuddyReplayReading = {
  totalItems: number | null;
  messages: NormalizedMessage[];
};

export type CodebuddyResidentSessionReading = {
  appSessionId: string;
  hostId: string | null;
  pid: number | null;
  sessionId: string | null;
  busy: boolean;
  lastStopReason: string | null;
  lastOutcome: string | null;
  availableCommands: ProviderCommand[] | null;
  replayedMessages: number;
  /** The model this conversation's resident turns last put it on, or null. */
  modelId: string | null;
  /**
   * The mode the ACP runtime last reported it holds (the authority), or null.
   *
   * `modeId` is kept beside it because the `permission_mode` frame carries both
   * halves; CodeBuddy uses one vocabulary for the ACP id and the app's word, so
   * the two readings are equal here.
   */
  permissionMode: string | null;
  modeId: string | null;
  /** The team this session leads, or null once it has none. */
  team: CodebuddyTeamState | null;
};

export type ResidentSession = CodebuddyLiveModeState & {
  appSessionId: string;
  hostId: string;
  sessionId: string | null;
  cwd: string;
  /** Whether this process has been told about `sessionId`. */
  loaded: boolean;
  /** True between a `session/load` request and its reply (identity adoption). */
  loading: boolean;
  /** Resolves when an inbound envelope names the conversation being loaded. */
  identityResolve: (() => void) | null;
  turnSerial: number;
  lastStopReason: string | null;
  lastOutcome: string | null;
  availableCommands: ProviderCommand[] | null;
  /** The model a turn selected via `set_model`; null until one did. */
  modelId: string | null;
  /** The model catalog the last `session/new`/`session/load` reply advertised. */
  availableModels: CodebuddyAdvertisedModel[] | null;
  /** The model the last reply reported as current (the fallback target). */
  advertisedCurrentModelId: string | null;
  replay: ReplayState | null;
  lastReplay: CodebuddyReplayReading;
  /** The team this conversation leads, folded from its `teamUpdate` frames. */
  team: CodebuddyTeamState | null;
  /**
   * The member nickname → `Agent` toolCallId map.
   *
   * A member's own frames name the nickname, not the container; this map is the
   * join that lets them hang under the tool call that spawned them.
   */
  memberToolCalls: Map<string, string>;
  /**
   * The spawn facts per member nickname, so a later roster snapshot can refresh
   * the container header (colour/status) without re-reading the spawn frame.
   */
  memberSpawns: Map<string, {
    toolCallId: string;
    subagentType: string | null;
    description: string | null;
    toolInput: unknown;
  }>;
  /**
   * Who to report an unattended turn to, and what to call the session.
   *
   * Captured from the last dispatched turn's writer/options because by the time
   * a teammate wakes the lead the round is gone.
   */
  lastUserId: string | number | null;
  lastSessionName: string | null;
  /** Whether this session holds the team's background-work lease. */
  teamLeaseHeld: boolean;
};

export type PendingLaunch = {
  providerSessionId: string | null;
  launch: CodebuddyAcpLaunch;
  cwd: string;
};

export function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Creates the row `bind` records for one app session. */
export function createResidentSession(input: {
  appSessionId: string;
  hostId: string;
  sessionId: string | null;
  cwd: string;
}): ResidentSession {
  return {
    appSessionId: input.appSessionId,
    hostId: input.hostId,
    sessionId: input.sessionId,
    cwd: input.cwd,
    loaded: false,
    loading: false,
    identityResolve: null,
    turnSerial: 0,
    lastStopReason: null,
    lastOutcome: null,
    availableCommands: null,
    modelId: null,
    availableModels: null,
    advertisedCurrentModelId: null,
    permissionMode: null,
    modeConfirmSerial: 0,
    modeWaiter: null,
    replay: null,
    lastReplay: { totalItems: null, messages: [] },
    team: null,
    memberToolCalls: new Map(),
    memberSpawns: new Map(),
    lastUserId: null,
    lastSessionName: null,
    teamLeaseHeld: false,
  };
}

/**
 * The de-duplicated union of the commands every bound resident session
 * advertised.
 *
 * ACP sends `available_commands_update` once per conversation, right after the
 * `session/new` reply, so the same command is physically advertised by every
 * open session. The composer asks one question and wants one row per name; a
 * session that has not answered yet (`null`) contributes nothing and is never
 * an error. `sessionId` narrows the answer to one resident conversation, which
 * is how a per-session menu is served.
 */
export function readCodebuddyAvailableCommandsUnion(
  readings: ReadonlyArray<{ appSessionId: string; commands: ProviderCommand[] | null }>,
  sessionId?: string,
): ProviderCommand[] {
  return mergeAcpAvailableCommands(readings, sessionId);
}

/** Settles one turn exactly once (a cancel and a reply race here). */
export function settleTurn(active: ActiveTurn, outcome: TurnOutcome): void {
  if (active.settled) {
    return;
  }
  active.settled = true;
  active.settle(outcome);
}

/** Reads the session id off one `session/update` envelope. */
export function readUpdateSessionId(params: unknown): string | undefined {
  if (!isRecord(params)) return undefined;
  return typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : undefined;
}

/** Reads the `session/update` body off one notification envelope. */
export function readUpdateBody(params: unknown): Record<string, unknown> | null {
  if (!isRecord(params) || !isRecord(params.update)) return null;
  return params.update as Record<string, unknown>;
}

/** Reads `_meta["codebuddy.ai/outcome"]` from a prompt result. */
export function readPromptOutcome(result: unknown): string | null {
  if (!isRecord(result) || !isRecord(result._meta)) return null;
  const outcome = result._meta['codebuddy.ai/outcome'];
  return typeof outcome === 'string' && outcome ? outcome : null;
}

/** Reads the provider-native id a `session/new` reply names. */
export function readSessionResultId(result: unknown): string | null {
  return isRecord(result) && typeof result.sessionId === 'string' && result.sessionId
    ? result.sessionId
    : null;
}

/**
 * Resolves the session one update belongs to.
 *
 * A `session/load` reply omits `sessionId`, so during a load the driver adopts
 * the first id the envelope names for the one session on that host; outside a
 * load, ids match the one recorded from `session/new`.
 */
export function resolveCodebuddyUpdateSession(
  sessions: Iterable<ResidentSession>,
  hostId: string,
  providerSessionId: string | undefined,
): ResidentSession | null {
  const onHost = [...sessions].filter((session) => session.hostId === hostId);
  if (providerSessionId) {
    const byId = onHost.find((session) => session.sessionId === providerSessionId);
    if (byId) {
      byId.identityResolve?.();
      return byId;
    }
  }
  const adoptable = onHost.filter(
    (session) => session.loading || session.sessionId === null,
  );
  if (adoptable.length === 1) {
    const session = adoptable[0];
    if (providerSessionId) {
      session.sessionId = providerSessionId;
    }
    session.identityResolve?.();
    return session;
  }
  return null;
}

/**
 * The app session that owns one ACP permission request.
 *
 * ACP names the session on every measured request; a request that omits it
 * still has exactly one owner on a `multiplexedHost=false` host.
 */
export function findCodebuddySessionForPermission(
  sessions: Iterable<ResidentSession>,
  providerSessionId: string | undefined,
  hostId: string,
): string | null {
  const onHost = [...sessions].filter((session) => session.hostId === hostId);
  const exact = providerSessionId
    ? onHost.find((session) => session.sessionId === providerSessionId)
    : undefined;
  const owner = exact ?? (onHost.length === 1 ? onHost[0] : undefined);
  return owner?.appSessionId ?? null;
}
