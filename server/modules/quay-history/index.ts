// The task-history feature package: the semantic report store/projection (THSR-004), the
// in-process generation run (THSR-006) and the refresh service its route drives.
//
// Extracted verbatim from `modules/quay/` by
// `gap-routine-architecture-analysis-god-package-server-quay-task-history-regrowth` so the quay
// package root drops back under the god-package thresholds. The package imports only
// `@/modules/llm-gateway`, `@shared/task-history/**` and node builtins; the quay package root
// imports it (one-way), so no directory cycle is created.
//
// Consumers: `modules/quay/index.ts` (the settings re-export), `modules/quay/quay.routes.ts`
// (the report service + route registration) and `scripts/task-history-generate.ts`.
export type {
  PipelineFrozenInput,
  TaskHistoryModelPassInput,
  TaskHistoryModelPassResult,
} from './task-history-generation.model.js';
export {
  TaskHistoryModelPass,
  outputSafeBatchSize,
  planContextBatches,
} from './task-history-generation.model.js';

export type {
  TaskHistoryGenerationInput,
  TaskHistoryGenerationResult,
  TaskHistoryGenerationServiceOptions,
} from './task-history-generation.service.js';
export {
  RUN_STORE_SCHEMA,
  TaskHistoryGenerationService,
  createTaskHistoryInProcessRunner,
} from './task-history-generation.service.js';

export {
  DEFAULT_BATCH_SIZE,
  DEFAULT_MAX_SECTION_CHARS,
  TASK_HISTORY_PROFILE_ID,
  taskHistoryFeatureSettings,
} from './task-history-generation.settings.js';
export type { TaskHistoryFeatureSettings } from './task-history-generation.settings.js';

export type {
  TaskHistoryReportAnswer,
  TaskHistoryReportDevelopment,
  TaskHistoryReportEvidenceRef,
  TaskHistoryReportFailure,
  TaskHistoryReportJudgment,
  TaskHistoryReportJudgmentCandidate,
  TaskHistoryReportJudgmentEvidence,
  TaskHistoryReportMechanical,
  TaskHistoryReportOpenItem,
  TaskHistoryReportReading,
  TaskHistoryReportRun,
  TaskHistoryReportUnavailable,
} from './task-history-report.types.js';

export {
  DEFAULT_MAX_AGE_MS,
  DEVELOPMENT_LIMIT,
  JUDGMENT_STORE_SCHEMA,
  REPORT_RUNS_DIRNAME,
  REPORT_SCHEMA,
  createTaskHistoryReportService,
} from './task-history-report.service.js';
export type {
  ReadTaskHistoryReportInput,
  TaskHistoryReportService,
  TaskHistoryReportServiceDeps,
} from './task-history-report.service.js';

export { registerTaskHistoryReportRoute } from './task-history-report.routes.js';

export {
  IDLE_GENERATION,
  createProductionGenerationRunner,
  createTaskHistoryRefreshService,
} from './task-history-report.refresh.service.js';
export type {
  GenerationOutcome,
  GenerationPlan,
  GenerationRunner,
  RefreshStartInput,
  RefreshStartResult,
  RefreshStatusInput,
  TaskHistoryGeneration,
  TaskHistoryGenerationStatus,
  TaskHistoryRefreshDeps,
  TaskHistoryRefreshService,
} from './task-history-report.refresh.service.js';
