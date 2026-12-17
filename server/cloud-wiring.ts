/**
 * Root composition seam for the local connector (M2-1 + M2-4).
 *
 * The implementation lives in `server/modules/cloud/` so the module boundary
 * stays intact; this file is the stable root-level import surface for callers
 * that sit outside the module.
 */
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

export { createCloudLifecycle } from '@/modules/cloud/cloud-lifecycle.service.js';
export type {
  CloudLifecycle,
  CloudLifecycleOptions,
  CloudLifecycleStatus,
  CloudTunnel,
} from '@/modules/cloud/cloud-lifecycle.service.js';
