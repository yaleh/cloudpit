/**
 * Cloudpit cloud module public surface (M2-1 + M2-2).
 *
 * Consumers: `server/cloud-wiring.ts` and, later, the M2-5 Settings surface. The
 * barrel exports the pinned-binary resolver, the process manager, the
 * best-effort disconnect helper, the connector client, the device-flow
 * coordinator and the credential store; internals are never deep-imported.
 *
 * `CONNECTOR_API_VERSION` / `CONNECTOR_VERSION_HEADER` are the one shared
 * contract constant: the canonical declaration lives in
 * `connector-contract.types.ts`, and `cloudflared-disconnect.service.ts`
 * declares the same value for its standalone use. The barrel re-exports the
 * canonical pair exactly once.
 */
export {
  CLOUDFLARED_BINARY_PINS,
  CLOUDFLARED_BINARY_ROOT_ENV,
  CLOUDFLARED_PINNED_VERSION,
  CloudflaredBinaryError,
  defaultCloudflaredBinaryRoot,
  resolveCloudflaredBinary,
} from './cloudflared-binary.service.js';
export type {
  CloudflaredArch,
  CloudflaredBinaryErrorCode,
  CloudflaredBinaryPin,
  CloudflaredPlatform,
  ResolveCloudflaredBinaryOptions,
  ResolvedCloudflaredBinary,
} from './cloudflared-binary.service.js';

export {
  createCloudflaredDisconnect,
  redactCloudflaredSecrets,
} from './cloudflared-disconnect.service.js';
export type {
  CloudflaredDisconnectOptions,
  CloudflaredDisconnectResult,
} from './cloudflared-disconnect.service.js';

export {
  CLOUDFLARED_TOKEN_ENV,
  createCloudflaredManager,
} from './cloudflared-manager.service.js';
export type {
  CloudflaredLogLine,
  CloudflaredLogStream,
  CloudflaredManager,
  CloudflaredManagerOptions,
  CloudflaredManagerSnapshot,
  CloudflaredRestartPolicy,
  CloudflaredRunState,
} from './cloudflared-manager.service.js';

export {
  CONNECTOR_API_VERSION,
  CONNECTOR_VERSION_HEADER,
  ConnectorRequestError,
  toConnectorErrorShape,
} from './connector-contract.types.js';
export { createConnectorClient } from './connector-client.service.js';
export type {
  AuthorizeInput,
  ConnectorClient,
  ConnectorClientOptions,
  ConnectorCredentials,
  ConnectorErrorCode,
  ConnectorErrorShape,
  DeviceAuthorization,
  HeartbeatPayload,
  HeartbeatResult,
  RotateReason,
  RotateSecretResult,
  TokenPollResult,
} from './connector-contract.types.js';

export {
  CLOUD_CONNECTOR_CREDENTIALS_ENV,
  CloudCredentialsStoreError,
  createCloudCredentialsStore,
  defaultCloudConnectorCredentialsPath,
} from './cloud-credentials.store.js';
export type { CloudCredentialsStore, StoredConnectorCredentials } from './cloud-credentials.store.js';

export { DeviceFlowError, describeDeviceFlowError, runDeviceFlow } from './device-flow.service.js';
export type { DeviceFlowInput, DeviceFlowOptions, DeviceFlowStatus } from './device-flow.service.js';

export {
  DEFAULT_PITLANE_BASE_URL,
  PITLANE_BASE_URL_ENV,
  createCloudWiring,
} from './cloud-wiring.service.js';
export type { CloudWiring, CloudWiringOptions } from './cloud-wiring.service.js';
