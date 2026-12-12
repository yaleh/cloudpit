import { AppError, isRecord } from '@/shared/utils.js';

/**
 * Progress-aware deadline for one `session/prompt` turn (M2).
 *
 * ACP answers `session/prompt` only when the whole turn ends, so one fixed
 * timer over it is a bet on turn length. The 2026-12-12 incident is that bet
 * losing: a healthy turn that ran 242 s (≈35 tool calls) was cut at the fixed
 * 120 s `DEFAULT_REQUEST_TIMEOUT_MS`, the UI showed
 * `DSH ACP session/prompt timed out after 120000ms`, and the agent kept
 * working for another two minutes before writing its answer to the journal.
 *
 * The replacement reads the turn's own `session/update` stream:
 *
 *   · every frame for this request's session restarts the IDLE window — a
 *     silent agent is a dead agent;
 *   · a completed/failed tool call restarts the PROGRESS ceiling — time
 *     without a finished step — so an agent that keeps chatting but never
 *     completes a step is still bounded, while a working turn is never cut
 *     merely for being long.
 *
 * Control requests never arm this: they keep the fixed ceiling in `host.ts`,
 * because their replies are not preceded by a progress stream and a late
 * answer must fail on its own deadline.
 */

/** The environment override an operator uses to tune the prompt idle window. */
export const DSH_ACP_PROMPT_IDLE_TIMEOUT_ENV = 'DSH_ACP_PROMPT_IDLE_TIMEOUT_MS';

/** The environment override an operator uses to tune the no-progress ceiling. */
export const DSH_ACP_PROMPT_CEILING_ENV = 'DSH_ACP_PROMPT_CEILING_MS';

/** How long a prompt may be silent before the turn is presumed dead. */
export const DEFAULT_DSH_ACP_PROMPT_IDLE_TIMEOUT_MS = 120_000;

/** How long a prompt may go without a completed/failed tool call. */
export const DEFAULT_DSH_ACP_PROMPT_CEILING_MS = 10 * 60_000;

/**
 * The machine-readable code a prompt deadline carries.
 *
 * Deliberately the SAME code the host's fixed request ceiling uses: the
 * driver's timeout path (cancel + cancellation gate) branches on it, so an
 * idle/ceiling prompt timeout must be indistinguishable by code and
 * distinguishable by `details.mode` — otherwise a prompt timeout would settle
 * locally without cancelling the agent's still-running turn.
 */
export const DSH_ACP_PROMPT_TIMEOUT_CODE = 'DSH_ACP_REQUEST_TIMEOUT';

function readPositive(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * Resolves the prompt idle window: an explicit caller value wins, then the
 * environment override, then the host's own fixed request ceiling (so a
 * caller that tuned the old per-request deadline keeps an equivalent silence
 * bound), then the shipped 120 s default. A non-positive or unparsable value
 * is ignored rather than disabling the watchdog — a turn that goes silent must
 * still settle.
 */
export function resolveDshPromptIdleTimeoutMs(
  explicit?: number,
  env: NodeJS.ProcessEnv = process.env,
  fallback?: number,
): number {
  return readPositive(explicit)
    ?? readPositive(env[DSH_ACP_PROMPT_IDLE_TIMEOUT_ENV])
    ?? readPositive(fallback)
    ?? DEFAULT_DSH_ACP_PROMPT_IDLE_TIMEOUT_MS;
}

/** Resolves the prompt no-progress ceiling with the same precedence rules. */
export function resolveDshPromptCeilingMs(
  explicit?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  return readPositive(explicit)
    ?? readPositive(env[DSH_ACP_PROMPT_CEILING_ENV])
    ?? DEFAULT_DSH_ACP_PROMPT_CEILING_MS;
}

/**
 * How one request waits for its reply.
 *
 * `timeoutMs` is the fixed ceiling and is what control requests keep. When it
 * is omitted for `session/prompt`, the request is progress-aware instead: only
 * a window with no `session/update` for the prompt's session (idle) or no
 * completed step (ceiling) fails it. No fixed total window is applied to a
 * prompt — that is the whole point of the distinction.
 */
export type DshAcpRequestOptions = {
  /** Fixed ceiling. On `session/prompt` it opts out of the watchdog. */
  timeoutMs?: number;
  /** Prompt idle-window override; defaults to the host's prompt idle window. */
  idleTimeoutMs?: number;
  /** Prompt no-progress ceiling override. */
  ceilingMs?: number;
  /** The session whose updates renew the windows; defaults to `params.sessionId`. */
  progressSessionId?: string;
};

/** Which window ended a prompt turn. */
export type DshPromptTimeoutMode = 'idle' | 'ceiling';

/**
 * The structured body a prompt timeout carries on `AppError.details`.
 *
 * It answers what the flattened message cannot: which window fired, how long
 * the turn actually ran, how long it had been silent, and how many steps it
 * completed before it was cut — the reading that separates "wedged" from "long
 * but working".
 */
export type DshPromptTimeoutDetails = {
  mode: DshPromptTimeoutMode;
  /** The ACP session the turn belonged to; null when the request named none. */
  sessionId: string | null;
  /** Total time the prompt waited before the window fired. */
  elapsedMs: number;
  /** Time since the last inbound frame — the idle window's reading. */
  lastUpdateAgoMs: number;
  /** Time since the last completed/failed tool call — the ceiling's reading. */
  lastProgressAgoMs: number;
  /** Completed/failed tool calls seen this turn. */
  progressCount: number;
  /** The idle window that fired; present only when `mode` is `idle`. */
  idleMs?: number;
  /** The ceiling that fired; present only when `mode` is `ceiling`. */
  ceilingMs?: number;
};

export type DshPromptWatchdogOptions = {
  /** The ACP session whose `session/update` frames renew this request. */
  sessionId: string | null;
  /** Longest silence tolerated before the agent is presumed gone. */
  idleMs: number;
  /** Longest time without a completed/failed tool call tolerated. */
  ceilingMs: number;
  /** Called exactly once, when a window expires. */
  onTimeout: (error: AppError) => void;
};

/** True for the tool-call updates that count as a finished step. */
function isTerminalToolCall(update: Record<string, unknown>): boolean {
  const kind = update.sessionUpdate;
  if (kind !== 'tool_call' && kind !== 'tool_call_update') return false;
  return update.status === 'completed' || update.status === 'failed';
}

/**
 * One prompt's two deadlines: a silence window and a no-progress ceiling.
 *
 * Both are re-armed from readings rather than trusted blindly: a timer that
 * becomes runnable just as a frame lands must not cut a turn that just proved
 * it is alive. `observe` is the only liveness input; frames for another
 * session are ignored, so one conversation's traffic cannot keep another
 * conversation's turn alive.
 */
export class DshPromptWatchdog {
  private readonly sessionId: string | null;
  private readonly idleMs: number;
  private readonly ceilingMs: number;
  private readonly onTimeout: (error: AppError) => void;
  private idleTimer: NodeJS.Timeout | null = null;
  private ceilingTimer: NodeJS.Timeout | null = null;
  private readonly startedAt: number;
  private lastUpdateAt: number;
  private lastProgressAt: number;
  private progressCount = 0;
  private settled = false;

  constructor(options: DshPromptWatchdogOptions) {
    if (options.idleMs <= 0 || options.ceilingMs <= 0) {
      throw new AppError('DSH prompt watchdog needs positive idle and ceiling windows.', {
        code: 'DSH_ACP_WATCHDOG_INVALID',
        statusCode: 500,
      });
    }
    this.sessionId = options.sessionId;
    this.idleMs = options.idleMs;
    this.ceilingMs = options.ceilingMs;
    this.onTimeout = options.onTimeout;
    const now = Date.now();
    this.startedAt = now;
    this.lastUpdateAt = now;
    // A turn starts with no progress: time-since-progress is the turn's own
    // age until the first step lands, so a silent turn still trips the ceiling.
    this.lastProgressAt = now;
  }

  /** Arms both windows. Idempotent; a stopped watchdog stays stopped. */
  start(): void {
    this.armIdle();
    this.armCeiling();
  }

  /**
   * Feeds one `session/update` frame to this prompt.
   *
   * Every frame for the session is liveness (the idle window restarts); only a
   * terminal tool call is PROGRESS (the ceiling restarts).
   */
  observe(sessionId: string | null, update: Record<string, unknown>): void {
    if (this.settled) return;
    if (this.sessionId !== null && sessionId !== this.sessionId) return;
    this.lastUpdateAt = Date.now();
    this.armIdle();
    if (!isTerminalToolCall(update)) return;
    this.lastProgressAt = Date.now();
    this.progressCount += 1;
    this.armCeiling();
  }

  /** Releases both timers; called when the reply settles or the host closes. */
  stop(): void {
    this.settled = true;
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.ceilingTimer !== null) {
      clearTimeout(this.ceilingTimer);
      this.ceilingTimer = null;
    }
  }

  private armIdle(): void {
    if (this.settled) return;
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.checkIdle(), this.idleMs);
  }

  private checkIdle(): void {
    if (this.settled) return;
    this.idleTimer = null;
    const silentFor = Date.now() - this.lastUpdateAt;
    if (silentFor < this.idleMs) {
      this.idleTimer = setTimeout(() => this.checkIdle(), this.idleMs - silentFor);
      return;
    }
    this.fire('idle');
  }

  private armCeiling(): void {
    if (this.settled) return;
    if (this.ceilingTimer !== null) clearTimeout(this.ceilingTimer);
    this.ceilingTimer = setTimeout(() => this.checkCeiling(), this.ceilingMs);
  }

  private checkCeiling(): void {
    if (this.settled) return;
    this.ceilingTimer = null;
    const sinceProgress = Date.now() - this.lastProgressAt;
    if (sinceProgress < this.ceilingMs) {
      this.ceilingTimer = setTimeout(() => this.checkCeiling(), this.ceilingMs - sinceProgress);
      return;
    }
    this.fire('ceiling');
  }

  /** Settles the windows, then reports the one that expired. */
  private fire(mode: DshPromptTimeoutMode): void {
    if (this.settled) return;
    const now = Date.now();
    const details: DshPromptTimeoutDetails = {
      mode,
      sessionId: this.sessionId,
      elapsedMs: now - this.startedAt,
      lastUpdateAgoMs: now - this.lastUpdateAt,
      lastProgressAgoMs: now - this.lastProgressAt,
      progressCount: this.progressCount,
    };
    if (mode === 'idle') details.idleMs = this.idleMs;
    else details.ceilingMs = this.ceilingMs;
    const reason = mode === 'idle'
      ? `made no progress for ${this.idleMs}ms (idle window)`
      : `produced no completed step for ${this.ceilingMs}ms (progress ceiling)`;
    this.stop();
    this.onTimeout(new AppError(`DSH ACP session/prompt ${reason}`, {
      code: DSH_ACP_PROMPT_TIMEOUT_CODE,
      statusCode: 504,
      details,
    }));
  }
}

/** Reads the ACP session id a `session/prompt` params object names, if any. */
export function readDshPromptSessionId(params: unknown): string | null {
  if (!isRecord(params)) return null;
  const sessionId = params.sessionId;
  return typeof sessionId === 'string' && sessionId !== '' ? sessionId : null;
}
