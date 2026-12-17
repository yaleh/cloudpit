import {
  asNumberOrNull,
  asString,
  asStringArray,
  isJsonObject,
  parseTime,
  type JsonRecord,
  type RunManifest,
} from './task-history-report.json.js';
import type {
  TaskHistoryReportDevelopment,
  TaskHistoryReportEvidenceRef,
  TaskHistoryReportJudgment,
  TaskHistoryReportJudgmentEvidence,
  TaskHistoryReportMechanical,
  TaskHistoryReportOpenItem,
  TaskHistoryReportRun,
} from './task-history-report.types.js';

/** The newest N developments are served; the caller reports the total beside them. */
export const DEVELOPMENT_LIMIT = 8;

/**
 * Projects the semantic report and the judgment store onto the transport types.
 *
 * Every task id survives here only when the source names it: evidence refs are copied verbatim,
 * open-item task ids come from `taskIds`, and judgment evidence comes from `evidenceFor`/
 * `evidenceAgainst`/`positiveEvidence`/`negativeEvidence`. Nothing derives a task from a title,
 * a theme or a session — there is no session anywhere in this file.
 */

export function evidenceRefs(value: unknown): TaskHistoryReportEvidenceRef[] {
  if (!Array.isArray(value)) return [];
  const refs: TaskHistoryReportEvidenceRef[] = [];
  for (const entry of value) {
    if (!isJsonObject(entry)) continue;
    const taskId = asString(entry.taskId);
    if (taskId === null) continue;
    refs.push({
      taskId,
      section: asString(entry.section),
      startLine: asNumberOrNull(entry.startLine),
      endLine: asNumberOrNull(entry.endLine),
      excerptHash: asString(entry.excerptHash),
    });
  }
  return refs;
}

export function judgmentEvidence(value: unknown): TaskHistoryReportJudgmentEvidence[] {
  if (!Array.isArray(value)) return [];
  const entries: TaskHistoryReportJudgmentEvidence[] = [];
  for (const entry of value) {
    if (!isJsonObject(entry) || asString(entry.taskId) === null) continue;
    entries.push({
      taskId: String(entry.taskId),
      section: asString(entry.section),
      startLine: asNumberOrNull(entry.startLine),
      endLine: asNumberOrNull(entry.endLine),
      excerptHash: asString(entry.excerptHash),
      kind: entry.kind === 'model' ? 'model' : 'mechanical',
      detail: asString(entry.detail),
    });
  }
  return entries;
}

export function projectDevelopments(report: JsonRecord): TaskHistoryReportDevelopment[] {
  const themes = Array.isArray(report.themes) ? report.themes : [];
  const titles = new Map<string, string>();
  for (const theme of themes) {
    if (!isJsonObject(theme)) continue;
    const id = asString(theme.id);
    const title = asString(theme.title);
    if (id !== null && title !== null) titles.set(id, title);
  }
  const rows = Array.isArray(report.developments) ? report.developments : [];
  const developments: TaskHistoryReportDevelopment[] = [];
  for (const row of rows) {
    if (!isJsonObject(row)) continue;
    const id = asString(row.id);
    const taskId = asString(row.taskId);
    if (id === null || taskId === null) continue;
    const themeId = asString(row.themeId) ?? '';
    developments.push({
      id,
      themeId,
      themeTitle: titles.get(themeId) ?? null,
      taskId,
      at: asString(row.at),
      expectation: asString(row.expectation) ?? '',
      interpretation: asString(row.interpretation) ?? '',
      currentBoundary: asString(row.currentBoundary) ?? '',
      evidence: evidenceRefs(row.evidence),
    });
  }
  return developments
    .sort((left, right) => (parseTime(right.at) ?? 0) - (parseTime(left.at) ?? 0)
      || left.id.localeCompare(right.id))
    .slice(0, DEVELOPMENT_LIMIT);
}

export function projectOpenItems(report: JsonRecord): TaskHistoryReportOpenItem[] {
  const rows = Array.isArray(report.openItems) ? report.openItems : [];
  const items: TaskHistoryReportOpenItem[] = [];
  for (const row of rows) {
    if (!isJsonObject(row)) continue;
    const id = asString(row.id);
    if (id === null) continue;
    items.push({
      id,
      category: asString(row.category) ?? 'unknown',
      status: asString(row.status) ?? 'open',
      source: asString(row.source) ?? 'mechanical',
      question: asString(row.question) ?? '',
      reason: asString(row.reason),
      taskIds: asStringArray(row.taskIds),
      evidence: evidenceRefs(row.evidenceRefs),
    });
  }
  return items.sort((left, right) => left.id.localeCompare(right.id));
}

/** Only OPEN judgments are a human-decision surface; resolved ones are not re-presented. */
export function projectJudgments(store: unknown): TaskHistoryReportJudgment[] {
  if (!isJsonObject(store) || store.schema !== 'task-history-judgment-store/v1') return [];
  const rows = Array.isArray(store.judgments) ? store.judgments : [];
  const judgments: TaskHistoryReportJudgment[] = [];
  for (const row of rows) {
    if (!isJsonObject(row) || row.status !== 'open') continue;
    const judgmentId = asString(row.judgmentId);
    if (judgmentId === null) continue;
    const candidates = Array.isArray(row.candidateInterpretations) ? row.candidateInterpretations : [];
    judgments.push({
      judgmentId,
      question: asString(row.question) ?? '',
      status: 'open',
      createdAt: asString(row.createdAt),
      triggerKind: isJsonObject(row.creationTrigger) ? asString(row.creationTrigger.kind) ?? 'unknown' : 'unknown',
      candidateInterpretations: candidates.flatMap((candidate) => {
        if (!isJsonObject(candidate)) return [];
        const id = asString(candidate.id);
        if (id === null) return [];
        return [{
          id,
          interpretation: asString(candidate.interpretation) ?? '',
          evidenceFor: judgmentEvidence(candidate.evidenceFor),
          evidenceAgainst: judgmentEvidence(candidate.evidenceAgainst),
        }];
      }),
      positiveEvidence: judgmentEvidence(row.positiveEvidence),
      negativeEvidence: judgmentEvidence(row.negativeEvidence),
    });
  }
  return judgments.sort((left, right) => left.judgmentId.localeCompare(right.judgmentId));
}

export function projectMechanical(report: JsonRecord): TaskHistoryReportMechanical {
  const baseline = isJsonObject(report.mechanicalBaseline) ? report.mechanicalBaseline : {};
  const statusCounts: Record<string, number> = {};
  if (isJsonObject(baseline.statusCounts)) {
    for (const [status, count] of Object.entries(baseline.statusCounts)) {
      if (typeof count === 'number' && Number.isFinite(count)) statusCounts[status] = count;
    }
  }
  const semantics = Array.isArray(report.taskSemantics) ? report.taskSemantics : [];
  const tasks = semantics.flatMap((task) => {
    if (!isJsonObject(task)) return [];
    const taskId = asString(task.taskId);
    if (taskId === null) return [];
    return [{ taskId, status: asString(task.status) ?? 'unknown', labels: asStringArray(task.labels) }];
  });
  return {
    snapshotHash: asString(report.snapshotHash) ?? '',
    mechanicalFactsHash: asString(report.mechanicalFactsHash) ?? '',
    taskCount: asNumberOrNull(baseline.taskCount) ?? tasks.length,
    statusCounts,
    tasks: tasks.sort((left, right) => left.taskId.localeCompare(right.taskId)),
  };
}

export function projectRun(
  runId: string,
  report: JsonRecord,
  manifest: RunManifest | null,
): TaskHistoryReportRun {
  const provider = isJsonObject(report.provider) ? report.provider : {};
  return {
    runId,
    generatedAt: asString(report.generatedAt) ?? manifest?.generatedAt ?? '',
    providerId: asString(provider.id) ?? 'unknown',
    providerKind: asString(provider.kind) ?? 'unknown',
    model: asString(provider.model) ?? 'unknown',
    promptVersion: asString(report.promptVersion) ?? '',
    schemaVersion: asString(report.schemaVersion) ?? '',
    snapshotHash: asString(report.snapshotHash) ?? '',
    inputHash: asString(report.inputHash) ?? '',
    reportHash: asString(report.reportHash) ?? '',
  };
}
