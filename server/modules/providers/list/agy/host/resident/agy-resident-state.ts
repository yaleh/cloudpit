/**
 * Per-session resident state for the agy ACP driver.
 *
 * One app session owns one `agy acp` process, so every fact here is keyed by
 * the app session id and belongs to that process: the provider-native ACP
 * session id, the turn in flight, the commands the ACP server advertised, and
 * the lease the manager is holding. This module is a data shape plus
 * constructors — no process, no I/O — so a criterion can read the state without
 * a running CLI.
 */

import type { NormalizedMessage, ProviderCommand } from '@/shared/types.js';

import { mergeAcpAvailableCommands } from '@/modules/providers/shared/base/acp-update.js';

import { agyPermissionModeFromId } from './agy-resident-launch.js';

/**
 * Why a turn failed: the human sentence plus the provider's machine-readable
 * fields, when the failure carried them.
 *
 * The runtime error already knows the distinction a flattened `message` loses
 * (an `AppError`'s `code`, `statusCode` and `details` — the last of which names
 * *which* agy ACP timeout window fired). Carrying the whole failure through
 * turn settlement is what lets the driver emit that to the `kind: error` frame
 * instead of replaying only the sentence.
 */
export type AgyTurnFailure = {
  /** The human-readable sentence (`Error.message`). */
  message: string;
  /** The stable machine-readable code, when the failure was an `AppError`. */
  code?: string;
  /** The HTTP-equivalent status, when the failure was an `AppError`. */
  statusCode?: number;
  /** Structured readings the failure carried (e.g. a timeout's mode/windows). */
  details?: unknown;
};

/** How one dispatched turn settled. */
export type AgyTurnOutcome = {
  /** The `session/prompt` reply's `stopReason`, or null when the turn failed first. */
  stopReason: string | null;
  /** Set when the turn ended on a protocol/process failure rather than a reply. */
  error: AgyTurnFailure | null;
};

/** A tool call this turn opened and whose result has not arrived yet. */
export type AgyOpenToolCall = {
  /** The `toolCallId` the provider sent; the result must address the same id. */
  toolId: string;
  /** The provider's tool name, when the call frame carried one. */
  toolName?: string;
};

/** The turn currently in flight on one session. */
export type AgyPendingTurn = {
  /** Unique per turn of this driver instance; also the stream block's identity. */
  blockKey: string;
  promise: Promise<AgyTurnOutcome>;
  resolve: (outcome: AgyTurnOutcome) => void;
  /**
   * The calls this turn opened and has not settled.
   *
   * ACP can stop a turn between `tool_call` and `tool_call_update` (abort,
   * timeout, process exit), and the agent will never answer that id. The set is
   * per turn, so a late frame from one turn can never close another turn's call,
   * and the driver drains it once at turn end to write the missing results.
   */
  openToolCalls: Map<string, AgyOpenToolCall>;
};

/** One model id the live ACP session advertises it will accept. */
export type AgyAdvertisedModel = {
  /** The id `session/set_model` accepts (the catalog's `modelId`). */
  id: string;
  /** The human label the ACP server advertised, when it sent one. */
  name?: string;
};

export type AgyResidentSession = {
  appSessionId: string;
  /** The manager's host id this session is bound to. */
  hostId: string;
  /** The provider-native ACP session id, once `session/new` or a restore supplied it. */
  sessionId: string | null;
  /**
   * Whether this process has created or loaded `sessionId`.
   *
   * A restored row carries an id this process has never spoken to; ACP requires
   * `session/load` before a prompt on it. False after `bind`, true after either
   * verb succeeds.
   */
  providerSessionLoaded: boolean;
  /** The working directory the agent lives in; fixed for the process's lifetime. */
  cwd: string;
  /** Which model the live session is set to, so a turn only reconfigures on change. */
  modelId: string | null;
  /**
   * Which ACP mode the live session is in, as the server reported it.
   *
   * Seeded from `session/new`/`session/load`'s `modes.currentModeId` and kept
   * current by `current_mode_update`/`config_option_update`. It is the
   * deduplication key for `session/set_mode` (a turn that asks for the mode the
   * session is already in sends nothing) and the source of the live-mode
   * warning the page shows when its recorded mode disagrees with the runtime.
   */
  modeId: string | null;
  /**
   * The app permission mode this session's turns run under, as the dispatcher
   * resolved it (`bypassPermissions` / `acceptEdits` / `default` / `plan`).
   *
   * `modeId` is the ACP conversation's own mode and has no id for
   * `bypassPermissions`; this field is what the broker's auto-allow and the
   * `permission_mode` status frame read. Null until the first turn resolves it.
   */
  permissionMode: string | null;
  /**
   * The model ids the live ACP session advertised, captured from
   * `session/new`/`session/load`, or `null` when the reply omitted the field.
   *
   * This is the authority at dispatch time: an id that is not here is never
   * handed to `session/set_model`, which answers `-32602 Unknown model ID`.
   */
  availableModels: AgyAdvertisedModel[] | null;
  /** The turn in flight, or null. ACP itself is one prompt at a time. */
  pending: AgyPendingTurn | null;
  /**
   * The cancellation the agent is still completing, or null when the
   * conversation is free to accept a new prompt.
   *
   * A turn that timed out is settled locally at once (the driver must report
   * the failure), but the agent may still be unwinding it. ACP refuses a
   * prompt sent in that window ("the running prompt is being cancelled"), so
   * the next dispatch waits for this promise — resolved by the abandoned
   * prompt's own `cancelled` reply, or by a bounded fallback window.
   */
  cancelling: Promise<void> | null;
  /** Serial for the per-turn stream block key. */
  turnSerial: number;
  /** The `turn` lease this session currently holds, or null. */
  turnLeaseRunId: string | null;
  /** The last `stopReason` observed, for the criterion's reading. */
  lastStopReason: string | null;
  /**
   * The slash commands the ACP server advertised for this conversation.
   *
   * `null` until an `available_commands_update` frame arrives; the frame comes
   * right after `session/new`/`session/load`, so it is usually populated before
   * the first turn starts. It is provider data, not a transcript fact.
   */
  availableCommands: ProviderCommand[] | null;
};

/**
 * The session row a replacement host adopts for one app session.
 *
 * A row can outlive the process that owned it: the resident `agy acp` process was
 * killed, so the manager reported the host exited while the app session still
 * names the same provider conversation. The replacement has never spoken to that
 * conversation, so it must `session/load` before prompting — leaving
 * `providerSessionLoaded` set made it skip the load and prompt a stranger, which
 * the real ACP server answers `Session not found`.
 *
 * The provider session id is deliberately preserved, never cleared: a fresh
 * conversation would silently swap the app session's history for an empty one.
 * Only the process-scoped fact is reset.
 */
export function adoptAgyResidentSession(
  sessions: Map<string, AgyResidentSession>,
  input: { appSessionId: string; hostId: string; sessionId?: string | null; cwd: string },
): AgyResidentSession {
  const existing = sessions.get(input.appSessionId);
  if (existing) {
    if (existing.hostId !== input.hostId) {
      existing.hostId = input.hostId;
      existing.cwd = input.cwd;
      existing.providerSessionLoaded = false;
    }
    return existing;
  }
  const created = createAgyResidentSession(input);
  sessions.set(input.appSessionId, created);
  return created;
}

/**
 * Records that the process owning this session is gone.
 *
 * `providerSessionLoaded` is a fact about a process, so it dies with one. The
 * session id stays: the replacement must restore the same conversation, and a
 * cleared id would silently trade the history for an empty one.
 */
export function markAgyProcessExited(session: AgyResidentSession): void {
  session.providerSessionLoaded = false;
}

/** Builds one session's state with no turn in flight. */
export function createAgyResidentSession(input: {
  appSessionId: string;
  hostId: string;
  sessionId?: string | null;
  cwd: string;
}): AgyResidentSession {
  return {
    appSessionId: input.appSessionId,
    hostId: input.hostId,
    sessionId: input.sessionId ?? null,
    providerSessionLoaded: false,
    cwd: input.cwd,
    modelId: null,
    modeId: null,
    permissionMode: null,
    availableModels: null,
    pending: null,
    cancelling: null,
    turnSerial: 0,
    turnLeaseRunId: null,
    lastStopReason: null,
    availableCommands: null,
  };
}

/**
 * The resident session that owns one provider-native ACP id, or null.
 *
 * Kept here rather than in the driver so the lookup is a pure read over the
 * driver's own map: the driver keeps the map, this answers without touching a
 * process, and a criterion can drive the same lookup over plain state objects.
 */
export function findAgyResidentSession(
  sessions: Iterable<AgyResidentSession>,
  providerSessionId: string | undefined,
): AgyResidentSession | null {
  if (!providerSessionId) {
    return null;
  }
  for (const session of sessions) {
    if (session.sessionId === providerSessionId) {
      return session;
    }
  }
  return null;
}

/**
 * The single session on this host whose ACP id has not been adopted yet, or null.
 *
 * `multiplexedHost: false`: one `agy acp` process carries exactly one
 * conversation. A control frame (`available_commands_update`,
 * `current_mode_update`, `config_option_update`) can arrive in the SAME stdout
 * chunk as the `session/new` reply that names its session. Readline dispatches
 * every line of that chunk synchronously, before the reply promise's
 * continuation writes `session.sessionId`; the frame therefore names an id no
 * resident session matches yet. On a one-session host the lone unadopted
 * binding is unambiguously the frame's owner — no chunk-timing bet is needed.
 *
 * Exactly one candidate is required. Zero means there is nothing to attribute;
 * two or more would turn attribution into a guess, so the frame is dropped
 * rather than written to the wrong conversation.
 */
export function findAgyUnadoptedHostSession(
  sessions: Iterable<AgyResidentSession>,
  hostId: string,
): AgyResidentSession | null {
  let candidate: AgyResidentSession | null = null;
  for (const session of sessions) {
    if (session.hostId !== hostId || session.sessionId !== null) {
      continue;
    }
    if (candidate) {
      return null;
    }
    candidate = session;
  }
  return candidate;
}

/** What one resident session reads as, including the pid its host's connection reports. */
export type AgyResidentSessionReading = {
  hostId: string;
  pid: number | null;
  sessionId: string | null;
  /** The model the live ACP session was last set to (after the built-in fallback guard). */
  modelId: string | null;
  /** The ACP mode id the live session reports, or null when the server stated none. */
  modeId: string | null;
  /**
   * The effective app permission mode (the dispatcher's resolution), or the
   * projected ACP mode when no turn has resolved one yet.
   */
  permissionMode: string | null;
  lastStopReason: string | null;
  /** The commands the ACP server advertised for this conversation, or null. */
  availableCommands: ProviderCommand[] | null;
  /** The model ids the live ACP session advertised, or null when the reply omitted them. */
  availableModels: AgyAdvertisedModel[] | null;
  busy: boolean;
  /** Whether a timed-out/cancelled turn is still being unwound by the agent. */
  cancelling: boolean;
};

/** Projects one session's state; the pid comes from the driver's connection map. */
export function readAgyResidentSessionSnapshot(
  session: AgyResidentSession,
  pid: number | null,
): AgyResidentSessionReading {
  return {
    hostId: session.hostId,
    pid,
    sessionId: session.sessionId,
    modelId: session.modelId,
    modeId: session.modeId,
    permissionMode:
      session.permissionMode ?? (session.modeId ? agyPermissionModeFromId(session.modeId) : null),
    lastStopReason: session.lastStopReason,
    availableCommands: session.availableCommands,
    availableModels: session.availableModels,
    busy: session.pending !== null,
    cancelling: session.cancelling !== null,
  };
}

/** Records the commands the ACP server advertised for this conversation. */
export function setAgyAvailableCommands(
  session: AgyResidentSession,
  commands: ProviderCommand[],
): void {
  session.availableCommands = commands;
}

/**
 * Records the mode the live ACP session reports and answers whether it changed.
 *
 * The server is the authority here: `session/set_mode` is answered with an
 * empty result and the real mode arrives in a `current_mode_update` (or inside a
 * `config_option_update`'s mode option). `true` means this reading moved the
 * driver's view of the session, which is the fact the live-mode frame forwards.
 */
export function setAgyLiveMode(session: AgyResidentSession, modeId: string): boolean {
  if (session.modeId === modeId) {
    return false;
  }
  session.modeId = modeId;
  // `bypassPermissions` is app-level policy with no ACP id; the conversation it
  // drives stays in `default`, so a live `default` reading must not overwrite
  // the mode the page shows (that would be the false-mismatch warning the
  // criterion forbids). In every other mode the runtime's report IS the app
  // mode, which is what the mismatch warning is for.
  if (session.permissionMode !== 'bypassPermissions') {
    session.permissionMode = agyPermissionModeFromId(modeId);
  }
  return true;
}

/**
 * Merges the commands every resident session advertised into one slash-menu
 * list, optionally narrowed to one app session.
 *
 * Commands are de-duplicated by `name` with the first resident session winning,
 * because the same runtime command (agy's `swarm` is advertised by three skill
 * directories) must appear once in the composer. A session with no reading yet
 * contributes nothing rather than hiding another session's answer.
 */
export function readAgyAvailableCommandsUnion(
  readings: ReadonlyArray<{ appSessionId: string; commands: ProviderCommand[] | null }>,
  sessionId?: string,
): ProviderCommand[] {
  return mergeAcpAvailableCommands(readings, sessionId);
}

/** Starts one turn and returns the promise its settlement resolves. */
export function beginAgyTurn(
  session: AgyResidentSession,
  blockKey: string,
): { pending: AgyPendingTurn; outcome: Promise<AgyTurnOutcome> } {
  let resolve!: (outcome: AgyTurnOutcome) => void;
  const promise = new Promise<AgyTurnOutcome>((settle) => {
    resolve = settle;
  });
  const pending: AgyPendingTurn = { blockKey, promise, resolve, openToolCalls: new Map() };
  session.pending = pending;
  return { pending, outcome: promise };
}

/**
 * Applies one normalized tool frame to the turn's open-call set.
 *
 * A `tool_use` opens the call; any `tool_result` for the same id closes it. The
 * two rows are emitted by the normalization layer, so this is the single place
 * that knows the open set follows them — including a terminal `tool_call` frame
 * that produces its own result immediately (open then close in one turn).
 * `null` (no turn in flight) is a no-op: a frame that arrives after settlement
 * belongs to no turn and must not reopen one.
 */
export function trackAgyToolFrame(
  turn: AgyPendingTurn | null | undefined,
  message: NormalizedMessage,
): void {
  if (!turn || !message.toolId) {
    return;
  }
  if (message.kind === 'tool_use') {
    turn.openToolCalls.set(message.toolId, {
      toolId: message.toolId,
      ...(message.toolName ? { toolName: message.toolName } : {}),
    });
  } else if (message.kind === 'tool_result') {
    turn.openToolCalls.delete(message.toolId);
  }
}

/**
 * Takes the calls still open when a turn ends, leaving the set empty.
 *
 * Draining is deliberate: the driver writes one result per returned call, and a
 * second drain (a late settle path) must not write the same result twice.
 */
export function drainAgyOpenToolCalls(
  turn: AgyPendingTurn | null | undefined,
): AgyOpenToolCall[] {
  if (!turn) {
    return [];
  }
  const open = [...turn.openToolCalls.values()];
  turn.openToolCalls.clear();
  return open;
}

/**
 * Settles the turn in flight, at most once.
 *
 * Every path that can end a turn — a prompt reply, a cancel that the agent
 * answered, a close, a process exit — funnels here so the lease is released
 * exactly once and a second settle cannot overwrite the first outcome.
 */
export function settleAgyTurn(session: AgyResidentSession, outcome: AgyTurnOutcome): void {
  const pending = session.pending;
  // First settlement wins. A late prompt reply after an interrupt has already
  // settled the turn must not rewrite the outcome the run already reported.
  if (!pending) {
    return;
  }
  session.pending = null;
  session.lastStopReason = outcome.stopReason;
  pending.resolve(outcome);
}

/**
 * Records the cancellation gate a next dispatch must wait behind.
 *
 * The gate is cleared when the promise settles, so the session reading reports
 * `cancelling: false` as soon as the agent has finished — whether that came
 * from its `cancelled` prompt reply or from the client's fallback window.
 */
export function setAgyCancelling(
  session: AgyResidentSession,
  gate: Promise<void> | null,
): void {
  session.cancelling = gate;
  if (!gate) {
    return;
  }
  const clear = (): void => {
    if (session.cancelling === gate) {
      session.cancelling = null;
    }
  };
  void gate.then(clear, clear);
}

/**
 * Waits out an outstanding cancellation before a new prompt is written.
 *
 * ACP is one prompt at a time, and the agent keeps refusing prompts until its
 * cancellation finishes; this is the serialization point between the locally
 * settled timed-out turn and the next one.
 */
export async function waitForAgyCancellation(session: AgyResidentSession): Promise<void> {
  while (session.cancelling) {
    await session.cancelling;
  }
}
