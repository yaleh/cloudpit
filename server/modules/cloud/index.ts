/**
 * Cloudpit connector module public surface (M2-1).
 *
 * Consumers: `server/cloud-wiring.ts` and, later, the M2-5 Settings surface.
 * The canonical schema lives in the vendored `vendor/connector-v1/` contract
 * (M2-5); this barrel exports only the local client implementation.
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
