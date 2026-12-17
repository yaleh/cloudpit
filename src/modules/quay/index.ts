export { default as QuayPanel, buildQuayInFlightContract } from '@/modules/quay/QuayPanel';
// The Cockpit project view's primary story surface (THSR-004): the latest successful
// task-history semantic report, with Quay's mechanical facts kept visibly separate from the
// model's interpretation. Mounted by the cockpit's board view above `QuayPanel`.
export { default as TaskHistoryReport } from '@/modules/quay/TaskHistoryReport';
export type { TaskHistoryReportProps } from '@/modules/quay/TaskHistoryReport';
export {
  summarizeTaskHistoryReport,
  taskEvidenceBoardPath,
  taskEvidenceQuayUri,
  unavailableTaskHistoryReportSummary,
} from '@/modules/quay/taskHistoryReportModel';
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
  TaskHistoryReportSummary,
  TaskHistoryReportUnavailable,
} from '@/modules/quay/taskHistoryReportModel';
export { useQuayStatus } from '@/modules/quay/hooks/useQuayStatus';
export type { QuayPanelView } from '@/modules/quay/hooks/useQuayStatus';
export { isQuayTabVisible, useEnsureQuayTabVisible } from '@/modules/quay/hooks/useQuayTabVisibility';
// The wall address grammar and the in-flight tile's view contract, exposed for the cockpit
// module: it declares the same `quay://<project>/board` / `quay://<project>/task/<id>` objects
// the Quay tab declares, and reuses quay's in-flight tile instead of re-deriving its phases.
export { formatQuayUri, parseQuayUri } from '@/modules/quay/quayUri';
export type { QuayParsedObject, QuayUriParseResult, QuayUriRejection } from '@/modules/quay/quayUri';
// The dense four-row health view. Consumed by the Quay panel (one project, above its cards)
// and by the cockpit's fleet tiles (one per project); both draw the same component so the two
// surfaces cannot disagree about what "in flight / fan-in / suite / blocked" looks like.
export { default as PulseStrip, DEFAULT_PULSE_WINDOW_HOURS, PULSE_STRIP_HEIGHT_PX, PULSE_WINDOW_HOURS } from '@/modules/quay/PulseStrip';
// The workspace header's Loop pulse entry (trigger + session popover). Consumed only by
// `WorkspaceHeader`; quay does not import that module back — "open the Quay panel" arrives as a
// callback, so the tab switch stays project-workspace's decision.
export { default as SessionPulse } from '@/modules/quay/SessionPulse';
