/**
 * Compatibility barrel — the implementation now lives in `host-driver/`.
 *
 * Kept at the historical path so every existing consumer (the providers
 * barrel, the per-run driver, the criteria and the composition root) resolves
 * unchanged. The declarations live in the host-driver subpackage, so this file
 * adds no entity to the `modules/providers/list/claude` package.
 */
export * from './host-driver/index.js';
