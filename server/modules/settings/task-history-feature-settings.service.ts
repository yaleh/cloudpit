/**
 * `/api/settings/inference/task-history` — the server-level task-history feature block.
 *
 * Precedence is the generation run's, not a copy: an explicit
 * `CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS` path > the project's `.quay` override > this
 * server-level document > shipped defaults. The project file is only READ so the page can
 * name it; this service never writes it.
 *
 * The VALIDATOR is the runtime's `readTaskHistoryFeatureSettings`, reached by staging a
 * temporary document, and a save is revision-proved (a stale write is a 409 and writes nothing).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { projectsDb } from '@/modules/database/index.js';
import { isInferenceError } from '@/modules/llm-gateway/index.js';
import {
  projectTaskHistoryFeatureSettingsPath,
  readTaskHistoryFeatureSettings,
  resolveTaskHistoryFeatureSettingsPath,
  serverTaskHistoryFeatureSettingsPath,
  TASK_HISTORY_FEATURE_SCHEMA,
  type TaskHistoryFeatureSettings,
  type TaskHistoryFeatureSource,
} from '@/modules/quay/index.js';
import { readExpectedVersion, writeSettingsFileAtomically } from '@/shared/settings-file.js';
import { AppError, isRecord } from '@/shared/utils.js';

/** The revision reported for a server-level file that does not exist yet. */
export const MISSING_TASK_HISTORY_REVISION = 'missing';
/** One project's effective reading, reported so the page can warn without rewriting it. */
export type TaskHistoryProjectReading = {
  projectId: string;
  projectPath: string;
  overridePresent: boolean;
  effectiveSource: TaskHistoryFeatureSource;
  effective: TaskHistoryFeatureSettings | null;
  problem: string | null;
};
/** The Settings → Inference reading of the feature block. */
export type TaskHistoryFeatureSettingsReading = {
  /** The server-level file's content hash, or `missing` (a first save creates it). */
  revision: string;
  /** Where the EDITABLE block came from; a project override is reported separately. */
  source: 'server' | 'defaults';
  settings: TaskHistoryFeatureSettings;
  envConfigured: boolean;
  problem: string | null;
  project: TaskHistoryProjectReading | null;
};
export type TaskHistoryFeatureSettingsServiceOptions = {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  /** Production resolves the project row's path; a criterion injects its own table. */
  resolveProjectPath?: (projectId: string) => string | null;
};
export type TaskHistoryFeatureSettingsWriteInput = {
  body: unknown;
  headerRevision?: string | undefined;
  projectId?: string | null;
};
export type TaskHistoryFeatureSettingsService = {
  read(input?: { projectId?: string | null }): TaskHistoryFeatureSettingsReading;
  write(input: TaskHistoryFeatureSettingsWriteInput): Promise<TaskHistoryFeatureSettingsReading>;
};

/** The one field set a save may carry; an unknown key is a client mistake. */
const WRITE_FIELDS = new Set([
  'expectedRevision', 'projectId', 'schema', 'profile', 'model', 'maxOutputTokens',
  'temperature', 'budget', 'batchSize', 'maxSectionChars',
]);
const BLOCK_FIELDS = new Set([
  'schema', 'profile', 'model', 'maxOutputTokens', 'temperature', 'budget', 'batchSize', 'maxSectionChars',
]);
function contentRevision(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function asAppError(failure: unknown): AppError {
  if (failure instanceof AppError) return failure;
  if (isInferenceError(failure)) {
    return new AppError(failure.message, { code: failure.code, statusCode: 400 });
  }
  return new AppError('the task-history feature settings request failed', {
    code: 'TASK_HISTORY_SETTINGS_FAILED',
    statusCode: 500,
  });
}

/** Reads the server document's bytes. Absent is a normal state; any other failure is visible. */
function readServerFile(filePath: string): { text: string; revision: string } | null {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw new AppError('the task-history feature settings file could not be read', {
      code: 'TASK_HISTORY_SETTINGS_READ_FAILED',
      statusCode: 500,
    });
  }
  return { text, revision: contentRevision(text) };
}

/** The runtime parser's answer, or its path-free message when the file is unusable. */
function parseSettings(filePath: string | null): { settings: TaskHistoryFeatureSettings | null; problem: string | null } {
  try {
    return { settings: readTaskHistoryFeatureSettings(filePath), problem: null };
  } catch (failure) {
    return { settings: null, problem: isInferenceError(failure) ? failure.message : 'the task-history settings are invalid' };
  }
}

/** Proves a candidate with the runtime reader over a private temporary copy. */
function assertRuntimeAccepts(text: string): void {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'task-history-settings-'));
  const candidate = path.join(directory, 'task-history-report.settings.json');
  try {
    writeFileSync(candidate, text, { encoding: 'utf8', mode: 0o600 });
    readTaskHistoryFeatureSettings(candidate);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function requestRecord(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new AppError('the task-history settings body must be a JSON object', {
      code: 'profile-invalid', statusCode: 400,
    });
  }
  for (const key of Object.keys(body)) {
    if (!WRITE_FIELDS.has(key)) {
      throw new AppError(`unknown task-history settings field ${key}`, { code: 'profile-invalid', statusCode: 400 });
    }
  }
  for (const field of ['profile', 'model', 'temperature', 'budget', 'maxOutputTokens', 'batchSize', 'maxSectionChars'] as const) {
    const value = body[field];
    if (value === undefined) continue;
    const expected = field === 'profile' || field === 'model' ? 'a string' : field === 'budget' ? 'an object' : 'a number';
    const valid = field === 'profile' || field === 'model'
      ? typeof value === 'string'
      : field === 'budget' ? isRecord(value) : typeof value === 'number';
    if (!valid) {
      throw new AppError(`the task-history report settings field ${field} must be ${expected}`, {
        code: 'profile-invalid', statusCode: 400,
      });
    }
  }
  return body;
}

/** Builds the candidate document, preserving every top-level key the block does not own. */
function documentFromBody(body: Record<string, unknown>, currentText: string | null): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  if (currentText !== null) {
    try {
      const parsed = JSON.parse(currentText) as unknown;
      if (isRecord(parsed)) {
        for (const [key, value] of Object.entries(parsed)) {
          if (!BLOCK_FIELDS.has(key)) document[key] = value;
        }
      }
    } catch {
      // The current file is unreadable JSON; the save still replaces it with a valid block.
    }
  }
  document.schema = TASK_HISTORY_FEATURE_SCHEMA;
  const fields = ['profile', 'model', 'maxOutputTokens', 'temperature', 'budget', 'batchSize', 'maxSectionChars'] as const;
  for (const field of fields) {
    const value = body[field];
    // A blank model override REMOVES the override rather than storing an empty string.
    if (value === undefined || (field === 'model' && typeof value === 'string' && value.trim() === '')) continue;
    document[field] = value;
  }
  return document;
}

/** Creates the service over one environment/home; paths resolve per call. */
export function createTaskHistoryFeatureSettingsService(
  options: TaskHistoryFeatureSettingsServiceOptions = {},
): TaskHistoryFeatureSettingsService {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir
    ?? (typeof env.HOME === 'string' && env.HOME.trim() !== '' ? env.HOME : os.homedir());
  const resolveProjectPath = options.resolveProjectPath ?? ((projectId: string) => projectsDb.getProjectPathById(projectId));
  let tail: Promise<unknown> = Promise.resolve();

  const read = (input: { projectId?: string | null } = {}): TaskHistoryFeatureSettingsReading => {
    const serverPath = serverTaskHistoryFeatureSettingsPath(homeDir);
    const server = readServerFile(serverPath);
    const parsed = server === null ? parseSettings(null) : parseSettings(serverPath);
    const projectId = typeof input.projectId === 'string' && input.projectId.trim() !== ''
      ? input.projectId.trim()
      : null;
    let project: TaskHistoryProjectReading | null = null;
    if (projectId !== null) {
      const projectPath = resolveProjectPath(projectId);
      if (projectPath !== null) {
        const overridePath = projectTaskHistoryFeatureSettingsPath(projectPath);
        const resolved = resolveTaskHistoryFeatureSettingsPath({ projectPath, env, homeDir });
        const effective = resolved.path === null ? parseSettings(null) : parseSettings(resolved.path);
        project = {
          projectId,
          projectPath,
          overridePresent: existsSync(overridePath),
          effectiveSource: resolved.source,
          effective: effective.settings,
          problem: effective.problem,
        };
      }
    }
    return {
      revision: server?.revision ?? MISSING_TASK_HISTORY_REVISION,
      source: server === null ? 'defaults' : 'server',
      settings: parsed.settings ?? readTaskHistoryFeatureSettings(null),
      envConfigured: typeof env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS === 'string'
        && env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS.trim() !== '',
      problem: parsed.problem,
      project,
    };
  };

  return {
    read,
    write(input) {
      const operation = (): Promise<TaskHistoryFeatureSettingsReading> => {
        try {
          const body = requestRecord(input.body);
          const expected = readExpectedVersion({ expectedVersion: body.expectedRevision }, input.headerRevision);
          const serverPath = serverTaskHistoryFeatureSettingsPath(homeDir);
          const current = readServerFile(serverPath);
          const currentRevision = current?.revision ?? MISSING_TASK_HISTORY_REVISION;
          if (expected !== currentRevision) {
            throw new AppError('the task-history feature settings changed since they were read; reload and save again', {
              code: 'REVISION_CONFLICT',
              statusCode: 409,
              details: { expectedRevision: expected, currentRevision },
            });
          }
          const document = documentFromBody(body, current?.text ?? null);
          const text = `${JSON.stringify(document, null, 2)}\n`;
          assertRuntimeAccepts(text);
          writeSettingsFileAtomically(serverPath, text, { mode: 0o600 });
          const projectId = typeof input.projectId === 'string'
            ? input.projectId
            : typeof body.projectId === 'string' ? body.projectId : null;
          return Promise.resolve(read({ projectId }));
        } catch (failure) {
          return Promise.reject(asAppError(failure));
        }
      };
      const result = tail.then(operation, operation);
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}
