/**
 * The POSIX process-group protocol shared by every provider CLI this server
 * spawns as its own group leader (`agy acp`, `codex app-server`, …).
 *
 * WHY THIS EXISTS. Both wrappers had grown the same three helpers verbatim:
 * the signal-0 group probe (`isGroupAlive`), the group signal with a direct-child
 * fallback (`signalGroup`) and the bounded poll that waits for the group to
 * empty (`waitForGroupEmpty`). archguard 0.1.45 reported them as three
 * byte-identical clone groups (dba3623a, cc1271a9, 139e973f). Keeping one copy
 * here means a fix to the probe or the deadline arithmetic lands in every owner
 * at once.
 *
 * The spawn itself stays in each wrapper: only the wrapper knows the command it
 * launches. This module starts at the pid the wrapper already has.
 */

/** How long the group gets between SIGTERM and SIGKILL. */
export const DEFAULT_PROCESS_GROUP_GRACE_MS = 750;

/** How long the group gets after SIGKILL before stopping gives up waiting. */
export const DEFAULT_PROCESS_GROUP_KILL_MS = 750;

/** Poll interval while waiting for the group to empty. */
export const PROCESS_GROUP_POLL_INTERVAL_MS = 10;

export type ProcessGroupStopResult = {
  /** No member of the group was left when the stop returned. */
  groupEmpty: boolean;
  /** The SIGTERM grace expired, so SIGKILL was sent. */
  escalated: boolean;
  /** False when the platform has no POSIX process groups or the spawn produced no pid. */
  groupStop: boolean;
};

/**
 * The slice of `ChildProcess` these helpers need. Both wrapper child types are
 * `ChildProcessByStdio<…>`, which is structurally assignable to this.
 */
export type ProcessGroupChild = {
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
};

export type ProcessGroupControl = {
  /** False when the platform has no POSIX process groups or the spawn produced no pid. */
  readonly groupStop: boolean;
  /** True while any process in the group still answers signal 0. */
  isGroupAlive(): boolean;
  /** Signals the whole group, or the direct child when there is no group. */
  signalGroup(signal: NodeJS.Signals): void;
  /** Resolves true when the group emptied inside `budgetMs`, false on timeout. */
  waitForGroupEmpty(budgetMs: number): Promise<boolean>;
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Binds the group protocol to one spawned leader.
 *
 * Callers must pass the pid the spawn produced (or `undefined` when it produced
 * none) and the child itself; the direct-child fallback needs both.
 */
export function createProcessGroupControl(
  pid: number | undefined,
  child: ProcessGroupChild,
): ProcessGroupControl {
  const groupStop = pid !== undefined && process.platform !== 'win32';

  // Signal 0 probes existence without delivering anything. ESRCH is the only
  // answer that means "nothing left"; EPERM would mean the group exists.
  const isGroupAlive = (): boolean => {
    if (pid === undefined) {
      return false;
    }
    if (!groupStop) {
      return child.exitCode === null && child.signalCode === null;
    }
    try {
      process.kill(-pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  };

  const signalGroup = (signal: NodeJS.Signals): void => {
    if (groupStop && pid !== undefined) {
      try {
        process.kill(-pid, signal);
      } catch {
        // The group went away between the probe and the signal.
      }
      return;
    }
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  };

  // Bounded polling: a fixed poll interval capped by the remaining budget, so
  // the loop can never outlive its deadline even if a process refuses to die.
  const waitForGroupEmpty = async (budgetMs: number): Promise<boolean> => {
    const deadline = Date.now() + Math.max(0, budgetMs);
    while (isGroupAlive()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return false;
      }
      await wait(Math.min(PROCESS_GROUP_POLL_INTERVAL_MS, remaining));
    }
    return true;
  };

  return { groupStop, isGroupAlive, signalGroup, waitForGroupEmpty };
}

/**
 * SIGTERM the group, wait out the grace, escalate to SIGKILL and wait again.
 *
 * The caller owns idempotency and any pre-stop step of its own (the `agy`
 * owner closes stdin first), and records the result for repeated calls.
 */
export async function stopProcessGroup(
  control: ProcessGroupControl,
  options: { graceMs?: number; killMs?: number } = {},
): Promise<ProcessGroupStopResult> {
  const { groupStop, isGroupAlive, signalGroup, waitForGroupEmpty } = control;
  if (!isGroupAlive()) {
    return { groupEmpty: true, escalated: false, groupStop };
  }
  signalGroup('SIGTERM');
  if (await waitForGroupEmpty(options.graceMs ?? DEFAULT_PROCESS_GROUP_GRACE_MS)) {
    return { groupEmpty: true, escalated: false, groupStop };
  }
  signalGroup('SIGKILL');
  const groupEmpty = await waitForGroupEmpty(options.killMs ?? DEFAULT_PROCESS_GROUP_KILL_MS);
  return { groupEmpty, escalated: true, groupStop };
}
