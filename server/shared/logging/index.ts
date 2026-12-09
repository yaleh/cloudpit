/**
 * `server/shared/logging` — the process-local log window and the one redaction
 * loop it applies at append time.
 *
 * This subpackage was extracted from the `server/shared` root (god-package
 * finding `server-shared-god-package`, routine `architecture-analysis`): the two
 * files are one concern — `log-ring.ts` owns the bounded window and
 * `redaction.ts` owns the ordered rule loop that keeps secrets out of every
 * stored line — and neither points anywhere except at the other, so moving them
 * here leaves the directory graph acyclic. Consumers import through this barrel;
 * the `server/shared` root barrel is unchanged.
 *
 * WHERE THE FILES LIVE NOW. `log-ring.ts` keeps the ring, its wire shapes and
 * the console tee; `redaction.ts` keeps the `[pattern, replacement]` loop that
 * `diagnostics.service.ts` also drives over the diagnostics wire text.
 */
export * from './log-ring.js';
export * from './redaction.js';
