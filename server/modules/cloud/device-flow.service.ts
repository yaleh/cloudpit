/**
 * Device Flow coordinator (M2-1).
 *
 * Starts `POST /device/authorize`, surfaces the user code, then polls
 * `POST /device/token` until credentials arrive. `runDeviceFlow` resolves only
 * AFTER the credentials have been persisted atomically, so the caller may start
 * cloudflared only after this promise settles — a crash before the write means
 * "re-provision", never "run with half-written credentials".
 *
 * The loop honors the contract's retryable states: `authorization_pending`
 * keeps the interval, `slow_down` adds 5 seconds, `provisioning` waits for the
 * server's `Retry-After`, and 429/503/5xx/network errors back off
 * exponentially with jitter. Terminal errors (`access_denied`,
 * `expired_token`, `already_used`, `quota_exceeded`, `revoked`, …) stop.
 */
import {
  toConnectorErrorShape,
  type ConnectorClient,
  type DeviceAuthorization,
} from './contract/connector-contract.types.js';
import type { CloudCredentialsStore, StoredConnectorCredentials } from './contract/cloud-credentials.store.js';

export type DeviceFlowStatus = 'pending' | 'slow_down' | 'provisioning' | 'retrying';

export class DeviceFlowError extends Error {
  readonly code: string;
  readonly retryAfterSeconds?: number;
  readonly cause?: unknown;

  constructor(
    code: string,
    message: string,
    options: { retryAfterSeconds?: number; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'DeviceFlowError';
    this.code = code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.cause = options.cause;
  }
}

export type DeviceFlowOptions = {
  client: ConnectorClient;
  store: CloudCredentialsStore;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  maxWaitMs?: number;
  onAuthorization?: (authorization: DeviceAuthorization) => void | Promise<void>;
  onStatus?: (status: DeviceFlowStatus, retryAfterSeconds: number) => void;
};

export type DeviceFlowInput = {
  instanceName?: string;
  machineId?: string;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
};

const RETRYABLE_ERRORS = ['rate_limited', 'provisioning_unavailable', 'internal_error', 'network_error'];
const DEFAULT_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function runDeviceFlow(
  options: DeviceFlowOptions,
  input: DeviceFlowInput = {},
): Promise<StoredConnectorCredentials> {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const client = options.client;

  const authorization = await client.authorize(input);
  await options.onAuthorization?.(authorization);

  const deadline = now() + Math.min(
    authorization.expiresIn * 1000,
    options.maxWaitMs ?? authorization.expiresIn * 1000,
  );
  let intervalMs = authorization.interval * 1000;
  let attempt = 0;

  for (;;) {
    if (now() >= deadline) {
      throw new DeviceFlowError('expired_token', 'Device authorization expired before credentials arrived.');
    }

    const result = await client.pollToken(authorization.deviceCode);
    if (result.kind === 'ready') {
      try {
        return await options.store.save(result.credentials);
      } catch (error) {
        throw new DeviceFlowError(
          'credentials_write_failed',
          `Credentials arrived but could not be persisted atomically; cloudflared must not start. ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }
    }

    if (result.kind === 'pending') {
      options.onStatus?.('pending', intervalMs / 1000);
      await sleep(intervalMs);
      continue;
    }

    if (result.kind === 'slow_down') {
      intervalMs = Math.max(intervalMs + 5_000, (result.retryAfterSeconds ?? 5) * 1000);
      options.onStatus?.('slow_down', intervalMs / 1000);
      await sleep(intervalMs);
      continue;
    }

    if (result.kind === 'provisioning') {
      const delayMs = (result.retryAfterSeconds ?? 5) * 1000;
      options.onStatus?.('provisioning', delayMs / 1000);
      await sleep(delayMs);
      continue;
    }

    const shape = result.error;
    if (!RETRYABLE_ERRORS.includes(shape.code)) {
      throw new DeviceFlowError(shape.code, shape.message, {
        retryAfterSeconds: shape.retryAfterSeconds,
        cause: shape,
      });
    }

    const backoffMs = shape.retryAfterSeconds
      ? shape.retryAfterSeconds * 1000
      : Math.min(MAX_BACKOFF_MS, DEFAULT_BACKOFF_MS * 2 ** attempt) * (0.75 + random() * 0.5);
    attempt += 1;
    options.onStatus?.('retrying', backoffMs / 1000);
    await sleep(backoffMs);
  }
}

export function describeDeviceFlowError(error: unknown): string {
  if (error instanceof DeviceFlowError) {
    const retry = error.retryAfterSeconds ? ` (retry after ${error.retryAfterSeconds}s)` : '';
    return `${error.code}: ${error.message}${retry}`;
  }
  const shape = toConnectorErrorShape(error);
  return `${shape.code}: ${shape.message}`;
}
