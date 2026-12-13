import { AppError, isRecord } from '@/shared/utils.js';

import type { AcpTransport } from './acp-transport.js';

/**
 * The JSON-RPC 2.0 envelope every ACP connection shares.
 *
 * WHY THIS EXISTS. `AgyAcpConnection` and `CodebuddyAcpConnection` had grown
 * the same correlation/dispatch/close machine verbatim: a pending-request map
 * keyed by id, notification and agent→client request handlers, one lazily
 * started transport, and an exit path that rejects everything in flight. Only
 * the provider-name string (and its error-code prefix) differed, which is
 * exactly what archguard reported as `requireUsable` / `attach` / `close` /
 * `writeFrame` clone groups.
 *
 * Provider-specific pieces stay in the subclass: the request/deadline model
 * (`request()`), how a reply settles (`settleReply`), and how a pending entry
 * is abandoned on close/exit (`abandonPending`). Those are the only places the
 * learners genuinely differ — agy keeps a late-reply hook and a progress
 * watchdog; codebuddy arms one idle window — so they are abstract rather than
 * forced into one shape.
 */

export type AcpJsonRpcError = { code?: number; message?: string; data?: unknown };

export type AcpInboundFrame = {
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: AcpJsonRpcError;
};

export type AcpNotificationHandler = (method: string, params: unknown) => void;
/** Returns true when the handler answered the request; false/void lets the next handler try. */
export type AcpServerRequestHandler = (
  id: number | string,
  method: string,
  params: unknown,
) => boolean | void;
export type AcpExitHandler = (reason: string) => void;

/** The slice of a pending request the envelope itself reads and settles. */
export type AcpPendingRequest = {
  resolve: (result: unknown) => void;
  reject: (failure: Error) => void;
  method: string;
};

export type AcpConnectionBaseOptions<Launch> = {
  /** Human-readable provider name (`agy`, `codebuddy`); used in every error sentence. */
  providerName: string;
  /** Upper-case error-code prefix (`AGY`, `CODEBUDDY`). */
  errorCodePrefix: string;
  /**
   * The subject of the close/unusable sentences; defaults to
   * `${providerName} ACP connection`. A learner whose public surface calls the
   * same object a host (`DSH ACP host`) passes that noun so the sentences it
   * emitted before the extraction stay verbatim.
   */
  connectionLabel?: string;
  createTransport: (launch: Launch) => AcpTransport;
  launch: Launch;
  requestTimeoutMs: number;
  onProtocolError: (error: string) => void;
};

/**
 * One JSON-RPC connection: request/response correlation, notification and
 * server-request dispatch, pid, and one idempotent close.
 *
 * This class owns the envelope only. Session identity, turn state and replay
 * isolation belong to each provider's host driver.
 */
export abstract class AcpConnectionBase<
  Launch,
  Pending extends AcpPendingRequest,
> {
  protected readonly providerName: string;
  protected readonly errorCodePrefix: string;
  protected readonly connectionLabel: string;
  protected readonly createTransport: (launch: Launch) => AcpTransport;
  protected readonly launch: Launch;
  protected readonly requestTimeoutMs: number;
  protected readonly onProtocolError: (error: string) => void;
  protected readonly notificationHandlers = new Set<AcpNotificationHandler>();
  protected readonly serverRequestHandlers = new Set<AcpServerRequestHandler>();
  private readonly exitHandlers = new Set<AcpExitHandler>();
  protected readonly pending = new Map<number, Pending>();
  protected transport: AcpTransport | null = null;
  protected nextRequestId = 1;
  protected closed = false;
  protected exitReason: string | null = null;
  protected initializeResult: unknown = null;

  protected constructor(options: AcpConnectionBaseOptions<Launch>) {
    this.providerName = options.providerName;
    this.errorCodePrefix = options.errorCodePrefix;
    this.connectionLabel = options.connectionLabel ?? `${options.providerName} ACP connection`;
    this.createTransport = options.createTransport;
    this.launch = options.launch;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.onProtocolError = options.onProtocolError;
  }

  /**
   * Sends one request and resolves with its `result`.
   *
   * The deadline model is per provider: agy distinguishes a fixed window from
   * its progress watchdog, codebuddy a fixed ceiling from a progress-aware idle
   * window. The envelope only needs to know a promise is produced.
   */
  abstract request(method: string, params?: unknown): Promise<unknown>;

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
  onNotification(handler: AcpNotificationHandler): () => void {
    this.notificationHandlers.add(handler);
    return () => {
      this.notificationHandlers.delete(handler);
    };
  }

  /** Registers a server-request handler; returns an unsubscribe function. */
  onServerRequest(handler: AcpServerRequestHandler): () => void {
    this.serverRequestHandlers.add(handler);
    return () => {
      this.serverRequestHandlers.delete(handler);
    };
  }

  /** Registers a handler for a process that goes away on its own. */
  onExit(handler: AcpExitHandler): void {
    this.exitHandlers.add(handler);
  }

  /**
   * Sends `initialize` and records its result.
   *
   * The client capabilities are deliberately empty: `terminal`/`fs` are
   * delegation switches, and NOT advertising them is what makes the agent
   * execute its own tools. Advertising them would require a terminal/fs
   * implementation this milestone does not mount.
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
    this.failPending(this.connectionWasClosedError());
    await this.terminateTransport();
  }

  /**
   * Ends the transport and drops the reference.
   *
   * A learner whose public stop reports the process-group reading overrides
   * this to keep what the transport returned (`stopReading`); the base itself
   * has no use for the reading and discards it.
   */
  protected async terminateTransport(): Promise<void> {
    await this.takeTransport()?.terminate();
  }

  /** Detaches and returns the transport, so an override can keep its stop reading. */
  protected takeTransport(): AcpTransport | null {
    const transport = this.transport;
    this.transport = null;
    return transport;
  }

  protected requireUsable(): void {
    if (this.closed) {
      throw this.connectionClosedError();
    }
    if (this.exitReason !== null) {
      throw this.processGoneError(this.exitReason);
    }
    if (!this.transport) {
      this.transport = this.createTransport(this.launch);
      this.attach(this.transport);
    }
  }

  protected writeFrame(frame: Record<string, unknown>): void {
    if (this.closed) {
      throw this.connectionClosedError();
    }
    if (!this.transport) {
      this.transport = this.createTransport(this.launch);
      this.attach(this.transport);
    }
    this.transport.write(JSON.stringify(frame));
  }

  private attach(transport: AcpTransport): void {
    transport.onMessage((line) => this.handleLine(line));
    transport.onExit((reason) => {
      this.exitReason = reason;
      this.failPending(this.processExitedError(reason));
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
    let frame: AcpInboundFrame;
    try {
      frame = JSON.parse(trimmed) as AcpInboundFrame;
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
      // Every non-reply frame is the agent still working: the provider seam
      // reads it before dispatch (agy's watchdog/progress, codebuddy's idle).
      this.observeInboundFrame(frame, hasId);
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
    this.settleReply(pending, frame);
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

  private failPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      this.abandonPending(pending, error);
    }
  }

  /** Provider seam: observes one non-reply frame before it is dispatched. */
  protected observeInboundFrame(_frame: AcpInboundFrame, _hasId: boolean): void {}

  /** Provider seam: clears a pending entry's timers and resolves/rejects it with one reply. */
  protected abstract settleReply(pending: Pending, frame: AcpInboundFrame): void;

  /** Provider seam: clears a pending entry's timers and rejects it on close/exit. */
  protected abstract abandonPending(pending: Pending, error: Error): void;

  private connectionClosedError(): AppError {
    return new AppError(`${this.connectionLabel} is closed.`, {
      code: `${this.errorCodePrefix}_ACP_CLOSED`,
      statusCode: 409,
    });
  }

  private connectionWasClosedError(): AppError {
    return new AppError(`${this.connectionLabel} was closed.`, {
      code: `${this.errorCodePrefix}_ACP_CLOSED`,
      statusCode: 409,
    });
  }

  private processGoneError(reason: string): AppError {
    return new AppError(`${this.providerName} ACP process is gone (${reason}).`, {
      code: `${this.errorCodePrefix}_ACP_EXITED`,
      statusCode: 409,
    });
  }

  private processExitedError(reason: string): AppError {
    return new AppError(`${this.providerName} ACP process exited (${reason}).`, {
      code: `${this.errorCodePrefix}_ACP_EXITED`,
      statusCode: 409,
    });
  }
}
