import {
  AcpConnectionBase,
  type AcpInboundFrame,
  type AcpPendingRequest,
} from '@/modules/providers/shared/base/acp-connection.js';
import {
  spawnAcpTransport,
  startAcpProcess,
  type AcpChild,
  type AcpLaunch,
  type AcpProcess,
  type AcpStopResult,
  type AcpTransport,
} from '@/modules/providers/shared/base/acp-transport.js';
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
 * The shared spawn/readline/exit machine and the correlation envelope live in
 * `shared/base/`; this module keeps codebuddy's own deadline model (one fixed
 * ceiling, or a progress-aware idle window for a prompt).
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
export type CodebuddyAcpChild = AcpChild;

/** The launch facts the transport needs. */
export type CodebuddyAcpLaunch = AcpLaunch;

export type CodebuddyAcpStopResult = AcpStopResult;

export type CodebuddyAcpProcess = AcpProcess;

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
  return startAcpProcess(options, { command: 'codebuddy', args: ['--acp'] });
}

/** The byte-level transport one connection owns (shared with every ACP learner). */
export type CodebuddyAcpTransport = AcpTransport;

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
  return spawnAcpTransport(launch, startCodebuddyAcpProcess);
}

type PendingRequest = AcpPendingRequest & {
  timer: ReturnType<typeof setTimeout>;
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
 * One JSON-RPC connection: the shared envelope plus codebuddy's fixed/idle
 * deadline model.
 *
 * Session identity, turn state and replay isolation belong to
 * `codebuddy-host-driver.ts`.
 */
export class CodebuddyAcpConnection extends AcpConnectionBase<
  CodebuddyAcpLaunch,
  PendingRequest
> {
  constructor(options: CodebuddyAcpConnectionOptions = {}) {
    super({
      providerName: 'codebuddy',
      errorCodePrefix: 'CODEBUDDY',
      createTransport: options.createTransport ?? spawnCodebuddyAcpTransport,
      launch: options.launch ?? {},
      requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_CODEBUDDY_ACP_REQUEST_TIMEOUT_MS,
      onProtocolError: options.onProtocolError ?? (() => {}),
    });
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

  /** Provider seam: one notification's `session/update` re-arms its prompt's idle window. */
  protected observeInboundFrame(frame: AcpInboundFrame, hasId: boolean): void {
    // A frame with an id is a server request, never the progress signal a
    // prompt is waiting on.
    if (!hasId) {
      this.renewProgress(frame.method ?? '', frame.params);
    }
  }

  /** Provider seam: settle one reply, rejecting with the protocol error body. */
  protected settleReply(pending: PendingRequest, frame: AcpInboundFrame): void {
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

  /** Provider seam: clear the deadline and reject the entry on close/exit. */
  protected abandonPending(pending: PendingRequest, error: Error): void {
    clearTimeout(pending.timer);
    pending.reject(error);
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
}
