import type { AgyAcpConnection, AgyAcpRequestWatchdog } from './agy-acp-connection.js';

/**
 * How long `session/prompt` waits before the whole turn is presumed dead.
 *
 * Kept as the FIXED mode's constant: an explicit `timeoutMs` still means one
 * plain window. The default prompt now uses the watchdog below instead, because
 * a fixed window over a verb that answers only at the end of a turn is a bet on
 * turn length — measured turns have run 2513 s.
 */
export const DEFAULT_AGY_ACP_PROMPT_TIMEOUT_MS = 10 * 60_000;
/** Env knob for the fixed window (an explicit `timeoutMs` bypasses it). */
export const AGY_ACP_PROMPT_TIMEOUT_ENV = 'AGY_ACP_PROMPT_TIMEOUT_MS';

/**
 * Longest SILENCE tolerated during a turn before the agent is presumed gone.
 *
 * The agent streams `session/update` while it works, so silence — not elapsed
 * time — is what distinguishes a live long turn from a wedged one.
 */
export const DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS = 2 * 60_000;
export const AGY_ACP_PROMPT_IDLE_TIMEOUT_ENV = 'AGY_ACP_PROMPT_IDLE_TIMEOUT_MS';

/**
 * Longest time WITHOUT PROGRESS tolerated during a turn before the agent is
 * presumed wedged.
 *
 * The last resort, but bounded by PROGRESS, not wall clock: a turn re-arms this
 * every time a tool call completes (`status` `completed`/`failed`), so a long
 * turn that is still doing work is never cut for its length — the measured
 * 2026-12-09 turn was cut 6 s after its last completed step, mid-work. Only a
 * turn that produces no completed tool call for this long is cut. Two hours
 * sits far above every measured gap between tool calls.
 */
export const DEFAULT_AGY_ACP_PROMPT_CEILING_MS = 2 * 60 * 60_000;
export const AGY_ACP_PROMPT_CEILING_ENV = 'AGY_ACP_PROMPT_CEILING_MS';

/** Reads a positive per-prompt override, falling back to the resident-safe default. */
export function agyAcpPromptTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(env[AGY_ACP_PROMPT_TIMEOUT_ENV], DEFAULT_AGY_ACP_PROMPT_TIMEOUT_MS);
}

/**
 * The operator's deliberate hard cap, or null when they named none.
 *
 * Setting `AGY_ACP_PROMPT_TIMEOUT_MS` is an explicit choice to bound a turn by
 * elapsed time rather than by liveness, so it keeps the old fixed-window shape;
 * the absence of it is what selects the watchdog.
 */
export function agyAcpPromptFixedTimeoutMs(env: NodeJS.ProcessEnv = process.env): number | null {
  return env[AGY_ACP_PROMPT_TIMEOUT_ENV]?.trim()
    ? agyAcpPromptTimeoutMs(env)
    : null;
}

/** Reads the idle window the watchdog opens with. */
export function agyAcpPromptIdleTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(
    env[AGY_ACP_PROMPT_IDLE_TIMEOUT_ENV],
    DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS,
  );
}

/** Reads the absolute ceiling the watchdog opens with. */
export function agyAcpPromptCeilingMs(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(env[AGY_ACP_PROMPT_CEILING_ENV], DEFAULT_AGY_ACP_PROMPT_CEILING_MS);
}

/** A positive safe integer from `value`, or `fallback` for blank/invalid input. */
function positiveInteger(value: string | undefined, fallback: number): number {
  const configured = value?.trim();
  if (!configured) return fallback;
  const parsed = Number(configured);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * How long a cancelled turn may keep the conversation closed before the agent
 * is presumed to have finished cancelling.
 *
 * `session/cancel` is a notification; the agent's acceptance of it is the
 * in-flight `session/prompt` reply (`stopReason: "cancelled"`). That reply is
 * observed (the connection retains the timed-out request for it) and ends the
 * window immediately. This value is the fallback for an agent that never
 * answers the abandoned request — the next prompt is then allowed through, and
 * if the agent is still cancelling, the bounded retry upstream absorbs it.
 */
export const DEFAULT_AGY_ACP_CANCEL_GRACE_MS = 1_500;
export const AGY_ACP_CANCEL_GRACE_ENV = 'AGY_ACP_CANCEL_GRACE_MS';

/** Reads the fallback cancellation window. */
export function agyAcpCancelGraceMs(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(env[AGY_ACP_CANCEL_GRACE_ENV], DEFAULT_AGY_ACP_CANCEL_GRACE_MS);
}

/** How long to wait before the single retry of a prompt refused mid-cancel. */
export const DEFAULT_AGY_CANCELLED_PROMPT_RETRY_DELAY_MS = 250;
export const AGY_ACP_CANCELLED_PROMPT_RETRY_DELAY_ENV = 'AGY_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS';

/** Reads the retry delay for a prompt the agent refused while cancelling. */
export function agyAcpCancelledPromptRetryDelayMs(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(
    env[AGY_ACP_CANCELLED_PROMPT_RETRY_DELAY_ENV],
    DEFAULT_AGY_CANCELLED_PROMPT_RETRY_DELAY_MS,
  );
}

/**
 * The agent's measured refusal when a prompt arrives while the previous turn is
 * still being cancelled (`session/prompt` answers -32602).
 *
 * It is a transient serialization fact, not a turn failure: the prompt was
 * never accepted, so it can be re-sent once the cancellation completes without
 * creating a second user row or a second terminal frame.
 */
const AGY_RUNNING_PROMPT_CANCELLED = /running prompt is being cancelled/i;

/** Whether this failure is the agent's "previous turn is still cancelling" refusal. */
export function isAgyRunningPromptCancelledError(error: unknown): boolean {
  return error instanceof Error && AGY_RUNNING_PROMPT_CANCELLED.test(error.message);
}

/** One prompt's cancellation bookkeeping, keyed by the provider session id. */
type AgyPromptCancellation = {
  /** Settles when the agent has finished cancelling (reply observed, or fallback window). */
  promise: Promise<void>;
  /** Opens the fallback window; called when a timeout/cancel starts. */
  begin: (graceMs: number) => void;
  /** Ends the window: the prompt settled, the late reply arrived, or the connection closed. */
  settle: () => void;
};

/** Per-client knobs; the defaults are the production constants above. */
export type AgyAcpClientOptions = {
  /** Fallback window for a cancellation whose in-flight prompt never replies. */
  cancelGraceMs?: number;
  /** Delay before the single retry of a prompt refused during a cancellation. */
  cancelledPromptRetryDelayMs?: number;
};

/** Waits `ms`, used between the one allowed retry of a cancelled-window prompt. */
function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * How one `session/prompt` is to be waited for, from the caller's overrides.
 *
 * Precedence: an explicit `timeoutMs` (one fixed window), then a caller-named
 * idle window or ceiling (watchdog), then the operator's env fixed window, then
 * the default watchdog. A caller who pinpoints a watchdog knob has said what
 * they want measured, so the env must not silently override it.
 */
function agyAcpWaitFor(input: {
  timeoutMs?: number;
  idleTimeoutMs?: number;
  ceilingMs?: number;
}): number | AgyAcpRequestWatchdog {
  if (input.timeoutMs !== undefined) return input.timeoutMs;
  if (input.idleTimeoutMs !== undefined || input.ceilingMs !== undefined) {
    return {
      idleMs: input.idleTimeoutMs ?? agyAcpPromptIdleTimeoutMs(),
      ceilingMs: input.ceilingMs ?? agyAcpPromptCeilingMs(),
    };
  }
  const fixed = agyAcpPromptFixedTimeoutMs();
  if (fixed !== null) return fixed;
  return { idleMs: agyAcpPromptIdleTimeoutMs(), ceilingMs: agyAcpPromptCeilingMs() };
}

function isAgyAcpRequestTimeout(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'AGY_ACP_REQUEST_TIMEOUT';
}

/**
 * The typed ACP verbs the agy resident driver uses.
 *
 * The method names and result shapes were measured against agy 1.5.25
 * (`docs/proposals/agy-provider-integration.md` §2). This module deliberately
 * stays a thin translation of those verbs: turn state, session identity and
 * framing decisions belong to the host driver, not here.
 */

/** One `session/update` body as the agent sends it. */
export type AgyAcpUpdate = {
  sessionUpdate?: string;
  [key: string]: unknown;
};

export type AgyAcpPromptUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
};

export type AgyAcpPromptResult = {
  stopReason?: string;
  usage?: AgyAcpPromptUsage;
  [key: string]: unknown;
};

export type AgyAcpModelReading = {
  currentModelId?: string;
  availableModels?: Array<{ modelId?: string; name?: string }>;
  [key: string]: unknown;
};

export type AgyAcpModeReading = {
  currentModeId?: string;
  availableModes?: Array<{ id?: string; name?: string }>;
  [key: string]: unknown;
};

export type AgyAcpSessionResult = {
  sessionId?: string;
  models?: AgyAcpModelReading;
  modes?: AgyAcpModeReading;
  configOptions?: unknown[];
  [key: string]: unknown;
};

export type AgyAcpSessionListEntry = {
  sessionId?: string;
  cwd?: string;
  title?: string;
  updatedAt?: string;
  [key: string]: unknown;
};

export type AgyAcpPermissionRequest = {
  sessionId?: string;
  toolCall?: unknown;
  options?: Array<{ optionId?: string; name?: string; kind?: string }>;
  [key: string]: unknown;
};

/**
 * One connection's client verbs.
 *
 * `cancel` is a NOTIFICATION, not a request: the measured 1.5.25 server sends
 * no JSON-RPC reply to it (`probe3.mjs`, §2.6), so awaiting a response would
 * hang the interrupt path. The in-flight `session/prompt` result is where the
 * cancellation becomes visible.
 */
export class AgyAcpClient {
  private readonly cancelGraceMs: number;
  private readonly cancelledPromptRetryDelayMs: number;
  /** Cancellations in flight, keyed by provider session id. ACP is one prompt at a time. */
  private readonly cancellations = new Map<string, AgyPromptCancellation>();

  constructor(
    private readonly connection: AgyAcpConnection,
    options: AgyAcpClientOptions = {},
  ) {
    this.cancelGraceMs = options.cancelGraceMs ?? agyAcpCancelGraceMs();
    this.cancelledPromptRetryDelayMs = options.cancelledPromptRetryDelayMs
      ?? agyAcpCancelledPromptRetryDelayMs();
  }

  get pid(): number | null {
    return this.connection.pid;
  }

  isAlive(): boolean {
    return this.connection.isAlive();
  }

  onUpdate(handler: (params: { sessionId?: string; update?: AgyAcpUpdate }) => void): () => void {
    return this.connection.onNotification((method, params) => {
      if (method !== 'session/update' || typeof params !== 'object' || params === null) {
        return;
      }
      const record = params as { sessionId?: string; update?: AgyAcpUpdate };
      if (record.update && typeof record.update === 'object') {
        handler(record);
      }
    });
  }

  onPermissionRequest(handler: (id: number | string, request: AgyAcpPermissionRequest) => void): () => void {
    return this.connection.onServerRequest((id, method, params) => {
      if (method !== 'session/request_permission') {
        return false;
      }
      handler(id, (params ?? {}) as AgyAcpPermissionRequest);
      return true;
    });
  }

  async initialize(): Promise<unknown> {
    return this.connection.initialize();
  }

  /**
   * Authenticates the child with one ACP method.
   *
   * `gateway` is absent from `initialize.authMethods` (measured 1.5.26) yet
   * callable once the child was started with its enable flag; the method id is
   * the only thing on the wire, so no credential can enter the request body.
   */
  async authenticate(methodId: string): Promise<unknown> {
    return this.connection.request('authenticate', { methodId });
  }

  async newSession(input: { cwd: string; mcpServers?: unknown[]; [key: string]: unknown }): Promise<AgyAcpSessionResult> {
    return (await this.connection.request('session/new', {
      mcpServers: [],
      ...input,
    })) as AgyAcpSessionResult;
  }

  async loadSession(input: {
    sessionId: string;
    cwd: string;
    mcpServers?: unknown[];
    [key: string]: unknown;
  }): Promise<AgyAcpSessionResult> {
    return (await this.connection.request('session/load', {
      mcpServers: [],
      ...input,
    })) as AgyAcpSessionResult;
  }

  /**
   * EXPERIMENT-ONLY (AC-507): the native ACP `session/fork` verb.
   *
   * The product branch path does not use it: agy's fork is a split store, so
   * the app copies the private store instead (`AgyForkProvider`). The AC-507
   * real acceptance asserts the product sends zero `session/fork` frames. This
   * method is retained only for the experiment-only
   * `agy-edit-fork.service.ts`, which nothing in the product imports.
   *
   * @experiment-only
   *
   * Branches one conversation at a provider step (`step-<n>`).
   *
   * The ONLY shape agy consumes is the nested `_meta.jetbrains.air.fork`
   * object (measured on 1.5.29 and re-measured on 1.5.30). A flat
   * `_meta` is silently ignored and copies the whole conversation, so the
   * request is built here rather than passed through: a caller cannot
   * accidentally send the non-truncating form.
   *
   * The reply has the `session/new` shape and carries the NEW provider session
   * id. The old conversation is left untouched; moving the app session onto the
   * branch is the caller's binding transaction.
   */
  async forkSession(input: {
    sessionId: string;
    cwd: string;
    /** The provider step id the fork cuts at, inclusive of its turn. */
    messageId: string;
    mcpServers?: unknown[];
    /** Per-request window; the connection default applies when omitted. */
    timeoutMs?: number;
  }): Promise<AgyAcpSessionResult> {
    const params = {
      mcpServers: input.mcpServers ?? [],
      sessionId: input.sessionId,
      cwd: input.cwd,
      _meta: { jetbrains: { air: { fork: { messageId: input.messageId } } } },
    };
    return (await this.connection.request(
      'session/fork',
      params,
      input.timeoutMs,
    )) as AgyAcpSessionResult;
  }

  async listSessions(): Promise<AgyAcpSessionListEntry[]> {
    const result = (await this.connection.request('session/list', {})) as { sessions?: unknown };
    return Array.isArray(result?.sessions) ? (result.sessions as AgyAcpSessionListEntry[]) : [];
  }

  /**
   * Runs one prompt and resolves with its `stopReason` result.
   *
   * The reply is the turn's terminal signal: a turn is not done when updates
   * stop arriving but when this request resolves (or a cancel/settle path
   * resolves it).
   *
   * WAITING RULE. By default the turn is watched, not timed: each inbound
   * `session/update` restarts an idle window, and a completed/failed tool call
   * restarts the ceiling — so the ceiling bounds time WITHOUT PROGRESS, and a
   * turn that keeps doing work is never cut for being long. An explicit
   * `timeoutMs` — or an operator's `AGY_ACP_PROMPT_TIMEOUT_MS` — still means
   * one plain wall-clock window over the whole turn, which is the shape the env
   * knob has always advertised.
   *
   * Whichever window fires, the `AGY_ACP_REQUEST_TIMEOUT` error carries the
   * resolved `idleMs`/`ceilingMs` (and the turn's live readings) on
   * `details.mode`/`details.elapsedMs`/`details.lastUpdateAgoMs`/
   * `details.inFlightToolCalls`/`details.progressCount`/
   * `details.lastProgressAgoMs`, so a caller can tell the three instruments
   * apart, read which one fired, and separate "cut off while working"
   * (`progressCount > 0`) from "cut off while idle" (`progressCount === 0`)
   * without a log excavation.
   *
   * Precedence: `timeoutMs` → an explicit `idleTimeoutMs`/`ceilingMs` → the
   * operator's env fixed window → the default watchdog.
   */
  async prompt(input: {
    sessionId: string;
    text: string;
    /** One fixed window over the whole turn; bypasses the watchdog. */
    timeoutMs?: number;
    /** Watchdog idle window; ignored when `timeoutMs` is given. */
    idleTimeoutMs?: number;
    /** Watchdog absolute ceiling; ignored when `timeoutMs` is given. */
    ceilingMs?: number;
    /**
     * Set false to observe the raw refusal instead of the bounded retry.
     * Production leaves it on: one re-send after the cancellation completes.
     */
    retryWhenCancelling?: boolean;
  }): Promise<AgyAcpPromptResult> {
    const wait: number | AgyAcpRequestWatchdog = agyAcpWaitFor(input);
    // SERIALIZATION. A turn that timed out was cancelled, not finished: the
    // agent may still be unwinding it. ACP accepts one prompt at a time, so the
    // next `session/prompt` waits for the cancellation to complete before it is
    // written. The gate resolves on the abandoned prompt's reply (the agent's
    // own `cancelled` terminal) or, failing that, after the fallback window.
    // No await when nothing is outstanding: the prompt write stays synchronous.
    const gate = this.pendingCancellation(input.sessionId);
    if (gate) {
      await gate;
    }
    try {
      return await this.promptOnce(input, wait);
    } catch (error) {
      if (input.retryWhenCancelling === false || !isAgyRunningPromptCancelledError(error)) {
        throw error;
      }
      // The previous turn was still cancelling. The refused prompt never ran,
      // so exactly one re-send is safe: it cannot duplicate the user's row or
      // the turn's complete frame.
      const retryGate = this.pendingCancellation(input.sessionId);
      if (retryGate) {
        await retryGate;
      }
      await waitMs(this.cancelledPromptRetryDelayMs);
      return this.promptOnce(input, wait);
    }
  }

  /** One `session/prompt` write plus its own cancellation bookkeeping. */
  private async promptOnce(input: {
    sessionId: string;
    text: string;
  }, wait: number | AgyAcpRequestWatchdog): Promise<AgyAcpPromptResult> {
    const cancellation = this.trackCancellation(input.sessionId);
    try {
      const result = (await this.connection.request(
        'session/prompt',
        {
          sessionId: input.sessionId,
          prompt: [{ type: 'text', text: input.text }],
        },
        wait,
        { onLateReply: () => cancellation.settle() },
      )) as AgyAcpPromptResult;
      cancellation.settle();
      return result;
    } catch (error) {
      if (isAgyAcpRequestTimeout(error)) {
        // The turn is abandoned locally; the agent still has to stop it. Keep
        // the conversation closed until its reply (or the fallback) arrives.
        cancellation.begin(this.cancelGraceMs);
        try {
          this.cancel(input.sessionId);
        } catch {
          // Preserve the timeout; the connection may have closed as it expired.
          cancellation.settle();
        }
      } else {
        cancellation.settle();
      }
      throw error;
    }
  }

  /**
   * The cancellation gate for one session, if a cancellation is outstanding.
   *
   * The host driver reads this after a timed-out turn settles so the NEXT
   * dispatch can wait before it writes anything to the conversation.
   */
  pendingCancellation(sessionId: string): Promise<void> | null {
    return this.cancellations.get(sessionId)?.promise ?? null;
  }

  /**
   * Sends `session/cancel` for one in-flight prompt and reports when the agent
   * has finished cancelling (its prompt reply, or the fallback window).
   *
   * This is the interrupt path's version of the timeout path: the cancel is a
   * notification, so only the in-flight prompt's settlement tells the caller
   * the conversation is free again.
   */
  cancelAndTrack(sessionId: string, graceMs = this.cancelGraceMs): Promise<void> {
    const cancellation = this.cancellations.get(sessionId) ?? this.trackCancellation(sessionId);
    cancellation.begin(graceMs);
    this.cancel(sessionId);
    return cancellation.promise;
  }

  /** Creates one cancellation record; a prompt always ends through it exactly once. */
  private trackCancellation(sessionId: string): AgyPromptCancellation {
    const cancellations = this.cancellations;
    let resolve!: () => void;
    const promise = new Promise<void>((settle) => {
      resolve = settle;
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    const record: AgyPromptCancellation = {
      promise,
      begin(graceMs: number): void {
        if (settled || timer) {
          return;
        }
        timer = setTimeout(() => record.settle(), graceMs);
      },
      settle(): void {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (cancellations.get(sessionId) === record) {
          cancellations.delete(sessionId);
        }
        resolve();
      },
    };
    cancellations.set(sessionId, record);
    return record;
  }

  /** Asks the agent to stop the turn in flight. Fire-and-forget by protocol. */
  cancel(sessionId: string): void {
    this.connection.notify('session/cancel', { sessionId });
  }

  /** Ends one provider session. Process lifetime is the driver's, not this verb's. */
  async closeSession(sessionId: string): Promise<void> {
    await this.connection.request('session/close', { sessionId });
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.connection.request('session/set_model', { sessionId, modelId });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.connection.request('session/set_mode', { sessionId, modeId });
  }

  /** Answers one permission request the caller decided. */
  respondPermission(requestId: number | string, optionId: 'allow' | 'deny'): void {
    this.connection.respondToServerRequest(requestId, {
      outcome: { outcome: 'selected', optionId },
    });
  }

  /**
   * Answers one permission request with the ACP outcome the caller built.
   *
   * ACP's outcome is either `{outcome:'selected', optionId}` or
   * `{outcome:'cancelled'}`; the permission bridge chooses between them from the
   * options the agent actually offered, so this verb must not narrow the reply
   * to the measured `allow`/`deny` pair.
   */
  respondPermissionResult(requestId: number | string, result: unknown): void {
    this.connection.respondToServerRequest(requestId, result);
  }
}
