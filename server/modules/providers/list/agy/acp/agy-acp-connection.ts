import readline from 'node:readline';

import { AppError, errorMessage, isRecord } from '@/shared/utils.js';

import { startAgyAcpProcess, type AgyAcpProcess } from './agy-acp-process.js';

/**
 * A long-lived newline-delimited JSON-RPC 2.0 connection to one `agy acp`
 * process.
 *
 * The ACP transport is newline-delimited JSON over stdio: requests carry an
 * `id`, notifications do not, and the agent may itself send requests
 * (`session/request_permission`). This class owns exactly that envelope —
 * correlation, dispatch, one idempotent close — and nothing about sessions or
 * turns; `agy-acp-client.ts` and the host driver layer those on top.
 *
 * The transport factory is injectable so a criterion can drive the protocol
 * without a process. The production factory starts `agy acp` through
 * `agy-acp-process.ts`, which owns the process group.
 */

/** How long one request may wait for its reply before failing. */
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

/**
 * A watchdog over one in-flight request, for a verb whose reply is swallowed by
 * a long run (`session/prompt` answers only when the whole turn ends).
 *
 * `idleMs` is the real limit: every inbound frame the agent sends is proof it is
 * alive, so the timer restarts on each one. `ceilingMs` is the last resort
 * against a turn that never stops talking — without it, a wedged agent that
 * keeps emitting updates would hold the turn forever.
 */
export type AgyAcpRequestWatchdog = {
  /** Longest silence tolerated before the agent is presumed gone. */
  idleMs: number;
  /** Longest total wait, however chatty the agent stays. */
  ceilingMs: number;
};

/**
 * The byte-level transport one connection owns.
 *
 * `terminate` is the connection's own shutdown and MUST NOT invoke the exit
 * handler: a process death caused by closing must not be reported as one that
 * happened on its own.
 */
export type AgyAcpTransport = {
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

/** The launch facts the default transport needs. */
export type AgyAcpLaunch = {
  /** Executable name or absolute path; defaults to `agy`. */
  command?: string;
  /** Arguments after the executable; defaults to `['acp']`. */
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export type AgyAcpConnectionOptions = {
  /** Starts the transport for one process; defaults to spawning `agy acp`. */
  createTransport?: (launch: AgyAcpLaunch) => AgyAcpTransport;
  launch?: AgyAcpLaunch;
  /** Per-request ceiling; defaults to {@link DEFAULT_REQUEST_TIMEOUT_MS}. */
  requestTimeoutMs?: number;
  /** Called for a line that is not valid JSON, or a frame that is neither reply nor request. */
  onProtocolError?: (error: string) => void;
};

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
  /** The ceiling (watchdog mode) or the whole window (fixed mode). */
  timer: ReturnType<typeof setTimeout> | null;
  /** The idle window; non-null only for watchdog mode. */
  idleTimer: ReturnType<typeof setTimeout> | null;
  method: string;
  /** The watchdog this request was opened with, or null in fixed mode. */
  watchdog: AgyAcpRequestWatchdog | null;
  /** When the request was written; the elapsed reading is measured from here. */
  startedAt: number;
  /** When the last inbound frame arrived; the liveness reading a watchdog acts on. */
  lastUpdateAt: number;
};

/**
 * Which deadline cut a request short.
 *
 * The three are distinct instruments, not one knob at three values: `fixed` is
 * one plain window over the whole request, `idle` is the watchdog's silence
 * limit (restarted by every inbound frame), and `ceiling` is the watchdog's
 * absolute total. Before this reading existed, all three surfaced only as the
 * same sentence, so an operator could not tell a wedged agent from a healthy
 * long turn that outlived a fixed window.
 */
export type AgyAcpTimeoutMode = 'fixed' | 'idle' | 'ceiling';

/**
 * The structured body a request timeout carries on `AppError.details`.
 *
 * It answers the question the flattened message could not: which window fired,
 * how long the request actually ran, how long it had been silent, and how many
 * tool calls were still in flight when it was cut off.
 */
export type AgyAcpTimeoutDetails = {
  mode: AgyAcpTimeoutMode;
  /** Total time the request waited before the deadline that fired. */
  elapsedMs: number;
  /** Time since the last inbound frame — the liveness reading a watchdog acts on. */
  lastUpdateAgoMs: number;
  /** Tool calls still in flight (`tool_call`/`tool_call_update` not yet terminal). */
  inFlightToolCalls: number;
  /** The idle window that fired; present only when `mode` is `idle`. */
  idleMs?: number;
  /** The absolute ceiling that fired; present only when `mode` is `ceiling`. */
  ceilingMs?: number;
};

type NotificationHandler = (method: string, params: unknown) => void;
/** Returns true when the handler answered the request; false/void lets the next handler try. */
type ServerRequestHandler = (id: number | string, method: string, params: unknown) => boolean | void;
type ExitHandler = (reason: string) => void;

/**
 * The process-group transport used in production.
 *
 * readline is used rather than manual buffering so a partial line at a chunk
 * boundary is handled once, in one place, for both directions.
 */
export function spawnAgyAcpTransport(launch: AgyAcpLaunch = {}): AgyAcpTransport {
  const proc: AgyAcpProcess = startAgyAcpProcess({
    command: launch.command,
    args: launch.args,
    cwd: launch.cwd,
    env: launch.env,
  });
  const messageHandlers = new Set<(frame: string) => void>();
  const exitHandlers = new Set<ExitHandler>();
  let terminating = false;
  let exited = false;

  const reader = readline.createInterface({ input: proc.child.stdout });
  reader.on('line', (line: string) => {
    for (const handler of messageHandlers) {
      handler(line);
    }
  });
  // stderr is drained: an unread pipe can fill and stall the child. The ACP
  // protocol's own frames are the contract; log lines are not client-visible.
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
  // connection anyway; swallowing EPIPE here keeps an unhandled stream error
  // from crashing the process that owns the host.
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

/**
 * One JSON-RPC connection: request/response correlation, notification and
 * server-request dispatch, pid, and one idempotent close.
 */
export class AgyAcpConnection {
  private readonly createTransport: (launch: AgyAcpLaunch) => AgyAcpTransport;
  private readonly launch: AgyAcpLaunch;
  private readonly requestTimeoutMs: number;
  private readonly onProtocolError: (error: string) => void;
  private readonly notificationHandlers = new Set<NotificationHandler>();
  private readonly serverRequestHandlers = new Set<ServerRequestHandler>();
  private readonly exitHandlers = new Set<ExitHandler>();
  private readonly pending = new Map<number, PendingRequest>();
  /**
   * Tool calls the agent has announced but not yet reported terminal.
   *
   * ACP is one conversation per process, so this connection is also one turn
   * boundary: a `tool_call`/`tool_call_update` whose `status` is not
   * `completed`/`failed` is still running. The count is the reading a timeout
   * reports so "alive but cut off mid-tool" is distinguishable from "silently
   * gone". Reset at each `session/prompt`, because a previous turn that timed
   * out may never have reported its tools terminal and those belong to that
   * turn's reading, not this one's.
   */
  private readonly inFlightToolCalls = new Set<string>();
  private transport: AgyAcpTransport | null = null;
  private nextRequestId = 1;
  private closed = false;
  private exitReason: string | null = null;
  private initializeResult: unknown = null;

  constructor(options: AgyAcpConnectionOptions = {}) {
    this.createTransport = options.createTransport ?? spawnAgyAcpTransport;
    this.launch = options.launch ?? {};
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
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

  /** Sends `initialize` and records its result. */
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
   * `timeout` is either a number — one fixed window, no liveness reading — or a
   * watchdog, for a verb whose reply only arrives at the end of a long run.
   */
  request(
    method: string,
    params?: unknown,
    timeout: number | AgyAcpRequestWatchdog = this.requestTimeoutMs,
  ): Promise<unknown> {
    this.requireUsable();
    // A new prompt starts a new turn: its tool calls are its own. A previous
    // turn that timed out may never have reported its tools terminal, and
    // carrying them into this turn's reading would blame the wrong turn.
    if (method === 'session/prompt') {
      this.inFlightToolCalls.clear();
    }
    const id = this.nextRequestId++;
    return new Promise<unknown>((resolve, reject) => {
      const now = Date.now();
      const pending: PendingRequest = {
        resolve,
        reject,
        timer: null,
        idleTimer: null,
        method,
        watchdog: typeof timeout === 'number' ? null : timeout,
        startedAt: now,
        lastUpdateAt: now,
      };
      if (typeof timeout === 'number') {
        pending.timer = setTimeout(() => {
          const firedAt = Date.now();
          this.pending.delete(id);
          reject(agyAcpTimeoutError(method, `${timeout}ms`, {
            mode: 'fixed',
            elapsedMs: firedAt - pending.startedAt,
            lastUpdateAgoMs: firedAt - pending.lastUpdateAt,
            inFlightToolCalls: this.inFlightToolCalls.size,
          }));
        }, timeout);
      } else {
        pending.timer = setTimeout(() => {
          const firedAt = Date.now();
          this.pending.delete(id);
          clearPendingTimers(pending);
          reject(agyAcpTimeoutError(method, `the ${timeout.ceilingMs}ms ceiling`, {
            mode: 'ceiling',
            elapsedMs: firedAt - pending.startedAt,
            lastUpdateAgoMs: firedAt - pending.lastUpdateAt,
            inFlightToolCalls: this.inFlightToolCalls.size,
            ceilingMs: timeout.ceilingMs,
          }));
        }, timeout.ceilingMs);
        this.armIdleTimer(id, pending);
      }
      this.pending.set(id, pending);
      this.writeFrame({ jsonrpc: '2.0', id, method, params });
    });
  }

  /**
   * Restarts every watchdog request's idle window.
   *
   * Called for each frame the agent sends that is not a reply: an update, a
   * permission request, anything. That stream is the liveness signal the fixed
   * window lacked.
   */
  private touchWatchdogs(): void {
    const now = Date.now();
    for (const [id, pending] of this.pending) {
      // Every inbound frame is proof the agent is alive, so it also moves the
      // "time since last update" reading a watchdog's error body reports.
      pending.lastUpdateAt = now;
      if (pending.watchdog) {
        this.armIdleTimer(id, pending);
      }
    }
  }

  /** (Re)arms one watchdog request's idle window. */
  private armIdleTimer(id: number, pending: PendingRequest): void {
    if (!pending.watchdog) {
      return;
    }
    if (pending.idleTimer) {
      clearTimeout(pending.idleTimer);
    }
    pending.idleTimer = setTimeout(() => {
      const firedAt = Date.now();
      this.pending.delete(id);
      clearPendingTimers(pending);
      pending.reject(
        agyAcpTimeoutError(pending.method, `the ${pending.watchdog?.idleMs}ms idle window`, {
          mode: 'idle',
          elapsedMs: firedAt - pending.startedAt,
          lastUpdateAgoMs: firedAt - pending.lastUpdateAt,
          inFlightToolCalls: this.inFlightToolCalls.size,
          idleMs: pending.watchdog?.idleMs,
        }),
      );
    }, pending.watchdog.idleMs);
  }

  /**
   * Maintains the in-flight tool-call set from one inbound notification.
   *
   * ACP reports a tool's life on `session/update` with `sessionUpdate`
   * `tool_call` (announced) or `tool_call_update` (progressed); `status`
   * `completed`/`failed` is the terminal pair, and every other status — or an
   * absent one on the initial `tool_call` — means the call is still running.
   * The count is read when a window fires, so it follows the same vocabulary
   * the transcript normalizer maps.
   */
  private observeToolCall(frame: InboundFrame): void {
    if (frame.method !== 'session/update') {
      return;
    }
    const params = isRecord(frame.params) ? frame.params : null;
    const update = params && isRecord(params.update) ? params.update : null;
    if (!update) {
      return;
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
      return;
    }
    const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : null;
    if (!toolCallId) {
      return;
    }
    if (update.status === 'completed' || update.status === 'failed') {
      this.inFlightToolCalls.delete(toolCallId);
    } else {
      this.inFlightToolCalls.add(toolCallId);
    }
  }

  /** Sends one notification (no reply is expected). */
  notify(method: string, params?: unknown): void {
    this.requireUsable();
    this.writeFrame({ jsonrpc: '2.0', method, params });
  }

  /** Ends the process group and rejects every pending request. Idempotent. */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.failPending(new AppError('agy ACP connection was closed.', {
      code: 'AGY_ACP_CLOSED',
      statusCode: 409,
    }));
    const transport = this.transport;
    this.transport = null;
    await transport?.terminate();
  }

  private requireUsable(): void {
    if (this.closed) {
      throw new AppError('agy ACP connection is closed.', {
        code: 'AGY_ACP_CLOSED',
        statusCode: 409,
      });
    }
    if (this.exitReason !== null) {
      throw new AppError(`agy ACP process is gone (${this.exitReason}).`, {
        code: 'AGY_ACP_EXITED',
        statusCode: 409,
      });
    }
    if (!this.transport) {
      this.transport = this.createTransport(this.launch);
      this.attach(this.transport);
    }
  }

  private attach(transport: AgyAcpTransport): void {
    transport.onMessage((line) => this.handleLine(line));
    transport.onExit((reason) => {
      this.exitReason = reason;
      this.failPending(new AppError(`agy ACP process exited (${reason}).`, {
        code: 'AGY_ACP_EXITED',
        statusCode: 409,
      }));
      for (const handler of this.exitHandlers) {
        handler(reason);
      }
    });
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
    if (typeof frame !== 'object' || frame === null) {
      this.onProtocolError('inbound frame is not an object');
      return;
    }

    const hasId = frame.id !== undefined && frame.id !== null;
    if (typeof frame.method === 'string') {
      // A frame that is not a reply is the agent still working — that is the
      // liveness signal a watchdog request's idle window is armed on.
      this.touchWatchdogs();
      this.observeToolCall(frame);
      if (hasId) {
        this.dispatchServerRequest(frame.id as number | string, frame.method, frame.params);
      } else {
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
    clearPendingTimers(pending);
    if (frame.error) {
      pending.reject(new AppError(
        `agy ACP ${pending.method} failed: ${frame.error.message ?? 'unknown error'}`,
        { code: 'AGY_ACP_RPC_ERROR', statusCode: 502 },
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
    this.writeFrame({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }

  /** Answers one agent→client request with a result the caller owns. */
  respondToServerRequest(id: number | string, result: unknown): void {
    this.writeFrame({ jsonrpc: '2.0', id, result });
  }

  /** Answers one agent→client request with a JSON-RPC error. */
  rejectServerRequest(id: number | string, code: number, message: string): void {
    this.writeFrame({ jsonrpc: '2.0', id, error: { code, message } });
  }

  private writeFrame(frame: Record<string, unknown>): void {
    if (this.closed) {
      throw new AppError('agy ACP connection is closed.', {
        code: 'AGY_ACP_CLOSED',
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
      clearPendingTimers(pending);
      pending.reject(error);
    }
  }
}

/** Reads a human-readable reason from an arbitrary thrown value. */
export function agyAcpErrorReason(error: unknown): string {
  return errorMessage(error);
}

/** The failure one expired window produces; `window` names which one ran out. */
function agyAcpTimeoutError(
  method: string,
  window: string,
  details: AgyAcpTimeoutDetails,
): AppError {
  return new AppError(`agy ACP did not answer ${method} within ${window}`, {
    code: 'AGY_ACP_REQUEST_TIMEOUT',
    statusCode: 504,
    details,
  });
}

/** Releases both of a pending request's timers. */
function clearPendingTimers(pending: PendingRequest): void {
  if (pending.timer) {
    clearTimeout(pending.timer);
    pending.timer = null;
  }
  if (pending.idleTimer) {
    clearTimeout(pending.idleTimer);
    pending.idleTimer = null;
  }
}
