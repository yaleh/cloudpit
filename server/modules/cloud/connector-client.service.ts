/**
 * Cloudpit Connector API v1 methods (M2-1).
 *
 * The HTTP transport and response readers live in `connector-client.http.ts`;
 * the contract-facing types live in `connector-contract.types.ts`. This file
 * owns the five endpoint methods and Device Flow error mapping. It never logs
 * request bodies, tunnel tokens, or instance secrets.
 *
 * Device Flow polling returns a small result union so a caller can distinguish
 * "keep waiting" from "stop and show the user". `rotateSecret` requires an
 * `Idempotency-Key` because the old secret is invalid immediately.
 */
import {
  createConnectorHttp,
  numberOr,
  validateAuthorization,
  validateCredentials,
  validateHeartbeat,
  validateRotateResponse,
} from './connector-client.http.js';
import {
  ConnectorRequestError,
  toConnectorErrorShape,
  type AuthorizeInput,
  type ConnectorClient,
  type ConnectorClientOptions,
  type HeartbeatPayload,
  type RotateReason,
} from './contract/connector-contract.types.js';

export function createConnectorClient(options: ConnectorClientOptions): ConnectorClient {
  const http = createConnectorHttp({
    baseUrl: options.baseUrl,
    userAgent: `cloudpit-connector/${options.clientVersion} (${options.platform}; ${options.arch})`,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
  });

  return {
    async authorize(input: AuthorizeInput = {}) {
      const payload = await http.request<unknown>({
        method: 'POST',
        path: '/device/authorize',
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        body: {
          client: 'cloudpit',
          clientVersion: options.clientVersion,
          platform: options.platform,
          arch: options.arch,
          ...(input.instanceName ? { instanceName: input.instanceName } : {}),
          ...(input.machineId ? { machineId: input.machineId } : {}),
          ...(input.metadata ? { metadata: input.metadata } : {}),
        },
      });
      return validateAuthorization(payload);
    },

    async pollToken(deviceCode: string) {
      try {
        const payload = await http.request<unknown>({
          method: 'POST',
          path: '/device/token',
          body: { deviceCode },
        });
        return { kind: 'ready' as const, credentials: validateCredentials(payload) };
      } catch (error) {
        if (!(error instanceof ConnectorRequestError)) throw error;
        if (error.code === 'authorization_pending') {
          return { kind: 'pending' as const, retryAfterSeconds: numberOr(error.details?.interval, 5) };
        }
        if (error.code === 'slow_down') {
          return { kind: 'slow_down' as const, retryAfterSeconds: error.retryAfterSeconds ?? 5 };
        }
        if (error.code === 'provisioning') {
          return { kind: 'provisioning' as const, retryAfterSeconds: error.retryAfterSeconds ?? 5 };
        }
        return { kind: 'error' as const, error: toConnectorErrorShape(error) };
      }
    },

    async heartbeat(instanceId: string, secret: string, payload: HeartbeatPayload) {
      const response = await http.request<unknown>({
        method: 'POST',
        path: `/instances/${encodeURIComponent(instanceId)}/heartbeat`,
        secret,
        body: payload,
      });
      return validateHeartbeat(response);
    },

    async rotateSecret(
      instanceId: string,
      secret: string,
      idempotencyKey: string,
      reason?: RotateReason,
    ) {
      if (!idempotencyKey) {
        throw new ConnectorRequestError({
          code: 'invalid_request',
          message: 'Idempotency-Key is required for rotate-secret; losing the response can otherwise brick the instance.',
          status: null,
        });
      }
      const payload = await http.request<unknown>({
        method: 'POST',
        path: `/instances/${encodeURIComponent(instanceId)}/rotate-secret`,
        secret,
        idempotencyKey,
        body: reason ? { reason } : {},
      });
      return validateRotateResponse(payload);
    },

    async disconnect(
      instanceId: string,
      secret: string,
      reason?: 'user_requested' | 'shutdown' | 'error',
    ) {
      await http.request<void>({
        method: 'POST',
        path: `/instances/${encodeURIComponent(instanceId)}/disconnect`,
        secret,
        body: reason ? { reason } : {},
        expectedStatus: [204],
      });
    },
  };
}
