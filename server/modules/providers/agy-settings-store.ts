/**
 * Where the agy service-profile bytes live, and the document I/O over them.
 *
 * WHY THE FILE LIVES HERE. The Settings page writes ONE Cloudpit-owned document
 * (`~/.config/cloudpit/agy.settings.json`) that lists the storable profiles. Each profile's
 * secret is a separate `0600` file under `<document dir>/agy.secrets/<id>.key` — the same
 * directory and naming the legacy Gemini-compatible endpoint already used, so a migration
 * finds the existing key without moving bytes.
 *
 * THIS FILE OWNS PATHS AND DOCUMENTS ONLY. The key files' bytes live in
 * `agy-settings-secrets.ts`, and the legacy endpoint reading in `agy-settings-legacy.ts`;
 * both are named here because this is the file that resolves the targets they operate on.
 *
 * REVISION / CAS. A read reports the sha256 of the exact bytes it parsed. A save must echo
 * that revision back; a stale one is a readable 409 and the document is untouched. The first
 * save proves the revision `missing`, exactly like the legacy endpoint's `version`.
 *
 * LEGACY COMPATIBILITY. The previous single-endpoint document
 * (`agy-custom-endpoint.json`, `{ endpoint: {...} }`) is READ here and never rewritten. The
 * service turns it into a `gemini-compatible` profile so the operator sees what is actually
 * configured, and the first profiles save migrates it into the new document. It is NOT
 * turned into an ACP gateway: `GOOGLE_GEMINI_BASE_URL` / `GEMINI_API_KEY` is a different
 * route from `AGY_LLM_GATEWAY_*` / `authenticate({methodId:"gateway"})`.
 *
 * AC-394: the legacy path and env name are restated here rather than imported from
 * `modules/settings`, because a providers → settings import would close the
 * providers/settings/mcp-gateway directory cycle. The strings are protocol, not ownership:
 * the legacy source in `modules/settings` keeps its own copy for its own route.
 *
 * SECRETS NEVER ENTER EITHER JSON DOCUMENT. Every secret write is atomic with mode `0600`.
 *
 * Consumers: `agy-settings-service.ts`, the criteria and (later) the resident launch.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expandHome, resolveSettingsPath, writeSettingsFileAtomically } from '@/shared/settings-file.js';
import { AppError, errorMessage, isRecord } from '@/shared/utils.js';

/** Names the Cloudpit-owned service-profiles document. */
export const AGY_SERVICE_PROFILES_SETTINGS_PATH_ENV = 'AGY_SERVICE_PROFILES_SETTINGS_PATH';

/**
 * Names the legacy single-endpoint document. The literal is deliberately NOT imported from
 * `modules/settings` (see the AC-394 note above); it is the same string that source uses.
 */
export const AGY_LEGACY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV = 'AGY_CUSTOM_ENDPOINT_SETTINGS_PATH';

/** The revision reported for a document that does not exist yet (a first write creates it). */
export const MISSING_AGY_PROFILES_REVISION = 'missing';

/** The Cloudpit-owned default document. */
export function defaultAgyServiceProfilesSettingsPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'agy.settings.json');
}

/** The legacy single-endpoint document, read for compatibility only. */
export function defaultLegacyAgyEndpointSettingsPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'agy-custom-endpoint.json');
}

/** The files one read/write touches, resolved together so they cannot drift apart. */
export type AgySettingsTargets = {
  settingsPath: string;
  legacySettingsPath: string;
  secretsDir: string;
};

/** Resolves the new document, the legacy document and the secret directory. */
export function resolveAgySettingsTargets(
  options: {
    settingsPath?: string | null;
    legacySettingsPath?: string | null;
    env?: Record<string, string | undefined>;
    homeDir?: string | undefined;
  } = {},
): AgySettingsTargets {
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  const settings = resolveSettingsPath({
    settingsPath: options.settingsPath,
    env,
    envVar: AGY_SERVICE_PROFILES_SETTINGS_PATH_ENV,
    homeDir,
    defaultPath: defaultAgyServiceProfilesSettingsPath,
  });
  const legacySettingsPath = options.legacySettingsPath === undefined
    ? (typeof env[AGY_LEGACY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV] === 'string'
      && env[AGY_LEGACY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV].trim() !== ''
      ? expandHome(env[AGY_LEGACY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV].trim(), homeDir)
      : defaultLegacyAgyEndpointSettingsPath(homeDir))
    : options.legacySettingsPath === null
      ? defaultLegacyAgyEndpointSettingsPath(homeDir)
      : expandHome(options.legacySettingsPath, homeDir);
  const settingsPath = settings.filePath ?? defaultAgyServiceProfilesSettingsPath(homeDir);
  return {
    settingsPath,
    legacySettingsPath,
    secretsDir: path.join(path.dirname(settingsPath), 'agy.secrets'),
  };
}

/** The secret file one profile uses; an explicit path wins over the default. */
export function agyProfileSecretFile(
  targets: AgySettingsTargets,
  profile: { id: string; secretFile: string },
  homeDir: string,
): string {
  if (profile.secretFile === '') {
    return path.join(targets.secretsDir, `${profile.id}.key`);
  }
  return expandHome(profile.secretFile, homeDir);
}

/** One raw document read: the parsed object, its byte hash, and whether it was present. */
export type AgySettingsDocumentReading = {
  document: Record<string, unknown>;
  revision: string;
  exists: boolean;
};

function revisionOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Reads one JSON object file. A missing file is the ordinary "not configured yet" state; a
 * malformed one is a visible error, never silently treated as empty.
 */
export function readAgySettingsDocument(filePath: string): AgySettingsDocumentReading {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { document: {}, revision: MISSING_AGY_PROFILES_REVISION, exists: false };
    }
    throw new AppError(`could not read ${filePath}: ${errorMessage(failure)}`, {
      code: 'AGY_PROFILES_SETTINGS_READ_FAILED',
      statusCode: 500,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (failure) {
    throw new AppError(`${filePath} is not valid JSON: ${errorMessage(failure)}`, {
      code: 'AGY_PROFILES_SETTINGS_INVALID_JSON',
      statusCode: 500,
    });
  }
  if (!isRecord(parsed)) {
    throw new AppError(`${filePath} must contain a JSON object`, {
      code: 'AGY_PROFILES_SETTINGS_INVALID_JSON',
      statusCode: 500,
    });
  }
  return { document: parsed, revision: revisionOf(text), exists: true };
}

/**
 * Replaces the document after proving the caller edited the revision it read. The replace is
 * atomic and mode `0600`: the document names secret files and sits next to them.
 */
export function writeAgySettingsDocument(
  filePath: string,
  document: Record<string, unknown>,
  options: { expectedRevision: string },
): { revision: string } {
  const current = readAgySettingsDocument(filePath);
  if (current.revision !== options.expectedRevision) {
    throw new AppError(
      'The agy service profiles changed since they were read; reload and save again.',
      {
        code: 'REVISION_CONFLICT',
        statusCode: 409,
        details: {
          expectedRevision: options.expectedRevision,
          currentRevision: current.revision,
        },
      },
    );
  }
  const serialized = `${JSON.stringify(document, null, 2)}\n`;
  try {
    writeSettingsFileAtomically(filePath, serialized, { mode: 0o600 });
  } catch (failure) {
    throw new AppError(`could not write ${filePath}: ${errorMessage(failure)}`, {
      code: 'AGY_PROFILES_SETTINGS_WRITE_FAILED',
      statusCode: 500,
    });
  }
  return { revision: revisionOf(serialized) };
}
