/**
 * The shared task-history pipeline seam.
 *
 * WHY THIS FILE EXISTS. The Cockpit's in-process generation service and the offline
 * CLI scripts must run the SAME stages: snapshot → freeze → generate → validate →
 * install. The scripts own those pure functions today; this leaf re-exports them so
 * the server imports one module instead of reaching into `scripts/` (the server's
 * import-cycle budget counts a relative reach into an unscanned tree as unresolved,
 * and this file is outside that scan). No stage is copied: both call sites execute
 * the same implementation.
 *
 * It is dependency-free with respect to the two application trees — it imports only
 * the operator scripts, never `src/` or `server/` — which keeps the repo-root
 * `shared/` leaf rule true.
 */
export {
  buildBaseline,
  buildSnapshot,
  canonicalJson,
} from '../../scripts/task-history-snapshot.mjs';

export {
  buildExtractionPrompt,
  buildFrozenInput,
  buildReport,
  buildSynthesisPrompt,
  planBatches,
  reportHashOf,
  validateExtractionResponse,
  validateReport,
  validateSynthesisResponse,
  PROMPT_VERSION,
  REPORT_SCHEMA,
  RUN_RECORD_SCHEMA,
  SCHEMA_VERSION,
} from '../../scripts/task-history-report.mjs';

export { validateClaims } from '../../scripts/task-history-validation.mjs';

export {
  mergeJudgmentStores,
  readJudgmentStore,
  sha256Text,
  writeJudgmentStore,
} from '../../scripts/task-history-judgments.mjs';
