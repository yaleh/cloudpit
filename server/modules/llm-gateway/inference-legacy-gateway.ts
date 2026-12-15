/**
 * The legacy reply-suggestions gateway document, read once for the `default` profile.
 *
 * This is the documented compatibility path: before the shared inference layer, the
 * reply-suggestions settings file carried the flat gateway fields. The registry asks this
 * reader for them when no inference document is configured, and reply-suggestions itself
 * no longer needs a second reader of the same keys.
 *
 * The key is resolved through the shared helper and wrapped; a problem message never
 * echoes the key or the file's contents.
 */
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  readBoolean,
  readEnum,
  readNumber,
  readString,
  resolveApiKey,
} from '@/shared/settings-file.js';

import { ApiCredential } from './llm-credential.js';
import type { InferenceAuthScheme, InferenceProtocol } from './inference-types.js';

const REPLY_SUGGESTIONS_SETTINGS_PATH_ENV = 'REPLY_SUGGESTIONS_SETTINGS_PATH';
const PROTOCOLS: readonly InferenceProtocol[] = ['anthropic', 'openai'];
const AUTH_SCHEMES: readonly InferenceAuthScheme[] = ['', 'x-api-key', 'bearer'];
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_OUTPUT_TOKENS = 2000;
const DEFAULT_TEMPERATURE = 0.3;

/** The flat gateway fields reply-suggestions published. */
export type LegacyGatewayFields = {
  protocol: InferenceProtocol;
  baseUrl: string;
  model: string;
  authScheme: InferenceAuthScheme;
  disableThinking: boolean;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  apiKeyFile: string;
  apiKeyVar: string;
  credential: ApiCredential;
};

export type LegacyDefaultReading = { fields: LegacyGatewayFields; problems: string[] };

/** An empty reading for a file that could not be parsed. */
export function emptyLegacyFields(): LegacyGatewayFields {
  return {
    protocol: 'anthropic',
    baseUrl: '',
    model: '',
    authScheme: '',
    disableThinking: true,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    temperature: DEFAULT_TEMPERATURE,
    apiKeyFile: '',
    apiKeyVar: '',
    credential: new ApiCredential(''),
  };
}

/** Resolve the file the legacy fallback reads; `null` means "no file at all". */
export function resolveLegacyReplySuggestionsPath(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  explicit: string | undefined,
): string | null {
  if (explicit !== undefined) return explicit;
  const named = env[REPLY_SUGGESTIONS_SETTINGS_PATH_ENV];
  if (typeof named === 'string' && named.trim() !== '') return named.trim();
  const current = path.join(homeDir, '.config', 'cloudpit', 'reply-suggestions.settings.json');
  if (existsSync(current)) return current;
  const previous = path.join(homeDir, '.config', 'claudecodeui', 'reply-suggestions.settings.json');
  return existsSync(previous) ? previous : current;
}

/** Read the flat reply-suggestions gateway fields; never throws. */
export function readLegacyGatewayFile(file: string | null, homeDir: string): LegacyDefaultReading | null {
  if (file === null) return null;
  if (!existsSync(file)) return { fields: emptyLegacyFields(), problems: ['could not read the settings file'] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { fields: emptyLegacyFields(), problems: ['could not read the settings file'] };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { fields: emptyLegacyFields(), problems: ['the settings file must contain a JSON object'] };
  }
  const record = parsed as Record<string, unknown>;
  const problems: string[] = [];
  const apiKeyFile = readString(record, 'apiKeyFile', '', problems);
  const apiKeyVar = readString(record, 'apiKeyVar', '', problems);
  return {
    fields: {
      protocol: readEnum(record, 'protocol', PROTOCOLS, 'anthropic', problems),
      baseUrl: readString(record, 'baseUrl', '', problems),
      model: readString(record, 'model', '', problems),
      authScheme: readEnum(record, 'authScheme', AUTH_SCHEMES, '', problems),
      disableThinking: readBoolean(record, 'disableThinking', true, problems),
      timeoutMs: readNumber(record, 'timeoutMs', DEFAULT_TIMEOUT_MS, { minimum: 1, maximum: 120000, integer: true }, problems),
      maxOutputTokens: readNumber(record, 'maxOutputTokens', DEFAULT_MAX_OUTPUT_TOKENS, { minimum: 1, maximum: 8192, integer: true }, problems),
      temperature: readNumber(record, 'temperature', DEFAULT_TEMPERATURE, { minimum: 0, maximum: 2, integer: false }, problems),
      apiKeyFile,
      apiKeyVar,
      credential: new ApiCredential(resolveApiKey(apiKeyFile, homeDir, problems, { apiKeyVar, warnOnWideMode: true })),
    },
    problems,
  };
}

/** The default home the caller uses when none was injected (one place to name it). */
export function legacyHomeDir(homeDir: string | undefined): string {
  return homeDir ?? os.homedir();
}
