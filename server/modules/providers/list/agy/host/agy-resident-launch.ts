import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { AnyRecord } from '@/shared/types.js';

/** Names the Cloudpit-owned agy endpoint document (the schema owner is the settings module). */
const AGY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV = 'AGY_CUSTOM_ENDPOINT_SETTINGS_PATH';

/**
 * The launch facts one agy ACP process is spawned with.
 *
 * `agy acp` takes its working directory as `session/new`'s `cwd`, not as a
 * process flag, but the process itself is still started in the session's
 * project directory so relative tool paths and the CLI's own cwd agree. Model,
 * effort and permission mode are applied through ACP verbs after the session
 * is created; only the executable and its environment belong here.
 */
export type AgyResidentLaunchFacts = {
  /** Executable name or absolute path (`AGY_BIN` overrides the default). */
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
};

/** Reads a non-empty string off the options bag. */
function optionString(options: AnyRecord, key: string): string | null {
  const value = options[key];
  return typeof value === 'string' && value ? value : null;
}

/** The project directory a turn or launch should work in. */
export function agyResidentCwd(options: AnyRecord): string {
  return optionString(options, 'cwd')
    ?? optionString(options, 'projectPath')
    ?? process.cwd();
}

/** The model a turn asked for, or null when the session's own default stands. */
export function agyResidentModel(options: AnyRecord): string | null {
  return optionString(options, 'model');
}

/**
 * The environment pair agy needs for a Gemini-compatible custom endpoint.
 *
 * THE SETTINGS MODULE OWNS THE SCHEMA; this reader exists because the providers module may
 * not import it: `providers -> settings -> mcp-gateway -> providers` is the AC-394 directory
 * cycle. It reads the same Cloudpit document the settings API writes (and the same
 * `AGY_CUSTOM_ENDPOINT_SETTINGS_PATH` override) at SPAWN time, so a Settings save reaches the
 * next turn without a restart.
 *
 * THE SECRET IS RETURNED IN MEMORY ONLY. It goes into the child's `GEMINI_API_KEY` and is
 * never logged, serialized into a session row, or placed on the command line. An unconfigured,
 * disabled, unreadable or malformed document answers an empty pair, which launches agy exactly
 * as before.
 */
export function agyCustomEndpointEnvironment(
  options: {
    env?: NodeJS.ProcessEnv;
    homeDir?: string | undefined;
    readTextFile?: (filePath: string, encoding: 'utf8') => string;
  } = {},
): Record<string, string> {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const readTextFile = options.readTextFile ?? ((filePath, encoding) => readFileSync(filePath, encoding));
  const named = typeof env[AGY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV] === 'string'
    ? env[AGY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV]?.trim()
    : '';
  const settingsPath = named && named !== ''
    ? (named.startsWith('~/') ? path.join(homeDir, named.slice(2)) : named)
    : path.join(homeDir, '.config', 'cloudpit', 'agy-custom-endpoint.json');
  let document: unknown;
  try {
    document = JSON.parse(readTextFile(settingsPath, 'utf8'));
  } catch {
    return {};
  }
  if (typeof document !== 'object' || document === null) {
    return {};
  }
  const endpoint = (document as { endpoint?: unknown }).endpoint;
  if (typeof endpoint !== 'object' || endpoint === null) {
    return {};
  }
  const record = endpoint as Record<string, unknown>;
  if (record.enabled !== true) {
    return {};
  }
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '';
  if (baseUrl === '') {
    return {};
  }
  const id = typeof record.id === 'string' && record.id.trim() !== '' ? record.id.trim() : 'gemini';
  const declaredSecretFile = typeof record.secretFile === 'string' ? record.secretFile.trim() : '';
  const secretFile = declaredSecretFile === ''
    ? path.join(path.dirname(settingsPath), 'agy.secrets', `${id}.key`)
    : declaredSecretFile.startsWith('~/')
      ? path.join(homeDir, declaredSecretFile.slice(2))
      : path.isAbsolute(declaredSecretFile)
        ? declaredSecretFile
        : path.resolve(path.dirname(settingsPath), declaredSecretFile);
  let secret = '';
  try {
    secret = readTextFile(secretFile, 'utf8').trim();
  } catch {
    return {};
  }
  if (secret === '') {
    return {};
  }
  return {
    GOOGLE_GEMINI_BASE_URL: baseUrl,
    GEMINI_API_KEY: secret,
  };
}

/**
 * Compiles the launch for one session from the options the next turn would
 * have carried.
 *
 * `mcpServers` is deliberately empty at the protocol level: the M1 MCP facet is
 * user-scoped configuration the CLI reads itself, and `session/new`'s list is
 * for servers the *client* proxies. Sending the app's own list here would claim
 * a transport this milestone does not build.
 */
export function agyResidentLaunchFacts(
  options: AnyRecord,
  environment: { endpointEnv?: Record<string, string> } = {},
): AgyResidentLaunchFacts {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // A configured custom endpoint overrides the process's own GEMINI_API_KEY /
  // GOOGLE_GEMINI_BASE_URL for THIS process only; the secret stays in the child's environment.
  const endpointEnv = environment.endpointEnv ?? agyCustomEndpointEnvironment();
  for (const [key, value] of Object.entries(endpointEnv)) {
    env[key] = value;
  }
  return {
    command: process.env.AGY_BIN || 'agy',
    args: ['acp'],
    cwd: path.resolve(agyResidentCwd(options)),
    env,
  };
}
