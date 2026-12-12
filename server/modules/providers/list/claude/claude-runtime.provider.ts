/**
 * Compatibility barrel — the implementation now lives in `runtime/`.
 *
 * Kept at the historical path so every existing consumer (the providers
 * barrel, the host drivers and the criteria) resolves unchanged. The
 * declarations live in the runtime subpackage, so this file adds no entity to
 * the `modules/providers/list/claude` package.
 */
export * from './runtime/index.js';
