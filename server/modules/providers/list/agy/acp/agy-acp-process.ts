import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

/**
 * Owner of one `agy acp` child and of the process group it leads.
 *
 * `agy acp` is the Antigravity CLI's ACP stdio server. It is a native launcher
 * that may start worker processes (`--process-per-session` is a documented
 * mode), so stopping only the direct child can leave descendants holding the
 * conversation's state files. Starting the child as its own group leader and
 * signalling the group is what makes "close the session" a statement about the
 * whole process tree rather than about one pid.
 *
 * Consumed by `agy-acp-connection.ts` (the only production caller) and by the
 * M2 criterion, which spawns the fake `agy` through this same path and then
 * probes the group for residue.
 */

/** How long the group gets between SIGTERM and SIGKILL. */
const DEFAULT_GRACE_MS = 750;

/** How long the group gets after SIGKILL before `stop()` gives up waiting. */
const DEFAULT_KILL_MS = 750;

/** Poll interval while waiting for the group to empty. */
const POLL_INTERVAL_MS = 10;

export type AgyAcpProcessOptions = {
  /** Executable name or absolute path; defaults to `agy` on PATH. */
  command?: string;
  /** Arguments after the executable; defaults to `['acp']`. */
  args?: readonly string[];
  /** Full environment for the child. */
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** SIGTERM grace before escalation; defaults to {@link DEFAULT_GRACE_MS}. */
  graceMs?: number;
  /** Post-SIGKILL wait; defaults to {@link DEFAULT_KILL_MS}. */
  killMs?: number;
};

export type AgyAcpStopResult = {
  /** No member of the group was left when `stop()` returned. */
  groupEmpty: boolean;
  /** The SIGTERM grace expired, so SIGKILL was sent. */
  escalated: boolean;
  /** False when the platform has no POSIX process groups or the spawn produced no pid. */
  groupStop: boolean;
};

/** The standard descriptor shape the connection reads: stdin, stdout and stderr all piped. */
export type AgyAcpChild = ChildProcessByStdio<Writable, Readable, Readable>;

export type AgyAcpProcess = {
  readonly pid: number | undefined;
  readonly child: AgyAcpChild;
  /** True while any process in the group still answers signal 0. */
  isGroupAlive(): boolean;
  /**
   * Stops the whole group and resolves once it is empty or the bounded wait
   * elapsed. Idempotent: concurrent and repeated calls share one result.
   */
  stop(): Promise<AgyAcpStopResult>;
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Starts `agy acp` as the leader of its own process group.
 *
 * `detached: true` is what makes the child a group leader on POSIX, which is
 * what lets `stop()` reach descendants. On Windows the group probe degrades to
 * the direct child (the same fallback the Codex app-server owner uses).
 */
export function startAgyAcpProcess(options: AgyAcpProcessOptions = {}): AgyAcpProcess {
  const child = spawn(options.command ?? 'agy', [...(options.args ?? ['acp'])], {
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    // A group of its own: stopping the leader signals every descendant too.
    detached: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });

  const pid = typeof child.pid === 'number' ? child.pid : undefined;
  const groupStop = pid !== undefined && process.platform !== 'win32';
  let stopped: Promise<AgyAcpStopResult> | null = null;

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
      await wait(Math.min(POLL_INTERVAL_MS, remaining));
    }
    return true;
  };

  const stop = (): Promise<AgyAcpStopResult> => {
    stopped ??= (async (): Promise<AgyAcpStopResult> => {
      // Closing stdin is the protocol's own "no more requests" signal; the
      // group signal below is what makes the process actually go away.
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
      if (!isGroupAlive()) {
        return { groupEmpty: true, escalated: false, groupStop };
      }
      signalGroup('SIGTERM');
      if (await waitForGroupEmpty(options.graceMs ?? DEFAULT_GRACE_MS)) {
        return { groupEmpty: true, escalated: false, groupStop };
      }
      signalGroup('SIGKILL');
      const groupEmpty = await waitForGroupEmpty(options.killMs ?? DEFAULT_KILL_MS);
      return { groupEmpty, escalated: true, groupStop };
    })();
    return stopped;
  };

  return { pid, child, isGroupAlive, stop };
}
