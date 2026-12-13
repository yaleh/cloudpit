/**
 * Compatibility barrel — the implementation now lives in
 * `host-driver/claude-resident-lifecycle-outcome-handlers.ts`.
 *
 * Kept at the historical path so every existing consumer (the driver's own
 * criteria and the lifecycle registry) resolves unchanged. The declarations
 * live in the host-driver subpackage, so this file adds no entity to the
 * `modules/providers/list/claude` package.
 */
export * from './host-driver/claude-resident-lifecycle-outcome-handlers.js';
