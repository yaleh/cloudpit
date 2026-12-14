/**
 * The task-history report reading a scenario asserts on (THSR-004).
 *
 * WHY IT IS A SIBLING FILE. `scenarioSurface.ts` is a pinned oversize file: it may not grow.
 * The same slice-not-grow split as `cockpitCardsSurface.ts` keeps the parser and its shape here,
 * and `scenarioSurface` only re-publishes the reading.
 *
 * THE READING IS THE RENDERER'S OWN DECLARATION. The project view writes
 * `data-cockpit-task-history-report` from the same summary it draws, so a scenario asserts what
 * is on screen rather than re-deriving it. A malformed or partial attribute reads as `null` —
 * 「不猜」: the parser validates every field the runner exposes.
 */

/** The generation job's published state (THSR-005); `null` when the surface did not publish one. */
export type ScenarioTaskHistoryGeneration = {
  status: string;
  runId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  code: string | null;
  message: string | null;
};

/** The compact task-history report declaration the project view publishes. */
export type ScenarioTaskHistoryReportReading = {
  state: string;
  projectId: string;
  runId: string | null;
  generatedAt: string | null;
  stale: boolean;
  failure: { code: string; message: string } | null;
  provenance: {
    model: string;
    promptVersion: string;
    schemaVersion: string;
    snapshotHash: string;
  } | null;
  mechanical: { taskCount: number; statusCounts: Record<string, number> } | null;
  developmentIds: string[];
  openItemIds: string[];
  judgmentIds: string[];
  judgmentCandidateCount: number;
  evidenceTaskIds: string[];
  generation: ScenarioTaskHistoryGeneration | null;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

function parseGeneration(value: unknown): ScenarioTaskHistoryGeneration | null {
  if (value === undefined || value === null) return null;
  if (!isPlainRecord(value) || typeof value.status !== 'string') return null;
  if (!isNullableString(value.runId) || !isNullableString(value.startedAt)) return null;
  if (!isNullableString(value.finishedAt) || !isNullableString(value.code) || !isNullableString(value.message)) return null;
  return {
    status: value.status,
    runId: value.runId as string | null,
    startedAt: value.startedAt as string | null,
    finishedAt: value.finishedAt as string | null,
    code: value.code as string | null,
    message: value.message as string | null,
  };
}

/** Parses the published declaration; a missing/malformed attribute answers `null`. */
export function parseTaskHistoryReportReading(raw: string | null): ScenarioTaskHistoryReportReading | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  const isIdOrNull = (value: unknown): boolean => value === null || typeof value === 'string';
  if (typeof parsed.state !== 'string' || typeof parsed.projectId !== 'string') return null;
  if (!isIdOrNull(parsed.runId) || !isIdOrNull(parsed.generatedAt) || typeof parsed.stale !== 'boolean') return null;
  if (!Array.isArray(parsed.developmentIds) || !Array.isArray(parsed.openItemIds)) return null;
  if (!Array.isArray(parsed.judgmentIds) || !Array.isArray(parsed.evidenceTaskIds)) return null;
  if (typeof parsed.judgmentCandidateCount !== 'number') return null;
  if (parsed.provenance !== null && !isPlainRecord(parsed.provenance)) return null;
  if (parsed.mechanical !== null && !isPlainRecord(parsed.mechanical)) return null;
  if (parsed.failure !== null && !isPlainRecord(parsed.failure)) return null;
  const generation = parseGeneration(parsed.generation);
  if (parsed.generation !== undefined && parsed.generation !== null && generation === null) return null;
  return { ...(parsed as unknown as ScenarioTaskHistoryReportReading), generation };
}

/** Reads the declaration off the mounted project view, or `null` when it is not mounted. */
export function readTaskHistoryReportReading(): ScenarioTaskHistoryReportReading | null {
  if (typeof document === 'undefined') return null;
  const node = document.querySelector('[data-cockpit-task-history-report]');
  return node instanceof HTMLElement
    ? parseTaskHistoryReportReading(node.getAttribute('data-cockpit-task-history-report'))
    : null;
}
