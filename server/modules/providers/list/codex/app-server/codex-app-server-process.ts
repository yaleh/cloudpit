import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

import {
  createProcessGroupControl,
  stopProcessGroup,
  type ProcessGroupStopResult,
} from '@/modules/providers/shared/base/process-group-control.js';

/**
 * Owner of one short-lived `codex app-server` child and of the process group it
 * leads.
 *
 * WHY THIS EXISTS. `codex app-server` is not one process. On the packaged CLI it
 * is a Node launcher that execs the native binary, and that binary starts its
 * own children — notably a `git ls-remote` chain for plugin sync — that outlive
 * the direct child by up to a second after a bare `child.kill()`. Anything that
 * tears down the child's `CODEX_HOME` immediately afterwards (the edit/rewind
 * criteria do exactly that) races those descendants and hits `ENOTEMPTY` on the
 * final `rmdir`. Stopping the whole group and waiting for it to empty before
 * returning removes the writer instead of retrying the removal.
 *
 * Consumers: `codex-app-server.client.ts` (the only production caller) and
 * `server/modules/providers/tests/codex-app-server-process.test.ts`.
 */

export type CodexAppServerProcessOptions = {
  /** Full environment for the child; the caller merges its launch overrides. */
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** SIGTERM grace before escalation; defaults to `DEFAULT_PROCESS_GROUP_GRACE_MS`. */
  graceMs?: number;
  /** Post-SIGKILL wait; defaults to `DEFAULT_PROCESS_GROUP_KILL_MS`. */
  killMs?: number;
};

export type CodexAppServerStopResult = ProcessGroupStopResult;

/** The standard descriptor shape the client reads: stdin, stdout and stderr all piped. */
export type CodexAppServerChild = ChildProcessByStdio<Writable, Readable, Readable>;

export type CodexAppServerProcess = {
  readonly pid: number | undefined;
  readonly child: CodexAppServerChild;
  /** True while any process in the group still answers signal 0. */
  isGroupAlive(): boolean;
  /**
   * Stops the whole group and resolves once it is empty or the bounded wait
   * elapsed. Idempotent: concurrent and repeated calls share one result.
   */
  stop(): Promise<CodexAppServerStopResult>;
};

/**
 * Starts `codex app-server` as the leader of its own process group.
 *
 * `launcher` is the resolved `@openai/codex/bin/codex.js`; the child is started
 * through `process.execPath` with the same arguments the client has always
 * used, so the launch shape and env/cwd semantics stay intact. `detached: true`
 * is what makes the child a group leader on POSIX, which is what lets `stop()`
 * reach the CLI's descendants. Called by `withAppServer()` in
 * `codex-app-server.client.ts`.
 */
export function startCodexAppServerProcess(
  launcher: string,
  args: readonly string[],
  options: CodexAppServerProcessOptions = {},
): CodexAppServerProcess {
  const child = spawn(process.execPath, [launcher, ...args], {
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    // A group of its own: stopping the leader signals every descendant too.
    detached: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });

  const pid = typeof child.pid === 'number' ? child.pid : undefined;
  const control = createProcessGroupControl(pid, child);
  const { isGroupAlive } = control;
  let stopped: Promise<CodexAppServerStopResult> | null = null;

  const stop = (): Promise<CodexAppServerStopResult> => {
    stopped ??= stopProcessGroup(control, options);
    return stopped;
  };

  return { pid, child, isGroupAlive, stop };
}
