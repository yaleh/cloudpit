/**
 * Cloudpit cloud module public surface (M2-1 + M2-2 + M2-4).
 *
 * Consumers: `server/cloud-wiring.ts` and, later, the M2-5 Settings surface. The
 * barrel exports the pinned-binary resolver, the process manager, the
 * best-effort disconnect helper, the connector client, the device-flow
 * coordinator, the credential store, the heartbeat loop and the
 * suspended/revoked lifecycle; internals are never deep-imported. The canonical
 * schema lives in the vendored `vendor/connector-v1/` contract (M2-5).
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
} from './cloudflared/cloudflared-binary.service.js';
export type {
  CloudflaredArch,
  CloudflaredBinaryErrorCode,
  CloudflaredBinaryPin,
  CloudflaredPlatform,
  ResolveCloudflaredBinaryOptions,
  ResolvedCloudflaredBinary,
} from './cloudflared/cloudflared-binary.service.js';

export {
  CLOUDFLARED_RELEASE_BASE_URL,
  CloudflaredInstallError,
  installCloudflared,
} from './cloudflared/cloudflared-installer.service.js';
export type {
  CloudflaredInstallErrorCode,
  InstallCloudflaredOptions,
  InstalledCloudflaredBinary,
} from './cloudflared/cloudflared-installer.service.js';

export {
  createCloudflaredDisconnect,
  redactCloudflaredSecrets,
} from './cloudflared/cloudflared-disconnect.service.js';
export type {
  CloudflaredDisconnectOptions,
  CloudflaredDisconnectResult,
} from './cloudflared/cloudflared-disconnect.service.js';

export {
  CLOUDFLARED_TOKEN_ENV,
  createCloudflaredManager,
} from './cloudflared/cloudflared-manager.service.js';
export type {
  CloudflaredLogLine,
  CloudflaredLogStream,
  CloudflaredManager,
  CloudflaredManagerOptions,
  CloudflaredManagerSnapshot,
  CloudflaredRestartPolicy,
  CloudflaredRunState,
} from './cloudflared/cloudflared-manager.service.js';

export {
  CONNECTOR_API_VERSION,
  CONNECTOR_VERSION_HEADER,
  ConnectorRequestError,
  toConnectorErrorShape,
} from './contract/connector-contract.types.js';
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
} from './contract/connector-contract.types.js';

export {
  CLOUD_CONNECTOR_CREDENTIALS_ENV,
  CloudCredentialsStoreError,
  createCloudCredentialsStore,
  defaultCloudConnectorCredentialsPath,
} from './contract/cloud-credentials.store.js';
export type { CloudCredentialsStore, StoredConnectorCredentials } from './contract/cloud-credentials.store.js';

export { DeviceFlowError, describeDeviceFlowError, runDeviceFlow } from './device-flow.service.js';
export type { DeviceFlowInput, DeviceFlowOptions, DeviceFlowStatus } from './device-flow.service.js';

export {
  CONNECTOR_PATH,
  DEFAULT_PITLANE_BASE_URL,
  PITLANE_BASE_URL_ENV,
  PitlaneHubUrlError,
  normalizePitlaneHubUrl,
  tryNormalizePitlaneHubUrl,
} from './hub-url.js';
export type { PitlaneHubUrl } from './hub-url.js';

export {
  CLOUDPIT_REMOTE_ACCESS_SETTINGS_ENV,
  createRemoteAccessSettingsStore,
  defaultRemoteAccessSettingsPath,
  resolveRemoteAccessHubConfig,
} from './remote-access.settings.js';
export type {
  RemoteAccessHubSource,
  RemoteAccessSettingsReading,
  RemoteAccessSettingsStore,
  ResolvedRemoteAccessHub,
} from './remote-access.settings.js';

export {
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

export { createCloudLifecycle } from './cloudflared/cloud-lifecycle.service.js';
export type {
  CloudLifecycle,
  CloudLifecycleLogEvent,
  CloudLifecycleOptions,
  CloudLifecycleSnapshot,
  CloudLifecycleStatus,
  CloudTunnel,
} from './cloudflared/cloud-lifecycle.service.js';

// The M2 server surface: the four `/api/remote-access/*` endpoints, their
// process-local coordinator, and the enrolled-session factory.
export { createRemoteAccessModule, createRemoteAccessRouter } from './remote-access.routes.js';
export type { RemoteAccessConfigDeps, RemoteAccessModuleOptions } from './remote-access.routes.js';
export { createRemoteAccessService } from './remote-access.service.js';
export { createConnectorSession } from './remote-access.session.js';
export type {
  ConnectorSession,
  RemoteAccessAuthorization,
  RemoteAccessHubConfig,
  RemoteAccessLogEvent,
  RemoteAccessService,
  RemoteAccessServiceOptions,
  RemoteAccessSnapshot,
  RemoteAccessStatus,
  RemoteAccessTunnel,
} from './remote-access.types.js';
