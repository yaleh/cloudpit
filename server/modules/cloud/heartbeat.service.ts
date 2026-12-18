/**
 * Connector heartbeat loop (M2-4).
 *
 * Sends `POST /instances/{id}/heartbeat` every 30–60s, honoring the control plane's
 * `nextHeartbeatSeconds` (clamped to that window), with the frozen connector v1
 * payload. `active` keeps the tunnel up, `suspended` keeps beating so the instance
 * can resume, `revoked` stops the loop for good. 429 / 503 / 400 `provisioning`
 * retry with `Retry-After` as the floor plus exponential backoff and jitter. The
 * instance secret authenticates but never enters the body; only redacted text
 * reaches the logger or `lastError`.
 */
import {
  ConnectorRequestError,
  toConnectorErrorShape,
  type ConnectorClient,
  type ConnectorErrorShape,
  type HeartbeatPayload,
  type HeartbeatResult,
} from './contract/connector-contract.types.js';

export const HEARTBEAT_MIN_SECONDS = 30;
export const HEARTBEAT_MAX_SECONDS = 60;
export const HEARTBEAT_INITIAL_BACKOFF_SECONDS = 2;
export const HEARTBEAT_MAX_BACKOFF_SECONDS = 300;
export const HEARTBEAT_JITTER_RATIO = 0.2;

const CLOUDFLARED_STATES = ['connected', 'connecting', 'disconnected', 'error'] as const;
export type CloudflaredHeartbeatState = (typeof CLOUDFLARED_STATES)[number];
export type HeartbeatStatus = 'active' | 'suspended' | 'revoked';

/** What the local cloudflared manager reports; M2-2's snapshot maps onto this. */
export type CloudflaredReading = {
  state: CloudflaredHeartbeatState;
  version?: string;
  pid?: number | null;
  lastError?: string | null;
};

export type HeartbeatReadings = {
  cloudflared: CloudflaredReading;
  /** The running cloudpit version. */
  version: string;
  uptimeSeconds?: number;
  provider?: string;
  hostname?: string;
  publicOrigin?: string;
};

export type HeartbeatLogEvent =
  | { type: 'sent'; at: string; status: HeartbeatStatus; nextHeartbeatSeconds: number }
  | { type: 'retry'; at: string; attempt: number; delaySeconds: number; code: string; status: number | null }
  | { type: 'revoked'; at: string };

export type HeartbeatServiceOutcome =
  | { kind: 'ok'; result: HeartbeatResult }
  | { kind: 'retry'; attempt: number; delaySeconds: number; error: ConnectorErrorShape }
  | { kind: 'revoked'; error?: ConnectorErrorShape };

export type HeartbeatServiceSnapshot = {
  status: HeartbeatStatus;
  nextHeartbeatSeconds: number;
  attempts: number;
  lastError: string | null;
  running: boolean;
};

export type HeartbeatService = {
  start(): void;
  stop(): void;
  sendNow(): Promise<HeartbeatServiceOutcome>;
  getState(): HeartbeatServiceSnapshot;
};
export type HeartbeatServiceOptions = {
  /** Only `heartbeat` is used, so a fake port is enough in tests. */
  client: Pick<ConnectorClient, 'heartbeat'>;
  instanceId: string;
  instanceSecret: string;
  read: () => HeartbeatReadings;
  /** M2-4 lifecycle seam: called with every control-plane status, including revoked. */
  onStatus?: (status: HeartbeatStatus) => void | Promise<void>;
  logger?: (event: HeartbeatLogEvent) => void;
  /** Redacted from `lastError` and the payload's `cloudflared.lastError`. */
  secrets?: readonly string[];
  now?: () => Date;
  setTimeoutImpl?: (handler: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl?: (timer: ReturnType<typeof setTimeout>) => void;
  random?: () => number;
  initialBackoffSeconds?: number;
  maxBackoffSeconds?: number;
  jitterRatio?: number;
};

function clampHeartbeatSeconds(value: number): number { return Math.min(HEARTBEAT_MAX_SECONDS, Math.max(HEARTBEAT_MIN_SECONDS, Math.trunc(value))); }

/** Replace every known secret in free text; secrets shorter than 4 chars are not matchable. */
export function redactHeartbeatSecrets(text: string, secrets: readonly string[]): string {
  let redacted = text;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      redacted = redacted.split(secret).join('[REDACTED]');
    }
  }
  return redacted;
}

/**
 * Build the contract payload. Optional fields are omitted rather than sent as
 * `undefined`, and `additionalProperties: false` in the contract is respected.
 */
export function buildHeartbeatPayload(
  readings: HeartbeatReadings,
  now: Date,
  secrets: readonly string[] = [],
): HeartbeatPayload {
  const state = readings.cloudflared.state;
  if (!CLOUDFLARED_STATES.includes(state)) {
    throw new Error(`Unsupported cloudflared heartbeat state: ${String(state)}`);
  }
  const pid = readings.cloudflared.pid;
  const raw = readings.cloudflared.lastError;
  const lastError = raw === undefined ? undefined : raw === null ? null : redactHeartbeatSecrets(raw, secrets);
  return {
    sentAt: now.toISOString(),
    cloudflared: {
      state,
      ...(readings.cloudflared.version ? { version: readings.cloudflared.version } : {}),
      ...(typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? { pid } : {}),
      ...(lastError !== undefined ? { lastError } : {}),
    },
    cloudpit: {
      version: readings.version,
      ...(typeof readings.uptimeSeconds === 'number' ? { uptimeSeconds: Math.max(0, Math.trunc(readings.uptimeSeconds)) } : {}),
      ...(readings.provider ? { provider: readings.provider } : {}),
      ...(readings.hostname ? { hostname: readings.hostname } : {}),
    },
    ...(readings.publicOrigin ? { publicOrigin: readings.publicOrigin } : {}),
  };
}

function isRetryable(error: ConnectorErrorShape): boolean {
  if (error.status === 429 || error.status === 503) return true;
  return error.status === 400 && error.code === 'provisioning';
}

export function createHeartbeatService(options: HeartbeatServiceOptions): HeartbeatService {
  const now = options.now ?? (() => new Date());
  const scheduleTimer = options.setTimeoutImpl ?? setTimeout;
  const cancel = options.clearTimeoutImpl ?? clearTimeout;
  const random = options.random ?? Math.random;
  const secrets = [options.instanceSecret, ...(options.secrets ?? [])];
  const initialBackoff = options.initialBackoffSeconds ?? HEARTBEAT_INITIAL_BACKOFF_SECONDS;
  const maxBackoff = options.maxBackoffSeconds ?? HEARTBEAT_MAX_BACKOFF_SECONDS;
  const jitterRatio = options.jitterRatio ?? HEARTBEAT_JITTER_RATIO;

  let status: HeartbeatStatus = 'suspended';
  let nextHeartbeatSeconds = HEARTBEAT_MIN_SECONDS;
  let attempts = 0;
  let lastError: string | null = null;
  let running = false;
  let revoked = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<HeartbeatServiceOutcome> | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
  }

  function schedule(seconds: number): void {
    clearTimer();
    if (!running || revoked) return;
    timer = scheduleTimer(() => {
      timer = null;
      void sendNow();
    }, Math.round(seconds * 1000));
    timer.unref?.();
  }

  /** Exponential backoff, with `Retry-After` as the floor, plus jitter on top. */
  function backoffSeconds(attempt: number, retryAfterSeconds: number | undefined): number {
    const exponential = Math.min(maxBackoff, initialBackoff * 2 ** (attempt - 1));
    const base = Math.max(retryAfterSeconds ?? 0, exponential);
    return Math.min(maxBackoff, Math.round(base * (1 + random() * jitterRatio) * 1000) / 1000);
  }

  async function notify(nextStatus: HeartbeatStatus): Promise<void> {
    status = nextStatus;
    if (options.onStatus) await options.onStatus(nextStatus);
  }

  async function perform(): Promise<HeartbeatServiceOutcome> {
    if (revoked) return { kind: 'revoked' };
    const at = now().toISOString();
    const payload = buildHeartbeatPayload(options.read(), now(), secrets);
    try {
      const result = await options.client.heartbeat(options.instanceId, options.instanceSecret, payload);
      attempts = 0;
      lastError = null;
      nextHeartbeatSeconds = clampHeartbeatSeconds(result.nextHeartbeatSeconds);
      options.logger?.({ type: 'sent', at, status: result.status, nextHeartbeatSeconds });
      await notify(result.status);
      if (result.status === 'revoked') {
        revoked = true;
        clearTimer();
        options.logger?.({ type: 'revoked', at: now().toISOString() });
        return { kind: 'revoked' };
      }
      schedule(nextHeartbeatSeconds);
      return { kind: 'ok', result };
    } catch (error) {
      if (revoked) return { kind: 'revoked' };
      const shape = error instanceof ConnectorRequestError
        ? toConnectorErrorShape(error)
        : { code: 'network_error' as const, message: error instanceof Error ? error.message : String(error), status: null };
      if (shape.code === 'revoked') {
        revoked = true;
        lastError = redactHeartbeatSecrets(shape.message, secrets);
        clearTimer();
        await notify('revoked');
        options.logger?.({ type: 'revoked', at: now().toISOString() });
        return { kind: 'revoked', error: shape };
      }
      attempts += 1;
      lastError = redactHeartbeatSecrets(shape.message, secrets);
      const delaySeconds = isRetryable(shape) ? backoffSeconds(attempts, shape.retryAfterSeconds) : HEARTBEAT_MIN_SECONDS;
      options.logger?.({ type: 'retry', at, attempt: attempts, delaySeconds, code: shape.code, status: shape.status });
      schedule(delaySeconds);
      return { kind: 'retry', attempt: attempts, delaySeconds, error: shape };
    }
  }

  function sendNow(): Promise<HeartbeatServiceOutcome> {
    if (inFlight) return inFlight;
    clearTimer();
    const current = perform();
    inFlight = current;
    void current.finally(() => {
      if (inFlight === current) inFlight = null;
    });
    return current;
  }

  return {
    start(): void {
      if (running || revoked) return;
      running = true;
      void sendNow();
    },
    stop(): void {
      running = false;
      clearTimer();
    },
    sendNow,
    getState(): HeartbeatServiceSnapshot {
      return { status, nextHeartbeatSeconds, attempts, lastError, running };
    },
  };
}
