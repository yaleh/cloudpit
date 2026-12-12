/**
 * The agy ACP prompt ceiling as a PURE policy.
 *
 * WHY THIS MODULE EXISTS. The prompt ceiling used to be one `setTimeout` over
 * the whole turn, so it measured WALL CLOCK: a 1921-step turn that completed a
 * tool call every second looked identical to a wedged turn that had produced
 * nothing, and was cut 6 s after its last step while the agent was still
 * working (`acp-server-20261209_135044-29851.log`). The reading that
 * distinguishes the two is TIME SINCE LAST PROGRESS — a completed/failed
 * `tool_call` — not time since `session/prompt` was written.
 *
 * It lives in a pure module (no timers, no I/O) so the connection's two
 * re-armed timers and a REPLAYED timing sequence (the task's DoD) run the SAME
 * decision. That is what lets the DoD show, on the real 1921-step transcript,
 * that the old wall-clock rule cuts at +7 200 s while the new rule does not.
 */

/**
 * One snapshot of a turn's timing, as read when a timer is about to fire.
 *
 * Two independent liveness signals are carried: `lastUpdateAgoMs` is silence
 * (no inbound frame at all) and `lastProgressAgoMs` is no-progress (no
 * completed/failed tool call). The idle window acts on the first, the ceiling
 * on the second — that split is the whole fix.
 */
export type AgyAcpCeilingReading = {
  /** Wall-clock time since `session/prompt` was written. */
  elapsedMs: number;
  /** Time since the last completed/failed tool call — the progress signal. */
  lastProgressAgoMs: number;
  /** Time since the last inbound frame — the liveness signal the idle window acts on. */
  lastUpdateAgoMs: number;
  /** Completed/failed tool calls seen this turn (a reading, not an input to the decision). */
  progressCount: number;
  /** Longest silence tolerated before the agent is presumed gone. */
  idleMs: number;
  /** Longest time WITHOUT PROGRESS tolerated before the turn is cut. */
  ceilingMs: number;
};

/** Which window a turn is cut by. Mirrors the connection's `AgyAcpTimeoutMode` minus `fixed`. */
export type AgyAcpCeaseDecision =
  | { cease: false }
  | { cease: true; mode: 'idle' | 'ceiling'; windowMs: number };

/**
 * Decides whether a turn should be cut, and by which window.
 *
 * The idle window is a LIVENESS bound (silence); the ceiling is a PROGRESS
 * bound (no completed tool call). Whichever deadline is nearer fires first;
 * when both are due the idle window reports, because it is the smaller (or
 * equal) bound. A turn that keeps completing tool calls never satisfies the
 * ceiling, so it is not cut no matter how long it runs — the defect this
 * function fixes. A turn that produces nothing still trips the ceiling at
 * exactly `ceilingMs`, which is the negative arm AC3 pins.
 */
export function shouldCease(reading: AgyAcpCeilingReading): AgyAcpCeaseDecision {
  const idleDue = reading.lastUpdateAgoMs >= reading.idleMs;
  const ceilingDue = reading.lastProgressAgoMs >= reading.ceilingMs;
  if (!idleDue && !ceilingDue) {
    return { cease: false };
  }
  if (idleDue && (!ceilingDue || reading.idleMs <= reading.ceilingMs)) {
    return { cease: true, mode: 'idle', windowMs: reading.idleMs };
  }
  return { cease: true, mode: 'ceiling', windowMs: reading.ceilingMs };
}
