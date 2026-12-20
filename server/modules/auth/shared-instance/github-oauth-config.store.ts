/**
 * Filesystem half of the Owner-editable GitHub OAuth configuration.
 *
 * The document (`~/.config/cloudpit/github-oauth.json`) carries the non-secret
 * fields and the version an editor sends back; the client secret lives in its own
 * `0600` file under `github.secrets/` and is write-only — it is read here for the
 * OAuth exchange, never returned by a route, log or error.
 *
 * The document read is deliberately non-throwing on malformed JSON: a broken file
 * is reported with `corrupt: true` plus its content-hash version so the Owner can
 * overwrite it from the Web UI with one version-checked save instead of a terminal.
 * Path resolution honours `SHARED_INSTANCE_GITHUB_CONFIG_PATH` for the criterion;
 * the secret path is derived beside the document so a save can never split them.
 */

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  expandHome,
  readSecretFile,
  resolveSettingsPath,
  writeSettingsFileAtomically,
} from '@/shared/settings-file.js';
import { AppError, errorMessage, isRecord } from '@/shared/utils.js';

/** Points the store at a test/alternate document; the secret stays beside it. */
export const GITHUB_OAUTH_CONFIG_PATH_ENV = 'SHARED_INSTANCE_GITHUB_CONFIG_PATH';
/** The version reported for a document that does not exist yet. */
export const MISSING_GITHUB_OAUTH_VERSION = 'missing';
/** The fixed mask a reading reports instead of any stored secret. */
export const GITHUB_OAUTH_SECRET_MASK = '********';

/** The Cloudpit-owned default document; the secret directory is its sibling. */
export function defaultGithubOAuthConfigPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'github-oauth.json');
}

export type GithubOAuthConfigPaths = { readonly configPath: string; readonly secretPath: string };

/** Resolves the document and the secret file together, never independently. */
export function resolveGithubOAuthConfigPaths(options: {
  configPath?: string | null;
  env?: Record<string, string | undefined>;
  homeDir?: string;
} = {}): GithubOAuthConfigPaths {
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  const resolved = resolveSettingsPath({
    settingsPath: options.configPath,
    env,
    envVar: GITHUB_OAUTH_CONFIG_PATH_ENV,
    homeDir,
    defaultPath: defaultGithubOAuthConfigPath,
  });
  const configPath = resolved.filePath ?? defaultGithubOAuthConfigPath(homeDir);
  return {
    configPath,
    secretPath: path.join(path.dirname(configPath), 'github.secrets', 'client-secret.key'),
  };
}

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

/** What one raw read observed; `secret` is internal and never crosses the route. */
export type GithubOAuthConfigRawReading = {
  readonly document: Record<string, unknown>;
  readonly version: string;
  readonly exists: boolean;
  readonly corrupt: boolean;
  readonly clientId: string | null;
  readonly publicOrigin: string | null;
  /** Internal: the stored secret value, or null. Never serialise a reading. */
  readonly secret: string | null;
  readonly warnings: string[];
};

function readRaw(paths: GithubOAuthConfigPaths): { text: string | null; warnings: string[] } {
  try {
    return { text: readFileSync(paths.configPath, 'utf8'), warnings: [] };
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { text: null, warnings: [] };
    throw new AppError(`could not read ${paths.configPath}: ${errorMessage(failure)}`, {
      code: 'GITHUB_OAUTH_CONFIG_READ_FAILED',
      statusCode: 500,
    });
  }
}

/** Reports (never throws) a secret file wider than `600`; the value is still usable. */
function secretModeWarning(secretPath: string): string | null {
  try {
    const mode = statSync(secretPath).mode & 0o777;
    return (mode & 0o077) === 0
      ? null
      : `secret file ${secretPath} has mode ${mode.toString(8)}; 600 is expected because it holds the GitHub client secret`;
  } catch {
    return null;
  }
}

/** Reads the document + secret without throwing on malformed content. */
export function readGithubOAuthConfig(paths: GithubOAuthConfigPaths): GithubOAuthConfigRawReading {
  const { text, warnings } = readRaw(paths);
  const secret = readSecretFile(paths.secretPath, 'GITHUB_OAUTH_SECRET_READ_FAILED');
  const modeWarning = secretModeWarning(paths.secretPath);
  if (modeWarning !== null) warnings.push(modeWarning);
  if (text === null) {
    return { document: {}, version: MISSING_GITHUB_OAUTH_VERSION, exists: false, corrupt: false, clientId: null, publicOrigin: null, secret, warnings };
  }
  const version = sha256Hex(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (failure) {
    warnings.push(`${paths.configPath} is not valid JSON: ${errorMessage(failure)}`);
    return { document: {}, version, exists: true, corrupt: true, clientId: null, publicOrigin: null, secret, warnings };
  }
  if (!isRecord(parsed)) {
    warnings.push(`${paths.configPath} must contain a JSON object`);
    return { document: {}, version, exists: true, corrupt: true, clientId: null, publicOrigin: null, secret, warnings };
  }
  const clientId = typeof parsed.clientId === 'string' && parsed.clientId.trim() !== '' ? parsed.clientId.trim() : null;
  const publicOrigin = typeof parsed.publicOrigin === 'string' && parsed.publicOrigin.trim() !== ''
    ? parsed.publicOrigin.trim().replace(/\/+$/, '')
    : null;
  return { document: parsed, version, exists: true, corrupt: false, clientId, publicOrigin, secret, warnings };
}

function normalizeClientId(value: unknown): string {
  const clientId = typeof value === 'string' ? value.trim() : '';
  if (clientId === '' || clientId.length > 200 || /\s/.test(clientId)) {
    throw new AppError('clientId must be a non-empty GitHub OAuth App client id', {
      code: 'SHARED_INSTANCE_GITHUB_CLIENT_ID_INVALID',
      statusCode: 400,
    });
  }
  return clientId;
}

/** Rejects a public origin with a path/query/hash; returns the normalized origin. */
function normalizePublicOrigin(value: unknown): string {
  let parsed: URL;
  try {
    parsed = new URL(typeof value === 'string' ? value.trim() : '');
  } catch {
    throw new AppError('publicOrigin must be an absolute http(s) URL', {
      code: 'SHARED_INSTANCE_GITHUB_ORIGIN_INVALID',
      statusCode: 400,
    });
  }
  const validProtocol = parsed.protocol === 'https:' || parsed.protocol === 'http:';
  const bareOrigin = parsed.pathname === '/' && parsed.search === '' && parsed.hash === '' && parsed.username === '' && parsed.password === '';
  if (!validProtocol || !bareOrigin) {
    throw new AppError('publicOrigin must be a bare http(s) origin without a path', {
      code: 'SHARED_INSTANCE_GITHUB_ORIGIN_INVALID',
      statusCode: 400,
    });
  }
  return parsed.origin;
}

export type GithubOAuthConfigWrite = {
  readonly clientId: unknown;
  readonly publicOrigin: unknown;
  readonly clientSecret: unknown;
  readonly expectedVersion: unknown;
};

/**
 * Writes the document (and, when supplied, the secret) atomically.
 *
 * A version mismatch is `409 VERSION_CONFLICT` before any byte is written. A
 * changed clientId needs its own clientSecret because a secret is issued per App;
 * a blank secret otherwise keeps the stored one. Unknown top-level keys are
 * preserved so an operator's hand-added fields survive a Web save.
 */
export function writeGithubOAuthConfig(
  paths: GithubOAuthConfigPaths,
  input: GithubOAuthConfigWrite,
): { version: string } {
  const current = readGithubOAuthConfig(paths);
  const expectedVersion = typeof input.expectedVersion === 'string' ? input.expectedVersion : undefined;
  if (expectedVersion !== undefined && expectedVersion !== current.version) {
    throw new AppError('The GitHub OAuth settings changed since they were read; reload and save again.', {
      code: 'VERSION_CONFLICT',
      statusCode: 409,
      details: { expectedVersion, currentVersion: current.version },
    });
  }
  const clientId = normalizeClientId(input.clientId);
  const publicOrigin = normalizePublicOrigin(input.publicOrigin);
  const providedSecret = typeof input.clientSecret === 'string' ? input.clientSecret.trim() : '';
  const storedSecret = current.secret;
  const clientIdChanged = current.clientId !== null && current.clientId !== clientId;
  if (providedSecret === '' && (storedSecret === null || clientIdChanged)) {
    throw new AppError('A clientSecret is required for a new GitHub OAuth App.', {
      code: 'SHARED_INSTANCE_GITHUB_SECRET_REQUIRED',
      statusCode: 400,
    });
  }
  const document = { ...(current.corrupt ? {} : current.document), clientId, publicOrigin };
  const serialized = `${JSON.stringify(document, null, 2)}\n`;
  try {
    writeSettingsFileAtomically(paths.configPath, serialized, { mode: 0o600 });
    if (providedSecret !== '') writeSettingsFileAtomically(paths.secretPath, providedSecret, { mode: 0o600 });
  } catch (failure) {
    throw new AppError(`could not write ${paths.configPath}: ${errorMessage(failure)}`, {
      code: 'GITHUB_OAUTH_CONFIG_WRITE_FAILED',
      statusCode: 500,
    });
  }
  return { version: sha256Hex(serialized) };
}
