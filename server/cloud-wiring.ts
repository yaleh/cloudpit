/**
 * Root composition seam for the local cloud connectors.
 *
 * The implementation lives in `server/modules/cloud/` so the module boundary
 * stays intact; this file is the stable root-level import surface for callers
 * outside the module.
 *
 * M2-2 (cloudflared process), M2-1 (connector client) and M2-4 (heartbeat +
 * suspended/revoked lifecycle) all landed in the same package, so this seam
 * re-exports all three surfaces.
 */
export {
  CLOUDFLARED_BINARY_PINS,
  CLOUDFLARED_BINARY_ROOT_ENV,
  CLOUDFLARED_PINNED_VERSION,
  CloudflaredBinaryError,
  defaultCloudflaredBinaryRoot,
  resolveCloudflaredBinary,
} from '@/modules/cloud/cloudflared/cloudflared-binary.service.js';
export type {
  CloudflaredArch,
  CloudflaredBinaryErrorCode,
  CloudflaredBinaryPin,
  CloudflaredPlatform,
  ResolveCloudflaredBinaryOptions,
  ResolvedCloudflaredBinary,
} from '@/modules/cloud/cloudflared/cloudflared-binary.service.js';

export {
  CONNECTOR_API_VERSION,
  CONNECTOR_VERSION_HEADER,
  createCloudflaredDisconnect,
  redactCloudflaredSecrets,
} from '@/modules/cloud/cloudflared/cloudflared-disconnect.service.js';
export type {
  CloudflaredDisconnectOptions,
  CloudflaredDisconnectResult,
} from '@/modules/cloud/cloudflared/cloudflared-disconnect.service.js';

export { CLOUDFLARED_TOKEN_ENV, createCloudflaredManager } from '@/modules/cloud/cloudflared/cloudflared-manager.service.js';
export type {
  CloudflaredLogLine,
  CloudflaredLogStream,
  CloudflaredManager,
  CloudflaredManagerOptions,
  CloudflaredManagerSnapshot,
  CloudflaredRestartPolicy,
  CloudflaredRunState,
} from '@/modules/cloud/cloudflared/cloudflared-manager.service.js';

export {
  DEFAULT_PITLANE_BASE_URL,
  PITLANE_BASE_URL_ENV,
  createCloudWiring,
} from '@/modules/cloud/cloud-wiring.service.js';
export type { CloudWiring, CloudWiringOptions } from '@/modules/cloud/cloud-wiring.service.js';

export {
  buildHeartbeatPayload,
  createHeartbeatService,
} from '@/modules/cloud/heartbeat.service.js';
export type {
  HeartbeatReadings,
  HeartbeatService,
  HeartbeatServiceOptions,
  HeartbeatStatus,
} from '@/modules/cloud/heartbeat.service.js';

export { createCloudLifecycle } from '@/modules/cloud/cloudflared/cloud-lifecycle.service.js';
export type {
  CloudLifecycle,
  CloudLifecycleOptions,
  CloudLifecycleStatus,
  CloudTunnel,
} from '@/modules/cloud/cloudflared/cloud-lifecycle.service.js';

export { createRemoteAccessModule, createRemoteAccessRouter } from '@/modules/cloud/remote-access.routes.js';
export { createRemoteAccessService } from '@/modules/cloud/remote-access.service.js';
export type {
  RemoteAccessAuthorization,
  RemoteAccessService,
  RemoteAccessServiceOptions,
  RemoteAccessSnapshot,
  RemoteAccessStatus,
  RemoteAccessTunnel,
} from '@/modules/cloud/remote-access.types.js';
