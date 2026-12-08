import type { AgyAcpConnection } from './agy-acp-connection.js';

export const DEFAULT_AGY_ACP_PROMPT_TIMEOUT_MS = 10 * 60_000;
export const AGY_ACP_PROMPT_TIMEOUT_ENV = 'AGY_ACP_PROMPT_TIMEOUT_MS';

/** Reads a positive per-prompt override, falling back to the resident-safe default. */
export function agyAcpPromptTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const configured = env[AGY_ACP_PROMPT_TIMEOUT_ENV]?.trim();
  if (!configured) return DEFAULT_AGY_ACP_PROMPT_TIMEOUT_MS;
  const parsed = Number(configured);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_AGY_ACP_PROMPT_TIMEOUT_MS;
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
   */
  async prompt(input: {
    sessionId: string;
    text: string;
    timeoutMs?: number;
  }): Promise<AgyAcpPromptResult> {
    const timeoutMs = input.timeoutMs ?? agyAcpPromptTimeoutMs();
    try {
      return (await this.connection.request(
        'session/prompt',
        {
          sessionId: input.sessionId,
          prompt: [{ type: 'text', text: input.text }],
        },
        timeoutMs,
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
