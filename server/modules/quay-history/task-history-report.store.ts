import fs from 'node:fs/promises';
import path from 'node:path';

import {
  belongsToAnotherProject,
  isJsonObject,
  parseTime,
  readJson,
  readManifest,
  type JsonRecord,
  type RunManifest,
} from './task-history-report.json.js';

export const REPORT_SCHEMA = 'task-history-semantic-report/v1';

export type LoadedRun =
  | {
      kind: 'success';
      runId: string;
      generatedAt: string;
      atMs: number;
      dir: string;
      manifest: RunManifest | null;
      report: JsonRecord;
    }
  | {
      kind: 'failed';
      runId: string;
      at: string | null;
      atMs: number;
      code: string;
      message: string;
    };

/**
 * Reads one run directory. A run without `run.json` is a success when its `report.json` carries
 * the report schema and a hash — the committed THSR-002/003 evidence is such a run. A manifest
 * that says `failed`, a malformed manifest and an invalid report are all FAILED runs; the
 * service keeps them beside the latest success rather than letting them displace it.
 */
export async function loadRun(
  dir: string,
  projectId: string,
  projectPath: string,
): Promise<LoadedRun | null> {
  const runId = path.basename(dir);
  const manifestRead = await readJson(path.join(dir, 'run.json'));
  const manifest = manifestRead.ok ? readManifest(manifestRead.value) : null;
  const mtime = await fs.stat(dir).then((stats) => stats.mtimeMs, () => 0);
  const declaredAt = manifest?.finishedAt ?? manifest?.generatedAt ?? null;
  const atMs = parseTime(declaredAt) ?? mtime;

  if (manifest !== null && manifest.status === 'failed') {
    return {
      kind: 'failed',
      runId: manifest.runId ?? runId,
      at: declaredAt,
      atMs,
      code: manifest.errorCode ?? 'generation-failed',
      message: manifest.errorMessage ?? 'report generation failed',
    };
  }
  if (manifest !== null && belongsToAnotherProject(manifest, projectId, projectPath)) return null;
  if (manifestRead.ok === false && manifestRead.reason !== 'missing') {
    return {
      kind: 'failed',
      runId,
      at: declaredAt,
      atMs,
      code: 'run-manifest-invalid',
      message: 'run.json is not valid JSON',
    };
  }

  const reportRead = await readJson(path.join(dir, manifest?.reportFile ?? 'report.json'));
  if (reportRead.ok === false) {
    return {
      kind: 'failed',
      runId,
      at: declaredAt,
      atMs,
      code: reportRead.reason === 'missing' ? 'report-missing' : 'report-invalid',
      message: `report ${reportRead.reason}`,
    };
  }
  if (!isJsonObject(reportRead.value)
    || reportRead.value.schema !== REPORT_SCHEMA
    || typeof reportRead.value.reportHash !== 'string') {
    return {
      kind: 'failed',
      runId,
      at: declaredAt,
      atMs,
      code: 'report-invalid',
      message: 'report does not match the report schema',
    };
  }
  const report = reportRead.value;
  const generatedAt = (
    typeof report.generatedAt === 'string' && report.generatedAt !== ''
      ? report.generatedAt
      : declaredAt ?? new Date(atMs).toISOString()
  );
  // A report's own timestamp is the run's time: the directory mtime is when it was copied into
  // the store, so ranking/freshness by mtime would make an old but freshly-copied report "fresh".
  return { kind: 'success', runId, generatedAt, atMs: parseTime(generatedAt) ?? atMs, dir, manifest, report };
}

/** True when `left` is the newer run; ties break on the run id so selection is deterministic. */
export function isNewer(
  left: LoadedRun,
  right: Pick<LoadedRun, 'atMs' | 'runId'>,
): boolean {
  return left.atMs > right.atMs || (left.atMs === right.atMs && left.runId > right.runId);
}
