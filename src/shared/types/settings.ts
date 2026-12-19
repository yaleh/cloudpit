/** Settings: tabs and preferences, credential/grant items and the voice client asset contract. */
import type { AsrCapabilities, AsrRuntimeStatus } from '@shared/asr/asrRegistry';
import type { LLMProvider } from '@/shared/types/providerModels';
import type { ProviderAuthStatus } from '@/shared/types/workspace';

//----------------- SETTINGS ------------

/** The per-provider agent context the agents settings tab builds once and hands to each of its sections. */
export type AgentContextByProvider = Record<AgentProvider, AgentContext>;

/** The per-provider data the agents settings tab hands to its sections: that provider's auth status and the callback that starts its login flow. */
export type AgentContext = {
  authStatus: ProviderAuthStatus;
  onLogin: () => void;
};

/** Identifier of a top-level section in the settings dialog; use it whenever a tab is stored, compared or requested so deep links, the sidebar and the command palette all agree on the same set of names. */
/**
 * The cockpit's new-conversation launch selection, as
 * `GET /api/settings/cockpit/session-start` returns it.
 *
 * `model`/`effort` are the SAVED file values the NEXT boot applies; `effectiveModel`/
 * `effectiveEffort` are the values the RUNNING process booted with; `restartRequired` is true
 * only when those disagree. `version` is the file's content hash, and a save sends it back so a
 * second editor's stale write is refused instead of silently overwriting. Mirrors the server's
 * `CockpitSessionStartSettingsReading` (compared by `wireContractTypeSync.test.ts`).
 */
export type CockpitSessionStartSettingsReading = {
  model: string;
  effort: string;
  effectiveModel: string;
  effectiveEffort: string;
  version: string;
  restartRequired: boolean;
};

export type SettingsMainTab = 'agents' | 'appearance' | 'account' | 'thisDevice' | 'git' | 'api' | 'remoteAccess' | 'voice' | 'tasks' | 'browser' | 'notifications' | 'plugins' | 'about' | 'cockpit' | 'diagnostics' | 'inference' | 'sharedInstanceUsers';

/** The coding-agent CLI a settings screen is configuring, aliasing LLMProvider so agent-scoped settings read as being about an agent rather than a chat model. */
export type AgentProvider = LLMProvider;

/** One category of per-agent configuration in the agents settings tab (account, permissions, MCP servers, skills or the model library); use it to key which panel the tab renders. */
export type AgentCategory = 'account' | 'permissions' | 'mcp' | 'skills' | 'models';

/** How much Codex may do without asking, from prompting on every edit to bypassing permission checks entirely; persisted as the Codex agent's permission setting. */
export type CodexPermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions';

/**
 * One Codex upstream provider as `GET /api/settings/codex/model-providers` returns it.
 *
 * `id` is the key Codex uses in `model_providers.<id>`; `baseUrl` is the Responses API root,
 * `envKey` is the child environment variable the secret is handed over in, and `tokenFile` is
 * the resolved path the runtime reads the secret from. The secret itself is NEVER part of this
 * reading: `tokenSet` says only whether the token file currently holds a non-empty value.
 * `wireApi` is always `responses`. `warnings` names fields the project file carried that this
 * surface does not understand, plus an unusable token file. Mirrors the server's
 * `CodexModelProvider` (compared by `wireContractTypeSync.test.ts`).
 */
export type CodexModelProvider = {
  id: string;
  name: string;
  baseUrl: string;
  envKey: string;
  tokenFile: string;
  wireApi: 'responses';
  /** Static request headers Codex sends to this provider (`http_headers`). */
  httpHeaders?: Record<string, string>;
  /** Header name → environment variable holding that header's value. */
  envHttpHeaders?: Record<string, string>;
  /** Query parameters appended to every request (`query_params`). */
  queryParams?: Record<string, string>;
  requestMaxRetries?: number;
  streamMaxRetries?: number;
  streamIdleTimeoutMs?: number;
  /** A Codex-native model catalog URL this provider serves (`model_catalog_url`). */
  modelCatalogUrl?: string;
  /** Top-level Codex `model_context_window` override for this provider's models. */
  modelContextWindow?: number;
  /** Top-level Codex `model_auto_compact_token_limit` override. */
  modelAutoCompactTokenLimit?: number;
  tokenSet: boolean;
  warnings: string[];
};

/**
 * The whole `GET /api/settings/codex/model-providers` reading: the file this process reads and
 * writes, its content hash (`version`, which a save must send back as `expectedVersion`), the
 * sorted registry, and document-level warnings. Mirrors the server's
 * `CodexModelProvidersReading` (compared by `wireContractTypeSync.test.ts`).
 */
export type CodexModelProvidersReading = {
  path: string;
  version: string;
  providers: CodexModelProvider[];
  warnings: string[];
};

/** A project as the settings dialog needs it - a required identifier in `name` plus optional display name and paths - passed down to the MCP and skills panels so they can scope configuration to a project. */
export type AgentSettingsProject = {
  name: string;
  displayName?: string;
  fullPath?: string;
  path?: string;
};

/** Claude's persisted permission settings: the allowed and disallowed tool patterns and whether permission prompts are skipped; read and written as one unit by the settings controller. */
export type ClaudePermissionsState = {
  allowedTools: string[];
  disallowedTools: string[];
  skipPermissions: boolean;
};

/** The user's notification settings, grouped into delivery channels (in-app, web push, desktop, sound) and the events that trigger them; mirrors the payload of the notification preferences API. */
export type NotificationPreferencesState = {
  channels: {
    inApp: boolean;
    webPush: boolean;
    desktop: boolean;
    sound: boolean;
  };
  events: {
    actionRequired: boolean;
    stop: boolean;
    error: boolean;
  };
};

/** Cursor's persisted permission settings: the allowed and disallowed command patterns and whether permission prompts are skipped; read and written as one unit by the settings controller. */
export type CursorPermissionsState = {
  allowedCommands: string[];
  disallowedCommands: string[];
  skipPermissions: boolean;
};

/** The code editor display preferences shown in the appearance tab (word wrap, minimap, line numbers and font size), stored together as one server-backed `codeEditorSettings` preference. */
export type CodeEditorSettingsState = {
  wordWrap: boolean;
  showMinimap: boolean;
  lineNumbers: boolean;
  fontSize: string;
};

//----------------- SETTINGS CREDENTIALS ------------

/** One stored personal access token as the server returns it, carrying its display prefix, name, scopes and timestamps — never the plaintext or the stored hash; render it, do not rebuild it. */
export type AccessTokenItem = {
  id: number;
  tokenPrefix: string;
  name: string | null;
  scopes: string[];
  expiresAt: string;
  lastUsed: string | null;
  createdAt: string | null;
  revokedAt: string | null;
};

/** A freshly issued personal access token: the only time `plaintext` is available. Show it once and never persist it; every other field matches the stored AccessTokenItem. */
export type CreatedAccessToken = {
  id: number;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  expiresAt: string;
  lastUsed: string | null;
  createdAt: string | null;
  plaintext: string;
};

/** One OAuth access/refresh token as `GET /api/settings/oauth-tokens` returns it — read-only, and never carrying the stored hash. `clientName` is the OAuth client the token's grant belongs to (the token row itself has no name), and `kind` is `oauth_access` or `oauth_refresh`. The advanced list renders it; it is never created or revoked from there. */
export type OAuthTokenItem = {
  id: number;
  kind: string;
  tokenPrefix: string;
  clientName: string | null;
  scopes: string[];
  createdAt: string | null;
  expiresAt: string;
  lastUsed: string | null;
  revokedAt: string | null;
};

/** The Cloudpit MCP gateway's read-only status as `GET /api/settings/mcp-gateway` returns it: whether the gateway is enabled, the path it answers on, and the base url an MCP client should dial. */
export type McpGatewayStatus = {
  enabled: boolean;
  path: string;
  baseUrl: string;
};

/** One stored GitHub credential as the server returns it, in snake_case, carrying its name, optional description, creation timestamp and active flag - never the token itself. */
export type GithubCredentialItem = {
  id: string;
  credential_name: string;
  description?: string | null;
  created_at: string;
  is_active: boolean;
};

/** One OAuth consent grant the signed-in user approved, as `GET /api/settings/oauth-grants` returns it: the client's display name, the host of its first registered callback, the granted scopes and the two timestamps. Never a token or a secret - the settings page renders it in the "connected apps" list and revokes it by `id`. */
export type ConnectedAppGrant = {
  id: number;
  clientId: string;
  clientName: string | null;
  redirectHost: string | null;
  scopes: string[];
  createdAt: string | null;
  lastUsed: string | null;
};

/** One registered OAuth client as `GET /api/settings/oauth-clients` returns it: how it was created (`dcr` or `manual`), where it redirects and whether an operator has disabled it. Rendered in the "OAuth clients (advanced)" list; disabling it by `clientId` cascades to its grants' tokens. */
export type OAuthClientItem = {
  clientId: string;
  clientName: string | null;
  redirectHost: string | null;
  createdVia: string;
  disabledAt: string | null;
};

/** A freshly created manual OAuth client, as `POST /api/oauth/clients` answers it: `clientSecret` is plaintext and appears in this response only, so it must be shown once and never persisted. The stored client exposes every other field through OAuthClientItem. */
export type CreatedOAuthClient = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  clientSecret: string;
};

/** One scope the consent page offers, as `GET /api/oauth/authorize/context` returns it: the scope id, a human-readable description, whether it is the pinned read scope (`required`) and whether granting it lets the client change something (`writable`). `group` files the row under the screen's read or state-changing heading; `risk` is a stable code naming what makes a state-changing scope risky (a key into the consent namespace's `scopes.risk.*` strings) or null for the pinned read scope. The page renders one checked-or-not checkbox per row and disables the required one. */
export type OAuthConsentScopeOption = {
  scope: string;
  description: string;
  required: boolean;
  writable: boolean;
  group: 'read' | 'write';
  risk: string | null;
};

/** The authorization request as `GET /api/oauth/authorize/context` answers it, once its `(client_id, redirect_uri)` pair has been validated: the client's display name, the host of its registered callback (the anti-phishing "you will be sent to" line), the request's own `state` echoed verbatim, and the whole scope vocabulary flagged for the screen. DCR is open, so the client's name is self-reported: `clientCreatedAt`/`clientCreatedVia` carry the registration provenance the page shows as data, and `accessTokenTtlSeconds` is the provider's real access-token lifetime (never a hardcoded copy) for the page's token-lifetime line. */
export type OAuthConsentContext = {
  clientName: string;
  callbackHost: string;
  redirectUri: string;
  scopes: OAuthConsentScopeOption[];
  state: string | null;
  clientCreatedAt: string | null;
  clientCreatedVia: string | null;
  accessTokenTtlSeconds: number;
};

/** The decision the consent page submits to `POST /api/oauth/authorize/decision`. Field names are the authorization request's own (snake_case); `action` is the user's choice and `scopes` is the checkbox selection, which the server intersects with its vocabulary before granting. */
export type OAuthConsentDecisionRequest = {
  client_id: string;
  redirect_uri: string;
  state: string | null;
  code_challenge: string | null;
  code_challenge_method: string | null;
  scopes: string[];
  action: 'allow' | 'deny';
  /** The signed-in user's password, re-entered to confirm an Allow. The server requires and verifies it (behind a per-source rate limit) only when the decision's grant set reaches past the read scope; an empty value is a failed confirmation, never a bypass. */
  password: string;
};

/** The decision's answer, as `POST /api/oauth/authorize/decision` returns it: the client callback URL the browser must be sent to — carrying `code` and `state` on allow, or `error=access_denied` and `state` on deny. The page performs the navigation itself with `window.location.assign`. */
export type OAuthConsentDecisionResponse = {
  redirectTo: string;
};

//----------------- VOICE CLIENT ASSETS ------------

/**
 * One file of the browser recogniser's deployment, as the SERVER reads its own disk: whether it is
 * there and how large it is. `expectedBytes` is the pinned size where the front end pins one and null
 * otherwise. Produced by the client-assets reading and consumed when the reason for a refusal is
 * built.
 */
export type VoiceClientAssetFile = {
  name: string;
  present: boolean;
  bytes: number | null;
  expectedBytes: number | null;
};

/**
 * The server's reading of the browser recogniser's model directory: whether one is configured, which
 * environment variable supplied it (`VOICE_CLIENT_MODEL_DIR`, or the `SENSEVOICE_MODEL_DIR`
 * fallback), and the state of the two files it must hold. `ready` is the server's verdict, true only
 * when both files are present and `model.int8.onnx` is the pinned size. The front end reads this
 * before it downloads anything.
 */
export type VoiceClientReadiness = {
  configured: boolean;
  directory: string | null;
  source: 'VOICE_CLIENT_MODEL_DIR' | 'SENSEVOICE_MODEL_DIR' | null;
  model: VoiceClientAssetFile;
  tokens: VoiceClientAssetFile;
  ready: boolean;
};

/**
 * The same-origin URLs the browser recogniser fetches: the two model-directory files and the
 * onnxruntime-web entry plus its WASM directory prefix. Produced by `voiceClientAssetPaths` from
 * Vite's `BASE_URL`, so a sub-path deployment resolves every one of them under its prefix.
 */
export type VoiceClientAssetPaths = {
  modelUrl: string;
  tokensUrl: string;
  ortScriptUrl: string;
  ortWasmPaths: string;
};

/**
 * One recogniser as the deployment publishes it, kept for the routing decisions that cannot be made
 * from the user's settings alone.
 *
 * WHY THE CLIENT HOLDS THESE ROWS AT ALL. `AsrCapabilities.locality` decides what may happen to a
 * user's audio, and the declarations live in the registry the SERVER compiles; the browser's copy of
 * the registry names the same providers but answers about the browser's own adapters, not about what
 * this deployment can actually serve. The health payload is the one reading that carries both, so it
 * is what the fallback resolver below reads: a recogniser this deployment does not publish is not a
 * recogniser to hand an upload to.
 *
 * `capabilities` and `runtime` are `null` rather than absent for the same reason every other lenient
 * reader in this codebase spells it that way: a row from a server too old to send the field, or one
 * that sent something unreadable, must be visibly unusable rather than silently missing.
 */
export type VoiceProviderRow = {
  id: string;
  label: string;
  configured: boolean;
  capabilities: AsrCapabilities | null;
  runtime: AsrRuntimeStatus | null;
};
