/**
 * Cloudpit connector module public surface (M2-1 + M2-4).
 *
 * Consumers: `server/cloud-wiring.ts` and, later, the M2-5 Settings surface.
 * The canonical schema lives in the vendored `vendor/connector-v1/` contract
 * (M2-5); this barrel exports the local client, the credential store, the
 * heartbeat loop and the suspended/revoked lifecycle.
 */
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

export {
  HEARTBEAT_INITIAL_BACKOFF_SECONDS,
  HEARTBEAT_JITTER_RATIO,
  HEARTBEAT_MAX_BACKOFF_SECONDS,
  HEARTBEAT_MAX_SECONDS,
  HEARTBEAT_MIN_SECONDS,
  buildHeartbeatPayload,
  createHeartbeatService,
  redactHeartbeatSecrets,
} from './heartbeat.service.js';
export type {
  CloudflaredHeartbeatState,
  CloudflaredReading,
  HeartbeatLogEvent,
  HeartbeatReadings,
  HeartbeatService,
  HeartbeatServiceOptions,
  HeartbeatServiceOutcome,
  HeartbeatServiceSnapshot,
  HeartbeatStatus,
} from './heartbeat.service.js';

export { createCloudLifecycle } from './cloud-lifecycle.service.js';
export type {
  CloudLifecycle,
  CloudLifecycleLogEvent,
  CloudLifecycleOptions,
  CloudLifecycleSnapshot,
  CloudLifecycleStatus,
  CloudTunnel,
} from './cloud-lifecycle.service.js';
