/**
 * The v2 document: the shipped defaults, the validator and the PUT-side builder.
 *
 * ONE VALIDATOR. `parseInferenceDocument` is the only reader of the document's shape: the
 * settings service projects a GET through it, a PUT proves its candidate through the SAME
 * function, and the profile reader resolves through it. There is no second parser that could
 * accept a document the resolver refuses.
 *
 * TWO FIXED PROFILES. The validator requires exactly `default` and `task-history`; any other
 * id in the document is `profile-invalid`, and the resolver refuses any other id at call time
 * with `profile-not-found`. `batchSize`/`maxSectionChars` belong to the report profile only.
 *
 * NO SECRET, NO PATH IN A MESSAGE. A refusal names the field (never the settings path, the
 * token path or a value), so the same text can travel to the HTTP surface unchanged.
 */
import { AppError, isRecord } from '@/shared/utils.js';

import { inferenceError } from './inference-errors.js';
import { INFERENCE_DOCUMENT_SCHEMA } from './inference-settings.secrets.js';
import {
  BUDGET_FIELDS,
  DEFAULT_PROFILE_FIELDS,
  INFERENCE_PROFILE_IDS,
  TASK_HISTORY_PROFILE_FIELDS,
} from './inference-settings.types.js';
import type {
  InferenceProfileId,
  InferenceProfileSettings,
  InferenceProvider,
} from './inference-settings.types.js';
import type { InferenceBudgetPolicy, InferenceProtocol } from './inference-types.js';

/**
 * One document refusal, in the runtime's typed vocabulary. The reader, the resolver and the
 * save path all report `profile-invalid`, so a caller can tell a shape refusal from an
 * unreadable file or a stale save without parsing the message.
 */
export function invalid(message: string): Error {
  return inferenceError('profile-invalid', message);
}

/** The request body must be an object; anything else is a caller mistake, never an empty read. */
export function bodyRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new AppError('body must be a JSON object', { code: 'INVALID_BODY', statusCode: 400 });
  return value;
}

/** Refuses every key outside the declared vocabulary, naming all of them. */
export function rejectUnknownFields(record: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new AppError(`unknown field(s): ${unknown.join(', ')}`, {
      code: 'UNKNOWN_FIELD', statusCode: 400, details: { fields: unknown },
    });
  }
}

/** The document's provider before a save; the local gateway the operator's Host usually serves. */
export function defaultProvider(): InferenceProvider {
  return { protocol: 'anthropic', baseUrl: 'http://127.0.0.1:26510/' };
}

/** The document's profiles before a save: the two fixed ids with complete shipped values. */
export function defaultProfiles(): Record<InferenceProfileId, InferenceProfileSettings> {
  return {
    default: {
      model: 'v4.1flash',
      timeoutMs: 5000,
      maxOutputTokens: 2000,
      temperature: 0.3,
      budget: { callsPerMinute: 30, callsPerDay: 3000 },
    },
    'task-history': {
      model: 'v4.1flash',
      timeoutMs: 300000,
      maxOutputTokens: 8000,
      temperature: 0.2,
      batchSize: 4,
      maxSectionChars: 4000,
      budget: { callsPerMinute: 20, callsPerDay: 1000, maxOutputTokensPerRun: 250000 },
    },
  };
}

const PROTOCOLS: readonly InferenceProtocol[] = ['anthropic', 'openai'];

function rejectUnknown(record: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) throw invalid(`${label} has unknown field(s): ${unknown.join(', ')}`);
}

function integerField(
  record: Record<string, unknown>,
  key: string,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  const value = record[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalid(`${label} field ${key} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function stringField(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw invalid(`${label} field ${key} must be a non-empty string`);
  }
  return value.trim();
}

function parseBudget(
  value: unknown,
  id: InferenceProfileId,
  fallback: InferenceBudgetPolicy,
): InferenceBudgetPolicy {
  const label = `inference profile ${id} budget`;
  if (value === undefined) return { ...fallback };
  if (!isRecord(value)) throw invalid(`${label} must be an object`);
  rejectUnknown(value, BUDGET_FIELDS, label);
  const maxOutputTokensPerRun = value.maxOutputTokensPerRun === undefined
    ? fallback.maxOutputTokensPerRun
    : integerField(value, 'maxOutputTokensPerRun', 0, 1, 100_000_000, label);
  return {
    callsPerMinute: integerField(value, 'callsPerMinute', fallback.callsPerMinute, 1, 100_000, label),
    callsPerDay: integerField(value, 'callsPerDay', fallback.callsPerDay, 1, 1_000_000, label),
    ...(maxOutputTokensPerRun === undefined ? {} : { maxOutputTokensPerRun }),
  };
}

function parseProfile(id: InferenceProfileId, value: unknown): InferenceProfileSettings {
  const fallback = defaultProfiles()[id];
  const label = `inference profile ${id}`;
  if (!isRecord(value)) throw invalid(`${label} must be an object`);
  rejectUnknown(value, id === 'default' ? DEFAULT_PROFILE_FIELDS : TASK_HISTORY_PROFILE_FIELDS, label);
  const temperature = value.temperature === undefined
    ? fallback.temperature
    : value.temperature;
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw invalid(`${label} field temperature must be a number between 0 and 2`);
  }
  const settings: InferenceProfileSettings = {
    model: stringField(value, 'model', label),
    timeoutMs: integerField(value, 'timeoutMs', fallback.timeoutMs, 1, 600_000, label),
    maxOutputTokens: integerField(value, 'maxOutputTokens', fallback.maxOutputTokens, 1, 32_768, label),
    temperature,
    budget: parseBudget(value.budget, id, fallback.budget),
  };
  if (id === 'task-history') {
    settings.batchSize = integerField(value, 'batchSize', fallback.batchSize ?? 4, 1, 100, label);
    settings.maxSectionChars = integerField(value, 'maxSectionChars', fallback.maxSectionChars ?? 4000, 1, 1_000_000, label);
  }
  return settings;
}

/** The validated document as the settings layer reads it. */
export type ParsedInferenceDocument = {
  provider: InferenceProvider;
  profiles: Record<InferenceProfileId, InferenceProfileSettings>;
};

/** Validates one document, applying the shipped defaults to absent knobs. */
export function parseInferenceDocument(value: unknown): ParsedInferenceDocument {
  if (!isRecord(value)) throw invalid('the inference settings document must be a JSON object');
  if (value.schema !== INFERENCE_DOCUMENT_SCHEMA) {
    throw invalid(`the inference settings document must use schema ${INFERENCE_DOCUMENT_SCHEMA}`);
  }
  if (!isRecord(value.provider)) throw invalid('the inference settings document must carry a provider object');
  rejectUnknown(value.provider, ['protocol', 'baseUrl'], 'inference provider');
  const protocol = value.provider.protocol;
  if (typeof protocol !== 'string' || !(PROTOCOLS as readonly string[]).includes(protocol)) {
    throw invalid('inference provider field protocol must be "anthropic" or "openai"');
  }
  const provider: InferenceProvider = {
    protocol: protocol as InferenceProtocol,
    baseUrl: stringField(value.provider, 'baseUrl', 'inference provider'),
  };
  if (!isRecord(value.profiles)) {
    throw invalid('the inference settings document must carry the fixed profiles object');
  }
  const declared = Object.keys(value.profiles).sort();
  const expected = [...INFERENCE_PROFILE_IDS].sort();
  if (declared.length !== expected.length || declared.some((id, index) => id !== expected[index])) {
    throw invalid('the inference settings document must declare exactly the profiles default and task-history');
  }
  const profiles = {} as Record<InferenceProfileId, InferenceProfileSettings>;
  for (const id of INFERENCE_PROFILE_IDS) profiles[id] = parseProfile(id, value.profiles[id]);
  return { provider, profiles };
}

/**
 * Builds the document a PUT stores from its body. The shape is validated by the SAME
 * `parseInferenceDocument` the reader uses, so a save can never persist a document the
 * runtime would refuse.
 */
export function buildInferenceDocument(body: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(body.provider)) throw invalid('provider must be an object with protocol and baseUrl');
  rejectUnknownFields(body.provider, ['protocol', 'baseUrl']);
  if (!isRecord(body.profiles)) {
    throw invalid('profiles must be an object with the fixed default and task-history profiles');
  }
  const unknownIds = Object.keys(body.profiles).filter(
    (id) => !(INFERENCE_PROFILE_IDS as readonly string[]).includes(id),
  );
  if (unknownIds.length > 0) {
    throw invalid(`profiles may only declare default and task-history (got ${unknownIds.join(', ')})`);
  }
  const profiles: Record<string, unknown> = {};
  for (const id of INFERENCE_PROFILE_IDS) {
    const profile = body.profiles[id];
    if (profile === undefined) throw invalid(`profiles.${id} is required`);
    if (!isRecord(profile)) throw invalid(`profiles.${id} must be an object`);
    profiles[id] = { ...profile };
  }
  const document = {
    schema: INFERENCE_DOCUMENT_SCHEMA,
    provider: { protocol: body.provider.protocol, baseUrl: body.provider.baseUrl },
    profiles,
  };
  parseInferenceDocument(document);
  return document;
}
