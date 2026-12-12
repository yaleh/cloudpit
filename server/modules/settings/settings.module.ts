import os from 'node:os';

import {
  accessTokensDb,
  credentialsDb,
  mcpAuditLogDb,
  notificationPreferencesDb,
  oauthClientsDb,
  oauthGrantsDb,
  pushSubscriptionsDb,
} from '@/modules/database/index.js';
import {
  createMcpAuditReader,
  MCP_GATEWAY_PATH,
  readMcpGatewayGate,
} from '@/modules/mcp-gateway/index.js';
import {
  createNotificationEvent,
  getPublicKey,
  notifyUserIfEnabled,
} from '@/modules/notifications/index.js';
import { createAccessTokensService } from '@/modules/oauth/index.js';
import { installCodexProviderRegistryPort } from '@/shared/ports/codex-provider-registry.port.js';
import { installCodebuddyModelsPort } from '@/shared/ports/codebuddy-models.port.js';
import { AppError } from '@/shared/utils.js';

import { createSettingsRouter } from './settings.routes.js';
import { createSettingsService } from './settings.service.js';
import { createAgyCustomEndpointSource } from './agy-custom-endpoint.settings.js';
import { createCodebuddyModelsSource } from './codebuddy-models.settings.js';
import { RESERVED_CODEX_PROVIDER_IDS } from './codex-model-providers.schema.js';
import {
  createCodexModelProvidersSource,
  probeCodexProviderConnection,
  readCodexUserProviderImports,
} from './codex-model-providers.settings.js';
import { DEFAULT_COCKPIT_SESSION_START_MODEL } from './server-settings.js';
import {
  readCockpitSessionStart,
  readCockpitSessionStartBoot,
  resolveServerSettingsFileTarget,
  writeCockpitSessionStart,
} from './server-settings-file.js';

const accessTokensService = createAccessTokensService({ now: () => new Date() });

/**
 * The project-owned Codex provider registry. One instance owns the file path and the write
 * queue; the settings API writes through it and the Codex injection tasks create their own
 * source over the same file (reads are uncached, so both see the latest edit).
 */
const codexModelProvidersSource = createCodexModelProvidersSource();

/**
 * The user-level CodeBuddy `models.json` (`~/.codebuddy/models.json`, or the file
 * under `CODEBUDDY_CONFIG_DIR`). One instance owns the path; the settings API writes
 * through it, and the CodeBuddy model facet reads it through the port below so the
 * picker can offer configured models at COLD START (before a live `session/new`).
 *
 * The installed reading swallows a read failure on purpose: a malformed file is a
 * visible 500 on the settings route, but it must never break the model picker of a
 * provider that otherwise works. The facet falls back to its runtime catalog.
 */
const codebuddyModelsSource = createCodebuddyModelsSource();

installCodebuddyModelsPort({
  read: () => {
    try {
      const reading = codebuddyModelsSource.read();
      return {
        version: reading.version,
        models: reading.models.map((model) => ({
          id: model.id,
          name: model.name,
          url: model.url,
          vendor: model.vendor,
          ...(model.maxInputTokens === undefined ? {} : { maxInputTokens: model.maxInputTokens }),
          ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
          ...(model.supportsToolCall === undefined ? {} : { supportsToolCall: model.supportsToolCall }),
          ...(model.supportsImages === undefined ? {} : { supportsImages: model.supportsImages }),
          ...(model.supportsReasoning === undefined ? {} : { supportsReasoning: model.supportsReasoning }),
        })),
      };
    } catch {
      return { version: 'unreadable', models: [] };
    }
  },
});

/**
 * The providers module refuses a model entry's `codexProviderId` unless it names a provider this
 * registry (or Codex's built-in list) knows. It reads that judgement through a shared port rather
 * than importing this module: `providers -> settings` would close the `providers -> settings ->
 * mcp-gateway -> providers` cycle AC-394 pins. Reads are uncached, so a provider saved through
 * the settings API is visible to the very next model write.
 *
 * The same install carries `resolve`, the spawn-time lookup a per-run/resident Codex injection
 * uses to read the endpoint and the token-file secret. It resolves against the live file on every
 * call, so an edit reaches the next launch without a restart.
 */
installCodexProviderRegistryPort({
  read: () => ({
    providers: codexModelProvidersSource.read().providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
    })),
    reservedIds: RESERVED_CODEX_PROVIDER_IDS,
  }),
  resolve: (id) => codexModelProvidersSource.resolve(id),
});

/**
 * The two files the cockpit settings page works with: the one THIS boot read, and the one a save
 * must write. They differ only when the boot read fell back to the legacy settings file — the
 * effective values and their version come from the legacy file, while the save lands in the
 * Cloudpit default (never back in the old tree).
 */
function cockpitSessionStartPaths(): { readPath: string; writePath: string } {
  const boot = readCockpitSessionStartBoot();
  if (boot !== null) {
    return { readPath: boot.path, writePath: boot.writePath };
  }
  const target = resolveServerSettingsFileTarget();
  return { readPath: target.path, writePath: target.writePath };
}

/** The file the cockpit card's saved fields are read from. */
function cockpitSessionStartReadPath(): string {
  return cockpitSessionStartPaths().readPath;
}

/** A saved reading with the shipped default filled in for a field the file never wrote. */
function savedCockpitSessionStart() {
  const reading = readCockpitSessionStart(cockpitSessionStartReadPath());
  return {
    model: reading.model ?? DEFAULT_COCKPIT_SESSION_START_MODEL,
    effort: reading.effort ?? '',
    version: reading.version,
  };
}

/**
 * The display name of the grant a token was issued under — the OAuth client's
 * name, or null when the row has no grant or its client has been removed. Used
 * only by the advanced OAuth-token list below, whose rows would otherwise render
 * the NULL `name` the OAuth store writes as a blank.
 */
function resolveGrantClientName(grantId: number | null): string | null {
  if (grantId === null) {
    return null;
  }
  const grant = oauthGrantsDb.findById(grantId);
  if (grant === undefined) {
    return null;
  }
  return oauthClientsDb.findById(grant.client_id)?.client_name ?? null;
}

const settingsService = createSettingsService({
  credentials: {
    list: (userId, type) => credentialsDb.getCredentials(userId, type),
    create: (userId, name, type, value, description) =>
      credentialsDb.createCredential(userId, name, type, value, description),
    remove: (userId, credentialId) => credentialsDb.deleteCredential(userId, credentialId),
    toggle: (userId, credentialId, isActive) =>
      credentialsDb.toggleCredential(userId, credentialId, isActive),
  },
  notifications: {
    getPreferences: (userId) => notificationPreferencesDb.getPreferences(userId),
    updatePreferences: (userId, preferences) =>
      notificationPreferencesDb.updatePreferences(userId, preferences),
    createEnabledEvent: () => createNotificationEvent({
      provider: 'system', kind: 'info', code: 'push.enabled',
      meta: { message: 'Push notifications are now enabled!' }, severity: 'info',
    }),
    notifyUser: (userId, event) => notifyUserIfEnabled({ userId, event }),
  },
  pushSubscriptions: {
    save: (userId, endpoint, p256dh, auth) =>
      pushSubscriptionsDb.saveSubscription(userId, endpoint, p256dh, auth),
    remove: (endpoint) => pushSubscriptionsDb.removeSubscription(endpoint),
  },
  getVapidPublicKey: getPublicKey,
  // The gate is read through the mcp-gateway module's own reader and the path
  // comes from that module too, so settings never re-parses `MCP_ENABLED` and
  // the reported path cannot drift from the one the transport mounts at.
  mcpGateway: {
    readGate: () => readMcpGatewayGate(),
    path: MCP_GATEWAY_PATH,
    publicBaseUrl: () => process.env.PUBLIC_BASE_URL?.trim() || null,
  },
  accessTokens: {
    list: (userId, kind) => accessTokensDb.listByUser(userId, kind),
    findById: (tokenId) => accessTokensDb.findById(tokenId),
    issue: (input) => accessTokensService.issueToken(input),
    revoke: (tokenId) => accessTokensService.revokeToken(tokenId),
  },
  // The advanced read-only OAuth-token list: every non-PAT row for the user, each
  // joined to the client name of the grant that issued it. The rows are returned
  // in the token row's own storage shape (including `token_hash`), so the
  // service's projection is the single place that decides what leaves the wire.
  oauthTokens: {
    list: (userId) =>
      accessTokensDb
        .listByUser(userId)
        .filter((row) => row.kind !== 'pat')
        .map((row) => ({
          id: row.id,
          kind: row.kind,
          token_hash: row.token_hash,
          token_prefix: row.token_prefix,
          scopes: row.scopes,
          expires_at: row.expires_at,
          created_at: row.created_at,
          last_used: row.last_used,
          revoked_at: row.revoked_at,
          client_name: resolveGrantClientName(row.grant_id),
        })),
  },
  // The MCP-audit readback (AC-304): the reader owns ownership + the write-only
  // default; these are the production seams it reads. A user's rows are the rows
  // of that user's token ids (the audit table has no user_id column), and a row's
  // client name comes from the OAuth client when it has one, else the PAT's own
  // name (a PAT has a null `client_id`).
  mcpAudit: createMcpAuditReader({
    listTokenIdsForUser: (userId) => accessTokensDb.listByUser(userId).map((token) => token.id),
    listRowsForTokens: (tokenIds, limit, excludeTools) =>
      mcpAuditLogDb.listForTokens(tokenIds, { limit, excludeTools }),
    resolveClientName: (row) =>
      row.client_id !== null
        ? (oauthClientsDb.findById(row.client_id)?.client_name ?? 'mcp client')
        : row.token_id !== null
          ? (accessTokensDb.findById(row.token_id)?.name ?? 'personal access token')
          : null,
  }),
  // The cockpit's new-conversation launch selection: the same `cockpit.sessionStart` field the
  // card `session.start` executor is handed at boot. `effective` is read from the boot registry,
  // so a save is reported as pending until the next boot, never as if it changed this process.
  cockpitSessionStart: {
    read: savedCockpitSessionStart,
    write: async (input) => {
      const paths = cockpitSessionStartPaths();
      const reading = await writeCockpitSessionStart(paths.writePath, input, {
        versionPath: paths.readPath,
      });
      return {
        model: reading.model ?? DEFAULT_COCKPIT_SESSION_START_MODEL,
        effort: reading.effort ?? '',
        version: reading.version,
      };
    },
    effective: () => {
      const boot = readCockpitSessionStartBoot();
      return boot === null ? null : { model: boot.model, effort: boot.effort };
    },
  },
  codexModelProviders: {
    read: () => codexModelProvidersSource.read(),
    write: (input) => codexModelProvidersSource.write(input),    // The composition root decides WHOSE profile is imported: this process's operator. The read
    // is one-way (the user's TOML files are never written); the bind goes to the project source.
    readUserImports: () => readCodexUserProviderImports({ homeDir: os.homedir(), env: process.env }),
    // The probe resolves the SAVED entry and its token-file secret here, so a browser request
    // only names an id. The probe is a real POST /responses; the settings page shows the
    // billing sentence before it is pressed.
    testConnection: async (providerId) => {
      const resolved = codexModelProvidersSource.resolve(providerId);
      if (!resolved.ok) {
        throw new AppError(resolved.problem, {
          code: 'CODEX_PROVIDER_CONNECTION_UNRESOLVED',
          statusCode: 400,
        });
      }
      return probeCodexProviderConnection(resolved.provider);
    },
  },
  // The user-level CodeBuddy `models.json` panel's file source. The same instance backs the
  // installed catalog port above, so a save through this API is what the next picker read sees.
  codebuddyModels: codebuddyModelsSource,
  // The agy Gemini-compatible custom endpoint. The source owns both files: the Cloudpit
  // document written by this API and the projection into agy's own `settings.json`. The
  // resident launch and the model catalog read the same files at spawn/picker time, so a
  // save reaches the next turn without a restart.
  agyCustomEndpoint: createAgyCustomEndpointSource(),
});

/** Settings router assembled for the authenticated server mount. */
export const settingsRoutes = createSettingsRouter(settingsService);
