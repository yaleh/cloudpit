import { cockpitViewPath } from '@/modules/cockpit-contract';

/**
 * The task-history semantic report the Cockpit project view draws (THSR-004), and the compact
 * declaration it publishes for the scenario runner.
 *
 * THE SHAPES MIRROR THE SERVER. `server/modules/quay/report/task-history-report.types.ts` owns
 * the transport half; the two roots cannot import each other, so the contract is restated here
 * and the route's criterion keeps the spellings in step.
 *
 * TWO KINDS OF CONTENT, NEVER MIXED. `mechanical` is Quay's frozen status/dependency reading.
 * `developments`, `openItems` and `judgments` are model interpretation. The renderer labels them
 * separately, and the summary below keeps the mechanical counts apart from the semantic ids.
 *
 * EVIDENCE ADDRESSES ARE EXPLICIT. A task id is drawn only when an evidence ref or an open
 * item/judgment names one. The `quay://` address is minted from the fleet registry id and the
 * task id — never from a session, because the report carries none.
 */

export type TaskHistoryReportEvidenceRef = {
  taskId: string;
  section: string | null;
  startLine: number | null;
  endLine: number | null;
  excerptHash: string | null;
};

export type TaskHistoryReportJudgmentEvidence = TaskHistoryReportEvidenceRef & {
  kind: 'mechanical' | 'model';
  detail: string | null;
};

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

export type TaskHistoryReportMechanical = {
  snapshotHash: string;
  mechanicalFactsHash: string;
  taskCount: number;
  statusCounts: Record<string, number>;
  tasks: Array<{ taskId: string; status: string; labels: string[] }>;
};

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

export type TaskHistoryReportJudgmentCandidate = {
  id: string;
  interpretation: string;
  evidenceFor: TaskHistoryReportJudgmentEvidence[];
  evidenceAgainst: TaskHistoryReportJudgmentEvidence[];
};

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

export type TaskHistoryReportFailure = {
  runId: string;
  at: string | null;
  code: string;
  message: string;
};

export type TaskHistoryReportReading = {
  ok: true;
  state: 'fresh' | 'stale';
  projectId: string;
  runId: string;
  generatedAt: string;
  freshness: { maxAgeMs: number; ageMs: number; stale: boolean };
  run: TaskHistoryReportRun;
  mechanical: TaskHistoryReportMechanical;
  developments: TaskHistoryReportDevelopment[];
  totalDevelopments: number;
  openItems: TaskHistoryReportOpenItem[];
  judgments: TaskHistoryReportJudgment[];
  failure: TaskHistoryReportFailure | null;
  authority: { surface: 'quay-board'; projectId: string };
  readErrors: string[];
};

export type TaskHistoryReportUnavailable = {
  ok: false;
  state: 'none' | 'error';
  projectId: string;
  reason: string;
  readErrors: string[];
};

export type TaskHistoryReportAnswer = TaskHistoryReportReading | TaskHistoryReportUnavailable;

/** What the project view publishes for a scenario: ids and facts, never the whole prose. */
export type TaskHistoryReportSummary = {
  /** `failed` outranks the freshness state because a failed refresh is what needs attention. */
  state: 'loading' | 'fresh' | 'stale' | 'failed' | 'none' | 'error';
  projectId: string;
  runId: string | null;
  generatedAt: string | null;
  stale: boolean;
  failure: TaskHistoryReportFailure | null;
  provenance: {
    providerId: string;
    model: string;
    promptVersion: string;
    schemaVersion: string;
    snapshotHash: string;
    reportHash: string;
  } | null;
  mechanical: { taskCount: number; statusCounts: Record<string, number> } | null;
  developmentIds: string[];
  openItemIds: string[];
  judgmentIds: string[];
  judgmentCandidateCount: number;
  /** Every task id the report/judgments explicitly name, sorted and unique. */
  evidenceTaskIds: string[];
};

/** The canonical `quay://` task address, or `null` when the fleet does not register the project. */
export function taskEvidenceQuayUri(fleetProjectId: string | null, taskId: string): string | null {
  return fleetProjectId === null || fleetProjectId === ''
    ? null
    : `quay://${fleetProjectId}/task/${taskId}`;
}

/** The project board an evidence link opens when the task cannot be focused in the rail. */
export function taskEvidenceBoardPath(projectId: string): string {
  return cockpitViewPath({ type: 'board', project: projectId });
}

function evidenceTaskIds(reading: TaskHistoryReportReading): string[] {
  const ids = new Set<string>();
  const addRefs = (refs: readonly TaskHistoryReportEvidenceRef[]): void => {
    for (const ref of refs) ids.add(ref.taskId);
  };
  for (const development of reading.developments) addRefs(development.evidence);
  for (const item of reading.openItems) {
    for (const taskId of item.taskIds) ids.add(taskId);
    addRefs(item.evidence);
  }
  for (const judgment of reading.judgments) {
    addRefs(judgment.positiveEvidence);
    addRefs(judgment.negativeEvidence);
    for (const candidate of judgment.candidateInterpretations) {
      addRefs(candidate.evidenceFor);
      addRefs(candidate.evidenceAgainst);
    }
  }
  return [...ids].sort();
}

/** Projects the served reading onto the declaration a scenario reads off the page. */
export function summarizeTaskHistoryReport(reading: TaskHistoryReportReading): TaskHistoryReportSummary {
  return {
    state: reading.failure !== null ? 'failed' : reading.state,
    projectId: reading.projectId,
    runId: reading.runId,
    generatedAt: reading.generatedAt,
    stale: reading.state === 'stale',
    failure: reading.failure,
    provenance: {
      providerId: reading.run.providerId,
      model: reading.run.model,
      promptVersion: reading.run.promptVersion,
      schemaVersion: reading.run.schemaVersion,
      snapshotHash: reading.run.snapshotHash,
      reportHash: reading.run.reportHash,
    },
    mechanical: {
      taskCount: reading.mechanical.taskCount,
      statusCounts: reading.mechanical.statusCounts,
    },
    developmentIds: reading.developments.map((development) => development.id),
    openItemIds: reading.openItems.map((item) => item.id),
    judgmentIds: reading.judgments.map((judgment) => judgment.judgmentId),
    judgmentCandidateCount: reading.judgments.reduce(
      (sum, judgment) => sum + judgment.candidateInterpretations.length,
      0,
    ),
    evidenceTaskIds: evidenceTaskIds(reading),
  };
}

/** The declaration for a state that has no reading (none / error / still loading). */
export function unavailableTaskHistoryReportSummary(
  projectId: string,
  state: 'none' | 'error' | 'loading',
  reason: string | null,
): TaskHistoryReportSummary & { reason: string | null } {
  return {
    state,
    projectId,
    runId: null,
    generatedAt: null,
    stale: false,
    failure: null,
    provenance: null,
    mechanical: null,
    developmentIds: [],
    openItemIds: [],
    judgmentIds: [],
    judgmentCandidateCount: 0,
    evidenceTaskIds: [],
    reason,
  };
}
