/**
 * Profile-level readings and the write-side document builder for Settings → Inference.
 *
 * ONE PROJECTION. A saved profile is read through the RUNTIME registry (so defaults and
 * normalization are the runtime's), then projected together with the document bytes'
 * `apiKeyFile`/`apiKeyVar` and a `{ set, masked }` credential state.
 *
 * ONE BUILDER. A PUT's drafts are normalized here into the document the runtime would read:
 * a non-blank `secret` becomes `~/.config/cloudpit/inference-keys/<id>.key`, a blank one keeps
 * the stored (or inherited) key file. The values themselves are never validated here — the
 * service proves the built document through `InferenceProfileRegistry`.
 */
import { AppError, isRecord } from '@/shared/utils.js';

import { readLegacyGatewayFile, resolveLegacyReplySuggestionsPath } from './inference-legacy-gateway.js';
import type { InferenceProfile } from './inference-profile.js';
import { InferenceProfileRegistry } from './inference-profile-registry.js';
import {
  INFERENCE_DOCUMENT_SCHEMA,
  INFERENCE_SECRET_MASK,
  legacyFileExists,
  readCredentialState,
  resolvedKeyFile,
  storedKeyFile,
} from './inference-settings.secrets.js';
import type { CandidateSecret } from './inference-settings.secrets.js';
import {
  BUDGET_FIELDS,
  CAPABILITY_FIELDS,
  PROFILE_FIELDS,
  PROFILE_WRITE_FIELDS,
} from './inference-settings.types.js';
import type {
  InferenceLegacyReading,
  InferenceProfileReading,
  InferenceSettingsServiceOptions,
} from './inference-settings.types.js';

/** A 400 the API reports as the runtime's stable `profile-invalid` vocabulary. */
export function invalid(message: string): AppError {
  return new AppError(message, { code: 'profile-invalid', statusCode: 400 });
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

/** One stored string field, or the empty string when it is absent or another type. */
export function rawString(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === 'string' ? record[key] as string : '';
}

/** The reading of one RESOLVED profile; `apiKeyFile`/`apiKeyVar` come from the document bytes. */
export function profileReading(
  profile: InferenceProfile,
  apiKeyFile: string,
  apiKeyVar: string,
  homeDir: string,
): InferenceProfileReading {
  return {
    id: profile.id,
    protocol: profile.protocol,
    baseUrl: profile.baseUrl,
    model: profile.model,
    authScheme: profile.authScheme,
    apiKeyFile,
    apiKeyVar,
    timeoutMs: profile.timeoutMs,
    maxOutputTokens: profile.maxOutputTokens,
    temperature: profile.temperature,
    budget: { ...profile.budget },
    capabilities: { ...profile.capabilities },
    credential: readCredentialState(apiKeyFile, apiKeyVar, homeDir),
  };
}

/** The runtime's own legacy fallback (`settingsPath: null`), mapped to a reading. */
export function legacyReading(options: InferenceSettingsServiceOptions): InferenceLegacyReading {
  const missing: InferenceLegacyReading = { present: false, complete: false, problems: [], profile: null };
  if (options.legacySettingsPath === null) return missing;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? process.env.HOME ?? '';
  const file = resolveLegacyReplySuggestionsPath(env, homeDir, options.legacySettingsPath);
  if (!legacyFileExists(file)) return missing;
  const legacy = readLegacyGatewayFile(file, homeDir);
  const problems = legacy?.problems ?? [];
  const registry = new InferenceProfileRegistry({
    env, homeDir, settingsPath: null, legacySettingsPath: options.legacySettingsPath,
  });
  let profile: InferenceProfile;
  try {
    profile = registry.resolve('default');
  } catch {
    return { present: true, complete: false, problems, profile: null };
  }
  const fields = legacy?.fields;
  return {
    present: true,
    complete: true,
    problems,
    profile: fields === undefined ? null : profileReading(profile, fields.apiKeyFile, fields.apiKeyVar, homeDir),
  };
}

/** `default` + `task-history`: the report profile declares the larger budget and JSON schema. */
export function defaultDrafts(): InferenceProfileReading[] {
  const credential = { set: false, masked: INFERENCE_SECRET_MASK };
  return [
    {
      id: 'default',
      protocol: 'anthropic',
      baseUrl: 'http://127.0.0.1:8080',
      model: 'claude-sonnet-5-5',
      authScheme: '',
      apiKeyFile: '~/.config/cloudpit/gateway.key',
      apiKeyVar: '',
      timeoutMs: 5000,
      maxOutputTokens: 2000,
      temperature: 0.3,
      budget: { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 200000 },
      capabilities: { structuredOutput: 'json-mode', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
      credential,
    },
    {
      id: 'task-history',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:8080/v1',
      model: 'claude-sonnet-5-5',
      authScheme: '',
      apiKeyFile: '~/.config/cloudpit/gateway.key',
      apiKeyVar: '',
      timeoutMs: 300000,
      maxOutputTokens: 4000,
      temperature: 0.2,
      budget: { callsPerMinute: 20, callsPerDay: 1000, maxOutputTokensPerRun: 250000 },
      capabilities: { structuredOutput: 'json-schema', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
      credential,
    },
  ];
}

/** One save: the document the runtime would read plus the secret files it needs. */
export type Candidate = {
  document: Record<string, unknown>;
  secrets: Array<CandidateSecret & { filePath: string }>;
};

/** Normalizes the PUT's drafts into the runtime document; a secret becomes its key-file path. */
export function buildDocument(
  drafts: readonly unknown[],
  currentProfiles: Record<string, unknown>,
  homeDir: string,
): Candidate {
  const profiles: Record<string, Record<string, unknown>> = {};
  const secrets: Candidate['secrets'] = [];
  for (const entry of drafts) {
    const draft = bodyRecord(entry);
    rejectUnknownFields(draft, PROFILE_WRITE_FIELDS);
    for (const [key, nested] of [['budget', BUDGET_FIELDS], ['capabilities', CAPABILITY_FIELDS]] as const) {
      if (draft[key] === undefined) continue;
      if (!isRecord(draft[key])) throw invalid(`profile ${key} must be an object`);
      rejectUnknownFields(draft[key] as Record<string, unknown>, nested);
    }
    const id = rawString(draft, 'id').trim();
    if (id === '') throw invalid('each profile needs a non-empty id');
    if (!/^[A-Za-z0-9._-]+$/.test(id)) throw invalid('profile ids may contain only letters, digits, dot, underscore and dash');
    if (profiles[id] !== undefined) throw invalid(`duplicate profile id ${id}`);
    if (draft.secret !== undefined && typeof draft.secret !== 'string') throw invalid(`profile ${id} has a non-string secret`);
    const current = isRecord(currentProfiles[id]) ? currentProfiles[id] as Record<string, unknown> : {};
    const fields: Record<string, unknown> = {};
    for (const field of PROFILE_FIELDS) if (draft[field] !== undefined) fields[field] = draft[field];
    const secret = rawString(draft, 'secret').trim();
    if (secret !== '') {
      // The key file holds the bare value, so an `apiKeyVar` selection cannot apply to it.
      fields.apiKeyFile = storedKeyFile(id);
      fields.apiKeyVar = '';
      secrets.push({ id, secret, filePath: resolvedKeyFile(homeDir, id) });
    } else {
      if (rawString(fields, 'apiKeyFile').trim() === '') fields.apiKeyFile = rawString(current, 'apiKeyFile');
      if (fields.apiKeyVar === undefined) fields.apiKeyVar = rawString(current, 'apiKeyVar');
    }
    profiles[id] = fields;
  }
  const sorted: Record<string, Record<string, unknown>> = {};
  for (const id of Object.keys(profiles).sort()) sorted[id] = profiles[id]!;
  return { document: { schema: INFERENCE_DOCUMENT_SCHEMA, profiles: sorted }, secrets };
}
