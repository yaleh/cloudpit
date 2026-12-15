/**
 * The shared inference profile registry.
 *
 * ONE PRECEDENCE RULE. An explicit `INFERENCE_SETTINGS_PATH` (or a path handed in by a
 * criterion) wins. Without a document, the legacy reply-suggestions gateway fields are
 * read as the `default` profile — the documented compatibility path — and a profile id
 * the legacy file cannot name is `profile-unconfigured`. A malformed document fails
 * closed as `profile-invalid`; nothing here throws from import time.
 *
 * NO PATH AND NO KEY IN AN ERROR. A validation message names the field, never the file;
 * the credential is resolved through `resolveApiKey` and immediately wrapped.
 */
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  readEnum,
  readNumber,
  readString,
  resolveApiKey,
  resolveSettingsPath,
} from '@/shared/settings-file.js';

import { ApiCredential } from './llm-credential.js';
import { inferenceError } from './inference-errors.js';
import { InferenceProfile } from './inference-profile.js';
import {
  readLegacyGatewayFile,
  resolveLegacyReplySuggestionsPath,
  type LegacyDefaultReading,
} from './inference-legacy-gateway.js';
import type {
  InferenceAuthScheme,
  InferenceBudgetPolicy,
  InferenceCapabilities,
  InferenceProfileFields,
  InferenceProtocol,
  StructuredOutputMode,
} from './inference-types.js';

/** The only environment entry that names the shared inference document. */
export const INFERENCE_SETTINGS_PATH_ENV = 'INFERENCE_SETTINGS_PATH';
const DOCUMENT_SCHEMA = 'inference-settings/v1';
const PROTOCOLS: readonly InferenceProtocol[] = ['anthropic', 'openai'];
const AUTH_SCHEMES: readonly InferenceAuthScheme[] = ['', 'x-api-key', 'bearer'];
const STRUCTURED_OUTPUT_MODES: readonly StructuredOutputMode[] = ['json-schema', 'json-mode', 'prompt-only'];
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_OUTPUT_TOKENS = 2000;
const DEFAULT_TEMPERATURE = 0.3;

/** The document has no directory of its own; this is the one shipped location. */
export function defaultInferenceSettingsPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'inference.settings.json');
}

export type InferenceProfileRegistryOptions = {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  /** An explicitly named inference document; `undefined` = env-or-default, `null` = none. */
  settingsPath?: string | null;
  /** The reply-suggestions file to fall back to; `undefined` resolves the shipped path. */
  legacySettingsPath?: string | null;
};

function positiveNumber(record: Record<string, unknown>, key: string, fallback: number, profileId: string, label: string): number {
  if (record[key] === undefined) return fallback;
  const problems: string[] = [];
  const value = readNumber(record, key, fallback, { minimum: 1, maximum: 1_000_000, integer: true }, problems);
  if (problems.length > 0) throw inferenceError('profile-invalid', `inference profile ${profileId} has an invalid ${label}.${key}`);
  return value;
}

function readBudget(value: unknown, profileId: string): InferenceBudgetPolicy {
  if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
    throw inferenceError('profile-invalid', `inference profile ${profileId} has an invalid budget`);
  }
  const record = (value ?? {}) as Record<string, unknown>;
  return {
    callsPerMinute: positiveNumber(record, 'callsPerMinute', 30, profileId, 'budget'),
    callsPerDay: positiveNumber(record, 'callsPerDay', 3000, profileId, 'budget'),
    maxOutputTokensPerRun: positiveNumber(record, 'maxOutputTokensPerRun', 200000, profileId, 'budget'),
  };
}

function readCapabilities(value: unknown, profileId: string): InferenceCapabilities {
  if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
    throw inferenceError('profile-invalid', `inference profile ${profileId} has invalid capabilities`);
  }
  const record = (value ?? {}) as Record<string, unknown>;
  const raw = record.structuredOutput;
  const structuredOutput: StructuredOutputMode = raw === undefined
    ? 'prompt-only'
    : typeof raw === 'string' && (STRUCTURED_OUTPUT_MODES as readonly string[]).includes(raw)
      ? raw as StructuredOutputMode
      : (() => { throw inferenceError('profile-invalid', `inference profile ${profileId} has an invalid capabilities.structuredOutput`); })();
  return {
    structuredOutput,
    maxContextTokens: positiveNumber(record, 'maxContextTokens', 200000, profileId, 'capabilities'),
    maxOutputTokens: positiveNumber(record, 'maxOutputTokens', 8192, profileId, 'capabilities'),
    longInput: typeof record.longInput === 'boolean' ? record.longInput : true,
  };
}

/** Read one profile out of the document, failing closed with a field name only. */
function readProfile(id: string, value: unknown, homeDir: string): InferenceProfile {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw inferenceError('profile-invalid', `inference profile ${id} is invalid: it must be an object`);
  }
  const record = value as Record<string, unknown>;
  const problems: string[] = [];
  const protocol = readEnum(record, 'protocol', PROTOCOLS, 'anthropic', problems);
  const authScheme = readEnum(record, 'authScheme', AUTH_SCHEMES, '', problems);
  const baseUrl = readString(record, 'baseUrl', '', problems).trim();
  const model = readString(record, 'model', '', problems).trim();
  const apiKeyFile = readString(record, 'apiKeyFile', '', problems).trim();
  const apiKeyVar = readString(record, 'apiKeyVar', '', problems).trim();
  const timeoutMs = readNumber(record, 'timeoutMs', DEFAULT_TIMEOUT_MS, { minimum: 1, maximum: 600000, integer: true }, problems);
  const maxOutputTokens = readNumber(record, 'maxOutputTokens', DEFAULT_MAX_OUTPUT_TOKENS, { minimum: 1, maximum: 32768, integer: true }, problems);
  const temperature = readNumber(record, 'temperature', DEFAULT_TEMPERATURE, { minimum: 0, maximum: 2, integer: false }, problems);
  if (problems.length > 0) throw inferenceError('profile-invalid', `inference profile ${id} is invalid: ${problems[0]}`);
  for (const [field, missing] of [['baseUrl', baseUrl === ''], ['model', model === ''], ['apiKeyFile', apiKeyFile === '']] as const) {
    if (missing) throw inferenceError('profile-invalid', `inference profile ${id} is invalid: ${field} must be a non-empty string`);
  }
  const keyProblems: string[] = [];
  const key = resolveApiKey(apiKeyFile, homeDir, keyProblems, { apiKeyVar });
  if (key === '') throw inferenceError('profile-invalid', `inference profile ${id} is invalid: the credential named by apiKeyFile could not be resolved`);

  const fields: InferenceProfileFields = {
    id,
    protocol,
    baseUrl,
    model,
    apiKeyFile,
    apiKeyVar,
    authScheme,
    timeoutMs,
    maxOutputTokens,
    temperature,
    budget: readBudget(record.budget, id),
    capabilities: readCapabilities(record.capabilities, id),
  };
  return new InferenceProfile(fields, new ApiCredential(key));
}

export class InferenceProfileRegistry {
  readonly #env: NodeJS.ProcessEnv;
  readonly #homeDir: string;
  readonly #documentPath: string | null;
  readonly #documentExplicit: boolean;
  readonly #legacyPath: string | null;

  constructor(options: InferenceProfileRegistryOptions = {}) {
    this.#env = options.env ?? process.env;
    this.#homeDir = options.homeDir ?? os.homedir();
    const resolved = resolveSettingsPath({
      settingsPath: options.settingsPath,
      env: this.#env,
      envVar: INFERENCE_SETTINGS_PATH_ENV,
      homeDir: this.#homeDir,
      defaultPath: defaultInferenceSettingsPath,
    });
    this.#documentPath = resolved.filePath;
    this.#documentExplicit = resolved.explicit;
    this.#legacyPath = options.legacySettingsPath === null
      ? null
      : resolveLegacyReplySuggestionsPath(this.#env, this.#homeDir, options.legacySettingsPath);
  }

  /** Whether a shared inference document is present at all. */
  read(): { configured: boolean } {
    if (this.#documentPath === null) return { configured: false };
    return { configured: existsSync(this.#documentPath) };
  }

  /** The ids the configured document declares (empty when it is absent). */
  profileIds(): string[] {
    const document = this.#readDocument();
    return document === null ? [] : [...document.keys()].sort();
  }

  /** Resolve one profile or fail with a stable typed code. */
  resolve(id: string): InferenceProfile {
    const document = this.#readDocument();
    if (document !== null) {
      const profile = document.get(id);
      if (profile === undefined) throw inferenceError('profile-not-found', `no inference profile named ${id} is configured`);
      return profile;
    }
    if (id !== 'default') {
      throw inferenceError('profile-unconfigured', 'no shared inference profile is configured for this feature');
    }
    const legacy = this.readLegacyDefault();
    if (legacy === null || legacy.problems.length > 0) {
      throw inferenceError('profile-unconfigured', 'no shared inference profile is configured for this feature');
    }
    const { fields } = legacy;
    if (fields.baseUrl === '' || fields.model === '' || fields.credential.reveal() === '') {
      throw inferenceError('profile-unconfigured', 'the legacy reply-suggestions gateway fields are incomplete');
    }
    return new InferenceProfile(
      {
        id: 'default',
        protocol: fields.protocol,
        baseUrl: fields.baseUrl,
        model: fields.model,
        apiKeyFile: fields.apiKeyFile,
        apiKeyVar: fields.apiKeyVar,
        authScheme: fields.authScheme,
        timeoutMs: fields.timeoutMs,
        maxOutputTokens: fields.maxOutputTokens,
        temperature: fields.temperature,
        budget: { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 200000 },
        capabilities: { structuredOutput: 'prompt-only', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
      },
      fields.credential,
    );
  }

  /** The legacy flat reading reply-suggestions publishes as its `default` fallback. */
  readLegacyDefault(): LegacyDefaultReading | null {
    return readLegacyGatewayFile(this.#legacyPath, this.#homeDir);
  }

  /** Read and validate the document; `null` means "no document at all". */
  #readDocument(): Map<string, InferenceProfile> | null {
    const file = this.#documentPath;
    if (file === null || !existsSync(file)) {
      if (this.#documentExplicit) throw inferenceError('profile-invalid', 'the configured inference settings file could not be read');
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw inferenceError('profile-invalid', 'the inference settings document is not valid JSON');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw inferenceError('profile-invalid', 'the inference settings document must be a JSON object');
    }
    const record = parsed as Record<string, unknown>;
    if (record.schema !== DOCUMENT_SCHEMA) {
      throw inferenceError('profile-invalid', `the inference settings document must use schema ${DOCUMENT_SCHEMA}`);
    }
    if (record.profiles === null || typeof record.profiles !== 'object' || Array.isArray(record.profiles)) {
      throw inferenceError('profile-invalid', 'the inference settings document must carry a profiles object');
    }
    const entries = record.profiles as Record<string, unknown>;
    const profiles = new Map<string, InferenceProfile>();
    for (const id of Object.keys(entries).sort()) profiles.set(id, readProfile(id, entries[id], this.#homeDir));
    return profiles;
  }
}
