/**
 * The read-only task-history report reading the Cockpit project view draws (THSR-004).
 *
 * These types are the SERVER half of the transport contract. The frontend declares the same
 * shape in `src/modules/quay/taskHistoryReport.ts` because the two roots cannot import each
 * other; the route's criterion keeps the two spellings in step.
 *
 * WHAT IS MECHANICAL AND WHAT IS SEMANTIC. `mechanical` is copied from the frozen snapshot the
 * semantic report was generated over (Quay is the authority for live status). `developments`,
 * `openItems` and `judgments` are MODEL INTERPRETATION and are labelled as such by the caller —
 * the reading never merges the two into one undifferentiated list.
 *
 * NO TASK/SESSION GUESSING. Every task id in this document comes from an explicit evidence
 * reference or an explicit task list in the report/judgment store. There is no session field:
 * a report never carries a conversation id, so the transport cannot invent one.
 */

/** One explicit evidence reference from the semantic report. */
export type TaskHistoryReportEvidenceRef = {
  taskId: string;
  section: string | null;
  startLine: number | null;
  endLine: number | null;
  excerptHash: string | null;
};

/** One evidence entry attached to a judgment; `kind` says who asserted it. */
export type TaskHistoryReportJudgmentEvidence = TaskHistoryReportEvidenceRef & {
  kind: 'mechanical' | 'model';
  detail: string | null;
};

/** The provenance the report was generated with; never inferred. */
export type TaskHistoryReportRun = {
  runId: string;
  generatedAt: string;
  providerId: string;
  providerKind: string;
  model: string;
  promptVersion: string;
  schemaVersion: string;
  snapshotHash: string;
  inputHash: string;
  reportHash: string;
};

/** The mechanical facts the semantic report agreed not to change. */
export type TaskHistoryReportMechanical = {
  snapshotHash: string;
  mechanicalFactsHash: string;
  taskCount: number;
  statusCounts: Record<string, number>;
  tasks: Array<{ taskId: string; status: string; labels: string[] }>;
};

/** One semantic development: expectation, evidence, interpretation and current boundary. */
export type TaskHistoryReportDevelopment = {
  id: string;
  themeId: string;
  themeTitle: string | null;
  taskId: string;
  at: string | null;
  expectation: string;
  interpretation: string;
  currentBoundary: string;
  evidence: TaskHistoryReportEvidenceRef[];
};

/** One open item the report could not close mechanically. */
export type TaskHistoryReportOpenItem = {
  id: string;
  category: string;
  status: string;
  source: string;
  question: string;
  reason: string | null;
  taskIds: string[];
  evidence: TaskHistoryReportEvidenceRef[];
};

/** One candidate reading of an unresolved judgment. */
export type TaskHistoryReportJudgmentCandidate = {
  id: string;
  interpretation: string;
  evidenceFor: TaskHistoryReportJudgmentEvidence[];
  evidenceAgainst: TaskHistoryReportJudgmentEvidence[];
};

/** One open human judgment from the THSR-003 store. */
export type TaskHistoryReportJudgment = {
  judgmentId: string;
  question: string;
  status: string;
  createdAt: string | null;
  triggerKind: string;
  candidateInterpretations: TaskHistoryReportJudgmentCandidate[];
  positiveEvidence: TaskHistoryReportJudgmentEvidence[];
  negativeEvidence: TaskHistoryReportJudgmentEvidence[];
};

/** A generation run that failed AFTER the served success; the success is preserved beside it. */
export type TaskHistoryReportFailure = {
  runId: string;
  at: string | null;
  code: string;
  message: string;
};

/** The successful reading. `state` is `stale` when the success is older than the max age. */
export type TaskHistoryReportReading = {
  ok: true;
  state: 'fresh' | 'stale';
  projectId: string;
  /** The latest successful run's id — the store directory name. */
  runId: string;
  generatedAt: string;
  freshness: { maxAgeMs: number; ageMs: number; stale: boolean };
  run: TaskHistoryReportRun;
  mechanical: TaskHistoryReportMechanical;
  developments: TaskHistoryReportDevelopment[];
  totalDevelopments: number;
  openItems: TaskHistoryReportOpenItem[];
  judgments: TaskHistoryReportJudgment[];
  /** The newest failed run, when it is newer than the served success; otherwise `null`. */
  failure: TaskHistoryReportFailure | null;
  /** The authoritative surface for live status: Quay's own project board. */
  authority: { surface: 'quay-board'; projectId: string };
  /** Non-fatal read problems (e.g. an unreadable judgment store). */
  readErrors: string[];
};

/** No successful run exists, or the store itself could not be read. */
export type TaskHistoryReportUnavailable = {
  ok: false;
  state: 'none' | 'error';
  projectId: string;
  reason: string;
  readErrors: string[];
};

export type TaskHistoryReportAnswer = TaskHistoryReportReading | TaskHistoryReportUnavailable;
