/**
 * agy service-profile model catalogs — discovery and picker-row shaping.
 *
 * WHY THIS LIVES IN `list/agy/host/`. The agy model adapter
 * (`agy-models.provider.ts`) must merge each configured gateway profile's
 * discovered catalog into the picker, and `modules/providers` already imports
 * `modules/providers/list/agy` (`provider.registry.ts` imports `AgyProvider`).
 * A providers-ROOT module imported back from `list/agy` would therefore close
 * the AC-394 directory `providers <-> providers/list/agy` SCC; a leaf under the
 * existing `host/` directory keeps the direction one-way (`host/` imports only
 * `acp/`, node builtins and `server/shared`). The public contract the rest of
 * the server and the criteria import lives in
 * `server/modules/providers/agy-profile-model-catalog.ts`, which re-exports
 * this leaf one-way.
 *
 * The profiles-document path/env literal is RESTATED here rather than imported
 * from `agy-settings-store.ts` for that same cycle reason. It is the same
 * string the settings source writes (`agy-settings-store.ts` is its owner);
 * precedent: `agy-resident-launch.ts` restates the legacy endpoint path.
 *
 * DISCOVERY IS THE PROFILE'S OWN ACP CATALOG. A gateway profile's models are
 * whatever `session/new` advertises AFTER an explicit
 * `authenticate({methodId:"gateway"})` on a child started with that profile's
 * environment (`AGY_ACP_ENABLE_GATEWAY_AUTH=1` plus the URL/key/protocol
 * triple). There is no freeform path into the picker: a gateway model id that
 * the profile's catalog does not advertise has no row at all, and the
 * validation in `agy-profile-model-catalog.ts` refuses it by name.
 *
 * THE SECRET IS ENVIRONMENT-ONLY. It is read from the profile's `0600` secret
 * file and placed in the discovery child's environment; it never enters argv,
 * a catalog row, a log line, or a session row.
 */
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ProviderModelOption } from '@/shared/types.js';

import { AgyAcpConnection } from '../acp/agy-acp-connection.js';

/** The reserved id of the implicit Google Official profile (owner: `agy-settings.schema.ts`). */
export const AGY_GOOGLE_OFFICIAL_PROFILE_ID = 'google-official';

/** The label the implicit profile reads back with. */
export const AGY_GOOGLE_OFFICIAL_PROFILE_LABEL = 'Google Official';

/** The profiles document override the settings source honours (restated, never imported). */
export const AGY_SERVICE_PROFILES_SETTINGS_PATH_ENV = 'AGY_SERVICE_PROFILES_SETTINGS_PATH';

/** The child environment switch that makes `authenticate({methodId:"gateway"})` available. */
export const AGY_GATEWAY_ENABLE_AUTH_ENV = 'AGY_ACP_ENABLE_GATEWAY_AUTH';

/** The gateway URL environment variable (agy 1.5.26). */
export const AGY_GATEWAY_URL_ENV = 'AGY_LLM_GATEWAY_URL';

/** The gateway key environment variable; its value is the write-only secret. */
export const AGY_GATEWAY_API_KEY_ENV = 'AGY_LLM_GATEWAY_API_KEY';

/** The gateway wire-protocol environment variable. */
export const AGY_GATEWAY_WIRE_PROTOCOL_ENV = 'AGY_LLM_GATEWAY_WIRE_PROTOCOL';

/** The one measured ACP gateway wire protocol (`genai` answers 400). */
export const AGY_GATEWAY_WIRE_PROTOCOL = 'openai';

/** How long one profile's successful discovery is reused. */
const DEFAULT_CATALOG_TTL_MS = 5 * 60_000;

/** How long a failed discovery is remembered, so a broken profile is not respawned per read. */
const DEFAULT_FAILURE_TTL_MS = 30_000;

/** How long a discovery request may wait. Shorter than a turn: a catalog read is not a run. */
const DEFAULT_DISCOVERY_TIMEOUT_MS = 20_000;

/** The profile-id grammar the settings document enforces. */
const PROFILE_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/** One gateway profile reduced to the facts catalog discovery needs. */
export type AgyGatewayProfileDescriptor = {
  id: string;
  label: string;
  baseUrl: string;
  wireProtocol: string;
  /** The resolved absolute secret file path. */
  secretFile: string;
};

/** One model a profile's ACP catalog advertised. */
export type AgyDiscoveredModel = {
  /** The id `session/set_model` accepts (the catalog's `modelId`). */
  value: string;
  /** The human label the gateway advertised (`name`), or the id. */
  label: string;
};

/** One profile and the catalog discovered for it. */
export type AgyGatewayCatalogEntry = {
  profile: AgyGatewayProfileDescriptor;
  models: AgyDiscoveredModel[];
};

/** Reads a text file; injectable so criteria do not touch a real home. */
export type AgyCatalogTextReader = (filePath: string) => string;

export type AgyGatewayProfilesReadOptions = {
  homeDir?: () => string;
  env?: NodeJS.ProcessEnv;
  readTextFile?: AgyCatalogTextReader;
};

/** Expands a leading `~/` against the home directory. */
function expandHomePath(filePath: string, homeDir: string): string {
  if (filePath === '~') return homeDir;
  if (filePath.startsWith('~/')) return path.join(homeDir, filePath.slice(2));
  return path.isAbsolute(filePath) ? filePath : path.resolve(homeDir, filePath);
}

/** The profiles document this reader uses: the settings source's own override/default. */
export function agyServiceProfilesDocumentPath(options: AgyGatewayProfilesReadOptions = {}): string {
  const homeDir = options.homeDir?.() ?? os.homedir();
  const env = options.env ?? process.env;
  const named = typeof env[AGY_SERVICE_PROFILES_SETTINGS_PATH_ENV] === 'string'
    ? env[AGY_SERVICE_PROFILES_SETTINGS_PATH_ENV]?.trim()
    : '';
  if (named) {
    return expandHomePath(named, homeDir);
  }
  return path.join(homeDir, '.config', 'cloudpit', 'agy.settings.json');
}

/**
 * The enabled ACP gateway profiles in one document, in document order.
 *
 * A malformed document, a malformed entry, a duplicate id, or a missing
 * URL/protocol answers NO profile rather than a guessed one: discovery has no
 * catalog to invent. Legacy `gemini-compatible` profiles are deliberately not
 * included — that route is not an ACP gateway and has no gateway catalog.
 */
export function readAgyGatewayProfiles(
  options: AgyGatewayProfilesReadOptions = {},
): AgyGatewayProfileDescriptor[] {
  const homeDir = options.homeDir?.() ?? os.homedir();
  const readTextFile = options.readTextFile ?? ((filePath) => readFileSync(filePath, 'utf8'));
  const documentPath = agyServiceProfilesDocumentPath(options);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readTextFile(documentPath));
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return [];
  }
  const entries = (parsed as { serviceProfiles?: unknown }).serviceProfiles;
  if (!Array.isArray(entries)) {
    return [];
  }
  const seen = new Set<string>();
  const profiles: AgyGatewayProfileDescriptor[] = [];
  for (const raw of entries) {
    if (typeof raw !== 'object' || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    if (entry.kind !== 'gateway' || entry.enabled === false) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id || !PROFILE_ID_PATTERN.test(id) || id === AGY_GOOGLE_OFFICIAL_PROFILE_ID) continue;
    if (seen.has(id)) continue;
    const baseUrl = typeof entry.baseUrl === 'string' ? entry.baseUrl.trim() : '';
    if (!baseUrl) continue;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(baseUrl);
    } catch {
      continue;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') continue;
    const wireProtocol = typeof entry.wireProtocol === 'string' && entry.wireProtocol.trim() !== ''
      ? entry.wireProtocol.trim()
      : AGY_GATEWAY_WIRE_PROTOCOL;
    if (wireProtocol !== AGY_GATEWAY_WIRE_PROTOCOL) continue;
    const declaredSecret = typeof entry.secretFile === 'string' ? entry.secretFile.trim() : '';
    const secretFile = declaredSecret === ''
      ? path.join(path.dirname(documentPath), 'agy.secrets', `${id}.key`)
      : expandHomePath(declaredSecret, homeDir);
    seen.add(id);
    profiles.push({
      id,
      label: typeof entry.label === 'string' && entry.label.trim() !== '' ? entry.label.trim() : id,
      baseUrl,
      wireProtocol,
      secretFile,
    });
  }
  return profiles;
}

/** The write-only secret for one profile, or null when no non-blank value exists. */
export function readAgyGatewayProfileSecret(
  profile: AgyGatewayProfileDescriptor,
  options: { readTextFile?: AgyCatalogTextReader } = {},
): string | null {
  const readTextFile = options.readTextFile ?? ((filePath) => readFileSync(filePath, 'utf8'));
  try {
    const secret = readTextFile(profile.secretFile).trim();
    return secret === '' ? null : secret;
  } catch {
    return null;
  }
}

/** The child environment one gateway profile's discovery (and its turns) needs. */
export function agyGatewayProfileEnvironment(
  profile: AgyGatewayProfileDescriptor,
  secret: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...env,
    [AGY_GATEWAY_ENABLE_AUTH_ENV]: '1',
    [AGY_GATEWAY_URL_ENV]: profile.baseUrl,
    [AGY_GATEWAY_API_KEY_ENV]: secret,
    [AGY_GATEWAY_WIRE_PROTOCOL_ENV]: profile.wireProtocol || AGY_GATEWAY_WIRE_PROTOCOL,
  };
}

/** The connection surface discovery uses; `AgyAcpConnection` satisfies it. */
export type AgyGatewayCatalogConnection = {
  initialize(): Promise<unknown>;
  request(method: string, params?: unknown): Promise<unknown>;
  close(): Promise<void>;
};

export type AgyGatewayDiscoveryOptions = {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  requestTimeoutMs?: number;
  openConnection?: (launch: {
    env: NodeJS.ProcessEnv;
    cwd: string;
    requestTimeoutMs: number;
  }) => AgyGatewayCatalogConnection;
};

/**
 * Discovers one gateway profile's catalog through its own ACP route.
 *
 * The sequence is the measured 1.5.26 one: initialize, EXPLICIT gateway
 * authenticate (it is absent from `authMethods` discovery), then `session/new`
 * and read `models.availableModels`. Any failure answers null — the caller
 * shows no row for that profile rather than a guessed catalog.
 */
export async function discoverAgyGatewayModels(
  profile: AgyGatewayProfileDescriptor,
  secret: string,
  options: AgyGatewayDiscoveryOptions = {},
): Promise<AgyDiscoveredModel[] | null> {
  const cwd = options.cwd ?? process.cwd();
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
  const env = agyGatewayProfileEnvironment(profile, secret, options.env ?? process.env);
  const openConnection = options.openConnection
    ?? ((launch) => new AgyAcpConnection({ launch, requestTimeoutMs: launch.requestTimeoutMs }));
  const connection = openConnection({ env, cwd, requestTimeoutMs });
  try {
    await connection.initialize();
    await connection.request('authenticate', { methodId: 'gateway' });
    const session = (await connection.request('session/new', {
      cwd,
      mcpServers: [],
    })) as { models?: { availableModels?: Array<{ modelId?: unknown; name?: unknown }> } };
    const available = session?.models?.availableModels;
    if (!Array.isArray(available)) {
      return null;
    }
    const models: AgyDiscoveredModel[] = [];
    const seen = new Set<string>();
    for (const model of available) {
      const value = typeof model?.modelId === 'string' ? model.modelId.trim() : '';
      if (!value || seen.has(value)) continue;
      seen.add(value);
      models.push({
        value,
        label: typeof model?.name === 'string' && model.name.trim() !== '' ? model.name.trim() : value,
      });
    }
    return models.length > 0 ? models : null;
  } catch {
    return null;
  } finally {
    await connection.close();
  }
}

/**
 * Maps discovered gateway catalogs to picker rows.
 *
 * Each row carries a normalized `binding` — the generalized route identity the
 * composer and the session row use — so two profiles that advertise the SAME
 * model id stay two offers (`(value, binding.id)` is the identity). The label
 * repeats the profile id as ` · <id>` exactly as `provider-model-merge.ts` does
 * for Codex bindings, which is what `modelOptionDisplayName` strips before the
 * picker composes its own heading.
 */
export function toAgyGatewayModelOptions(
  entries: readonly AgyGatewayCatalogEntry[],
): ProviderModelOption[] {
  const options: ProviderModelOption[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const profileId = entry.profile.id;
    const profileLabel = entry.profile.label || profileId;
    for (const model of entry.models) {
      const identity = `${profileId}\u0000${model.value}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      options.push({
        value: model.value,
        label: `${model.label || model.value} · ${profileId}`,
        binding: { id: profileId, label: profileLabel, isDefault: false },
      });
    }
  }
  return options;
}

export type AgyGatewayCatalogSourceOptions = AgyGatewayProfilesReadOptions & {
  /** Overrides document reading entirely (tests and a future settings-owned source). */
  readProfiles?: () => AgyGatewayProfileDescriptor[];
  loadSecret?: (profile: AgyGatewayProfileDescriptor) => string | null;
  discover?: (
    profile: AgyGatewayProfileDescriptor,
    secret: string,
  ) => Promise<AgyDiscoveredModel[] | null>;
  openConnection?: AgyGatewayDiscoveryOptions['openConnection'];
  cwd?: string;
  requestTimeoutMs?: number;
  now?: () => number;
  cacheTtlMs?: number;
  failureTtlMs?: number;
};

/** The one read the model adapter needs from this module. */
export type AgyGatewayCatalogSource = {
  /** The picker rows for every configured gateway profile, in document order. */
  listGatewayModelOptions(): Promise<ProviderModelOption[]>;
};

/**
 * Builds the catalog source. Discovery is per profile and cached: a successful
 * catalog for `cacheTtlMs`, a failed one (empty) for `failureTtlMs`, so a
 * settings read does not respawn `agy acp` per request.
 */
export function createAgyGatewayCatalogSource(
  options: AgyGatewayCatalogSourceOptions = {},
): AgyGatewayCatalogSource {
  const now = options.now ?? Date.now;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CATALOG_TTL_MS;
  const failureTtlMs = options.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
  const readProfiles = options.readProfiles ?? (() => readAgyGatewayProfiles(options));
  const readTextFile = options.readTextFile ?? ((filePath) => readFileSync(filePath, 'utf8'));
  const loadSecret = options.loadSecret
    ?? ((profile) => readAgyGatewayProfileSecret(profile, { readTextFile }));
  const discover = options.discover
    ?? ((profile, secret) => discoverAgyGatewayModels(profile, secret, {
      env: options.env,
      cwd: options.cwd,
      requestTimeoutMs: options.requestTimeoutMs,
      openConnection: options.openConnection,
    }));
  // A closure-scoped cache, not module state: one source per adapter instance.
  // The entry holds the RAW discovered models, never shaped picker rows, so a
  // cache hit cannot append the profile suffix twice.
  const cache = new Map<string, { models: AgyDiscoveredModel[] | null; expiresAt: number }>();

  return {
    async listGatewayModelOptions(): Promise<ProviderModelOption[]> {
      const entries: AgyGatewayCatalogEntry[] = [];
      for (const profile of readProfiles()) {
        const cached = cache.get(profile.id);
        let models: AgyDiscoveredModel[] | null;
        if (cached && now() < cached.expiresAt) {
          models = cached.models;
        } else {
          const secret = loadSecret(profile);
          models = secret === null ? null : await discover(profile, secret);
          cache.set(profile.id, {
            models,
            expiresAt: now() + (models !== null ? cacheTtlMs : failureTtlMs),
          });
        }
        if (models !== null) {
          entries.push({ profile, models });
        }
      }
      return toAgyGatewayModelOptions(entries);
    },
  };
}
