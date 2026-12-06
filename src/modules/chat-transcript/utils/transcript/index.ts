/**
 * Transcript sub-package of `chat-transcript/utils`: the row model, keys and ordering, message
 * text projection (markdown, diffs, tool groups), selection/addressability, search locating and
 * the geometry the transcript renders against.
 *
 * The files are grouped by concern into five leaves, each behind its own barrel:
 * `formatting/`, `grouping/`, `selection/`, `search/` and `geometry/`. Consumers reach the
 * utilities through this barrel; a leaf never imports another leaf, so the directory graph stays
 * acyclic (see `server/shared/tests/frontend-import-cycle-budget.test.ts`).
 *
 * The downloadable-export entry point (`chatExport`) lives in `chat/export/`: it composes
 * `chat/export/*`, whose components import this barrel, so keeping it here would make the
 * utils layer depend on the export feature and close a package cycle.
 */
export * from '@/modules/chat-transcript/utils/transcript/formatting';
export * from '@/modules/chat-transcript/utils/transcript/geometry';
export * from '@/modules/chat-transcript/utils/transcript/grouping';
export * from '@/modules/chat-transcript/utils/transcript/search';
export * from '@/modules/chat-transcript/utils/transcript/selection';
