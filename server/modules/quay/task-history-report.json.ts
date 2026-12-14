import fs from 'node:fs/promises';
import path from 'node:path';

/** Small JSON/type guards shared by the report store reader and its projectors. */

export type JsonRecord = Record<string, unknown>;

export function isJsonObject(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

export function parseTime(value: string | null): number | null {
  if (value === null) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export function codeOf(error: unknown): string {
  return isJsonObject(error) && typeof error.code === 'string' ? error.code : 'unreadable';
}

export type JsonRead = { ok: true; value: unknown } | { ok: false; reason: string };

export async function readJson(file: string): Promise<JsonRead> {
  try {
    return { ok: true, value: JSON.parse(await fs.readFile(file, 'utf8')) as unknown };
  } catch (error) {
    if (isJsonObject(error) && error.code === 'ENOENT') return { ok: false, reason: 'missing' };
    if (error instanceof SyntaxError) return { ok: false, reason: 'malformed' };
    return { ok: false, reason: codeOf(error) };
  }
}

/** The optional `<runDir>/run.json` store manifest. */
export type RunManifest = {
  runId: string | null;
  projectId: string | null;
  projectPath: string | null;
  status: string | null;
  generatedAt: string | null;
  finishedAt: string | null;
  reportFile: string | null;
  judgmentsFile: string | null;
  errorCode: string | null;
  errorMessage: string | null;
};

export function readManifest(value: unknown): RunManifest | null {
  if (!isJsonObject(value)) return null;
  const error = isJsonObject(value.error) ? value.error : {};
  return {
    runId: asString(value.runId),
    projectId: asString(value.projectId),
    projectPath: asString(value.projectPath),
    status: asString(value.status),
    generatedAt: asString(value.generatedAt),
    finishedAt: asString(value.finishedAt),
    reportFile: asString(value.reportFile),
    judgmentsFile: asString(value.judgmentsFile),
    errorCode: asString(error.code),
    errorMessage: asString(error.message),
  };
}

/** True when the run's declared project disagrees with the caller's. */
export function belongsToAnotherProject(
  manifest: RunManifest,
  projectId: string,
  projectPath: string,
): boolean {
  if (manifest.projectPath !== null) {
    return path.resolve(manifest.projectPath) !== path.resolve(projectPath);
  }
  if (manifest.projectId !== null) return manifest.projectId !== projectId;
  return false;
}
