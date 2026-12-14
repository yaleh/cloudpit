import { readSessionTasks } from '@/modules/providers/index.js';
import type { ActivityTask } from '@/modules/providers/index.js';

/**
 * The reducer's terminal states, read here as the set "the task is no longer in
 * flight" that ends the confirmation wait. `running` and `blocked` are the two
 * that do not.
 */
export const TERMINAL_TASK_STATES: ReadonlySet<ActivityTask['state']> = new Set<ActivityTask['state']>([
  'stopped',
  'completed',
  'failed',
  'ended',
]);

/**
 * The default task-table reader: one row out of the providers module's own
 * reducer table.
 *
 * It reads `readSessionTasks` — the process-wide singleton the frame forwarder
 * feeds (`forwardNormalizedFrames` → `taskReducer.observe`) — and deliberately
 * does not build a second reducer here. A private instance would be empty for
 * the whole life of the process, so the stop-task verb would answer
 * `unknown-task` for every request against a session whose tasks the dock is
 * already drawing from that same reduction — the control plane and the surface
 * must read one table, or the verb's verdict is about the wrong one.
 */
export function defaultGetTask(sessionId: string, taskId: string): { state: ActivityTask['state'] } | null {
  const task = readSessionTasks(sessionId).find((candidate) => candidate.taskId === taskId);
  return task ? { state: task.state } : null;
}

/** Waits `ms`, never longer than the caller still has left. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    (timer as { unref?: () => void }).unref?.();
  });
}

/**
 * Waits, within a bound, for the task table to show the named task settled.
 *
 * This is the second of the control verb's two bounds, and the only one that
 * reads the reducer: the first (the driver call) belongs to the runtime gateway
 * and answers whether the request was placed. Reaching a terminal state here —
 * driven by the `task_notification(stopped)` the provider emits, never by this
 * handler — is the confirmation that turns the driver's `requested` into the
 * caller's `requested`; not reaching one inside the bound is `timeout`, and the
 * table is left exactly as it was.
 *
 * A row that has left the table counts as settled: the handler already proved it
 * was there before the call, so a row that is gone is no longer in flight.
 */
export async function waitForTaskSettled(
  getTask: (sessionId: string, taskId: string) => { state: ActivityTask['state'] } | null,
  sessionId: string,
  taskId: string,
  timeoutMs: number,
  pollMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const task = getTask(sessionId, taskId);
    if (!task || TERMINAL_TASK_STATES.has(task.state)) {
      return true;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return false;
    }
    await delay(Math.min(pollMs, remaining));
  }
}
