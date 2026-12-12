/**
 * Compatibility barrel — the implementation now lives in
 * `sessions/claude-token-usage.provider.ts`.
 *
 * Kept at the historical path so every existing consumer (the providers
 * barrel, the token-usage service and the criteria) resolves unchanged. The
 * declaration lives in the sessions subpackage, so this file adds no entity to
 * the `modules/providers/list/claude` package.
 */
export * from './sessions/claude-token-usage.provider.js';
