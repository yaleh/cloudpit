/**
 * Filesystem I/O for the agy Gemini-compatible custom endpoint.
 *
 * WHY THE FILE LIVES HERE. The endpoint is configured through Settings, but agy itself reads
 * two surfaces: its own `settings.json` (the `modelProvider` / `customModelsConfig.customModels`
 * / `modelName` block) and the process environment (`GEMINI_API_KEY`,
 * `GOOGLE_GEMINI_BASE_URL`). This store owns the bytes for both: the Cloudpit-owned document
 * is the source of truth, and every save PROJECTS the agy-facing fields into agy's own
 * settings file while preserving whatever else that file carries (model, trustedWorkspaces,
 * …). The launch reader in `providers/list/agy/host/agy-resident-launch.ts` reads the
 * Cloudpit-owned document at spawn time and injects the environment pair, so no secret or
 * base URL is ever written into a session row or a command line.
 *
 * SECRETS NEVER ENTER EITHER JSON DOCUMENT. `GEMINI_API_KEY` lives in its own file, created
 * with mode `600`, and the settings read only reports whether one is stored (plus a mask and
 * the source), never the value.
 *
 * Consumers: `agy-custom-endpoint.settings.ts`, the resident launch, and the criteria.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  expandHome,
  resolveSettingsPath,
  writeSettingsFileAtomically,
} from '@/shared/settings-file.js';
import { AppError, errorMessage, isRecord } from '@/shared/utils.js';

/** Names the Cloudpit-owned endpoint document (the source of truth). */
export const AGY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV = 'AGY_CUSTOM_ENDPOINT_SETTINGS_PATH';

/** Names the agy-owned `settings.json` the endpoint fields are projected into. */
export const AGY_SETTINGS_PATH_ENV = 'AGY_SETTINGS_PATH';

/** The version reported for a document that does not exist yet (a first write creates it). */
export const MISSING_AGY_ENDPOINT_VERSION = 'missing';

/** The Cloudpit-owned default; the agy-facing file keeps agy's own default location. */
export function defaultAgyCustomEndpointSettingsPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'agy-custom-endpoint.json');
}

/** agy's own settings file — the one the CLI reads for `modelProvider` and custom models. */
export function defaultAgySettingsPath(homeDir: string): string {
  return path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json');
}

/** The two files one save touches, resolved together so they can never drift apart. */
export type AgyCustomEndpointTargets = {
  /** The Cloudpit-owned document (source of truth). */
  settingsPath: string;
  /** The agy-owned `settings.json` the agy-facing fields are projected into. */
  agySettingsPath: string;
  /** The directory a default secret file lives under. */
  secretsDir: string;
};

/**
 * Resolves both files: an explicit path, then the named environment entry, then the shipped
 * location. Consumers: the source, the resident launch (settings path only) and the criteria.
 */
export function resolveAgyCustomEndpointTargets(
  options: {
    settingsPath?: string | null;
    agySettingsPath?: string | null;
    env?: Record<string, string | undefined>;
    homeDir?: string | undefined;
  } = {},
): AgyCustomEndpointTargets {
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  const settings = resolveSettingsPath({
    settingsPath: options.settingsPath,
    env,
    envVar: AGY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV,
    homeDir,
    defaultPath: defaultAgyCustomEndpointSettingsPath,
  });
  const agySettings = options.agySettingsPath === undefined
    ? (typeof env[AGY_SETTINGS_PATH_ENV] === 'string' && env[AGY_SETTINGS_PATH_ENV].trim() !== ''
      ? expandHome(env[AGY_SETTINGS_PATH_ENV].trim(), homeDir)
      : defaultAgySettingsPath(homeDir))
    : options.agySettingsPath === null
      ? defaultAgySettingsPath(homeDir)
      : expandHome(options.agySettingsPath, homeDir);
  const settingsPath = settings.filePath ?? defaultAgyCustomEndpointSettingsPath(homeDir);
  return {
    settingsPath,
    agySettingsPath: agySettings,
    secretsDir: path.join(path.dirname(settingsPath), 'agy.secrets'),
  };
}

/** One raw read: the parsed document, its content hash, and whether the file was present. */
export type AgyEndpointDocumentReading = {
  document: Record<string, unknown>;
  version: string;
  exists: boolean;
};

function versionOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Reads one JSON object file. A missing file is the ordinary "not configured" state; a
 * malformed one is a visible error, never silently treated as empty.
 */
export function readAgyEndpointDocument(filePath: string): AgyEndpointDocumentReading {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { document: {}, version: MISSING_AGY_ENDPOINT_VERSION, exists: false };
    }
    throw new AppError(`could not read ${filePath}: ${errorMessage(failure)}`, {
      code: 'AGY_ENDPOINT_SETTINGS_READ_FAILED',
      statusCode: 500,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (failure) {
    throw new AppError(`${filePath} is not valid JSON: ${errorMessage(failure)}`, {
      code: 'AGY_ENDPOINT_SETTINGS_INVALID_JSON',
      statusCode: 500,
    });
  }
  if (!isRecord(parsed)) {
    throw new AppError(`${filePath} must contain a JSON object`, {
      code: 'AGY_ENDPOINT_SETTINGS_INVALID_JSON',
      statusCode: 500,
    });
  }
  return { document: parsed, version: versionOf(text), exists: true };
}

/**
 * Replaces one JSON document after proving the caller edited the version it read. The
 * replace is atomic and mode `600`: the Cloudpit document names a secret file, and agy's own
 * file is written narrow too so a settings read can never widen the secret surface.
 */
export function writeAgyEndpointDocument(
  filePath: string,
  document: Record<string, unknown>,
  options: { expectedVersion?: string | undefined; versionPath?: string | undefined } = {},
): { version: string } {
  if (options.expectedVersion !== undefined) {
    const sourcePath = options.versionPath ?? filePath;
    const current = readAgyEndpointDocument(sourcePath);
    if (current.version !== options.expectedVersion) {
      throw new AppError('The agy custom endpoint settings changed since they were read; reload and save again.', {
        code: 'VERSION_CONFLICT',
        statusCode: 409,
        details: { expectedVersion: options.expectedVersion, currentVersion: current.version },
      });
    }
  }
  const serialized = `${JSON.stringify(document, null, 2)}\n`;
  try {
    writeSettingsFileAtomically(filePath, serialized, { mode: 0o600 });
  } catch (failure) {
    throw new AppError(`could not write ${filePath}: ${errorMessage(failure)}`, {
      code: 'AGY_ENDPOINT_SETTINGS_WRITE_FAILED',
      statusCode: 500,
    });
  }
  return { version: versionOf(serialized) };
}

/** What one secret-file read observed: the value, or null when none is stored. */
export function readAgyEndpointSecret(secretFile: string): string | null {
  try {
    const secret = readFileSync(secretFile, 'utf8').trim();
    return secret === '' ? null : secret;
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return null;
    }
    throw new AppError(`could not read secret file ${secretFile}: ${errorMessage(failure)}`, {
      code: 'AGY_ENDPOINT_SECRET_READ_FAILED',
      statusCode: 500,
    });
  }
}

/**
 * Writes a secret into its own file, atomically and mode `600`. Used only when the settings
 * API is handed a write-only secret; the value never enters either JSON document.
 */
export function writeAgyEndpointSecret(secretFile: string, secret: string): void {
  try {
    writeSettingsFileAtomically(secretFile, secret, { mode: 0o600 });
  } catch (failure) {
    throw new AppError(`could not write secret file ${secretFile}: ${errorMessage(failure)}`, {
      code: 'AGY_ENDPOINT_SECRET_WRITE_FAILED',
      statusCode: 500,
    });
  }
}

/**
 * Reports (never throws) whether a secret file is wider than `600`. The runtime still reads
 * it — refusing would turn a permissions typo into a dead endpoint — but the reading names
 * the problem so it can be fixed.
 */
export function agySecretFileModeWarning(secretFile: string): string | null {
  try {
    const mode = statSync(secretFile).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      return `secret file ${secretFile} has mode ${mode.toString(8)}; 600 is expected because it holds GEMINI_API_KEY`;
    }
  } catch {
    // The read path already reports a missing file with its own, more useful message.
  }
  return null;
}
