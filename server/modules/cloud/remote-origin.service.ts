/**
 * The instance's public origin and the remote-access boot posture.
 *
 * Remote access is the Cloudpit tunnel entry (`https://<slug>.cloudpit.dev`
 * through cloudflared). The provisioned origin must survive a restart and be
 * visible to the MCP OAuth documents, which latch `PUBLIC_BASE_URL` while their
 * gate evaluates. This module owns the persisted record (`<data dir>/remote-access.json`,
 * 0600, atomic), its boot application, and the posture: `TRUST_PROXY=1` (the
 * tunnel forwards `CF-Connecting-IP`) and a loopback-only listener (the tunnel,
 * not the LAN, is the exposure surface). `server/index.ts` applies the record
 * BEFORE the composition root's imports evaluate.
 *
 * LEAF DISCIPLINE: `server/modules/cloud` is a new module directory, so AC-394
 * requires it to be a leaf (imports only `server/shared/**` and node builtins;
 * no other `server/modules/**` directory imports it).
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { defaultCloudpitDataRoot } from '@/shared/data-root.js';
import { expandHome, writeSettingsFileAtomically } from '@/shared/settings-file.js';
import { AppError, errorMessage, isRecord } from '@/shared/utils.js';

/** The loopback address the HTTP listener uses while remote access is enabled. */
export const REMOTE_ACCESS_BIND_HOST = '127.0.0.1';

/** The record's file name beside the instance's database. */
export const REMOTE_ACCESS_STORE_FILENAME = 'remote-access.json';

/** The deployment/test escape hatch naming the store outright (its only env entry). */
export const REMOTE_ACCESS_STORE_ENV = 'CLOUDPIT_REMOTE_ACCESS_PATH';

/** The persisted remote-access state, as read back at boot. */
export type RemoteAccessRecord = {
  enabled: boolean;
  /** Kept after a disable so the provisioned origin can be shown again. */
  publicOrigin: string | null;
};

/** The shipped reading: remote access off, no origin. */
export const DEFAULT_REMOTE_ACCESS_RECORD: RemoteAccessRecord = {
  enabled: false,
  publicOrigin: null,
};

/**
 * Validates and normalises the public origin the OAuth documents advertise.
 * Exactly `https://…` (or the development exemptions `http://localhost` /
 * `http://127.0.0.1`) with NO path, query, fragment or credentials: endpoint
 * paths are appended to this value. Trailing slashes drop through `URL.origin`.
 */
export function normalizeRemoteOrigin(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') {
    throw invalidOrigin('The public origin is required to enable remote access.');
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw invalidOrigin(`The public origin "${trimmed}" is not a valid URL.`);
  }

  const hasExtraParts =
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.pathname !== '/';
  if (hasExtraParts) {
    throw invalidOrigin(
      'The public origin must be a bare origin: no path, query, fragment or credentials.',
    );
  }

  const isDevelopmentHttp =
    url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (url.protocol !== 'https:' && !isDevelopmentHttp) {
    throw invalidOrigin(
      'The public origin must be https (http://localhost and http://127.0.0.1 are allowed for development).',
    );
  }

  return url.origin;
}

/** The one user-visible refusal for an origin that cannot be advertised. */
function invalidOrigin(message: string): AppError {
  return new AppError(message, { code: 'REMOTE_ORIGIN_INVALID', statusCode: 400 });
}

const OFF: RemoteAccessRecord = { ...DEFAULT_REMOTE_ACCESS_RECORD };

/** An "off" reading, so every fallback branch names the same state and reasons. */
function offReading(storePath: string, problems: string[] = []): RemoteAccessStoreReading {
  return { path: storePath, record: { ...OFF }, problems };
}

/** The inputs that decide where the record lives; all injectable for a criterion. */
export type RemoteAccessStoreOptions = {
  storePath?: string | undefined;
  dataDir?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  homeDir?: string | undefined;
};

/** Resolves the record's file: an explicit path > the env entry > `<data dir>/remote-access.json`. */
export function resolveRemoteAccessStorePath(options: RemoteAccessStoreOptions = {}): string {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  const named = options.storePath ?? env[REMOTE_ACCESS_STORE_ENV];
  if (typeof named === 'string' && named.trim() !== '') {
    return expandHome(named.trim(), homeDir);
  }
  return path.join(options.dataDir ?? defaultCloudpitDataRoot(homeDir), REMOTE_ACCESS_STORE_FILENAME);
}

/** One reading of the store: the record, resolved defaults, and every fallback reason. */
export type RemoteAccessStoreReading = {
  path: string;
  record: RemoteAccessRecord;
  problems: string[];
};

/**
 * Reads the persisted record. NEVER THROWS: a missing file is the ordinary
 * "remote access is off" state, and an unreadable or malformed file falls back
 * to off (fail closed) with the reason in `problems` — a broken remote-access
 * knob must not be able to stop the server from booting locally.
 */
export function readRemoteAccessRecord(
  options: RemoteAccessStoreOptions = {},
): RemoteAccessStoreReading {
  const storePath = resolveRemoteAccessStorePath(options);
  let text: string;
  try {
    text = readFileSync(storePath, 'utf8');
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') return offReading(storePath);
    return offReading(storePath, [`could not read ${storePath}: ${errorMessage(failure)}`]);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (failure) {
    return offReading(storePath, [`${storePath} is not valid JSON: ${errorMessage(failure)}`]);
  }
  if (!isRecord(parsed)) {
    return offReading(storePath, [`${storePath} must contain a JSON object`]);
  }

  const problems: string[] = [];
  if (parsed.enabled !== undefined && typeof parsed.enabled !== 'boolean') {
    problems.push('`remoteAccess.enabled` must be a boolean');
  }
  const enabled = parsed.enabled === true;

  let publicOrigin: string | null = null;
  if (typeof parsed.publicOrigin === 'string' && parsed.publicOrigin.trim() !== '') {
    try {
      publicOrigin = normalizeRemoteOrigin(parsed.publicOrigin);
    } catch (failure) {
      problems.push(errorMessage(failure));
    }
  } else if (parsed.publicOrigin !== undefined && parsed.publicOrigin !== null) {
    problems.push('`remoteAccess.publicOrigin` must be a string or null');
  }

  if (enabled && publicOrigin === null) {
    problems.push('remote access is disabled because the persisted public origin is missing or invalid');
    return { path: storePath, record: { enabled: false, publicOrigin: null }, problems };
  }
  return { path: storePath, record: { enabled, publicOrigin }, problems };
}

/**
 * Writes the record atomically (mode 0600 when the file is created). A disable
 * keeps the last known origin so the UI can still show it.
 */
export function writeRemoteAccessRecord(
  request: { enabled: boolean; publicOrigin: string | null },
  options: RemoteAccessStoreOptions & { now?: (() => Date) | undefined } = {},
): { path: string; record: RemoteAccessRecord } {
  const storePath = resolveRemoteAccessStorePath(options);
  const publicOrigin =
    request.publicOrigin === null ? null : normalizeRemoteOrigin(request.publicOrigin);
  if (request.enabled && publicOrigin === null) {
    throw invalidOrigin('Remote access cannot be enabled without a public origin.');
  }

  const now = options.now ?? (() => new Date());
  const document = { version: 1, enabled: request.enabled, publicOrigin, updatedAt: now().toISOString() };
  writeSettingsFileAtomically(storePath, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
  return { path: storePath, record: { enabled: request.enabled, publicOrigin } };
}

/** The posture the boot applies, and what the listener host becomes. */
export type RemoteAccessPosture = {
  enabled: boolean;
  publicOrigin: string | null;
  bindHost: string;
  problems: string[];
};

/**
 * Applies a record to the process environment and answers the listener host.
 * When remote access is off the environment is left byte-for-byte untouched and
 * the bootstrap host stands.
 */
export function applyRemoteAccessPosture(options: {
  record: RemoteAccessRecord;
  env?: NodeJS.ProcessEnv | undefined;
  bootstrapHost: string;
}): RemoteAccessPosture {
  const env = options.env ?? process.env;
  if (!options.record.enabled) {
    return { enabled: false, publicOrigin: null, bindHost: options.bootstrapHost, problems: [] };
  }

  let publicOrigin: string;
  try {
    publicOrigin = normalizeRemoteOrigin(options.record.publicOrigin ?? '');
  } catch (failure) {
    return { enabled: false, publicOrigin: null, bindHost: options.bootstrapHost, problems: [errorMessage(failure)] };
  }

  env.PUBLIC_BASE_URL = publicOrigin;
  env.TRUST_PROXY = '1';
  env.HOST = REMOTE_ACCESS_BIND_HOST;
  return { enabled: true, publicOrigin, bindHost: REMOTE_ACCESS_BIND_HOST, problems: [] };
}

/** The boot reading: the posture plus the file it came from. */
export type RemoteAccessBootReading = RemoteAccessPosture & { storePath: string };

/**
 * The ONE boot step: read the persisted record and apply it. `server/index.ts`
 * calls this BEFORE it imports the composition root, because the OAuth metadata
 * gate reads `PUBLIC_BASE_URL` while that graph evaluates.
 */
export function applyPersistedRemoteAccessAtBoot(
  options: RemoteAccessStoreOptions & { bootstrapHost: string },
): RemoteAccessBootReading {
  const reading = readRemoteAccessRecord(options);
  const posture = applyRemoteAccessPosture({
    record: reading.record,
    env: options.env,
    bootstrapHost: options.bootstrapHost,
  });
  return { ...posture, storePath: reading.path, problems: [...reading.problems, ...posture.problems] };
}
