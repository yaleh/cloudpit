/**
 * Root composition seam for the local cloudflared process (M2-2).
 *
 * The implementation lives in `server/modules/cloud/` so the module boundary
 * stays intact; this file is the stable root-level import surface for callers
 * outside the module.
 */
export {
  CLOUDFLARED_BINARY_PINS,
  CLOUDFLARED_BINARY_ROOT_ENV,
  CLOUDFLARED_PINNED_VERSION,
  CloudflaredBinaryError,
  defaultCloudflaredBinaryRoot,
  resolveCloudflaredBinary,
} from '@/modules/cloud/cloudflared-binary.service.js';
export type {
  CloudflaredArch,
  CloudflaredBinaryErrorCode,
  CloudflaredBinaryPin,
  CloudflaredPlatform,
  ResolveCloudflaredBinaryOptions,
  ResolvedCloudflaredBinary,
} from '@/modules/cloud/cloudflared-binary.service.js';

export {
  CONNECTOR_API_VERSION,
  CONNECTOR_VERSION_HEADER,
  createCloudflaredDisconnect,
  redactCloudflaredSecrets,
} from '@/modules/cloud/cloudflared-disconnect.service.js';
export type {
  CloudflaredDisconnectOptions,
  CloudflaredDisconnectResult,
} from '@/modules/cloud/cloudflared-disconnect.service.js';

export { CLOUDFLARED_TOKEN_ENV, createCloudflaredManager } from '@/modules/cloud/cloudflared-manager.service.js';
export type {
  CloudflaredLogLine,
  CloudflaredLogStream,
  CloudflaredManager,
  CloudflaredManagerOptions,
  CloudflaredManagerSnapshot,
  CloudflaredRestartPolicy,
  CloudflaredRunState,
} from '@/modules/cloud/cloudflared-manager.service.js';
