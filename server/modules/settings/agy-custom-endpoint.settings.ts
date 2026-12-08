/**
 * The agy Gemini-compatible custom endpoint: schema, projection and the source the settings
 * API writes through.
 *
 * WHY THIS SHAPE. agy's custom Gemini endpoint is not configured by a command line: the CLI
 * reads its own `settings.json` for `modelProvider`, `customModelsConfig.customModels` and
 * `modelName`, and reads `GEMINI_API_KEY` / `GOOGLE_GEMINI_BASE_URL` from the environment.
 * Settings therefore owns a Cloudpit document that mirrors those fields (plus the base URL
 * agy can only receive through the environment) and PROJECTS the agy-facing subset into
 * agy's file on every save. The resident launch reads the Cloudpit document at spawn time and
 * injects the environment pair; the model catalog reads the projected agy file for its custom
 * entries. No session row, message or command line ever carries the secret or the base URL.
 *
 * WRITE-ONLY SECRET. A save may carry `secret`; it is written to its own `600` file and never
 * enters a JSON document. Every read answers only `{ set, source, masked }`.
 *
 * Consumers: `settings.module.ts` (the production source), `agy-custom-endpoint.service.ts`
 * (transport) and the criterion.
 */
import path from 'node:path';

import { AppError, errorMessage, isRecord } from '@/shared/utils.js';

import {
  agySecretFileModeWarning,
  MISSING_AGY_ENDPOINT_VERSION,
  readAgyEndpointDocument,
  readAgyEndpointSecret,
  resolveAgyCustomEndpointTargets,
  writeAgyEndpointDocument,
  writeAgyEndpointSecret,
} from './agy-custom-endpoint.store.js';

/** One custom model entry, mirroring agy's `customModelsConfig.customModels` value. */
export type AgyCustomModelEntry = {
  /** Human-readable name the picker shows. */
  label: string;
  /** The model URL agy dials, e.g. `gemini-api://v4.1flash`. */
  modelName: string;
  /** Optional reasoning tier agy accepts (low|medium|high|xhigh|max). */
  thinkingLevel?: string;
  /** Optional agy feature flags (supportsToolCalls, supportsThinking, …). */
  modelFeatures?: Record<string, unknown>;
  /** Any additional agy entry key is preserved verbatim. */
  [key: string]: unknown;
};

/** The endpoint configuration the Cloudpit document owns. */
export type AgyCustomEndpointConfig = {
  /** Stable id; the default secret file is named after it. */
  id: string;
  enabled: boolean;
  /** agy's `modelProvider`; `gemini` is the measured Gemini-compatible route. */
  modelProvider: string;
  /** Root of the Gemini-compatible gateway; agy appends `/v1beta/models/…`. */
  baseUrl: string;
  /** The selected model: a customModels key or a full model URL. */
  modelName: string;
  /** Object-form `customModelsConfig.customModels`, preserved as agy expects it. */
  customModels: Record<string, AgyCustomModelEntry>;
  /** Explicit secret path; empty means `<document dir>/agy.secrets/<id>.key`. */
  secretFile: string;
};

/** The write-only secret's read-back. The value itself is never part of this shape. */
export type AgyCustomEndpointSecretReading = {
  set: boolean;
  source: 'file' | 'none';
  /** A fixed mask; not a prefix/suffix of the value. */
  masked: string;
};

/** One full read: the endpoint, the secret's state, and the version a save must echo back. */
export type AgyCustomEndpointReading = {
  endpoint: AgyCustomEndpointConfig;
  secret: AgyCustomEndpointSecretReading;
  warnings: string[];
  version: string;
  /** The Cloudpit-owned document. */
  path: string;
  /** agy's own `settings.json` the endpoint fields are projected into. */
  agySettingsPath: string;
};

/** One save: the endpoint fields, an optional write-only secret, and the version proof. */
export type AgyCustomEndpointWriteInput = {
  endpoint: unknown;
  secret?: unknown;
  expectedVersion: string;
};

/** The probe answer the Settings panel shows. Never carries the secret. */
export type AgyEndpointConnectionProbe = {
  ok: boolean;
  /** The model name agy would dial (derived from the selected model URL/key). */
  model: string;
  /** The exact path the probe requested, e.g. `/v1beta/models/v4.1flash:generateContent`. */
  requestPath: string;
  status: number | null;
  latencyMs: number;
  /** The first text part of a successful candidate, truncated; null on failure. */
  responseText: string | null;
  error: string | null;
};

const DEFAULT_ENDPOINT: AgyCustomEndpointConfig = {
  id: 'gemini',
  enabled: false,
  modelProvider: 'gemini',
  baseUrl: '',
  modelName: '',
  customModels: {},
  secretFile: '',
};

/** The fixed mask; deliberately not derived from the value. */
const SECRET_MASK = '••••••';

function requiredString(value: unknown, field: string, code: string): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (normalized === '') {
    throw new AppError(`${field} is required`, { code, statusCode: 400 });
  }
  return normalized;
}

function optionalString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Validates one custom-model entry. `modelName` is required by agy itself
 * (`customModels[%s]: modelName is required`); a missing label falls back to the map key so
 * the picker is never blank. Unknown keys are preserved so an agy feature flag this build
 * does not know survives a save.
 */
function normalizeCustomModel(key: string, raw: unknown): AgyCustomModelEntry {
  if (!isRecord(raw)) {
    throw new AppError(`customModels.${key} must be an object`, {
      code: 'AGY_CUSTOM_MODEL_INVALID',
      statusCode: 400,
    });
  }
  const modelName = requiredString(
    raw.modelName,
    `customModels.${key}.modelName`,
    'AGY_CUSTOM_MODEL_MODEL_NAME_REQUIRED',
  );
  const label = optionalString(raw.label) || key;
  const entry: AgyCustomModelEntry = { ...raw, label, modelName };
  const thinkingLevel = optionalString(raw.thinkingLevel);
  if (thinkingLevel === '') {
    delete entry.thinkingLevel;
  } else if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(thinkingLevel)) {
    throw new AppError(
      `customModels.${key}.thinkingLevel must be one of low, medium, high, xhigh, max`,
      { code: 'AGY_CUSTOM_MODEL_THINKING_LEVEL_INVALID', statusCode: 400 },
    );
  } else {
    entry.thinkingLevel = thinkingLevel;
  }
  if (entry.modelFeatures !== undefined && !isRecord(entry.modelFeatures)) {
    throw new AppError(`customModels.${key}.modelFeatures must be an object`, {
      code: 'AGY_CUSTOM_MODEL_FEATURES_INVALID',
      statusCode: 400,
    });
  }
  return entry;
}

/** Validates the whole endpoint block. Every malformed field is a 400, never a silent drop. */
export function normalizeAgyCustomEndpointConfig(raw: unknown): AgyCustomEndpointConfig {
  if (!isRecord(raw)) {
    throw new AppError('endpoint must be a JSON object', {
      code: 'AGY_ENDPOINT_INVALID',
      statusCode: 400,
    });
  }
  const id = requiredString(raw.id, 'endpoint.id', 'AGY_ENDPOINT_ID_REQUIRED');
  if (!/^[A-Za-z0-9._-]+$/.test(id)) {
    throw new AppError('endpoint.id may contain only letters, digits, dot, underscore and dash', {
      code: 'AGY_ENDPOINT_ID_INVALID',
      statusCode: 400,
    });
  }
  const enabled = raw.enabled === undefined ? false : raw.enabled;
  if (typeof enabled !== 'boolean') {
    throw new AppError('endpoint.enabled must be a boolean', {
      code: 'AGY_ENDPOINT_ENABLED_INVALID',
      statusCode: 400,
    });
  }
  const modelProvider = optionalString(raw.modelProvider) || 'gemini';
  const baseUrl = optionalString(raw.baseUrl);
  if (enabled && baseUrl === '') {
    throw new AppError('endpoint.baseUrl is required when the endpoint is enabled', {
      code: 'AGY_ENDPOINT_BASE_URL_REQUIRED',
      statusCode: 400,
    });
  }
  if (baseUrl !== '') {
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new AppError('endpoint.baseUrl must be an absolute http(s) URL', {
        code: 'AGY_ENDPOINT_BASE_URL_INVALID',
        statusCode: 400,
      });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new AppError('endpoint.baseUrl must be an absolute http(s) URL', {
        code: 'AGY_ENDPOINT_BASE_URL_INVALID',
        statusCode: 400,
      });
    }
  }
  // `customModels` is OPTIONAL since the A decision: the panel no longer edits
  // it (agy's resident ACP server selects built-in models only), but a legacy
  // document may still carry the object and a save round-trips it. Omitting the
  // field writes an empty map rather than refusing the save.
  if (raw.customModels !== undefined && !isRecord(raw.customModels)) {
    throw new AppError('endpoint.customModels must be an object', {
      code: 'AGY_ENDPOINT_CUSTOM_MODELS_INVALID',
      statusCode: 400,
    });
  }
  const customModels: Record<string, AgyCustomModelEntry> = {};
  for (const [key, value] of Object.entries(isRecord(raw.customModels) ? raw.customModels : {})) {
    if (key.trim() === '') {
      throw new AppError('endpoint.customModels keys must be non-empty', {
        code: 'AGY_ENDPOINT_CUSTOM_MODELS_INVALID',
        statusCode: 400,
      });
    }
    customModels[key] = normalizeCustomModel(key, value);
  }
  const modelName = optionalString(raw.modelName);
  if (enabled && modelName === '') {
    throw new AppError('endpoint.modelName is required when the endpoint is enabled', {
      code: 'AGY_ENDPOINT_MODEL_NAME_REQUIRED',
      statusCode: 400,
    });
  }
  return {
    id,
    enabled: enabled as boolean,
    modelProvider,
    baseUrl,
    modelName,
    customModels,
    secretFile: optionalString(raw.secretFile),
  };
}

/** The model URL agy is asked to dial: a customModels key resolves to its entry's URL. */
export function resolveAgyEndpointModelUrl(endpoint: AgyCustomEndpointConfig): string {
  const byKey = endpoint.customModels[endpoint.modelName];
  return byKey?.modelName ?? endpoint.modelName;
}

const MODEL_URL_PREFIXES = ['gemini-api:', 'blade:', 'evergreen:', 'beyond-api:'] as const;

/**
 * Extracts the actual model name from an agy model URL, using agy's own accepted grammar:
 * `^(?:gemini-api:|blade:|evergreen:|beyond-api:)(?:.*?\/models\/(.+)|(?:.*\/)?([^/]+))$`.
 * `gemini-api://v4.1flash` answers `v4.1flash`.
 */
export function agyModelNameFromUrl(modelUrl: string): string {
  const trimmed = modelUrl.trim();
  for (const prefix of MODEL_URL_PREFIXES) {
    if (!trimmed.startsWith(prefix)) continue;
    const rest = trimmed.slice(prefix.length).replace(/^\/\//, '');
    const withModels = /.*?\/models\/(.+)$/.exec(rest);
    if (withModels) return withModels[1];
    const last = /(?:.*\/)?([^/]+)$/.exec(rest);
    if (last) return last[1];
  }
  return trimmed;
}

/** Projects the agy-facing subset into an existing agy settings document, preserving the rest. */
export function projectAgyEndpointSettings(
  existing: Record<string, unknown>,
  endpoint: AgyCustomEndpointConfig,
): Record<string, unknown> {
  const projected: Record<string, unknown> = { ...existing };
  projected.modelProvider = endpoint.modelProvider;
  projected.modelName = resolveAgyEndpointModelUrl(endpoint);
  projected.customModelsConfig = {
    ...(isRecord(existing.customModelsConfig) ? existing.customModelsConfig : {}),
    customModels: endpoint.customModels,
  };
  return projected;
}

/** The file seam behind the endpoints; supplied by `settings.module.ts`. */
export type AgyCustomEndpointSource = {
  read(): AgyCustomEndpointReading;
  write(input: AgyCustomEndpointWriteInput): Promise<AgyCustomEndpointReading>;
  testConnection(): Promise<AgyEndpointConnectionProbe>;
};

export type AgyCustomEndpointSourceOptions = {
  settingsPath?: string | null;
  agySettingsPath?: string | null;
  homeDir?: string | undefined;
  env?: Record<string, string | undefined>;
  /** Fetch seam so a criterion can drive the probe without a socket. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

function emptyReading(targets: ReturnType<typeof resolveAgyCustomEndpointTargets>): AgyCustomEndpointReading {
  return {
    endpoint: { ...DEFAULT_ENDPOINT, customModels: {} },
    secret: { set: false, source: 'none', masked: SECRET_MASK },
    warnings: [],
    version: MISSING_AGY_ENDPOINT_VERSION,
    path: targets.settingsPath,
    agySettingsPath: targets.agySettingsPath,
  };
}

function secretFileFor(
  targets: ReturnType<typeof resolveAgyCustomEndpointTargets>,
  endpoint: AgyCustomEndpointConfig,
  homeDir: string,
): string {
  if (endpoint.secretFile === '') {
    return path.join(targets.secretsDir, `${endpoint.id}.key`);
  }
  return endpoint.secretFile.startsWith('~/')
    ? path.join(homeDir, endpoint.secretFile.slice(2))
    : endpoint.secretFile;
}

/**
 * Creates the source over the two files. Reads are uncached, so a Settings save reaches the
 * very next launch and the next model-catalog read without a restart.
 */
export function createAgyCustomEndpointSource(
  options: AgyCustomEndpointSourceOptions = {},
): AgyCustomEndpointSource {
  const homeDir = options.homeDir ?? process.env.HOME ?? '';
  const targets = resolveAgyCustomEndpointTargets({
    settingsPath: options.settingsPath,
    agySettingsPath: options.agySettingsPath,
    homeDir,
    env: options.env,
  });
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  const readSecret = (endpoint: AgyCustomEndpointConfig) => {    const secretFile = secretFileFor(targets, endpoint, homeDir);
    const secret = readAgyEndpointSecret(secretFile);
    const warnings: string[] = [];
    const modeWarning = agySecretFileModeWarning(secretFile);
    if (modeWarning !== null) warnings.push(modeWarning);
    return {
      secret,
      reading: {
        set: secret !== null,
        source: secret !== null ? ('file' as const) : ('none' as const),
        masked: SECRET_MASK,
      },
      warnings,
    };
  };

  const readInternal = (): AgyCustomEndpointReading => {
    const document = readAgyEndpointDocument(targets.settingsPath);
    if (!document.exists) return emptyReading(targets);
    const raw = document.document.endpoint;
    if (!isRecord(raw)) {
      throw new AppError(`${targets.settingsPath} has no endpoint object`, {
        code: 'AGY_ENDPOINT_SETTINGS_INVALID',
        statusCode: 500,
      });
    }
    let endpoint: AgyCustomEndpointConfig;
    try {
      endpoint = normalizeAgyCustomEndpointConfig(raw);
    } catch (failure) {
      throw new AppError(`invalid agy custom endpoint in ${targets.settingsPath}: ${errorMessage(failure)}`, {
        code: 'AGY_ENDPOINT_SETTINGS_INVALID',
        statusCode: 500,
      });
    }
    const secret = readSecret(endpoint);
    return {
      endpoint,
      secret: secret.reading,
      warnings: secret.warnings,
      version: document.version,
      path: targets.settingsPath,
      agySettingsPath: targets.agySettingsPath,
    };
  };

  return {
    read(): AgyCustomEndpointReading {
      return readInternal();
    },

    async write(input: AgyCustomEndpointWriteInput): Promise<AgyCustomEndpointReading> {
      const endpoint = normalizeAgyCustomEndpointConfig(input.endpoint);
      const secretFile = secretFileFor(targets, endpoint, homeDir);
      if (input.secret !== undefined) {
        if (typeof input.secret !== 'string') {
          throw new AppError('secret must be a string', {
            code: 'AGY_ENDPOINT_SECRET_INVALID',
            statusCode: 400,
          });
        }
        const trimmed = input.secret.trim();
        if (trimmed !== '') writeAgyEndpointSecret(secretFile, trimmed);
      }
      const document = { endpoint };
      const written = writeAgyEndpointDocument(targets.settingsPath, document, {
        expectedVersion: input.expectedVersion,
      });
      // PROJECT the agy-facing fields into agy's own file, preserving whatever else it holds.
      // This is what makes a save reach the CLI: agy reads modelProvider/customModels from
      // here, not from the Cloudpit document.
      const agyExisting = readAgyEndpointDocument(targets.agySettingsPath);
      writeAgyEndpointDocument(
        targets.agySettingsPath,
        projectAgyEndpointSettings(agyExisting.document, endpoint),
      );
      const secret = readSecret(endpoint);
      return {
        endpoint,
        secret: secret.reading,
        warnings: secret.warnings,
        version: written.version,
        path: targets.settingsPath,
        agySettingsPath: targets.agySettingsPath,
      };
    },

    async testConnection(): Promise<AgyEndpointConnectionProbe> {
      const reading = readInternal();
      const { endpoint } = reading;
      const secret = readAgyEndpointSecret(secretFileFor(targets, endpoint, homeDir));
      const modelUrl = resolveAgyEndpointModelUrl(endpoint);
      const model = agyModelNameFromUrl(modelUrl);
      const base = endpoint.baseUrl.replace(/\/+$/, '');
      const requestPath = `${base.endsWith('/v1beta') ? base : `${base}/v1beta`}/models/${encodeURIComponent(model)}:generateContent`;
      const startedAt = Date.now();
      const baseAnswer: AgyEndpointConnectionProbe = {
        ok: false,
        model,
        requestPath,
        status: null,
        latencyMs: 0,
        responseText: null,
        error: null,
      };
      if (endpoint.baseUrl === '') {
        return { ...baseAnswer, error: 'endpoint.baseUrl is not configured' };
      }
      if (secret === null) {
        return { ...baseAnswer, error: 'no GEMINI_API_KEY is stored for this endpoint' };
      }
      try {
        const response = await fetchImpl(requestPath, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': secret,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }],
            generationConfig: { maxOutputTokens: 8, temperature: 0 },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const latencyMs = Date.now() - startedAt;
        const text = await response.text();
        if (!response.ok) {
          return {
            ...baseAnswer,
            status: response.status,
            latencyMs,
            error: `endpoint answered HTTP ${response.status}: ${text.slice(0, 300)}`,
          };
        }
        let responseText: string | null = null;
        try {
          const parsed: unknown = JSON.parse(text);
          const candidates = isRecord(parsed) && Array.isArray(parsed.candidates)
            ? parsed.candidates
            : [];
          const first = candidates[0];
          const parts = isRecord(first) && isRecord(first.content) && Array.isArray(first.content.parts)
            ? first.content.parts
            : [];
          const part = parts.find((candidate) => isRecord(candidate) && typeof candidate.text === 'string');
          if (isRecord(part)) responseText = String(part.text).slice(0, 200);
        } catch {
          return { ...baseAnswer, status: response.status, latencyMs, error: 'endpoint answered with non-JSON content' };
        }
        return {
          ok: true,
          model,
          requestPath,
          status: response.status,
          latencyMs,
          responseText,
          error: responseText === null ? 'endpoint answered without a text candidate' : null,
        };
      } catch (failure) {
        return { ...baseAnswer, latencyMs: Date.now() - startedAt, error: errorMessage(failure) };
      }
    },
  };
}
