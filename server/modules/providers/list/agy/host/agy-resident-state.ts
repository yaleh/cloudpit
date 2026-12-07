/**
 * Per-session resident state for the agy ACP driver.
 *
 * One app session owns one `agy acp` process, so every fact here is keyed by
 * the app session id and belongs to that process: the provider-native ACP
 * session id, the turn in flight, and the lease the manager is holding. This
 * module is a data shape plus constructors — no process, no I/O — so a
 * criterion can read the state without a running CLI.
 */

/** How one dispatched turn settled. */
export type AgyTurnOutcome = {
  /** The `session/prompt` reply's `stopReason`, or null when the turn failed first. */
  stopReason: string | null;
  /** Set when the turn ended on a protocol/process failure rather than a reply. */
  error: string | null;
};

/** The turn currently in flight on one session. */
export type AgyPendingTurn = {
  /** Unique per turn of this driver instance; also the stream block's identity. */
  blockKey: string;
  promise: Promise<AgyTurnOutcome>;
  resolve: (outcome: AgyTurnOutcome) => void;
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
  /** The turn in flight, or null. ACP itself is one prompt at a time. */
  pending: AgyPendingTurn | null;
  /** Serial for the per-turn stream block key. */
  turnSerial: number;
  /** The `turn` lease this session currently holds, or null. */
  turnLeaseRunId: string | null;
  /** The last `stopReason` observed, for the criterion's reading. */
  lastStopReason: string | null;
};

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
    pending: null,
    turnSerial: 0,
    turnLeaseRunId: null,
    lastStopReason: null,
  };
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
  const pending: AgyPendingTurn = { blockKey, promise, resolve };
  session.pending = pending;
  return { pending, outcome: promise };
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
