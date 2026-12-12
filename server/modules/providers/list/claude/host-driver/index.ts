/**
 * Host-driver subpackage barrel — the resident Claude host driver, its per-run
 * twin, the lifecycle-outcome handler set and the SDK process factory.
 *
 * Dependency direction: `host-driver/` imports `runtime/`, `lifecycle/` and
 * `transcript/` one-way; nothing here imports the package root back. The root
 * keeps compatibility barrels at the historical `claude-host-driver.provider.ts`,
 * `claude-per-run-host-driver.provider.ts` and
 * `claude-resident-lifecycle-outcome-handlers.ts` paths.
 */
export {
  CLAUDE_RESIDENT_HOST_DRIVER_SOURCE,
  ClaudeResidentHostDriver,
} from './claude-host-driver.provider.js';
export type {
  ClaudeResidentHostDriverOptions,
  ClaudeResidentQueryFactory,
} from './host-types.js';
export { createSdkResidentProcess, publishSessionDeliveries } from './process-factory.js';
export * from './claude-resident-lifecycle-outcome-handlers.js';

export * from '../lifecycle/resident-host.base.js';
export * from '../lifecycle/resident-readings.base.js';
export * from '../lifecycle/resident-turn.base.js';
export * from '../lifecycle/resident-run.base.js';
export * from '../lifecycle/resident-stream.base.js';
export * from '../lifecycle/resident-process.types.js';
export * from '../lifecycle/resident-settings.js';
export * from '../lifecycle/resident-turn.types.js';
export * from '../lifecycle/resident-ledger-runtime.js';
export * from '../lifecycle/resident-deliveries.js';
export * from '../lifecycle/resident-host.types.js';
export * from '../lifecycle/resident-launch.js';
