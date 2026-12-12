/**
 * Compatibility barrel — the implementation now lives in
 * `runtime/claude-models.provider.ts`.
 *
 * Kept at the historical path so every existing consumer (the providers
 * barrel, the runtime and the criteria) resolves unchanged. The declaration
 * lives in the runtime subpackage, so this file adds no entity to the
 * `modules/providers/list/claude` package.
 */
export * from './runtime/claude-models.provider.js';
