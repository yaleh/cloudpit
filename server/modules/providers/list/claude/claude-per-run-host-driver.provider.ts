/**
 * Compatibility barrel — the implementation now lives in
 * `host-driver/claude-per-run-host-driver.provider.ts`.
 *
 * Kept at the historical path so every existing consumer resolves unchanged.
 * The declaration lives in the host-driver subpackage, so this file adds no
 * entity to the `modules/providers/list/claude` package.
 */
export * from './host-driver/claude-per-run-host-driver.provider.js';
