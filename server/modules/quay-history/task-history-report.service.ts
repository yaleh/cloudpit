import fs from 'node:fs/promises';
import path from 'node:path';

import { codeOf, readJson } from './task-history-report.json.js';
import {
  DEVELOPMENT_LIMIT,
  projectDevelopments,
  projectJudgments,
  projectMechanical,
  projectOpenItems,
  projectRun,
} from './task-history-report.projection.js';
import { isNewer, loadRun, REPORT_SCHEMA, type LoadedRun } from './task-history-report.store.js';
import type {
  TaskHistoryReportAnswer,
  TaskHistoryReportFailure,
  TaskHistoryReportJudgment,
  TaskHistoryReportReading,
} from './task-history-report.types.js';

export { DEVELOPMENT_LIMIT, REPORT_SCHEMA };

/**
 * The read-only task-history report service (THSR-004).
 *
 * The store is a project's `.quay/task-history-reports/<runId>/`; each run directory carries the
 * artifacts earlier stages already produce (`report.json`, optional `judgments.json`) and an
 * optional `run.json` manifest. The newest readable SUCCESS is served. A newer failed run is
 * reported beside the preserved success, which is the "failed refresh keeps the last good report"
 * rule. The service only reads: it never writes a task, a report or a session association.
 */

export const RUN_STORE_SCHEMA = 'task-history-report-run-store/v1';
export const JUDGMENT_STORE_SCHEMA = 'task-history-judgment-store/v1';
export const REPORT_RUNS_DIRNAME = path.join('.quay', 'task-history-reports');
export const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type TaskHistoryReportServiceDeps = {
  /** The clock; injected so a criterion can age a report without touching the filesystem. */
  now?: () => number;
  /** The store root override; a project-local root is derived when absent. */
  runsRoot?: (projectPath: string) => string;
  /** The freshness ceiling; defaults to the env override, then seven days. */
  maxAgeMs?: () => number;
};

export type ReadTaskHistoryReportInput = {
  projectId: string;
  projectPath: string;
};

export type TaskHistoryReportService = {
  read(input: ReadTaskHistoryReportInput): Promise<TaskHistoryReportAnswer>;
  runsRoot(projectPath: string): string;
};

/** Reads the env override as a positive millisecond ceiling; anything else falls back. */
function maxAgeFromEnv(): number {
  const raw = process.env.CLOUDPIT_TASK_HISTORY_REPORT_MAX_AGE_HOURS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_MAX_AGE_MS;
  const hours = Number(raw);
  return Number.isFinite(hours) && hours > 0 ? hours * 60 * 60 * 1000 : DEFAULT_MAX_AGE_MS;
}

export function createTaskHistoryReportService(
  deps: TaskHistoryReportServiceDeps = {},
): TaskHistoryReportService {
  const now = deps.now ?? (() => Date.now());
  const maxAgeMs = deps.maxAgeMs ?? maxAgeFromEnv;
  const runsRoot = deps.runsRoot ?? ((projectPath: string) =>
    process.env.CLOUDPIT_TASK_HISTORY_REPORT_DIR?.trim() || path.join(projectPath, REPORT_RUNS_DIRNAME));

  async function read(input: ReadTaskHistoryReportInput): Promise<TaskHistoryReportAnswer> {
    const readErrors: string[] = [];
    const root = runsRoot(input.projectPath);
    let names: string[];
    try {
      names = (await fs.readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    } catch (error) {
      const reason = codeOf(error);
      if (reason === 'ENOENT') {
        return { ok: false, state: 'none', projectId: input.projectId, reason: 'no-report-run', readErrors };
      }
      return { ok: false, state: 'error', projectId: input.projectId, reason: `report-store-${reason}`, readErrors };
    }

    let success: Extract<LoadedRun, { kind: 'success' }> | null = null;
    let failure: Extract<LoadedRun, { kind: 'failed' }> | null = null;
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const loaded = await loadRun(path.join(root, name), input.projectId, input.projectPath);
      if (loaded === null) continue;
      if (loaded.kind === 'failed') {
        if (failure === null || isNewer(loaded, failure)) failure = loaded;
        continue;
      }
      if (success === null || isNewer(loaded, success)) success = loaded;
    }

    if (success === null) {
      if (failure !== null) {
        return {
          ok: false,
          state: 'error',
          projectId: input.projectId,
          reason: `no-successful-run:${failure.code}`,
          readErrors,
        };
      }
      return { ok: false, state: 'none', projectId: input.projectId, reason: 'no-report-run', readErrors };
    }

    const judgedRead = await readJson(path.join(success.dir, success.manifest?.judgmentsFile ?? 'judgments.json'));
    let judgments: TaskHistoryReportJudgment[] = [];
    if (judgedRead.ok) {
      judgments = projectJudgments(judgedRead.value);
    } else if (judgedRead.reason !== 'missing') {
      readErrors.push(`judgments-${judgedRead.reason}`);
    }

    const ageMs = Math.max(0, now() - success.atMs);
    const ceiling = maxAgeMs();
    const failedAfter: TaskHistoryReportFailure | null = failure !== null && isNewer(failure, success)
      ? { runId: failure.runId, at: failure.at, code: failure.code, message: failure.message }
      : null;
    const reading: TaskHistoryReportReading = {
      ok: true,
      state: ageMs > ceiling ? 'stale' : 'fresh',
      projectId: input.projectId,
      runId: success.runId,
      generatedAt: success.generatedAt,
      freshness: { maxAgeMs: ceiling, ageMs, stale: ageMs > ceiling },
      run: projectRun(success.runId, success.report, success.manifest),
      mechanical: projectMechanical(success.report),
      developments: projectDevelopments(success.report),
      totalDevelopments: Array.isArray(success.report.developments) ? success.report.developments.length : 0,
      openItems: projectOpenItems(success.report),
      judgments,
      failure: failedAfter,
      authority: { surface: 'quay-board', projectId: input.projectId },
      readErrors,
    };
    return reading;
  }

  return { read, runsRoot };
}
