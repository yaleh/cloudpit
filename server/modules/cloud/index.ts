/**
 * Cloudpit cloud module public surface (M2-2).
 *
 * Consumers: `server/cloud-wiring.ts` and, later, the M2-5 Settings surface. The
 * barrel exports the pinned-binary resolver, the process manager and the
 * best-effort disconnect helper; internals are never deep-imported.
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
  CONNECTOR_API_VERSION,
  CONNECTOR_VERSION_HEADER,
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
