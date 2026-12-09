import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

import {
  createProcessGroupControl,
  stopProcessGroup,
  type ProcessGroupStopResult,
} from '@/modules/providers/shared/base/process-group-control.js';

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

export type AgyAcpProcessOptions = {
  /** Executable name or absolute path; defaults to `agy` on PATH. */
  command?: string;
  /** Arguments after the executable; defaults to `['acp']`. */
  args?: readonly string[];
  /** Full environment for the child. */
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** SIGTERM grace before escalation; defaults to `DEFAULT_PROCESS_GROUP_GRACE_MS`. */
  graceMs?: number;
  /** Post-SIGKILL wait; defaults to `DEFAULT_PROCESS_GROUP_KILL_MS`. */
  killMs?: number;
};

export type AgyAcpStopResult = ProcessGroupStopResult;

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
  const control = createProcessGroupControl(pid, child);
  const { isGroupAlive } = control;
  let stopped: Promise<AgyAcpStopResult> | null = null;

  const stop = (): Promise<AgyAcpStopResult> => {
    stopped ??= (async (): Promise<AgyAcpStopResult> => {
      // Closing stdin is the protocol's own "no more requests" signal; the
      // group signal below is what makes the process actually go away.
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
      return stopProcessGroup(control, options);
    })();
    return stopped;
  };

  return { pid, child, isGroupAlive, stop };
}
