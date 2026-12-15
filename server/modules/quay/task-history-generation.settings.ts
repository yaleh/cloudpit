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

import { inferenceError } from '@/modules/llm-gateway/index.js';
import type { InferenceBudgetPolicy, InferenceProfileOverrides } from '@/modules/llm-gateway/index.js';

export const TASK_HISTORY_FEATURE_SCHEMA = 'task-history-report-settings/v2';
export const RETIRED_TASK_HISTORY_FEATURE_SCHEMA = 'task-history-report-settings/v1';
export const DEFAULT_TASK_HISTORY_PROFILE = 'task-history';
export const DEFAULT_BATCH_SIZE = 4;
export const DEFAULT_MAX_SECTION_CHARS = 4000;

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
