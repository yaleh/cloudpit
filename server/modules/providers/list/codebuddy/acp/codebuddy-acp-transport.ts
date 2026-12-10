import { spawn, type ChildProcessByStdio } from 'node:child_process';
import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import {
  createProcessGroupControl,
  stopProcessGroup,
  type ProcessGroupStopResult,
} from '@/modules/providers/shared/base/process-group-control.js';
import { AppError, isRecord } from '@/shared/utils.js';

/**
 * The byte-level transport and JSON-RPC envelope for one resident
 * `codebuddy --acp` process.
 *
 * CodeBuddy's ACP server speaks newline-delimited JSON-RPC 2.0 over stdio. A
 * request carries an `id`; a notification does not. `session/cancel` is
 * notification-only — the measured 2.190.0 server answers `-32601` to a
 * request-shaped cancel and cancels nothing (`probe11/12`, proposal §2.8) — so
 * the verb lives on the connection as `notify` and there is deliberately no
 * `request('session/cancel')` call site in this milestone.
 *
 * Process ownership is shared with every other CLI this server starts as its
 * own group leader (`process-group-control.ts`): `close` is a statement about
 * the whole process tree, not about one pid, and a cancelled turn never
 * touches it.
 */

/** How long one request may wait for its reply before failing. */
export const DEFAULT_CODEBUDDY_ACP_REQUEST_TIMEOUT_MS = 10 * 60_000;

/**
 * How long a prompt may go without any progress before the turn is considered
 * dead.
 *
 * This is the idle ceiling, NOT a wall-clock total: a healthy turn that keeps
 * emitting `session/update` may run for as long as it needs (the M2 milestone
 * measured real turns that outlive the old fixed 10-minute ceiling while the
 * process was still working). The old fixed ceiling survives only as the
 * default value of this idle window, so an operator who changes nothing sees
 * the same upper bound on a SILENT turn.
 */
export const DEFAULT_CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_MS = 10 * 60_000;

/** The environment override an operator uses to tune the idle ceiling. */
export const CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_ENV = 'CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_MS';

/**
 * Resolves the turn idle ceiling: an explicit caller value wins, then the
 * environment override, then the shipped default. A non-positive or unparsable
 * override is ignored rather than disabling the watchdog (a turn that goes
 * silent must still settle).
 */
export function resolveCodebuddyTurnIdleTimeoutMs(explicit?: number): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const raw = process.env[CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_ENV];
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_MS;
}

/** The standard descriptor shape the connection reads: all three pipes. */
export type CodebuddyAcpChild = ChildProcessByStdio<Writable, Readable, Readable>;

/** The launch facts the transport needs. */
export type CodebuddyAcpLaunch = {
  /** Executable name or absolute path; defaults to `codebuddy`. */
  command?: string;
  /** Arguments after the executable; defaults to `['--acp']`. */
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** SIGTERM grace before escalation; defaults to the shared process-group grace. */
  graceMs?: number;
  /** Post-SIGKILL wait; defaults to the shared process-group kill window. */
  killMs?: number;
};

export type CodebuddyAcpStopResult = ProcessGroupStopResult;

export type CodebuddyAcpProcess = {
  readonly pid: number | undefined;
  readonly child: CodebuddyAcpChild;
  /** True while any process in the group still answers signal 0. */
  isGroupAlive(): boolean;
  /** Stops the whole group; idempotent and bounded. */
  stop(): Promise<CodebuddyAcpStopResult>;
};

/**
 * Starts `codebuddy --acp` as the leader of its own process group.
 *
 * `detached: true` is what makes the child a group leader on POSIX, which is
 * what lets `stop()` reach descendants (the `terminal/*` delegation arm can
 * start children even when we deliberately do not advertise `terminal`).
 */
export function startCodebuddyAcpProcess(
  options: CodebuddyAcpLaunch = {},
): CodebuddyAcpProcess {
  const child = spawn(options.command ?? 'codebuddy', [...(options.args ?? ['--acp'])], {
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });

  const pid = typeof child.pid === 'number' ? child.pid : undefined;
  const control = createProcessGroupControl(pid, child);
  let stopped: Promise<CodebuddyAcpStopResult> | null = null;

  const stop = (): Promise<CodebuddyAcpStopResult> => {
    stopped ??= (async (): Promise<CodebuddyAcpStopResult> => {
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
export type CodebuddyAcpTransport = {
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
};

/**
 * The process-group transport used in production.
 *
 * readline handles a partial line at a chunk boundary once, for both
 * directions. stderr is drained because an unread pipe can fill and stall the
 * child; ACP frames are the protocol, log lines are not client-visible.
 */
export function spawnCodebuddyAcpTransport(
  launch: CodebuddyAcpLaunch = {},
): CodebuddyAcpTransport {
  const proc = startCodebuddyAcpProcess(launch);
  const messageHandlers = new Set<(frame: string) => void>();
  const exitHandlers = new Set<(reason: string) => void>();
  let terminating = false;
  let exited = false;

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
      await proc.stop();
    },
  };
}

type JsonRpcError = { code?: number; message?: string };
type InboundFrame = {
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcError;
};

type PendingRequest = {
  resolve: (result: unknown) => void;
  reject: (failure: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  method: string;
  /** Re-arms the timer for a progress-aware request; null for an ordinary one. */
  renew: (() => void) | null;
  /** The ACP session whose `session/update` frames count as this request's progress. */
  progressSessionId: string | null;
};

/**
 * How one request waits for its reply.
 *
 * `timeoutMs` is the ordinary fixed ceiling (control requests keep it, so a
 * late `session/set_mode` answer still fails on its own deadline). When
 * `idleTimeoutMs` is set the request is progress-aware instead: only a window
 * with NO `session/update` for `progressSessionId` fails it, and every such
 * frame re-arms the window. No total wall-clock ceiling is applied to a
 * progress-aware request — that is the whole point of the distinction.
 */
export type CodebuddyAcpRequestOptions = {
  /** Fixed ceiling; defaults to the connection's `requestTimeoutMs`. */
  timeoutMs?: number;
  /** Progress-aware idle window; takes precedence over {@link timeoutMs}. */
  idleTimeoutMs?: number;
  /** The session id whose updates renew the idle window. */
  progressSessionId?: string;
};

type NotificationHandler = (method: string, params: unknown) => void;
/** Returns true when the handler answered the request; false/void lets the next handler try. */
type ServerRequestHandler = (id: number | string, method: string, params: unknown) => boolean | void;
type ExitHandler = (reason: string) => void;

export type CodebuddyAcpConnectionOptions = {
  /** Starts the transport for one process; defaults to spawning `codebuddy --acp`. */
  createTransport?: (launch: CodebuddyAcpLaunch) => CodebuddyAcpTransport;
  launch?: CodebuddyAcpLaunch;
  /** Per-request ceiling; defaults to {@link DEFAULT_CODEBUDDY_ACP_REQUEST_TIMEOUT_MS}. */
  requestTimeoutMs?: number;
  /** Called for a line that is not valid JSON, or a frame that is neither reply nor request. */
  onProtocolError?: (error: string) => void;
};

/**
 * One JSON-RPC connection: request/response correlation, notification and
 * server-request dispatch, pid, and one idempotent close.
 *
 * This class owns the envelope only. Session identity, turn state and replay
 * isolation belong to `codebuddy-host-driver.ts`.
 */
export class CodebuddyAcpConnection {
  private readonly createTransport: (launch: CodebuddyAcpLaunch) => CodebuddyAcpTransport;
  private readonly launch: CodebuddyAcpLaunch;
  private readonly requestTimeoutMs: number;
  private readonly onProtocolError: (error: string) => void;
  private readonly notificationHandlers = new Set<NotificationHandler>();
  private readonly serverRequestHandlers = new Set<ServerRequestHandler>();
  private readonly exitHandlers = new Set<ExitHandler>();
  private readonly pending = new Map<number, PendingRequest>();
  private transport: CodebuddyAcpTransport | null = null;
  private nextRequestId = 1;
  private closed = false;
  private exitReason: string | null = null;
  private initializeResult: unknown = null;

  constructor(options: CodebuddyAcpConnectionOptions = {}) {
    this.createTransport = options.createTransport ?? spawnCodebuddyAcpTransport;
    this.launch = options.launch ?? {};
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_CODEBUDDY_ACP_REQUEST_TIMEOUT_MS;
    this.onProtocolError = options.onProtocolError ?? (() => {});
  }

  /** The process id this connection answers to, or null before it starts. */
  get pid(): number | null {
    return this.transport?.pid ?? null;
  }

  /** The `initialize` result, once that handshake has completed. */
  get initialized(): unknown {
    return this.initializeResult;
  }

  /** Whether the underlying process is still there. */
  isAlive(): boolean {
    return this.transport !== null && this.exitReason === null && !this.closed && this.transport.isAlive();
  }

  /** Registers a notification handler; returns an unsubscribe function. */
  onNotification(handler: NotificationHandler): () => void {
    this.notificationHandlers.add(handler);
    return () => {
      this.notificationHandlers.delete(handler);
    };
  }

  /** Registers a server-request handler; returns an unsubscribe function. */
  onServerRequest(handler: ServerRequestHandler): () => void {
    this.serverRequestHandlers.add(handler);
    return () => {
      this.serverRequestHandlers.delete(handler);
    };
  }

  /** Registers a handler for a process that goes away on its own. */
  onExit(handler: ExitHandler): void {
    this.exitHandlers.add(handler);
  }

  /**
   * Sends `initialize` and records its result.
   *
   * The client capabilities are deliberately empty: `terminal`/`fs` are
   * delegation switches, and NOT advertising them is what makes the agent
   * execute its own tools (proposal §2.6). Advertising them would require a
   * terminal/fs implementation this milestone does not mount.
   */
  async initialize(params: Record<string, unknown> = {}): Promise<unknown> {
    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      ...params,
    });
    this.initializeResult = result;
    return result;
  }

  /**
   * Sends one request and resolves with its `result`.
   *
   * The third argument is either a fixed ceiling (the historical call shape) or
   * {@link CodebuddyAcpRequestOptions}. A prompt passes the latter with an
   * `idleTimeoutMs` and its conversation id, which is what makes a long turn
   * that keeps producing `session/update` survive past the old fixed ceiling.
   */
  request(
    method: string,
    params?: unknown,
    options: number | CodebuddyAcpRequestOptions = {},
  ): Promise<unknown> {
    this.requireUsable();
    const settings: CodebuddyAcpRequestOptions = typeof options === 'number'
      ? { timeoutMs: options }
      : options;
    const idleTimeoutMs = settings.idleTimeoutMs;
    const timeoutMs = idleTimeoutMs ?? settings.timeoutMs ?? this.requestTimeoutMs;
    const progressSessionId = idleTimeoutMs !== undefined
      ? (settings.progressSessionId ?? null)
      : null;
    const id = this.nextRequestId++;
    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = {
        resolve,
        reject,
        timer: undefined as unknown as ReturnType<typeof setTimeout>,
        method,
        renew: null,
        progressSessionId,
      };
      const arm = (): void => {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(idleTimeoutMs !== undefined
            ? new AppError(
              `codebuddy ACP ${method} made no progress for ${timeoutMs}ms (idle ceiling)`,
              { code: 'CODEBUDDY_TURN_IDLE_TIMEOUT', statusCode: 504 },
            )
            : new AppError(`codebuddy ACP did not answer ${method} within ${timeoutMs}ms`, {
              code: 'CODEBUDDY_ACP_REQUEST_TIMEOUT',
              statusCode: 504,
            }));
        }, timeoutMs);
      };
      arm();
      if (idleTimeoutMs !== undefined && progressSessionId !== null) {
        pending.renew = () => {
          clearTimeout(pending.timer);
          arm();
        };
      }
      this.pending.set(id, pending);
      this.writeFrame({ jsonrpc: '2.0', id, method, params });
    });
  }

  /** Sends one notification (no reply is expected). */
  notify(method: string, params?: unknown): void {
    this.requireUsable();
    this.writeFrame({ jsonrpc: '2.0', method, params });
  }

  /** Answers one agent→client request with a result the caller owns. */
  respondToServerRequest(id: number | string, result: unknown): void {
    this.writeFrame({ jsonrpc: '2.0', id, result });
  }

  /** Answers one agent→client request with a JSON-RPC error. */
  rejectServerRequest(id: number | string, code: number, message: string): void {
    this.writeFrame({ jsonrpc: '2.0', id, error: { code, message } });
  }

  /** Ends the process group and rejects every pending request. Idempotent. */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.failPending(new AppError('codebuddy ACP connection was closed.', {
      code: 'CODEBUDDY_ACP_CLOSED',
      statusCode: 409,
    }));
    const transport = this.transport;
    this.transport = null;
    await transport?.terminate();
  }

  private requireUsable(): void {
    if (this.closed) {
      throw new AppError('codebuddy ACP connection is closed.', {
        code: 'CODEBUDDY_ACP_CLOSED',
        statusCode: 409,
      });
    }
    if (this.exitReason !== null) {
      throw new AppError(`codebuddy ACP process is gone (${this.exitReason}).`, {
        code: 'CODEBUDDY_ACP_EXITED',
        statusCode: 409,
      });
    }
    if (!this.transport) {
      this.transport = this.createTransport(this.launch);
      this.attach(this.transport);
    }
  }

  private attach(transport: CodebuddyAcpTransport): void {
    transport.onMessage((line) => this.handleLine(line));
    transport.onExit((reason) => {
      this.exitReason = reason;
      this.failPending(new AppError(`codebuddy ACP process exited (${reason}).`, {
        code: 'CODEBUDDY_ACP_EXITED',
        statusCode: 409,
      }));
      for (const handler of this.exitHandlers) {
        handler(reason);
      }
    });
  }

  /**
   * Re-arms every progress-aware request one `session/update` belongs to.
   *
   * The envelope's own `sessionId` is the match: a frame that names another
   * conversation is not progress for this one. A frame with no id renews
   * nothing — the measured server always names the session, and inventing a
   * match would make one session's traffic keep another session's turn alive.
   */
  private renewProgress(method: string, params: unknown): void {
    if (method !== 'session/update') {
      return;
    }
    const sessionId = isRecord(params) && typeof params.sessionId === 'string'
      ? params.sessionId
      : null;
    if (sessionId === null) {
      return;
    }
    for (const pending of this.pending.values()) {
      if (pending.renew && pending.progressSessionId === sessionId) {
        pending.renew();
      }
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    let frame: InboundFrame;
    try {
      frame = JSON.parse(trimmed) as InboundFrame;
    } catch {
      this.onProtocolError(`invalid JSON frame: ${trimmed.slice(0, 120)}`);
      return;
    }
    if (!isRecord(frame)) {
      this.onProtocolError('inbound frame is not an object');
      return;
    }

    const hasId = frame.id !== undefined && frame.id !== null;
    if (typeof frame.method === 'string') {
      if (hasId) {
        this.dispatchServerRequest(frame.id as number | string, frame.method, frame.params);
      } else {
        // A notification is the only progress signal a prompt has. Re-arm the
        // idle window BEFORE dispatching: the handler runs our own bookkeeping
        // and must not be able to let the window expire between a frame that
        // arrived in time and its own synchronous work.
        this.renewProgress(frame.method, frame.params);
        for (const handler of this.notificationHandlers) {
          handler(frame.method, frame.params);
        }
      }
      return;
    }

    if (!hasId) {
      this.onProtocolError('reply frame has no id');
      return;
    }
    const pending = this.pending.get(Number(frame.id));
    if (!pending) {
      this.onProtocolError(`reply for unknown id ${String(frame.id)}`);
      return;
    }
    this.pending.delete(Number(frame.id));
    clearTimeout(pending.timer);
    if (frame.error) {
      pending.reject(new AppError(
        `codebuddy ACP ${pending.method} failed: ${frame.error.message ?? 'unknown error'}`,
        { code: 'CODEBUDDY_ACP_RPC_ERROR', statusCode: 502 },
      ));
      return;
    }
    pending.resolve(frame.result);
  }

  /**
   * Answers one agent→client request.
   *
   * A registered handler owns the reply. With none, the frame is still answered
   * — JSON-RPC requires it — with method-not-found, so a client that does not
   * implement an optional request never parks the agent on a missing reply.
   */
  private dispatchServerRequest(id: number | string, method: string, params: unknown): void {
    for (const handler of this.serverRequestHandlers) {
      if (handler(id, method, params) === true) {
        return;
      }
    }
    this.rejectServerRequest(id, -32601, `Method not found: ${method}`);
  }

  private writeFrame(frame: Record<string, unknown>): void {
    if (this.closed) {
      throw new AppError('codebuddy ACP connection is closed.', {
        code: 'CODEBUDDY_ACP_CLOSED',
        statusCode: 409,
      });
    }
    if (!this.transport) {
      this.transport = this.createTransport(this.launch);
      this.attach(this.transport);
    }
    this.transport.write(JSON.stringify(frame));
  }

  private failPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }
}
