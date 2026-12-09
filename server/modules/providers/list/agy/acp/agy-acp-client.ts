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
  constructor(private readonly connection: AgyAcpConnection) {}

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
  }): Promise<AgyAcpPromptResult> {
    const wait: number | AgyAcpRequestWatchdog = agyAcpWaitFor(input);
    try {
      return (await this.connection.request(
        'session/prompt',
        {
          sessionId: input.sessionId,
          prompt: [{ type: 'text', text: input.text }],
        },
        wait,
      )) as AgyAcpPromptResult;
    } catch (error) {
      if (isAgyAcpRequestTimeout(error)) {
        try {
          this.cancel(input.sessionId);
        } catch {
          // Preserve the timeout; the connection may have closed as it expired.
        }
      }
      throw error;
    }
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
