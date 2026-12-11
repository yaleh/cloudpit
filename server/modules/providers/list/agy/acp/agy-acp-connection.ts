import { AppError, errorMessage, isRecord } from '@/shared/utils.js';

import {
  AcpConnectionBase,
  type AcpInboundFrame,
  type AcpPendingRequest,
} from '@/modules/providers/shared/base/acp-connection.js';
import {
  spawnAcpTransport,
  type AcpLaunch,
  type AcpTransport,
} from '@/modules/providers/shared/base/acp-transport.js';

import {
  shouldCease,
  type AgyAcpCeaseDecision,
  type AgyAcpCeilingReading,
} from './agy-acp-ceiling-policy.js';
import { startAgyAcpProcess } from './agy-acp-process.js';

/**
 * A long-lived newline-delimited JSON-RPC 2.0 connection to one `agy acp`
 * process.
 *
 * The ACP transport is newline-delimited JSON over stdio: requests carry an
 * `id`, notifications do not, and the agent may itself send requests
 * (`session/request_permission`). The shared envelope — correlation, dispatch,
 * one idempotent close — lives in `shared/base/acp-connection.ts`; this class
 * adds agy's own deadline model (a fixed window or a progress watchdog) and its
 * in-flight tool-call reading. `agy-acp-client.ts` and the host driver layer
 * sessions and turns on top.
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
 * `idleMs` is the liveness limit: every inbound frame the agent sends is proof
 * it is alive, so the idle timer restarts on each one. `ceilingMs` is the
 * PROGRESS limit — it bounds time WITHOUT a completed/failed `tool_call`, not
 * total wall clock. Without it a wedged agent that keeps emitting heartbeats
 * would hold the turn forever; with it a working turn is never cut merely for
 * being long (the 2026-12-09 turn was cut 6 s after its last completed step).
 */
export type AgyAcpRequestWatchdog = {
  /** Longest silence tolerated before the agent is presumed gone. */
  idleMs: number;
  /** Longest time WITHOUT PROGRESS tolerated before the turn is cut. */
  ceilingMs: number;
};

/** The byte-level transport one connection owns (shared with every ACP learner). */
export type AgyAcpTransport = AcpTransport;

/** The launch facts the default transport needs. */
export type AgyAcpLaunch = AcpLaunch;

export type AgyAcpConnectionOptions = {
  /** Starts the transport for one process; defaults to spawning `agy acp`. */
  createTransport?: (launch: AgyAcpLaunch) => AgyAcpTransport;
  launch?: AgyAcpLaunch;
  /** Per-request ceiling; defaults to {@link DEFAULT_REQUEST_TIMEOUT_MS}. */
  requestTimeoutMs?: number;
  /** Called for a line that is not valid JSON, or a frame that is neither reply nor request. */
  onProtocolError?: (error: string) => void;
};

/**
 * Caller faces for one request. `session/prompt` may outlive its watchdog, so
 * `onLateReply` keeps the eventual reply observable instead of dropping it.
 */
export type AgyAcpRequestHooks = {
  /** Called with the settlement of a reply that arrived after the request's window fired. */
  onLateReply?: (settlement: { result?: unknown; error?: Error }) => void;
};

type PendingRequest = AcpPendingRequest & {
  /** The ceiling (watchdog mode) or the whole window (fixed mode), re-armed on progress. */
  timer: ReturnType<typeof setTimeout> | null;
  /** The idle window; non-null only for watchdog mode. */
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** The watchdog this request was opened with, or null in fixed mode. */
  watchdog: AgyAcpRequestWatchdog | null;
  /** When the request was written; the elapsed reading is measured from here. */
  startedAt: number;
  /** When the last inbound frame arrived; the liveness reading a watchdog acts on. */
  lastUpdateAt: number;
  /** When the last completed/failed tool call landed; the progress reading the ceiling acts on. */
  lastProgressAt: number;
  /** Completed/failed tool calls seen this turn; a reading, not part of the decision. */
  progressCount: number;
  /** Caller hooks for this request; `lateSettled` marks a retained late reply. */
  hooks: AgyAcpRequestHooks | null;
  lateSettled: boolean;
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
  /**
   * Completed/failed tool calls seen this turn.
   *
   * Paired with `lastProgressAgoMs`, this is what separates "cut off in a turn
   * that was doing work" (`progressCount > 0`) from "cut off in a turn that
   * produced nothing" (`progressCount === 0`).
   */
  progressCount: number;
  /** Time since the last completed/failed tool call — the progress ceiling's reading. */
  lastProgressAgoMs: number;
  /** The idle window that fired; present only when `mode` is `idle`. */
  idleMs?: number;
  /** The absolute ceiling that fired; present only when `mode` is `ceiling`. */
  ceilingMs?: number;
};

/**
 * The process-group transport used in production.
 *
 * readline is used rather than manual buffering so a partial line at a chunk
 * boundary is handled once, in one place, for both directions.
 */
export function spawnAgyAcpTransport(launch: AgyAcpLaunch = {}): AgyAcpTransport {
  return spawnAcpTransport(launch, startAgyAcpProcess);
}

/**
 * One JSON-RPC connection: the shared envelope plus agy's watchdog and
 * in-flight tool-call reading.
 */
export class AgyAcpConnection extends AcpConnectionBase<AgyAcpLaunch, PendingRequest> {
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

  constructor(options: AgyAcpConnectionOptions = {}) {
    super({
      providerName: 'agy',
      errorCodePrefix: 'AGY',
      createTransport: options.createTransport ?? spawnAgyAcpTransport,
      launch: options.launch ?? {},
      requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      onProtocolError: options.onProtocolError ?? (() => {}),
    });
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
    hooks?: AgyAcpRequestHooks,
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
        // A turn starts with no progress: time-since-progress is the turn's own
        // age until the first tool call lands, which is what makes an idle turn
        // still trip the ceiling (AC3).
        lastProgressAt: now,
        progressCount: 0,
        hooks: hooks ?? null,
        lateSettled: false,
      };
      if (typeof timeout === 'number') {
        pending.timer = setTimeout(() => {
          const firedAt = Date.now();
          this.pending.delete(id);
          clearPendingTimers(pending);
          reject(agyAcpTimeoutError(method, `${timeout}ms`, {
            mode: 'fixed',
            elapsedMs: firedAt - pending.startedAt,
            lastUpdateAgoMs: firedAt - pending.lastUpdateAt,
            inFlightToolCalls: this.inFlightToolCalls.size,
            progressCount: pending.progressCount,
            lastProgressAgoMs: firedAt - pending.lastProgressAt,
          }));
          this.retainLateReply(id, pending);
        }, timeout);
      } else {
        // The ceiling is a NO-PROGRESS bound, so `armCeilingTimer` re-arms it
        // from every completed tool call; the idle window re-arms from every
        // frame (unchanged).
        this.armCeilingTimer(id, pending);
        this.armIdleTimer(id, pending);
      }
      this.pending.set(id, pending);
      this.writeFrame({ jsonrpc: '2.0', id, method, params });
    });
  }

  /**
   * Provider seam: every non-reply frame moves the liveness reading and may
   * finish a tool call (which is the ceiling's progress signal).
   */
  protected observeInboundFrame(frame: AcpInboundFrame): void {
    this.touchWatchdogs();
    this.observeToolCall(frame);
  }

  /** Provider seam: settle one reply, including a retained late reply. */
  protected settleReply(pending: PendingRequest, frame: AcpInboundFrame): void {
    clearPendingTimers(pending);
    if (pending.lateSettled) {
      // The window already fired; this reply ends the agent's cancellation.
      pending.hooks?.onLateReply?.(frame.error
        ? { error: agyAcpRpcError(pending.method, frame.error) }
        : { result: frame.result });
      return;
    }
    if (frame.error) {
      pending.reject(agyAcpRpcError(pending.method, frame.error));
      return;
    }
    pending.resolve(frame.result);
  }

  /** Provider seam: a retained entry already rejected its caller; close/exit is its last settlement. */
  protected abandonPending(pending: PendingRequest, error: Error): void {
    clearPendingTimers(pending);
    pending.reject(error);
    if (pending.lateSettled) {
      pending.hooks?.onLateReply?.({ error });
    }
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
    const watchdog = pending.watchdog;
    if (!watchdog) {
      return;
    }
    if (pending.idleTimer) {
      clearTimeout(pending.idleTimer);
    }
    pending.idleTimer = setTimeout(() => {
      // The idle window is a liveness bound, but the pure policy is what names
      // the window that fired (idle vs the nearer progress ceiling).
      const decision = shouldCease(this.watchdogReading(pending, Date.now()));
      if (!decision.cease) {
        // A frame landed at the deadline; restart the window from it.
        this.armIdleTimer(id, pending);
        return;
      }
      this.pending.delete(id);
      clearPendingTimers(pending);
      pending.reject(this.watchdogError(pending, decision));
      this.retainLateReply(id, pending);
    }, watchdog.idleMs);
  }

  /**
   * (Re)arms the PROGRESS ceiling.
   *
   * Called once when the prompt is written and again on every completed/failed
   * tool call: the ceiling bounds time WITHOUT progress, so a working turn
   * pushes it forward indefinitely and is never cut for being long.
   */
  private armCeilingTimer(id: number, pending: PendingRequest): void {
    const watchdog = pending.watchdog;
    if (!watchdog) {
      return;
    }
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    pending.timer = setTimeout(() => this.checkCeiling(id, pending), watchdog.ceilingMs);
  }

  /** Fires a re-armed progress ceiling, re-arming again if progress just landed. */
  private checkCeiling(id: number, pending: PendingRequest): void {
    const watchdog = pending.watchdog;
    if (!watchdog || !this.pending.has(id)) {
      return;
    }
    const now = Date.now();
    const decision = shouldCease(this.watchdogReading(pending, now));
    if (!decision.cease) {
      // Progress landed at the deadline; re-arm for what is left of the window.
      const remaining = Math.max(0, watchdog.ceilingMs - (now - pending.lastProgressAt));
      pending.timer = setTimeout(() => this.checkCeiling(id, pending), remaining);
      return;
    }
    this.pending.delete(id);
    clearPendingTimers(pending);
    pending.reject(this.watchdogError(pending, decision));
    this.retainLateReply(id, pending);
  }

  /**
   * Keeps a timed-out request addressable for its caller's late reply: the
   * agent's terminal reply may arrive after the window fired (a cancel), and
   * dropping it would hide that the cancellation completed.
   */
  private retainLateReply(id: number, pending: PendingRequest): void {
    if (!pending.hooks?.onLateReply) {
      return;
    }
    pending.lateSettled = true;
    pending.watchdog = null;
    clearPendingTimers(pending);
    this.pending.set(id, pending);
  }

  /** Snapshot of a turn's timing, as the pure policy reads it. */
  private watchdogReading(pending: PendingRequest, now: number): AgyAcpCeilingReading {
    const watchdog = pending.watchdog;
    return {
      elapsedMs: now - pending.startedAt,
      lastProgressAgoMs: now - pending.lastProgressAt,
      lastUpdateAgoMs: now - pending.lastUpdateAt,
      progressCount: pending.progressCount,
      idleMs: watchdog?.idleMs ?? 0,
      ceilingMs: watchdog?.ceilingMs ?? 0,
    };
  }

  /** The AppError one watchdog decision produces, carrying the seven-key body. */
  private watchdogError(
    pending: PendingRequest,
    decision: Extract<AgyAcpCeaseDecision, { cease: true }>,
  ): AppError {
    const now = Date.now();
    const details: AgyAcpTimeoutDetails = {
      mode: decision.mode,
      elapsedMs: now - pending.startedAt,
      lastUpdateAgoMs: now - pending.lastUpdateAt,
      inFlightToolCalls: this.inFlightToolCalls.size,
      progressCount: pending.progressCount,
      lastProgressAgoMs: now - pending.lastProgressAt,
    };
    if (decision.mode === 'idle') {
      details.idleMs = pending.watchdog?.idleMs;
    } else {
      details.ceilingMs = pending.watchdog?.ceilingMs;
    }
    const window = decision.mode === 'idle'
      ? `the ${decision.windowMs}ms idle window`
      : `the ${decision.windowMs}ms ceiling`;
    return agyAcpTimeoutError(pending.method, window, details);
  }

  /**
   * Maintains the in-flight tool-call set from one inbound notification, and
   * records PROGRESS when a call finishes.
   *
   * ACP reports a tool's life on `session/update` with `sessionUpdate`
   * `tool_call` (announced) or `tool_call_update` (progressed); `status`
   * `completed`/`failed` is the terminal pair, and every other status — or an
   * absent one on the initial `tool_call` — means the call is still running.
   * The count is read when a window fires, so it follows the same vocabulary
   * the transcript normalizer maps. A terminal status is also the progress
   * signal the ceiling re-arms on.
   */
  private observeToolCall(frame: AcpInboundFrame): void {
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
      // A finished tool call is PROGRESS: push the no-progress ceiling forward
      // so a working turn is never cut for being long (the defect this fixes).
      const now = Date.now();
      for (const [id, pending] of this.pending) {
        if (!pending.watchdog) {
          continue;
        }
        pending.lastProgressAt = now;
        pending.progressCount += 1;
        this.armCeilingTimer(id, pending);
      }
    } else {
      this.inFlightToolCalls.add(toolCallId);
    }
  }
}

/** Reads a human-readable reason from an arbitrary thrown value. */
export function agyAcpErrorReason(error: unknown): string {
  return errorMessage(error);
}

/** The AppError one agent reply error produces. */
function agyAcpRpcError(method: string, error: { message?: string }): AppError {
  return new AppError(`agy ACP ${method} failed: ${error.message ?? 'unknown error'}`, {
    code: 'AGY_ACP_RPC_ERROR',
    statusCode: 502,
  });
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
