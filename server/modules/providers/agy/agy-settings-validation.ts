/**
 * Write-side validation for the named agy service profiles.
 *
 * One storable profile, and the list of them, are validated here and nowhere else: the
 * transport (a save body) and the stored document are the SAME shape, so one validator
 * serves both and a hand-edited file is caught on read rather than at launch.
 *
 * Every refusal is a 400 that NAMES its path (`serviceProfiles[].baseUrl`) and its error
 * code; an unknown field is refused rather than silently dropped, because a client that
 * spelled a field wrong would otherwise believe it was saved. Google Official is refused as
 * a stored id: it is reported, never persisted.
 *
 * `readAgyProfilePreviousId` is the one REQUEST-ONLY field: `previousId` names the id a
 * renamed profile used to have, so the save can move its key file. It is deliberately absent
 * from `AGY_SERVICE_PROFILE_WRITE_FIELDS` — the stored document must never carry it.
 *
 * Consumers: `agy-settings-service.ts` (a save, and a document read).
 */
import { AppError, isRecord } from '@/shared/utils.js';

import {
  AGY_GATEWAY_WIRE_PROTOCOL,
  AGY_GEMINI_COMPATIBLE_WIRE_PROTOCOL,
  AGY_GOOGLE_OFFICIAL_PROFILE_ID,
  type AgyServiceProfileWireProtocol,
  type AgyStoredProfileKind,
  type AgyStoredServiceProfile,
} from './agy-settings.schema.js';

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
  'previousId',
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

/**
 * The id a save says this profile used to have, or null.
 *
 * A rename is a legitimate edit of a profile the operator already configured: the id names
 * the default secret file (`<id>.key`), so the rename alone would orphan the stored key and
 * the profile would read back as `missing-secret`. The caller sends `previousId` alongside
 * the new id and the save moves the bytes. It is a REQUEST field only — the stored document
 * never carries it, or the next save would try to migrate from an id that no longer exists.
 */
export function readAgyProfilePreviousId(raw: unknown): string | null {
  if (!isRecord(raw) || raw.previousId === undefined) {
    return null;
  }
  const previousId = requiredString(raw.previousId, 'serviceProfiles[].previousId', 'AGY_PROFILE_PREVIOUS_ID_REQUIRED');
  if (!PROFILE_ID_PATTERN.test(previousId)) {
    throw new AppError(
      'serviceProfiles[].previousId may contain only letters, digits, dot, underscore and dash',
      { code: 'AGY_PROFILE_PREVIOUS_ID_INVALID', statusCode: 400 },
    );
  }
  return previousId;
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
