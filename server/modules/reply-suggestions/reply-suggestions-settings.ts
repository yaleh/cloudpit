/**
 * reply-suggestions' settings reader: shipped defaults, its ONE environment entry and an
 * mtime-cached reading grouped by responsibility. The file format is flat; grouping is in
 * memory only, so every existing settings file keeps working unchanged.
 *
 * THE GATEWAY COMES FROM THE SHARED INFERENCE DOCUMENT (v2). Its one provider supplies
 * protocol/baseUrl/authScheme/key and its `default` profile supplies model/timeout. This
 * file's old flat gateway fields (`protocol`, `baseUrl`, `model`, `apiKeyFile`, …) are
 * IGNORED — the compatibility path was deleted with the v1 document, so a stale copy in an
 * operator's file can never silently override the single provider. What stays here are the
 * feature's own knobs: chips, prompt, expansion, temperature/decoding, limits and usage log.
 *
 * Consumers: `reply-suggestions.service.ts`, `reply-suggestions.module.ts`,
 * `server/modules/observation/session-digest-llm-settings.ts` and the settings criterion.
 */
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ApiCredential, InferenceSettingsReader } from '@/modules/llm-gateway/index.js';
import type { InferenceProfile, LlmAuthScheme, LlmProtocolName } from '@/modules/llm-gateway/index.js';
import {
  createSettingsBlockSource,
  readBoolean,
  readEnum,
  readNumber,
  readString,
  resolveSettingsPath,
  writeSettingsFileAtomically,
  type SettingsBlockContext,
} from '@/shared/settings-file.js';
import { AppError } from '@/shared/utils.js';

/** The only environment variable this module reads (the criterion's environment leg). */
export const REPLY_SUGGESTIONS_SETTINGS_PATH_ENV = 'REPLY_SUGGESTIONS_SETTINGS_PATH';

/** Wire-dialect / auth-scheme aliases over the gateway leaf's vocabulary. */
export type ReplySuggestionsProtocol = LlmProtocolName;

export type ReplySuggestionsAuthScheme = LlmAuthScheme;

/** The experimental expansion switch; `vary` is parsed and surfaced, not implemented here. */
type ReplySuggestionsExpansion = 'off' | 'vary';

/**
 * The opaque key value object, re-exported under its historical path; its implementation
 * lives on the gateway leaf.
 */
export { ApiCredential };

/** Everything a client needs to reach the gateway; the client receives exactly this group. */
export type ReplySuggestionsUpstream = {
  protocol: ReplySuggestionsProtocol;
  baseUrl: string;
  model: string;
  authScheme: ReplySuggestionsAuthScheme;
  credential: ApiCredential;
  disableThinking: boolean;
  timeoutMs: number;
};

/** Everything that shapes the answer: decoding knobs, chip budgets and the prompt. */
type ReplySuggestionsGeneration = {
  temperature: number;
  redrawTemperature: number;
  maxOutputTokens: number;
  maxChips: number;
  maxChipChars: number;
  maxTailChars: number;
  maxFocusChars: number;
  systemPrompt: string;
  expansion: ReplySuggestionsExpansion;
};

/** The sliding-window call budget the upstream guard enforces. */
export type ReplySuggestionsLimits = {
  maxCallsPerMinute: number;
  maxCallsPerDay: number;
};

/** What the reader observed while producing this reading. */
type ReplySuggestionsDiagnostics = {
  source: 'default' | 'file';
  path: string | null;
  problems: string[];
  /** What the file asked for, before the effective-switch checks. */
  configuredEnabled: boolean;
  /**
   * Retained as constant empty strings for the reading's historical shape. The old flat
   * key fields are IGNORED: the credential is the shared write-only inference token, so
   * nothing is resolved from a key file or an environment variable here.
   */
  apiKeyFile: string;
  apiKeyVar: string;
};

/**
 * One reading of the settings file, grouped by responsibility. `enabled` is the EFFECTIVE
 * switch: a file that says true but leaves the shared provider/model/credential unresolved
 * reads as disabled and names the missing item in `diagnostics.problems`.
 */
export type ReplySuggestionsSettings = {
  version: string;
  enabled: boolean;
  upstream: ReplySuggestionsUpstream;
  generation: ReplySuggestionsGeneration;
  limits: ReplySuggestionsLimits;
  usageLog: boolean;
  /**
   * The OPT-IN local debug ledger switch: when true, each draft-rewrite attempt writes its full
   * draft and candidate to `~/.cloudpit/reply-suggestions-debug.jsonl`. Default false. It adds
   * no path/size/retention knob — the debug-log writer's rotation is the only policy.
   */
  debugLog: boolean;
  diagnostics: ReplySuggestionsDiagnostics;
};

/** The shipped defaults, mirrored by `config/reply-suggestions.settings.example.json`. */
const DEFAULT_SETTINGS = {
  version: 'example-1',
  enabled: false,
  disableThinking: true,
  temperature: 0.3,
  redrawTemperature: 1.0,
  maxOutputTokens: 2000,
  maxChips: 3,
  maxChipChars: 120,
  maxTailChars: 1500,
  maxFocusChars: 600,
  maxCallsPerMinute: 30,
  maxCallsPerDay: 3000,
  expansion: 'off',
  usageLog: true,
  debugLog: false,
  systemPrompt: '',
} as const;

const EXPANSIONS: readonly ReplySuggestionsExpansion[] = ['off', 'vary'];

/**
 * The default location of the local copy. Development points the one environment
 * entry at `config/reply-suggestions.settings.json` instead; this path is what an
 * installed deployment uses without any environment at all.
 */
function defaultSettingsPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'reply-suggestions.settings.json');
}

/**
 * The pre-rename location. READ-ONLY fallback: an existing deployment that has not
 * moved its file keeps working, but every write still targets the Cloudpit path
 * above, so the new location becomes authoritative the first time the file is edited.
 */
function legacySettingsPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'claudecodeui', 'reply-suggestions.settings.json');
}

/** New path first; the legacy file is read only when the new one is absent. */
function resolveReadPath(filePath: string | null, explicit: boolean, homeDir: string): string | null {
  if (filePath === null || explicit || existsSync(filePath)) {
    return filePath;
  }
  const legacy = legacySettingsPath(homeDir);
  return existsSync(legacy) ? legacy : filePath;
}

/**
 * Parse one settings document into a reading. Never throws: an unreadable or
 * malformed file yields the defaults with the reason in `problems`.
 *
 * The shared source selects the document itself (this file is flat) and hands it
 * here as `block`; a null block means the file was missing or unparseable, and
 * `context.problems` already carries the reason.
 */
function parseSettings(
  block: Record<string, unknown> | null,
  context: SettingsBlockContext,
  reader: InferenceSettingsReader,
): ReplySuggestionsSettings {
  const record = block ?? {};
  const problems = context.problems;
  const configuredEnabled = readBoolean(record, 'enabled', DEFAULT_SETTINGS.enabled, problems);
  let sharedProfile: InferenceProfile | null = null;
  let sharedProblem: string | null = null;
  try {
    sharedProfile = reader.resolve('default');
  } catch (failure) {
    sharedProblem = failure instanceof Error ? failure.message : 'the shared inference profile is not configured';
    // A disabled feature must not report the gateway as a problem on every read; an operator
    // who explicitly enabled it gets the reason.
    if (configuredEnabled) problems.push(sharedProblem);
  }
  const disableThinking = readBoolean(record, 'disableThinking', DEFAULT_SETTINGS.disableThinking, problems);

  const settings: ReplySuggestionsSettings = {
    version: readString(record, 'version', DEFAULT_SETTINGS.version, problems),
    enabled: false,
    upstream: sharedProfile === null
      ? {
        protocol: 'anthropic',
        baseUrl: '',
        model: '',
        authScheme: '',
        credential: new ApiCredential(''),
        disableThinking,
        timeoutMs: 5000,
      }
      : {
        protocol: sharedProfile.protocol,
        baseUrl: sharedProfile.baseUrl,
        model: sharedProfile.model,
        authScheme: sharedProfile.authScheme,
        credential: sharedProfile.toLlmConfig(disableThinking).credential,
        disableThinking,
        timeoutMs: sharedProfile.timeoutMs,
      },
    generation: {
      temperature: readNumber(record, 'temperature', DEFAULT_SETTINGS.temperature, { minimum: 0, maximum: 2, integer: false }, problems),
      redrawTemperature: readNumber(record, 'redrawTemperature', DEFAULT_SETTINGS.redrawTemperature, { minimum: 0, maximum: 2, integer: false }, problems),
      maxOutputTokens: readNumber(record, 'maxOutputTokens', DEFAULT_SETTINGS.maxOutputTokens, { minimum: 1, maximum: 8192, integer: true }, problems),
      maxChips: readNumber(record, 'maxChips', DEFAULT_SETTINGS.maxChips, { minimum: 1, maximum: 10, integer: true }, problems),
      maxChipChars: readNumber(record, 'maxChipChars', DEFAULT_SETTINGS.maxChipChars, { minimum: 1, maximum: 2000, integer: true }, problems),
      maxTailChars: readNumber(record, 'maxTailChars', DEFAULT_SETTINGS.maxTailChars, { minimum: 1, maximum: 100000, integer: true }, problems),
      maxFocusChars: readNumber(record, 'maxFocusChars', DEFAULT_SETTINGS.maxFocusChars, { minimum: 0, maximum: 100000, integer: true }, problems),
      systemPrompt: readString(record, 'systemPrompt', DEFAULT_SETTINGS.systemPrompt, problems),
      expansion: readEnum(record, 'expansion', EXPANSIONS, DEFAULT_SETTINGS.expansion, problems),
    },
    limits: {
      maxCallsPerMinute: readNumber(record, 'maxCallsPerMinute', DEFAULT_SETTINGS.maxCallsPerMinute, { minimum: 1, maximum: 100000, integer: true }, problems),
      maxCallsPerDay: readNumber(record, 'maxCallsPerDay', DEFAULT_SETTINGS.maxCallsPerDay, { minimum: 1, maximum: 1000000, integer: true }, problems),
    },
    usageLog: readBoolean(record, 'usageLog', DEFAULT_SETTINGS.usageLog, problems),
    debugLog: readBoolean(record, 'debugLog', DEFAULT_SETTINGS.debugLog, problems),
    diagnostics: {
      source: context.source,
      path: context.path,
      problems,
      configuredEnabled,
      apiKeyFile: '',
      apiKeyVar: '',
    },
  };

  // `version` is the one string key that must not be empty: it exists so an edit
  // is visible in every extraction's log line.
  if (settings.version.trim() === '') {
    problems.push('`version` must be a non-empty string');
    settings.version = DEFAULT_SETTINGS.version;
  }

  // The effective switch. A file that asks for the feature but cannot resolve the
  // shared provider and profile is OFF; the reader already named the missing item.
  let enabled = settings.diagnostics.configuredEnabled;
  if (enabled) {
    if (sharedProfile === null) {
      enabled = false;
    }
    if (settings.upstream.baseUrl.trim() === '') {
      problems.push('a shared inference provider base URL is required when `enabled` is true');
      enabled = false;
    }
    if (settings.upstream.model.trim() === '') {
      problems.push('a shared inference profile model is required when `enabled` is true');
      enabled = false;
    }
  }
  settings.enabled = enabled;
  return settings;
}

/**
 * A stateful settings reader. Each call re-stats the file and re-parses ONLY when
 * its modification time changed; a missing default file reads as "off" with no
 * problems, while a missing EXPLICITLY named file reports the problem.
 *
 * Consumers: `reply-suggestions.module.ts` creates one and hands `read` to the
 * service; `server/modules/observation/session-digest-llm-settings.ts` defaults
 * to one; the settings criterion drives it directly with a temp path.
 */
export type ReplySuggestionsSettingsSource = {
  read(): ReplySuggestionsSettings;
  /**
   * Persist the debug-log switch. This module owns the file path, so it owns the write: the
   * existing document is read, UNKNOWN KEYS ARE KEPT and only `debugLog` changes; the bytes go
   * to a sibling temp file and are renamed over the target (0600), so a reader never sees half
   * a JSON document and the next `read()` picks the change up without a restart.
   *
   * A file that exists but does not parse is REFUSED (a safe {@link AppError}) and left
   * untouched — overwriting it would destroy whatever the operator was editing.
   */
  writeDebugLog(enabled: boolean): boolean;
};

/** A safe, content-free error for a settings write this module refuses. */
function settingsUnwritableError(reason: string): AppError {
  return new AppError(`could not update the reply-suggestions settings file: ${reason}`, {
    code: 'REPLY_SUGGESTIONS_SETTINGS_UNWRITABLE',
    statusCode: 500,
  });
}

/**
 * Build the stateful reader.
 *
 * Consumers: `reply-suggestions.module.ts`, `server/modules/observation/session-digest-llm-settings.ts`
 * and the settings criterion.
 */
export function createReplySuggestionsSettingsSource(
  options: {
    /** `undefined` = env-or-default, `null` = no file at all, a string = explicitly named. */
    settingsPath?: string | null;
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
  } = {},
): ReplySuggestionsSettingsSource {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const { filePath: primaryPath, explicit } = resolveSettingsPath({
    settingsPath: options.settingsPath,
    env,
    envVar: REPLY_SUGGESTIONS_SETTINGS_PATH_ENV,
    homeDir,
    defaultPath: defaultSettingsPath,
  });
  // Reads may fall back to the legacy location; writes (writeDebugLog) always target the primary
  // path, so a read-only migration never recreates the old file.
  const readPath = resolveReadPath(primaryPath, explicit, homeDir);

  // The shared v2 reader: one provider and the two fixed profiles. There is no legacy
  // fallback, so this is the only gateway source.
  const inferenceReader = new InferenceSettingsReader({ homeDir, env });

  const source = createSettingsBlockSource({
    settingsPath: readPath,
    homeDir,
    explicit,
    parse: (block, context) => parseSettings(block, context, inferenceReader),
  });

  return {
    read: () => source.read(),
    writeDebugLog(enabled: boolean): boolean {
      const filePath = primaryPath;
      if (filePath === null) {
        throw settingsUnwritableError('no settings file is configured');
      }
      let document: Record<string, unknown> = {};
      if (existsSync(filePath)) {
        let raw: string;
        try {
          raw = readFileSync(filePath, 'utf8');
        } catch {
          throw settingsUnwritableError('the settings file could not be read');
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          // Never echo the parser's message: it can quote file content.
          throw settingsUnwritableError('the settings file is not valid JSON');
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw settingsUnwritableError('the settings file must contain a JSON object');
        }
        document = parsed as Record<string, unknown>;
      }
      const next = { ...document, debugLog: enabled };
      try {
        writeSettingsFileAtomically(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      } catch {
        throw settingsUnwritableError('the settings file could not be written');
      }
      return enabled;
    },
  };
}
