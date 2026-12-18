/**
 * Connector v1 HTTP transport and response parsing (M2-1).
 *
 * One request path for every endpoint: `Connector-API-Version: 1` is
 * unconditional, idempotency and bearer credentials are opt-in per call, errors
 * become {@link ConnectorRequestError}, and bodies are never logged.
 *
 * The canonical schema is the frozen `vendor/connector-v1/openapi.yaml`
 * (Pitlane `connector-api-v1.0.0`, commit b4d53c9). These readers validate only
 * the fields the client consumes; they are not a second schema. A response that
 * does not match v1 is an `invalid_response`, never a silently coerced value.
 */
import {
  CONNECTOR_API_VERSION,
  CONNECTOR_VERSION_HEADER,
  ConnectorRequestError,
  type ConnectorCredentials,
  type ConnectorRequestInput,
  type DeviceAuthorization,
  type HeartbeatResult,
  type RotateSecretResult,
} from './contract/connector-contract.types.js';

export type ConnectorHttp = {
  request<T>(input: ConnectorRequestInput): Promise<T>;
};

const DEFAULT_TIMEOUT_MS = 15_000;

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function integerField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

export function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function retryAfterSecondsFrom(
  details: Record<string, unknown> | null,
  header: string | null,
): number | undefined {
  const fromBody = details ? integerField(details, 'retryAfterSeconds') : null;
  if (fromBody !== null && fromBody > 0) return fromBody;
  const parsed = header === null ? NaN : Number(header);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Turn a non-2xx response into a typed error. `Retry-After` is honored for
 * `slow_down`, `provisioning`, `rate_limited` and `provisioning_unavailable`;
 * the body's `details.retryAfterSeconds` wins when both are present.
 */
export function parseErrorResponse(
  status: number,
  payload: unknown,
  retryAfterHeader: string | null,
): ConnectorRequestError {
  const record = asRecord(payload);
  const details = record ? asRecord(record.details) : null;
  const bodyCode = record ? stringField(record, 'error') : null;
  const fallbackCode = status === 401
    ? 'unauthorized'
    : status === 429
      ? 'rate_limited'
      : 'invalid_response';
  return new ConnectorRequestError({
    code: (bodyCode ?? fallbackCode) as ConnectorRequestError['code'],
    message: (record ? stringField(record, 'errorDescription') : null)
      ?? `Connector request failed with HTTP ${status}.`,
    status,
    retryAfterSeconds: retryAfterSecondsFrom(details, retryAfterHeader),
    requestId: record ? stringField(record, 'requestId') ?? undefined : undefined,
    details: details ?? undefined,
  });
}

function invalidResponse(message: string): ConnectorRequestError {
  return new ConnectorRequestError({ code: 'invalid_response', message, status: 200 });
}

export function validateAuthorization(payload: unknown): DeviceAuthorization {
  const record = asRecord(payload);
  const deviceCode = record && stringField(record, 'deviceCode');
  const userCode = record && stringField(record, 'userCode');
  const verificationUri = record && stringField(record, 'verificationUri');
  const expiresIn = record && integerField(record, 'expiresIn');
  const interval = record && integerField(record, 'interval');
  if (!deviceCode || !userCode || !verificationUri || !expiresIn || !interval) {
    throw invalidResponse('Device authorization response did not match connector v1.');
  }
  const complete = record && stringField(record, 'verificationUriComplete');
  return {
    deviceCode,
    userCode,
    verificationUri,
    ...(complete ? { verificationUriComplete: complete } : {}),
    expiresIn,
    interval,
  };
}

export function validateCredentials(payload: unknown): ConnectorCredentials {
  const record = asRecord(payload);
  const instanceId = record && stringField(record, 'instanceId');
  const instanceName = record && stringField(record, 'instanceName');
  const slug = record && stringField(record, 'slug');
  const publicOrigin = record && stringField(record, 'publicOrigin');
  const tunnelToken = record && stringField(record, 'tunnelToken');
  const instanceSecret = record && stringField(record, 'instanceSecret');
  const version = record && integerField(record, 'connectorApiVersion');
  if (!instanceId || !instanceName || !slug || !publicOrigin
    || !tunnelToken || !instanceSecret || version !== CONNECTOR_API_VERSION) {
    throw invalidResponse('Device token response did not match connector v1.');
  }
  try {
    new URL(publicOrigin);
  } catch {
    throw invalidResponse('The connector token response carried a non-URL publicOrigin.');
  }
  return {
    instanceId,
    instanceName,
    slug,
    publicOrigin,
    tunnelToken,
    instanceSecret,
    connectorApiVersion: version,
  };
}

export function validateHeartbeat(payload: unknown): HeartbeatResult {
  const record = asRecord(payload);
  const status = record && stringField(record, 'status');
  const nextHeartbeatSeconds = record && integerField(record, 'nextHeartbeatSeconds');
  const serverTime = record && stringField(record, 'serverTime');
  if (record?.ok !== true || !serverTime || !nextHeartbeatSeconds || !status
    || !['active', 'suspended', 'revoked'].includes(status)) {
    throw invalidResponse('Heartbeat response did not match connector v1.');
  }
  return {
    ok: true,
    serverTime,
    nextHeartbeatSeconds,
    status: status as HeartbeatResult['status'],
  };
}

export function validateRotateResponse(payload: unknown): RotateSecretResult {
  const record = asRecord(payload);
  const instanceSecret = record && stringField(record, 'instanceSecret');
  const rotatedAt = record && stringField(record, 'rotatedAt');
  if (!instanceSecret || !rotatedAt) {
    throw invalidResponse('Rotate-secret response did not match connector v1.');
  }
  return { instanceSecret, rotatedAt };
}

/**
 * The production control plane is HTTPS-only. Plain HTTP is accepted only for
 * a loopback mock, so a misconfigured base URL cannot silently downgrade.
 */
function normalizeBaseUrl(raw: string): string {
  const parsed = new URL(raw);
  const loopback = parsed.hostname === '127.0.0.1'
    || parsed.hostname === 'localhost'
    || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new Error('Connector base URL must be HTTPS (HTTP is allowed only for a loopback mock).');
  }
  return raw.replace(/\/+$/, '');
}

export function createConnectorHttp(options: {
  baseUrl: string;
  userAgent: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}): ConnectorHttp {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async request<T>(input: ConnectorRequestInput): Promise<T> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const headers: Record<string, string> = {
        accept: 'application/json',
        'user-agent': options.userAgent,
        [CONNECTOR_VERSION_HEADER]: String(CONNECTOR_API_VERSION),
      };
      if (input.body !== undefined) headers['content-type'] = 'application/json';
      if (input.secret) headers.authorization = `Bearer ${input.secret}`;
      if (input.idempotencyKey) headers['idempotency-key'] = input.idempotencyKey;

      try {
        const response = await fetchImpl(`${baseUrl}${input.path}`, {
          method: input.method,
          headers,
          body: input.body === undefined ? undefined : JSON.stringify(input.body),
          signal: controller.signal,
        });
        const text = await response.text();
        const payload = text.length > 0 ? safeJson(text) : null;
        if (!response.ok) {
          throw parseErrorResponse(response.status, payload, response.headers.get('retry-after'));
        }
        const expected = input.expectedStatus ?? [200];
        if (!expected.includes(response.status)) {
          throw new ConnectorRequestError({
            code: 'invalid_response',
            message: `Unexpected HTTP ${response.status} from ${input.path}.`,
            status: response.status,
          });
        }
        return payload as T;
      } catch (error) {
        if (error instanceof ConnectorRequestError) throw error;
        if (error instanceof Error && error.name === 'AbortError') {
          throw new ConnectorRequestError({
            code: 'network_error',
            message: 'Connector request timed out.',
            status: null,
          });
        }
        throw new ConnectorRequestError({
          code: 'network_error',
          message: error instanceof Error ? error.message : String(error),
          status: null,
        });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
