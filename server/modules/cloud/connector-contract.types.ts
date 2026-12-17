/**
 * Local TypeScript surface for the Cloudpit Connector API v1 client (M2-1).
 *
 * The canonical schema is NOT here. `vendor/connector-v1/openapi.yaml` (vendored
 * from Pitlane `connector-api-v1.0.0`, commit b4d53c9, by M2-5) is the single
 * source of truth, and the connector tests drive the vendored
 * `mock-server.mjs`. This file only names the fields this client reads or
 * writes; it is not a second schema and must not grow endpoint definitions.
 */
import { errorMessage } from '@/shared/utils.js';

/** Every request carries this header; the control plane answers 426 without it. */
export const CONNECTOR_VERSION_HEADER = 'Connector-API-Version';
export const CONNECTOR_API_VERSION = 1 as const;

export type ConnectorErrorCode =
  | 'invalid_request'
  | 'unsupported_version'
  | 'authorization_pending'
  | 'slow_down'
  | 'access_denied'
  | 'expired_token'
  | 'already_used'
  | 'quota_exceeded'
  | 'invalid_slug'
  | 'provisioning'
  | 'unauthorized'
  | 'invalid_secret'
  | 'revoked'
  | 'not_found'
  | 'instance_mismatch'
  | 'rate_limited'
  | 'provisioning_unavailable'
  | 'internal_error'
  | 'idempotency_conflict'
  | 'network_error'
  | 'invalid_response';

export type ConnectorErrorShape = {
  code: ConnectorErrorCode;
  message: string;
  status: number | null;
  retryAfterSeconds?: number;
  requestId?: string;
  details?: Record<string, unknown>;
};

export class ConnectorRequestError extends Error {
  readonly code: ConnectorErrorCode;
  readonly status: number | null;
  readonly retryAfterSeconds?: number;
  readonly requestId?: string;
  readonly details?: Record<string, unknown>;

  constructor(shape: ConnectorErrorShape) {
    super(shape.message);
    this.name = 'ConnectorRequestError';
    this.code = shape.code;
    this.status = shape.status;
    this.retryAfterSeconds = shape.retryAfterSeconds;
    this.requestId = shape.requestId;
    this.details = shape.details;
  }
}

export type DeviceAuthorization = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
  interval: number;
};

/** The token response: the only time the tunnel token and instance secret are issued. */
export type ConnectorCredentials = {
  instanceId: string;
  instanceName: string;
  slug: string;
  publicOrigin: string;
  tunnelToken: string;
  instanceSecret: string;
  connectorApiVersion: number;
};

/**
 * The poll result separates "keep waiting" from "stop and show the user" so a
 * caller cannot accidentally treat a retryable state as a terminal failure.
 */
export type TokenPollResult =
  | { kind: 'ready'; credentials: ConnectorCredentials }
  | { kind: 'pending'; retryAfterSeconds: number }
  | { kind: 'slow_down'; retryAfterSeconds: number }
  | { kind: 'provisioning'; retryAfterSeconds: number }
  | { kind: 'error'; error: ConnectorErrorShape };

export type HeartbeatPayload = {
  sentAt: string;
  cloudflared: {
    state: 'connected' | 'connecting' | 'disconnected' | 'error';
    version?: string;
    pid?: number;
    lastError?: string | null;
  };
  cloudpit: {
    version: string;
    uptimeSeconds?: number;
    provider?: string;
    hostname?: string;
  };
  publicOrigin?: string;
};

export type HeartbeatResult = {
  ok: true;
  serverTime: string;
  nextHeartbeatSeconds: number;
  status: 'active' | 'suspended' | 'revoked';
};

export type RotateSecretResult = {
  instanceSecret: string;
  rotatedAt: string;
};

export type ConnectorClientOptions = {
  baseUrl: string;
  clientVersion: string;
  platform: 'linux' | 'darwin' | 'win32';
  arch: 'x64' | 'arm64';
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
};

export type AuthorizeInput = {
  instanceName?: string;
  machineId?: string;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
};

export type RotateReason = 'user_requested' | 'suspected_leak' | 'scheduled';

/** Transport input for one request; exported so the parser stays a pure module. */
export type ConnectorRequestInput = {
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
  secret?: string;
  idempotencyKey?: string;
  expectedStatus?: readonly number[];
};

export type ConnectorClient = {
  authorize(input?: AuthorizeInput): Promise<DeviceAuthorization>;
  pollToken(deviceCode: string): Promise<TokenPollResult>;
  heartbeat(instanceId: string, secret: string, payload: HeartbeatPayload): Promise<HeartbeatResult>;
  rotateSecret(
    instanceId: string,
    secret: string,
    idempotencyKey: string,
    reason?: RotateReason,
  ): Promise<RotateSecretResult>;
  disconnect(
    instanceId: string,
    secret: string,
    reason?: 'user_requested' | 'shutdown' | 'error',
  ): Promise<void>;
};

export function toConnectorErrorShape(error: unknown): ConnectorErrorShape {
  if (error instanceof ConnectorRequestError) {
    return {
      code: error.code,
      message: error.message,
      status: error.status,
      retryAfterSeconds: error.retryAfterSeconds,
      requestId: error.requestId,
      details: error.details,
    };
  }
  return { code: 'network_error', message: errorMessage(error), status: null };
}
