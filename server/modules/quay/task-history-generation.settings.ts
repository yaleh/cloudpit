/**
 * The task-history feature block of the shared inference contract.
 *
 * WHAT LIVES HERE, AND WHAT DOES NOT. The feature names a profile and keeps only its own
 * knobs: the enable switch is implicit (a manual Generate click), the batch size, the
 * section cap, and optional model/decoding/budget overrides. The gateway, the key, the
 * protocol and the timeout come from the resolved profile — a feature file that carries
 * them again is the duplicate this layer removed.
 *
 * NO FILE IS REQUIRED. An absent feature file means "use `task-history` with the shipped
 * batch settings"; the profile layer then decides whether that profile is configured and
 * surfaces a stable typed reason when it is not. The v1 command-provider document is
 * REFUSED in production: report generation must not spawn a coding-agent CLI.
 */
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { inferenceError } from '@/modules/llm-gateway/index.js';
import type { InferenceBudgetPolicy, InferenceProfileOverrides } from '@/modules/llm-gateway/index.js';

export const TASK_HISTORY_FEATURE_SCHEMA = 'task-history-report-settings/v2';
export const RETIRED_TASK_HISTORY_FEATURE_SCHEMA = 'task-history-report-settings/v1';
export const DEFAULT_TASK_HISTORY_PROFILE = 'task-history';
export const DEFAULT_BATCH_SIZE = 4;
export const DEFAULT_MAX_SECTION_CHARS = 4000;

/**
 * The three places the feature block may live, in the order the runtime consults them:
 * an explicitly named environment path, the project's own `.quay` override, then the
 * server-level document Settings edits. No file at all is the shipped default.
 *
 * The order is EXPORTED rather than duplicated: the settings route reports the SAME
 * precedence the generation run uses, so the page cannot claim a source the run would
 * not read.
 */
export const TASK_HISTORY_FEATURE_SETTINGS_ENV = 'CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS';

export type TaskHistoryFeatureSource = 'env' | 'project' | 'server' | 'defaults';

/** The project-local override file, relative to the project root. */
export function projectTaskHistoryFeatureSettingsPath(projectPath: string): string {
  return path.join(projectPath, '.quay', 'task-history-report.settings.json');
}

/** The server-level document Settings edits (`~/.config/cloudpit`). */
export function serverTaskHistoryFeatureSettingsPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'task-history-report.settings.json');
}

/** Resolves which file the runtime reads for one project, and names that source. */
export function resolveTaskHistoryFeatureSettingsPath(input: {
  projectPath?: string | null;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): { path: string | null; source: TaskHistoryFeatureSource } {
  const env = input.env ?? process.env;
  const homeDir = input.homeDir
    ?? (typeof env.HOME === 'string' && env.HOME.trim() !== '' ? env.HOME : os.homedir());
  const configured = env[TASK_HISTORY_FEATURE_SETTINGS_ENV]?.trim();
  if (configured !== undefined && configured !== '') {
    return { path: path.resolve(configured), source: 'env' };
  }
  if (input.projectPath !== undefined && input.projectPath !== null) {
    const local = projectTaskHistoryFeatureSettingsPath(input.projectPath);
    if (existsSync(local)) return { path: local, source: 'project' };
  }
  const server = serverTaskHistoryFeatureSettingsPath(homeDir);
  if (existsSync(server)) return { path: server, source: 'server' };
  return { path: null, source: 'defaults' };
}

export type TaskHistoryFeatureSettings = {
  profileId: string;
  batchSize: number;
  maxSectionChars: number;
  overrides: InferenceProfileOverrides;
};

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw inferenceError('profile-invalid', `the task-history report settings field ${field} must be a positive integer`);
  }
  return value;
}

function optionalBudget(value: unknown): Partial<InferenceBudgetPolicy> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw inferenceError('profile-invalid', 'the task-history report settings field budget must be an object');
  }
  const record = value as Record<string, unknown>;
  const budget: Partial<InferenceBudgetPolicy> = {};
  for (const key of ['callsPerMinute', 'callsPerDay', 'maxOutputTokensPerRun'] as const) {
    if (record[key] === undefined) continue;
    budget[key] = positiveInteger(record[key], `budget.${key}`);
  }
  return Object.keys(budget).length === 0 ? undefined : budget;
}

/**
 * Read the feature block. An absent path is the shipped default, not an error.
 */
export function readTaskHistoryFeatureSettings(settingsPath: string | null): TaskHistoryFeatureSettings {
  const shipped: TaskHistoryFeatureSettings = {
    profileId: DEFAULT_TASK_HISTORY_PROFILE,
    batchSize: DEFAULT_BATCH_SIZE,
    maxSectionChars: DEFAULT_MAX_SECTION_CHARS,
    overrides: {},
  };
  if (settingsPath === null || !existsSync(settingsPath)) return shipped;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
  } catch {
    throw inferenceError('profile-invalid', 'the task-history report settings file is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw inferenceError('profile-invalid', 'the task-history report settings file must contain a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  if (record.schema === RETIRED_TASK_HISTORY_FEATURE_SCHEMA) {
    throw inferenceError(
      'profile-unconfigured',
      'the command-provider settings format is retired; configure the shared inference profile instead',
      'retired-command-provider',
    );
  }
  if (record.schema !== TASK_HISTORY_FEATURE_SCHEMA) {
    throw inferenceError('profile-invalid', `the task-history report settings must use schema ${TASK_HISTORY_FEATURE_SCHEMA}`);
  }

  const profileId = typeof record.profile === 'string' && record.profile.trim() !== ''
    ? record.profile.trim()
    : DEFAULT_TASK_HISTORY_PROFILE;
  const overrides: InferenceProfileOverrides = {};
  if (record.model !== undefined) {
    if (typeof record.model !== 'string' || record.model.trim() === '') {
      throw inferenceError('profile-invalid', 'the task-history report settings field model must be a non-empty string');
    }
    overrides.model = record.model.trim();
  }
  if (record.maxOutputTokens !== undefined) overrides.maxOutputTokens = positiveInteger(record.maxOutputTokens, 'maxOutputTokens');
  if (record.temperature !== undefined) {
    if (typeof record.temperature !== 'number' || !Number.isFinite(record.temperature) || record.temperature < 0 || record.temperature > 2) {
      throw inferenceError('profile-invalid', 'the task-history report settings field temperature must be between 0 and 2');
    }
    overrides.temperature = record.temperature;
  }
  const budget = optionalBudget(record.budget);
  if (budget !== undefined) overrides.budget = budget;

  return {
    profileId,
    batchSize: record.batchSize === undefined ? DEFAULT_BATCH_SIZE : positiveInteger(record.batchSize, 'batchSize'),
    maxSectionChars: record.maxSectionChars === undefined
      ? DEFAULT_MAX_SECTION_CHARS
      : positiveInteger(record.maxSectionChars, 'maxSectionChars'),
    overrides,
  };
}
