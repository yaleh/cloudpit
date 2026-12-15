import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { AnyRecord } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import {
  AGY_GOOGLE_OFFICIAL_PROFILE_ID,
  readAgyGatewayProfileSecret,
  readAgyGatewayProfiles,
  type AgyGatewayProfileDescriptor,
} from '../catalog/agy-profile-catalog.js';
import {
  type AgyModelRoute,
  resolveAgyStaticModelId,
} from '../catalog/agy-builtin-models.js';

/** Names the Cloudpit-owned agy endpoint document (the schema owner is the settings module). */
const AGY_CUSTOM_ENDPOINT_SETTINGS_PATH_ENV = 'AGY_CUSTOM_ENDPOINT_SETTINGS_PATH';

/**
 * The launch facts one agy ACP process is spawned with.
 *
 * `agy acp` takes its working directory as `session/new`'s `cwd`, not as a
 * process flag, but the process itself is still started in the session's
 * project directory so relative tool paths and the CLI's own cwd agree. Model,
 * effort and the ACP permission mode are all applied through ACP verbs after
 * session creation; the launch states no permission policy on argv.
 *
 * `--dangerously-skip-permissions` is deliberately NOT part of the launch. The
 * measured 1.5.25 behaviour is that the flag stops the agent from sending
 * `session/request_permission` at all, which made the composer's Default mode
 * and the whole M3 approval bridge unreachable. Without it the runtime starts
 * in `default` and every later turn applies the mode the composer carries
 * (`session/set_mode`); the resident default is `acceptEdits`, so an
 * unattended session is still permissive while an explicit `default` really
 * asks.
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
 * The default built-in-model resolver: the measured catalog's own answer, for
 * the route the session runs on.
 *
 * `AgyProvider` injects its adapter's catalog-aware resolver; this fallback is
 * the honest answer when no adapter is wired (the isolated criteria construct
 * the driver directly). The static table is GATEWAY-route scoped: a gateway
 * session normalizes a legacy/custom id onto `gemini-4-hydrogen`, while an
 * official session answers null — there is no official static capture, and
 * handing the gateway-only id to the official route's `session/set_model` is
 * the `-32602 Unknown model ID` this task removes. An omitted route is the
 * undetermined case and fails closed. A null answer means "keep the session's
 * current model"; the caller must never select an unverified id.
 */
export function agyDefaultBuiltinModel(
  modelId: string,
  route: AgyModelRoute = 'official',
): string | null {
  return resolveAgyStaticModelId(modelId, route);
}

/**
 * Maps the app's permission-mode vocabulary onto agy's measured mode ids.
 *
 * Only the three modes `session/new` advertises have an ACP id; an unknown app
 * value keeps the agent's current mode rather than inventing an id.
 * `bypassPermissions` is app-level only: agy has no bypass ACP mode, so the
 * conversation stays in `default` (where the agent asks) and the broker answers
 * those requests without a card. Sending `bypassPermissions` as a mode id would
 * be answered `-32602 Unknown mode ID`.
 */
export function agyResidentModeId(permissionMode: string): string {
  switch (permissionMode) {
    case 'acceptEdits':
      return 'accept-edits';
    case 'plan':
      return 'plan';
    default:
      return 'default';
  }
}

/**
 * The app's permission-mode word for a live ACP mode id.
 *
 * The reverse of {@link agyResidentModeId}, used when a `current_mode_update`
 * (or `config_option_update`) reports what the runtime is actually in. An id
 * this build does not know is passed through unchanged: the UI can still warn
 * that the page and the session disagree instead of silently mapping the
 * unknown mode onto `default`.
 */
export function agyPermissionModeFromId(modeId: string): string {
  switch (modeId) {
    case 'accept-edits':
      return 'acceptEdits';
    case 'plan':
      return 'plan';
    case 'default':
      return 'default';
    default:
      return modeId;
  }
}

/**
 * The four child-only gateway variables, restated here.
 *
 * The OWNER is `agy-profile-catalog.ts` (its discovery child sets the same
 * four); they are spelled as literals in this leaf because the resident launch
 * is what composes the turn child's environment, and a criterion reads this
 * file for them. There is no argv route and no ACP-body route: the secret below
 * enters only the spawned process's environment.
 */
export const AGY_RESIDENT_GATEWAY_ENV = {
  enableAuth: 'AGY_ACP_ENABLE_GATEWAY_AUTH',
  url: 'AGY_LLM_GATEWAY_URL',
  apiKeyEnv: 'AGY_LLM_GATEWAY_API_KEY',
  wireProtocol: 'AGY_LLM_GATEWAY_WIRE_PROTOCOL',
} as const;

/** The service profile a resident launch resolves to, and the env it implies. */
export type AgyResidentProfileResolution = {
  serviceProfileId: string;
  /** ACP auth must be explicit; silent OAuth sign-in can fail in hosted launches. */
  authMethod: 'oauth-personal' | 'gateway';
  /** True when the profile runs through agy's native ACP gateway route. */
  gateway: boolean;
  /** Child-process environment entries; the secret lives here and nowhere else. */
  environment: Record<string, string>;
};

export type AgyResidentProfileResolveDeps = {
  /** The configured gateway profiles; defaults to the settings document read. */
  profiles?: readonly AgyGatewayProfileDescriptor[];
  /** Reads one profile's write-only secret; defaults to its `0600` file. */
  loadSecret?: (profile: AgyGatewayProfileDescriptor) => string | null;
};

/**
 * Resolves the session's persisted service profile into launch facts.
 *
 * Google Official is the default route and contributes NO gateway variables:
 * the ACP driver explicitly authenticates it with `oauth-personal`. A named gateway profile must
 * still exist in the settings document and must still have a non-blank secret;
 * a deleted/malformed profile or a missing credential is refused HERE, before
 * any process is spawned, rather than launching a child that would fail the
 * gateway authentication after the host is already up.
 */
export function agyResidentProfileLaunch(
  options: AnyRecord,
  deps: AgyResidentProfileResolveDeps = {},
): AgyResidentProfileResolution {
  const serviceProfileId = optionString(options, 'serviceProfileId') ?? AGY_GOOGLE_OFFICIAL_PROFILE_ID;
  if (serviceProfileId === AGY_GOOGLE_OFFICIAL_PROFILE_ID) {
    return { serviceProfileId, authMethod: 'oauth-personal', gateway: false, environment: {} };
  }
  const profiles = deps.profiles ?? readAgyGatewayProfiles();
  const profile = profiles.find((candidate) => candidate.id === serviceProfileId);
  if (!profile) {
    throw new AppError(
      `Unknown or unavailable agy service profile "${serviceProfileId}"; the session cannot be restored.`,
      {
        code: 'AGY_SERVICE_PROFILE_UNKNOWN',
        statusCode: 409,
        details: { serviceProfileId },
      },
    );
  }
  const secret = deps.loadSecret ? deps.loadSecret(profile) : readAgyGatewayProfileSecret(profile);
  if (!secret) {
    throw new AppError(
      `agy service profile "${serviceProfileId}" has no credential; refusing to launch.`,
      {
        code: 'AGY_SERVICE_PROFILE_SECRET_MISSING',
        statusCode: 409,
        details: { serviceProfileId },
      },
    );
  }
  return {
    serviceProfileId,
    authMethod: 'gateway',
    gateway: true,
    environment: {
      [AGY_RESIDENT_GATEWAY_ENV.enableAuth]: '1',
      [AGY_RESIDENT_GATEWAY_ENV.url]: profile.baseUrl,
      [AGY_RESIDENT_GATEWAY_ENV.apiKeyEnv]: secret,
      [AGY_RESIDENT_GATEWAY_ENV.wireProtocol]: profile.wireProtocol,
    },
  };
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
  environment: {
    endpointEnv?: Record<string, string>;
    /** The gateway profile's child-only variables (see {@link agyResidentProfileLaunch}). */
    profileEnv?: Record<string, string>;
  } = {},
): AgyResidentLaunchFacts {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // A configured custom endpoint overrides the process's own GEMINI_API_KEY /
  // GOOGLE_GEMINI_BASE_URL for THIS process only; the secret stays in the child's environment.
  const endpointEnv = environment.endpointEnv ?? agyCustomEndpointEnvironment();
  for (const [key, value] of Object.entries(endpointEnv)) {
    env[key] = value;
  }
  // A gateway profile carries its URL/key/protocol the same way — child env
  // only, never argv and never an ACP request body.
  for (const [key, value] of Object.entries(environment.profileEnv ?? {})) {
    env[key] = value;
  }
  return {
    command: process.env.AGY_BIN || 'agy',
    // No `--dangerously-skip-permissions`: see the type's doc comment. The mode
    // is a per-session/per-turn ACP fact, not a process-launch policy.
    args: ['acp'],
    cwd: path.resolve(agyResidentCwd(options)),
    env,
  };
}
