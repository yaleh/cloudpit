/**
 * The file layer for CodeBuddy's OWN user-level `models.json`
 * (`~/.codebuddy/models.json`, or `<CODEBUDDY_CONFIG_DIR>/models.json`).
 *
 * WHY THIS FILE EXISTS. CodeBuddy's CLI reads a user-level `models.json` whose
 * `models[]` entries are OpenAI Chat Completions models; measured 2026-12-12, a
 * `--acp` `session/new` folds them into its catalog as `custom-<vendor>:<id>` and
 * `session/set_model` accepts both that id and the raw one. The project-level
 * `<cwd>/.codebuddy/models.json` is NOT read over `--acp`. Cloudpit therefore
 * manages the ONE file CodeBuddy honours, without inventing a second registry.
 *
 * THE FILE IS OS-USER-GLOBAL. It belongs to the operating-system user, not to a
 * Cloudpit account: every account served by this process shares the same model
 * list and the same keys. That is a POLICY boundary, not a security boundary —
 * `0600` only protects against OTHER OS users. The panel states this; this file
 * enforces the bytes.
 *
 * WHAT THIS LAYER OWNS. Path resolution, the content-hash version a concurrent
 * editor must send back, tolerant reading, write-time validation, the atomic
 * `0600` replace, and the rule that an omitted/blank `apiKey` keeps the stored
 * one. Secret VALUES never appear in a reading: a literal key reads as
 * `apiKeySet:true`, an `${ENV}` reference reads back verbatim as `apiKeyRef`.
 *
 * UNKNOWN FIELDS ARE PRESERVED. `models.json` is CodeBuddy's file, and its
 * schema grows (today: `provider`, `relatedModels`, `modelPluginOverlay`,
 * `availableModels`, …). A save replaces only the fields this build models, so
 * a hand-added field (and every top-level key) survives a panel save.
 *
 * Consumers: `codebuddy-models.service.ts`, `codebuddy-models.routes.ts` (the
 * provider settings surface and the installed catalog port) and the settings
 * criterion.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expandHome, writeSettingsFileAtomically } from '@/shared/settings-file.js';
import { AppError, errorMessage, isRecord, readOptionalString } from '@/shared/utils.js';

/** The environment entry that relocates CodeBuddy's whole config directory. */
export const CODEBUDDY_CONFIG_DIR_ENV = 'CODEBUDDY_CONFIG_DIR';

/** The file name inside that directory. */
export const CODEBUDDY_MODELS_FILE_NAME = 'models.json';

/** The version reported for a file that does not exist yet (a first write creates it). */
export const MISSING_CODEBUDDY_MODELS_VERSION = 'missing';

/** Every model id must be a non-empty token with no whitespace. */
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** The one environment-reference grammar CodeBuddy resolves at startup. */
const ENV_REFERENCE_PATTERN = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

/** The path segment a Chat Completions endpoint ends with. */
const CHAT_COMPLETIONS_SUFFIX = '/chat/completions';

/** The hostnames that mean "this machine"; a plain-HTTP endpoint is accepted only here. */
const LOOPBACK_HOSTNAMES: readonly string[] = ['localhost', '::1', '[::1]'];

/** One stored model as the panel sees it. A literal key is never part of this shape. */
export type CodebuddyModelEntry = {
  id: string;
  name: string;
  vendor: string | null;
  url: string;
  /** True when the file carries an `apiKey` (literal or `${ENV}` reference). */
  apiKeySet: boolean;
  /** The `${ENV}` reference, returned verbatim; null for a literal key or no key. */
  apiKeyRef: string | null;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  temperature?: number;
  supportsToolCall?: boolean;
  supportsImages?: boolean;
  supportsReasoning?: boolean;
};

/** One reading of the file: what GET returns, never containing a secret value. */
export type CodebuddyModelsReading = {
  path: string;
  exists: boolean;
  version: string;
  /** The file's permission bits in octal (`600`), or null when it does not exist. */
  mode: string | null;
  models: CodebuddyModelEntry[];
  /** Tolerant-read problems; the panel shows them instead of hiding a bad row. */
  warnings: string[];
};

/** One model a PUT may carry. Omitted optional fields are removed from the stored entry. */
export type CodebuddyModelWrite = {
  id: string;
  name: string;
  vendor?: string | null;
  url: string;
  /** Empty/omitted keeps the stored key; `${ENV}` is stored verbatim; anything else is a literal key. */
  apiKey?: string;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  temperature?: number;
  supportsToolCall?: boolean;
  supportsImages?: boolean;
  supportsReasoning?: boolean;
};

/** The one probe input a saved model resolves to, in memory only. */
export type CodebuddyModelProbeTarget =
  | { ok: true; url: string; modelId: string; apiKey: string }
  | { ok: false; problem: string };

/** The file operations the service and the installed catalog port read through. */
export type CodebuddyModelsSource = {
  /** The effective path this source reads and writes. */
  readonly path: string;
  read(): CodebuddyModelsReading;
  write(input: { models: unknown; expectedVersion: string }): CodebuddyModelsReading;
  /** Resolves one SAVED model for the connection probe; the key is in-memory only. */
  resolveForTest(modelId: string): CodebuddyModelProbeTarget;
};

/** Resolves the effective config directory: `CODEBUDDY_CONFIG_DIR`, else `~/.codebuddy`. */
export function resolveCodebuddyConfigDir(options: {
  env?: Record<string, string | undefined>;
  homeDir?: string | undefined;
} = {}): string {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const named = env[CODEBUDDY_CONFIG_DIR_ENV];
  if (typeof named === 'string' && named.trim() !== '') {
    return expandHome(named.trim(), homeDir);
  }
  return path.join(homeDir, '.codebuddy');
}

/** The effective `models.json` path. */
export function resolveCodebuddyModelsPath(options: {
  env?: Record<string, string | undefined>;
  homeDir?: string | undefined;
} = {}): string {
  return path.join(resolveCodebuddyConfigDir(options), CODEBUDDY_MODELS_FILE_NAME);
}

function versionOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function modeOf(filePath: string): string | null {
  try {
    return (statSync(filePath).mode & 0o777).toString(8).padStart(3, '0');
  } catch {
    return null;
  }
}

/** One raw read: the parsed document, its hash and whether the file was present. */
type RawReading = {
  document: Record<string, unknown>;
  version: string;
  exists: boolean;
};

/**
 * Reads the file. A missing file is the ordinary "no custom models" state; an
 * unreadable or malformed one is a readable AppError, never a crash and never a
 * silently-empty file the panel could then overwrite.
 */
function readRaw(filePath: string): RawReading {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { document: {}, version: MISSING_CODEBUDDY_MODELS_VERSION, exists: false };
    }
    throw new AppError(`could not read ${filePath}: ${errorMessage(failure)}`, {
      code: 'CODEBUDDY_MODELS_READ_FAILED',
      statusCode: 500,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (failure) {
    throw new AppError(`${filePath} is not valid JSON: ${errorMessage(failure)}`, {
      code: 'CODEBUDDY_MODELS_INVALID_JSON',
      statusCode: 500,
    });
  }
  if (!isRecord(parsed)) {
    throw new AppError(`${filePath} must contain a JSON object`, {
      code: 'CODEBUDDY_MODELS_INVALID_JSON',
      statusCode: 500,
    });
  }
  return { document: parsed, version: versionOf(text), exists: true };
}

function optionalNumber(
  value: unknown,
  field: string,
  index: number,
  warnings: string[],
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    warnings.push(`models[${index}].${field} is not a finite number; it is ignored`);
    return undefined;
  }
  return value;
}

function optionalBoolean(
  value: unknown,
  field: string,
  index: number,
  warnings: string[],
): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    warnings.push(`models[${index}].${field} is not a boolean; it is ignored`);
    return undefined;
  }
  return value;
}

/** Projects one raw file entry. A bad row is skipped with a warning, never thrown. */
function projectEntry(
  raw: unknown,
  index: number,
  warnings: string[],
): CodebuddyModelEntry | null {
  const record = readRecord(raw);
  if (record === null) {
    warnings.push(`models[${index}] is not an object; it is skipped`);
    return null;
  }
  const id = readOptionalString(record.id)?.trim() ?? '';
  if (id === '') {
    warnings.push(`models[${index}] has no id; it is skipped`);
    return null;
  }
  const url = readOptionalString(record.url)?.trim() ?? '';
  if (url === '') {
    warnings.push(`models[${index}] (${id}) has no url; it cannot be used until one is set`);
  }
  const apiKey = readOptionalString(record.apiKey)?.trim() ?? '';
  return {
    id,
    name: readOptionalString(record.name)?.trim() || id,
    vendor: readOptionalString(record.vendor)?.trim() || null,
    url,
    apiKeySet: apiKey !== '',
    apiKeyRef: apiKey !== '' && ENV_REFERENCE_PATTERN.test(apiKey) ? apiKey : null,
    ...optionalNumberFields(record, index, warnings),
    ...optionalBooleanFields(record, index, warnings),
  };
}

/** The numeric fields a row may carry, with a bad value reported once and dropped. */
function optionalNumberFields(
  record: Record<string, unknown>,
  index: number,
  warnings: string[],
): Pick<CodebuddyModelEntry, 'maxInputTokens' | 'maxOutputTokens' | 'temperature'> {
  const next: Record<string, number> = {};
  for (const field of ['maxInputTokens', 'maxOutputTokens', 'temperature'] as const) {
    const value = optionalNumber(record[field], field, index, warnings);
    if (value !== undefined) next[field] = value;
  }
  return next;
}

/** The boolean capability flags a row may carry, with a bad value reported once and dropped. */
function optionalBooleanFields(
  record: Record<string, unknown>,
  index: number,
  warnings: string[],
): Pick<CodebuddyModelEntry, 'supportsToolCall' | 'supportsImages' | 'supportsReasoning'> {
  const next: Record<string, boolean> = {};
  for (const field of ['supportsToolCall', 'supportsImages', 'supportsReasoning'] as const) {
    const value = optionalBoolean(record[field], field, index, warnings);
    if (value !== undefined) next[field] = value;
  }
  return next;
}

/** A `Record` guard that narrows to `Record<string, unknown>`. */
function readRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/** The tolerant read: every valid row is returned, every bad one is a warning. */
export function readCodebuddyModels(filePath: string): CodebuddyModelsReading {
  const raw = readRaw(filePath);
  const warnings: string[] = [];
  const rawModels = raw.document.models;
  if (rawModels !== undefined && !Array.isArray(rawModels)) {
    warnings.push('`models` is not an array; no custom model is readable');
  }
  const models = (Array.isArray(rawModels) ? rawModels : []).flatMap((entry, index) => {
    const projected = projectEntry(entry, index, warnings);
    return projected === null ? [] : [projected];
  });
  return {
    path: filePath,
    exists: raw.exists,
    version: raw.version,
    mode: raw.exists ? modeOf(filePath) : null,
    models,
    warnings,
  };
}

// ---------------------------- WRITE-TIME VALIDATION ----------------------------

function urlProblem(value: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return 'url must be an absolute URL';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'url must use http or https';
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'url must not carry a username or password';
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    return 'url must not carry a query or fragment';
  }
  if (parsed.pathname === '/' || parsed.pathname === '') {
    return 'url must name the full endpoint path, not the host root';
  }
  if (!parsed.pathname.endsWith(CHAT_COMPLETIONS_SUFFIX)) {
    return `url must end with ${CHAT_COMPLETIONS_SUFFIX}`;
  }
  const loopback = LOOPBACK_HOSTNAMES.includes(parsed.hostname) || /^127\./.test(parsed.hostname);
  if (parsed.protocol === 'http:' && !loopback) {
    return 'url must use https for a non-loopback host';
  }
  return null;
}

/** Refuses a URL the CLI could not use, with one readable line per rule. */
export function assertCodebuddyModelUrl(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError('model url is required', {
      code: 'CODEBUDDY_MODEL_URL_REQUIRED',
      statusCode: 400,
    });
  }
  const url = value.trim();
  const problem = urlProblem(url);
  if (problem !== null) {
    throw new AppError(`model url ${url} is invalid: ${problem}`, {
      code: 'CODEBUDDY_MODEL_URL_INVALID',
      statusCode: 400,
    });
  }
  return url;
}

function assertPositiveInteger(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    throw new AppError(`${field} must be a positive integer`, {
      code: 'CODEBUDDY_MODEL_LIMIT_INVALID',
      statusCode: 400,
    });
  }
  return value;
}

function assertTemperature(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2) {
    throw new AppError('temperature must be a finite number between 0 and 2', {
      code: 'CODEBUDDY_MODEL_TEMPERATURE_INVALID',
      statusCode: 400,
    });
  }
  return value;
}

function assertBooleanOrUndefined(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') {
    throw new AppError(`${field} must be a boolean`, {
      code: 'CODEBUDDY_MODEL_FIELD_INVALID',
      statusCode: 400,
    });
  }
  return value;
}

function assertApiKey(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new AppError('apiKey must be a string', {
      code: 'CODEBUDDY_MODEL_KEY_INVALID',
      statusCode: 400,
    });
  }
  const trimmed = value.trim();
  if (trimmed.startsWith('${') && !ENV_REFERENCE_PATTERN.test(trimmed)) {
    throw new AppError('apiKey must be a literal key or a ${ENV_VAR} reference', {
      code: 'CODEBUDDY_MODEL_KEY_INVALID',
      statusCode: 400,
    });
  }
  return trimmed;
}

/** Validates the whole wire list; the FIRST problem refuses the request. */
export function validateCodebuddyModelWrites(raw: unknown): CodebuddyModelWrite[] {
  if (!Array.isArray(raw)) {
    throw new AppError('models must be an array', {
      code: 'CODEBUDDY_MODELS_INVALID',
      statusCode: 400,
    });
  }
  const seen = new Set<string>();
  return raw.map((value, index): CodebuddyModelWrite => {
    const record = readRecord(value);
    if (record === null) {
      throw new AppError(`models[${index}] must be an object`, {
        code: 'CODEBUDDY_MODELS_INVALID',
        statusCode: 400,
      });
    }
    const id = readOptionalString(record.id)?.trim() ?? '';
    if (id === '') {
      throw new AppError(`models[${index}].id is required`, {
        code: 'CODEBUDDY_MODEL_ID_REQUIRED',
        statusCode: 400,
      });
    }
    if (!MODEL_ID_PATTERN.test(id)) {
      throw new AppError(`model id "${id}" may only contain letters, digits, dot, colon, dash and underscore`, {
        code: 'CODEBUDDY_MODEL_ID_INVALID',
        statusCode: 400,
      });
    }
    if (seen.has(id)) {
      throw new AppError(`model id "${id}" appears more than once`, {
        code: 'CODEBUDDY_MODEL_ID_DUPLICATE',
        statusCode: 409,
      });
    }
    seen.add(id);
    const name = readOptionalString(record.name)?.trim() || id;
    const vendor = readOptionalString(record.vendor)?.trim();
    return {
      id,
      name,
      vendor: vendor === undefined || vendor === '' ? null : vendor,
      url: assertCodebuddyModelUrl(record.url),
      apiKey: assertApiKey(record.apiKey),
      ...validatedNumberFields(record),
      ...validatedBooleanFields(record),
    };
  });
}

/** Validates the three numeric fields, dropping the ones the request omitted. */
function validatedNumberFields(
  record: Record<string, unknown>,
): Pick<CodebuddyModelWrite, 'maxInputTokens' | 'maxOutputTokens' | 'temperature'> {
  const maxInputTokens = assertPositiveInteger(record.maxInputTokens, 'maxInputTokens');
  const maxOutputTokens = assertPositiveInteger(record.maxOutputTokens, 'maxOutputTokens');
  const temperature = assertTemperature(record.temperature);
  return {
    ...(maxInputTokens === undefined ? {} : { maxInputTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(temperature === undefined ? {} : { temperature }),
  };
}

/** Validates the three capability flags, dropping the ones the request omitted. */
function validatedBooleanFields(
  record: Record<string, unknown>,
): Pick<CodebuddyModelWrite, 'supportsToolCall' | 'supportsImages' | 'supportsReasoning'> {
  const supportsToolCall = assertBooleanOrUndefined(record.supportsToolCall, 'supportsToolCall');
  const supportsImages = assertBooleanOrUndefined(record.supportsImages, 'supportsImages');
  const supportsReasoning = assertBooleanOrUndefined(record.supportsReasoning, 'supportsReasoning');
  return {
    ...(supportsToolCall === undefined ? {} : { supportsToolCall }),
    ...(supportsImages === undefined ? {} : { supportsImages }),
    ...(supportsReasoning === undefined ? {} : { supportsReasoning }),
  };
}

/**
 * Builds the document a save writes.
 *
 * A stored entry with the same id keeps every field this build does not model
 * (`provider`, `relatedModels`, …), and its `apiKey` survives an omitted/blank
 * write. Every top-level key other than `models` also survives.
 */
function composeDocument(
  existing: Record<string, unknown>,
  models: CodebuddyModelWrite[],
): Record<string, unknown> {
  const priorModels = Array.isArray(existing.models) ? existing.models : [];
  const priorById = new Map<string, Record<string, unknown>>();
  for (const raw of priorModels) {
    const record = readRecord(raw);
    const id = record === null ? null : readOptionalString(record.id)?.trim();
    if (record !== null && id) priorById.set(id, record);
  }
  const nextModels = models.map((model) => {
    const prior = priorById.get(model.id) ?? {};
    const next: Record<string, unknown> = { ...prior, id: model.id, name: model.name };
    if (model.vendor === null || model.vendor === undefined) delete next.vendor;
    else next.vendor = model.vendor;
    next.url = model.url;
    if (model.apiKey !== undefined && model.apiKey !== '') next.apiKey = model.apiKey;
    for (const field of ['maxInputTokens', 'maxOutputTokens', 'temperature'] as const) {
      if (model[field] === undefined) delete next[field];
      else next[field] = model[field];
    }
    for (const field of ['supportsToolCall', 'supportsImages', 'supportsReasoning'] as const) {
      if (model[field] === undefined) delete next[field];
      else next[field] = model[field];
    }
    return next;
  });
  const document: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (key !== 'models') document[key] = value;
  }
  document.models = nextModels;
  return document;
}

/**
 * Replaces the file after proving the caller edited the version it read. The
 * replace is atomic and always `0600`; a failed write leaves the previous file
 * untouched (the temp file is what failed).
 */
export function writeCodebuddyModels(
  filePath: string,
  input: { models: unknown; expectedVersion: string },
): CodebuddyModelsReading {
  const models = validateCodebuddyModelWrites(input.models);
  const current = readRaw(filePath);
  if (current.version !== input.expectedVersion) {
    throw new AppError(
      'The CodeBuddy models file changed since it was read; reload and save again.',
      {
        code: 'VERSION_CONFLICT',
        statusCode: 409,
        details: { expectedVersion: input.expectedVersion, currentVersion: current.version },
      },
    );
  }
  const serialized = `${JSON.stringify(composeDocument(current.document, models), null, 2)}\n`;
  try {
    writeSettingsFileAtomically(filePath, serialized, { mode: 0o600 });
  } catch (failure) {
    throw new AppError(`could not write ${filePath}: ${errorMessage(failure)}`, {
      code: 'CODEBUDDY_MODELS_WRITE_FAILED',
      statusCode: 500,
    });
  }
  return readCodebuddyModels(filePath);
}

/**
 * Resolves one SAVED model for the connection probe. A `${ENV}` reference is
 * resolved here so the caller never touches `process.env`; a missing variable is
 * a readable problem, never an empty Authorization header.
 */
export function resolveCodebuddyModelForTest(
  filePath: string,
  modelId: string,
  env: Record<string, string | undefined> = process.env,
): CodebuddyModelProbeTarget {
  const raw = readRaw(filePath);
  const priorModels = Array.isArray(raw.document.models) ? raw.document.models : [];
  const match = priorModels.find((entry) => {
    const record = readRecord(entry);
    return record !== null && readOptionalString(record.id)?.trim() === modelId;
  });
  const record = readRecord(match);
  if (record === null) {
    return { ok: false, problem: `model "${modelId}" is not in ${filePath}` };
  }
  const url = readOptionalString(record.url)?.trim() ?? '';
  if (url === '') {
    return { ok: false, problem: `model "${modelId}" has no url` };
  }
  const stored = readOptionalString(record.apiKey)?.trim() ?? '';
  if (stored === '') {
    return { ok: false, problem: `model "${modelId}" has no apiKey` };
  }
  if (ENV_REFERENCE_PATTERN.test(stored)) {
    const variable = stored.slice(2, -1);
    const resolved = env[variable];
    if (typeof resolved !== 'string' || resolved === '') {
      return { ok: false, problem: `environment variable ${variable} is not set` };
    }
    return { ok: true, url, modelId, apiKey: resolved };
  }
  return { ok: true, url, modelId, apiKey: stored };
}

/**
 * The production source. One instance owns the path; every read re-reads the
 * file, so a hand edit made outside the panel is seen by the next call.
 */
export function createCodebuddyModelsSource(options: {
  env?: Record<string, string | undefined>;
  homeDir?: string | undefined;
} = {}): CodebuddyModelsSource {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const filePath = resolveCodebuddyModelsPath({ env, homeDir });
  return {
    path: filePath,
    read: () => readCodebuddyModels(filePath),
    write: (input) => writeCodebuddyModels(filePath, input),
    // The ${ENV} reference is resolved against the PROCESS environment at call time,
    // exactly as the CodeBuddy child would resolve it. It is not tied to the object
    // that named the config directory, which a criterion may pass as a literal.
    resolveForTest: (modelId) => resolveCodebuddyModelForTest(filePath, modelId),
  };
}
