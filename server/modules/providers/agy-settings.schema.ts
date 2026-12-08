/**
 * agy service profiles — the vocabulary, the validation and the reading shape.
 *
 * WHY THIS FILE EXISTS. agy 1.5.26 has three DIFFERENT authentication routes and the
 * Settings page must never conflate them:
 *
 *   1. Google Official — agy's own native auth (`oauth-personal` / `oauth-business` /
 *      `gemini-api-key` credentials that agy already stores). The profile is IMPLICIT:
 *      it is always present in a reading and never stored in this document because
 *      there is nothing for the operator to fill in.
 *   2. Gemini-compatible endpoint — the LEGACY single route this settings surface used
 *      to edit (`GOOGLE_GEMINI_BASE_URL` + `GEMINI_API_KEY`, projected into agy's own
 *      `settings.json`). A legacy document is migrated into a named profile of kind
 *      `gemini-compatible` so it stays visible and distinguishable instead of being
 *      silently rewritten as an ACP gateway.
 *   3. ACP gateway — agy's native `authenticate({methodId: "gateway"})` route, which
 *      needs a base URL, the ONE measured wire protocol `openai`, and a write-only
 *      secret (`AGY_LLM_GATEWAY_URL` / `AGY_LLM_GATEWAY_API_KEY` /
 *      `AGY_LLM_GATEWAY_WIRE_PROTOCOL`). The launch/authentication work is a separate
 *      task; this file only persists and validates the profile.
 *
 * SECRETS ARE WRITE-ONLY. A profile reading carries `{ set, source, masked }` and never
 * the value; the value only ever lands in a `0600` secret file. Unknown fields are a
 * 400, never a silent drop, and a malformed field names itself.
 *
 * AC-394: this module must NOT import `@/modules/settings` (the settings barrel imports
 * the mcp-gateway, which imports this providers module — that would close the provider/
 * settings/gateway directory cycle). The one legacy path/env literal is therefore
 * restated here rather than imported.
 *
 * Consumers: `agy-settings-store.ts` (bytes), `agy-settings-service.ts` (the source and
 * the transport validation), `agy-settings-routes.ts`, `agy.module.ts` and the criteria.
 */
import { AppError, isRecord } from '@/shared/utils.js';

/** The reserved id of the implicit Google Official profile; never storable. */
export const AGY_GOOGLE_OFFICIAL_PROFILE_ID = 'google-official';

/** The label the implicit profile reads back with. */
export const AGY_GOOGLE_OFFICIAL_PROFILE_LABEL = 'Google Official';

/** The fixed mask a secret reading carries; deliberately not derived from the value. */
export const AGY_SECRET_MASK = '••••••';

/** The measured ACP gateway wire protocol (agy 1.5.26; `genai` answers 400). */
export const AGY_GATEWAY_WIRE_PROTOCOL = 'openai' as const;

/** The legacy Gemini-compatible route's wire grammar (no ACP wire protocol is involved). */
export const AGY_GEMINI_COMPATIBLE_WIRE_PROTOCOL = 'gemini' as const;

export type AgyGatewayWireProtocol = typeof AGY_GATEWAY_WIRE_PROTOCOL;
export type AgyGeminiWireProtocol = typeof AGY_GEMINI_COMPATIBLE_WIRE_PROTOCOL;
export type AgyServiceProfileWireProtocol = AgyGatewayWireProtocol | AgyGeminiWireProtocol;

/** A storable profile is either the legacy route or an ACP gateway; Google is implicit. */
export type AgyStoredProfileKind = 'gemini-compatible' | 'gateway';

/** The three routes a reading distinguishes. */
export type AgyServiceProfileAuthMethod = 'google-native' | 'gemini-api-key' | 'gateway-acp';

/**
 * The configured state of one profile. `native` is Google Official's own auth state;
 * `missing-secret` names a base URL without its write-only key, never a key value.
 */
export type AgyServiceProfileAuthState = 'native' | 'configured' | 'missing-secret' | 'unconfigured';

/**
 * The child-process environment names a launch would inject for one route. Empty for
 * Google Official, which authenticates natively. Keeping the names as DATA (rather than
 * a branch in the launch writer) is what keeps the legacy route and the ACP gateway
 * distinguishable at the type level.
 */
export type AgyServiceProfileEnvironment = {
  baseUrlEnvironment?: string;
  secretEnvironment?: string;
  wireProtocolEnvironment?: string;
};

/** One profile as it is stored in the Cloudpit document (Google Official is never stored). */
export type AgyStoredServiceProfile = {
  id: string;
  label: string;
  kind: AgyStoredProfileKind;
  enabled: boolean;
  baseUrl: string;
  wireProtocol: AgyServiceProfileWireProtocol;
  /** Explicit secret path; the empty string means `<document dir>/agy.secrets/<id>.key`. */
  secretFile: string;
  /** Preserved legacy model-selection fields; only meaningful for `gemini-compatible`. */
  modelProvider: string;
  modelName: string;
  customModels: Record<string, unknown>;
};

/** The write-only secret's read-back. The value itself is never part of this shape. */
export type AgyProfileSecretReading = {
  set: boolean;
  source: 'file' | 'none';
  masked: string;
};

/** One profile as the Settings API reports it. */
export type AgyServiceProfileReading = {
  id: string;
  kind: 'google-official' | AgyStoredProfileKind;
  label: string;
  enabled: boolean;
  /** Null for Google Official, which is not configured through a URL. */
  baseUrl: string | null;
  /** Null for Google Official, which does not speak a gateway wire protocol. */
  wireProtocol: AgyServiceProfileWireProtocol | null;
  /** The explicit secret path; the empty string means the default `<id>.key`. */
  secretFile: string | null;
  auth: {
    method: AgyServiceProfileAuthMethod;
    state: AgyServiceProfileAuthState;
  };
  secret: AgyProfileSecretReading;
  environment: AgyServiceProfileEnvironment;
  /** Legacy model-selection fields; non-null only for a `gemini-compatible` profile. */
  modelProvider: string | null;
  modelName: string | null;
  customModels: Record<string, unknown> | null;
  /** True when this profile was synthesised from the legacy single-endpoint document. */
  legacy: boolean;
  warnings: string[];
};

/** One full reading: the profiles, the revision a save must echo, and the two paths. */
export type AgyServiceProfilesReading = {
  serviceProfiles: AgyServiceProfileReading[];
  revision: string;
  /** The Cloudpit-owned document. */
  path: string;
  /** The legacy single-endpoint document the migration reads (never written here). */
  legacyPath: string;
  warnings: string[];
};

/** The family of env names one profile's launch route owns. */
export function agyProfileEnvironment(kind: 'google-official' | AgyStoredProfileKind): AgyServiceProfileEnvironment {
  if (kind === 'google-official') return {};
  if (kind === 'gemini-compatible') {
    // The legacy route: exactly the pair the existing agy-custom-endpoint source owns.
    return {
      baseUrlEnvironment: 'GOOGLE_GEMINI_BASE_URL',
      secretEnvironment: 'GEMINI_API_KEY',
    };
  }
  return {
    baseUrlEnvironment: 'AGY_LLM_GATEWAY_URL',
    secretEnvironment: 'AGY_LLM_GATEWAY_API_KEY',
    wireProtocolEnvironment: 'AGY_LLM_GATEWAY_WIRE_PROTOCOL',
  };
}

/** The auth route each profile kind uses; the UI and the reading share this one table. */
export function agyProfileAuthMethod(
  kind: 'google-official' | AgyStoredProfileKind,
): AgyServiceProfileAuthMethod {
  if (kind === 'google-official') return 'google-native';
  if (kind === 'gemini-compatible') return 'gemini-api-key';
  return 'gateway-acp';
}

/** The implicit Google Official profile: always first in a reading, never storable. */
export function agyGoogleOfficialProfile(): AgyServiceProfileReading {
  return {
    id: AGY_GOOGLE_OFFICIAL_PROFILE_ID,
    kind: 'google-official',
    label: AGY_GOOGLE_OFFICIAL_PROFILE_LABEL,
    enabled: true,
    baseUrl: null,
    wireProtocol: null,
    secretFile: null,
    auth: { method: 'google-native', state: 'native' },
    secret: { set: false, source: 'none', masked: AGY_SECRET_MASK },
    environment: agyProfileEnvironment('google-official'),
    modelProvider: null,
    modelName: null,
    customModels: null,
    legacy: false,
    warnings: [],
  };
}

function optionalString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function requiredString(value: unknown, field: string, code: string): string {
  const normalized = optionalString(value);
  if (normalized === '') {
    throw new AppError(`${field} is required`, { code, statusCode: 400 });
  }
  return normalized;
}

const PROFILE_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

const COMMON_PROFILE_FIELDS = [
  'baseUrl',
  'enabled',
  'id',
  'kind',
  'label',
  'secretFile',
  'wireProtocol',
] as const;

const LEGACY_PROFILE_FIELDS = ['customModels', 'modelName', 'modelProvider'] as const;

function assertBaseUrl(baseUrl: string, enabled: boolean): void {
  if (baseUrl === '') {
    if (enabled) {
      throw new AppError('serviceProfiles[].baseUrl is required when the profile is enabled', {
        code: 'AGY_PROFILE_BASE_URL_REQUIRED',
        statusCode: 400,
      });
    }
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new AppError('serviceProfiles[].baseUrl must be an absolute http(s) URL', {
      code: 'AGY_PROFILE_BASE_URL_INVALID',
      statusCode: 400,
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('serviceProfiles[].baseUrl must be an absolute http(s) URL', {
      code: 'AGY_PROFILE_BASE_URL_INVALID',
      statusCode: 400,
    });
  }
}

function assertWireProtocol(kind: AgyStoredProfileKind, wireProtocol: string): AgyServiceProfileWireProtocol {
  if (wireProtocol === '') {
    throw new AppError('serviceProfiles[].wireProtocol is required', {
      code: 'AGY_PROFILE_WIRE_PROTOCOL_REQUIRED',
      statusCode: 400,
    });
  }
  // The measured ACP gateway dialect is `openai`; `genai` answers 400, and any other
  // string is refused here rather than at launch time.
  if (kind === 'gateway' && wireProtocol !== AGY_GATEWAY_WIRE_PROTOCOL) {
    throw new AppError(
      `serviceProfiles[].wireProtocol must be "${AGY_GATEWAY_WIRE_PROTOCOL}" for an ACP gateway profile`,
      { code: 'AGY_PROFILE_WIRE_PROTOCOL_INVALID', statusCode: 400, details: { wireProtocol } },
    );
  }
  if (kind === 'gemini-compatible' && wireProtocol !== AGY_GEMINI_COMPATIBLE_WIRE_PROTOCOL) {
    throw new AppError(
      `serviceProfiles[].wireProtocol must be "${AGY_GEMINI_COMPATIBLE_WIRE_PROTOCOL}" for a legacy Gemini-compatible profile`,
      { code: 'AGY_PROFILE_WIRE_PROTOCOL_INVALID', statusCode: 400, details: { wireProtocol } },
    );
  }
  return wireProtocol as AgyServiceProfileWireProtocol;
}

/**
 * Validates one storable profile. `reservedIds` keeps the implicit Google Official id out
 * of the document; every malformed field is a 400 naming its path.
 */
export function normalizeStoredAgyServiceProfile(raw: unknown): AgyStoredServiceProfile {
  if (!isRecord(raw)) {
    throw new AppError('serviceProfiles[] must be an object', {
      code: 'AGY_PROFILE_INVALID',
      statusCode: 400,
    });
  }
  const kind = optionalString(raw.kind);
  if (kind !== 'gateway' && kind !== 'gemini-compatible') {
    throw new AppError(
      'serviceProfiles[].kind must be "gateway" or "gemini-compatible"; Google Official is implicit and cannot be stored',
      { code: 'AGY_PROFILE_KIND_INVALID', statusCode: 400, details: { kind } },
    );
  }
  const id = requiredString(raw.id, 'serviceProfiles[].id', 'AGY_PROFILE_ID_REQUIRED');
  if (id === AGY_GOOGLE_OFFICIAL_PROFILE_ID) {
    throw new AppError(
      `"${AGY_GOOGLE_OFFICIAL_PROFILE_ID}" is reserved for the implicit Google Official profile`,
      { code: 'AGY_PROFILE_ID_RESERVED', statusCode: 400 },
    );
  }
  if (!PROFILE_ID_PATTERN.test(id)) {
    throw new AppError(
      'serviceProfiles[].id may contain only letters, digits, dot, underscore and dash',
      { code: 'AGY_PROFILE_ID_INVALID', statusCode: 400 },
    );
  }
  const allowed = kind === 'gemini-compatible'
    ? new Set<string>([...COMMON_PROFILE_FIELDS, ...LEGACY_PROFILE_FIELDS])
    : new Set<string>(COMMON_PROFILE_FIELDS);
  const unknown = Object.keys(raw).filter((field) => !allowed.has(field));
  if (unknown.length > 0) {
    throw new AppError(`serviceProfiles[] carries unknown field(s): ${unknown.join(', ')}`, {
      code: 'AGY_PROFILE_UNKNOWN_FIELD',
      statusCode: 400,
      details: { fields: unknown },
    });
  }
  const enabled = raw.enabled === undefined ? true : raw.enabled;
  if (typeof enabled !== 'boolean') {
    throw new AppError('serviceProfiles[].enabled must be a boolean', {
      code: 'AGY_PROFILE_ENABLED_INVALID',
      statusCode: 400,
    });
  }
  const baseUrl = optionalString(raw.baseUrl);
  assertBaseUrl(baseUrl, enabled);
  const wireProtocol = assertWireProtocol(kind, optionalString(raw.wireProtocol));
  const customModels: Record<string, unknown> = {};
  if (kind === 'gemini-compatible' && raw.customModels !== undefined) {
    if (!isRecord(raw.customModels)) {
      throw new AppError('serviceProfiles[].customModels must be an object', {
        code: 'AGY_PROFILE_CUSTOM_MODELS_INVALID',
        statusCode: 400,
      });
    }
    for (const [key, value] of Object.entries(raw.customModels)) {
      if (key.trim() === '') {
        throw new AppError('serviceProfiles[].customModels keys must be non-empty', {
          code: 'AGY_PROFILE_CUSTOM_MODELS_INVALID',
          statusCode: 400,
        });
      }
      customModels[key] = value;
    }
  }
  return {
    id,
    label: optionalString(raw.label) || id,
    kind,
    enabled,
    baseUrl,
    wireProtocol,
    secretFile: optionalString(raw.secretFile),
    modelProvider: kind === 'gemini-compatible' ? optionalString(raw.modelProvider) || 'gemini' : '',
    modelName: kind === 'gemini-compatible' ? optionalString(raw.modelName) : '',
    customModels,
  };
}

/** Validates the whole stored list: an array, unique ids, every entry validated. */
export function normalizeStoredAgyServiceProfiles(raw: unknown): AgyStoredServiceProfile[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new AppError('serviceProfiles must be an array', {
      code: 'AGY_PROFILES_INVALID',
      statusCode: 400,
    });
  }
  const seen = new Set<string>();
  return raw.map((entry) => {
    const profile = normalizeStoredAgyServiceProfile(entry);
    if (seen.has(profile.id)) {
      throw new AppError(`serviceProfiles[].id "${profile.id}" is duplicated`, {
        code: 'AGY_PROFILE_ID_DUPLICATE',
        statusCode: 400,
        details: { id: profile.id },
      });
    }
    seen.add(profile.id);
    return profile;
  });
}

/** Whether a stored profile has everything its route needs (base URL + stored secret). */
export function agyProfileAuthState(
  profile: Pick<AgyStoredServiceProfile, 'enabled' | 'baseUrl'>,
  secretSet: boolean,
): AgyServiceProfileAuthState {
  if (!profile.enabled || profile.baseUrl === '') return 'unconfigured';
  return secretSet ? 'configured' : 'missing-secret';
}

/** Builds one non-Google profile reading from a stored profile and its secret state. */
export function agyStoredProfileReading(
  profile: AgyStoredServiceProfile,
  secret: AgyProfileSecretReading,
  options: { legacy: boolean; warnings?: string[] },
): AgyServiceProfileReading {
  return {
    id: profile.id,
    kind: profile.kind,
    label: profile.label,
    enabled: profile.enabled,
    baseUrl: profile.baseUrl,
    wireProtocol: profile.wireProtocol,
    secretFile: profile.secretFile,
    auth: {
      method: agyProfileAuthMethod(profile.kind),
      state: agyProfileAuthState(profile, secret.set),
    },
    secret,
    environment: agyProfileEnvironment(profile.kind),
    modelProvider: profile.kind === 'gemini-compatible' ? profile.modelProvider : null,
    modelName: profile.kind === 'gemini-compatible' ? profile.modelName : null,
    customModels: profile.kind === 'gemini-compatible' ? { ...profile.customModels } : null,
    legacy: options.legacy,
    warnings: options.warnings ?? [],
  };
}

/**
 * The storable fields of one write, in document order. The implicit Google Official
 * profile is refused: it is reported, never saved.
 */
export const AGY_SERVICE_PROFILE_WRITE_FIELDS = [
  'baseUrl',
  'customModels',
  'enabled',
  'id',
  'kind',
  'label',
  'modelName',
  'modelProvider',
  'secretFile',
  'wireProtocol',
] as const;
