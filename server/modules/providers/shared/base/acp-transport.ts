import { spawn, type ChildProcessByStdio } from 'node:child_process';
import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import {
  createProcessGroupControl,
  stopProcessGroup,
  type ProcessGroupStopResult,
} from './process-group-control.js';

/**
 * The byte-level ACP transport every provider learner shares.
 *
 * WHY THIS EXISTS. `agy-acp-connection.ts` and `codebuddy-acp-transport.ts` had
 * grown the same spawn/readline/exit machine and the same process-group owner
 * verbatim: the JSON-RPC frame is newline-delimited over stdio for every ACP
 * server, so the only provider-specific fact is which command to launch and
 * with which arguments. archguard reported the two `requireUsable` / `attach` /
 * `close` / `writeFrame` pairs and the two disconnect handlers as clone groups
 * that differed only by the provider-name string.
 *
 * The defaults are supplied by the thin per-provider wrappers; this module
 * starts at the launch facts and owns the rest. Process-group signalling itself
 * stays in `process-group-control.ts`, which already had one copy.
 */

/** The standard descriptor shape every ACP connection reads: all three pipes. */
export type AcpChild = ChildProcessByStdio<Writable, Readable, Readable>;

/** The launch facts an ACP server needs. */
export type AcpLaunch = {
  /** Executable name or absolute path; the provider wrapper supplies its default. */
  command?: string;
  /** Arguments after the executable; the provider wrapper supplies its default. */
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** SIGTERM grace before escalation; defaults to the shared process-group grace. */
  graceMs?: number;
  /** Post-SIGKILL wait; defaults to the shared process-group kill window. */
  killMs?: number;
};

export type AcpStopResult = ProcessGroupStopResult;

export type AcpProcess = {
  readonly pid: number | undefined;
  readonly child: AcpChild;
  /** True while any process in the group still answers signal 0. */
  isGroupAlive(): boolean;
  /** Stops the whole group; idempotent and bounded. */
  stop(): Promise<AcpStopResult>;
};

/** The executable and arguments a provider wrapper launches by default. */
export type AcpProcessDefaults = {
  command: string;
  args: readonly string[];
};

/**
 * Starts one ACP server as the leader of its own process group.
 *
 * `detached: true` is what makes the child a group leader on POSIX, which is
 * what lets `stop()` reach descendants even when the provider deliberately
 * does not advertise `terminal`.
 */
export function startAcpProcess(
  options: AcpLaunch = {},
  defaults: AcpProcessDefaults,
): AcpProcess {
  const child = spawn(options.command ?? defaults.command, [...(options.args ?? defaults.args)], {
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });

  const pid = typeof child.pid === 'number' ? child.pid : undefined;
  const control = createProcessGroupControl(pid, child);
  let stopped: Promise<AcpStopResult> | null = null;

  const stop = (): Promise<AcpStopResult> => {
    stopped ??= (async (): Promise<AcpStopResult> => {
      // Closing stdin is the protocol's own "no more requests" signal; the
      // group signal is what makes the process actually go away. A child that
      // exits on its own before the signal is still "group empty".
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
      return stopProcessGroup(control, options);
    })();
    return stopped;
  };

  return { pid, child, isGroupAlive: control.isGroupAlive, stop };
}

/**
 * The byte-level transport one connection owns.
 *
 * `terminate` is the connection's own shutdown and MUST NOT invoke the exit
 * handler: a death caused by closing must not be reported as one that happened
 * on its own.
 */
export type AcpTransport = {
  /** The child's process id, or null when the transport is not a real process. */
  readonly pid: number | null;
  /** Writes one JSON-RPC frame (no trailing newline). */
  write(frame: string): void;
  /** Registers the handler for one complete inbound line. */
  onMessage(handler: (frame: string) => void): void;
  /** Registers the handler that runs once if the process goes away on its own. */
  onExit(handler: (reason: string) => void): void;
  /** Whether the process is still there. */
  isAlive(): boolean;
  /** Ends the process group and releases its pipes. Idempotent; never reports an exit. */
  terminate(): Promise<void>;
  /**
   * The reading the last `terminate` produced, when this transport owns a
   * process group. Absent on a transport that has no group to report (the
   * in-process fakes), and `null` before the first stop.
   */
  stopReading?(): AcpStopResult | null;
};

/**
 * The process-group transport used in production.
 *
 * `startProcess` is the provider wrapper's launcher (it supplies the default
 * command and arguments). readline handles a partial line at a chunk boundary
 * once, for both directions; stderr is drained because an unread pipe can fill
 * and stall the child.
 */
export function spawnAcpTransport(
  launch: AcpLaunch,
  startProcess: (options: AcpLaunch) => AcpProcess,
): AcpTransport {
  const proc = startProcess(launch);
  const messageHandlers = new Set<(frame: string) => void>();
  const exitHandlers = new Set<(reason: string) => void>();
  let terminating = false;
  let exited = false;
  let lastStopReading: AcpStopResult | null = null;

  const reader = readline.createInterface({ input: proc.child.stdout });
  reader.on('line', (line: string) => {
    for (const handler of messageHandlers) {
      handler(line);
    }
  });
  proc.child.stderr.resume();
  // A missing/unspawnable executable emits `error` instead of `exit`; without
  // this listener that event would be unhandled and take the server down.
  proc.child.on('error', (error: Error) => {
    exited = true;
    reader.close();
    if (terminating) {
      return;
    }
    for (const handler of exitHandlers) {
      handler(`spawn error: ${error.message}`);
    }
  });
  // Writes that lose the race with a dying process are dropped by the
  // connection anyway; swallowing EPIPE keeps an unhandled stream error from
  // crashing the process that owns the host.
  proc.child.stdin.on('error', () => {});
  proc.child.on('exit', (code, signal) => {
    if (exited) {
      return;
    }
    exited = true;
    reader.close();
    if (terminating) {
      return;
    }
    const reason = signal ? `signal ${signal}` : `exit ${code ?? 'unknown'}`;
    for (const handler of exitHandlers) {
      handler(reason);
    }
  });

  return {
    pid: proc.pid ?? null,
    write(frame: string): void {
      try {
        proc.child.stdin.write(`${frame}\n`);
      } catch {
        // A write after the process went away is dropped; the pending request
        // is rejected by the exit path rather than by this throw.
      }
    },
    onMessage(handler): void {
      messageHandlers.add(handler);
    },
    onExit(handler): void {
      exitHandlers.add(handler);
    },
    isAlive(): boolean {
      return !exited && !terminating && proc.isGroupAlive();
    },
    async terminate(): Promise<void> {
      terminating = true;
      lastStopReading = await proc.stop();
    },
    stopReading(): AcpStopResult | null {
      return lastStopReading;
    },
  };
}
