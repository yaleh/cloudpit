import type { LLMProvider } from './provider-message.js';
import type { SessionLaunchSelection } from './provider-launch.js';

//----------------- PROVIDER SKILL TYPES ------------
/**
 * Scope where a provider skill definition was discovered.
 *
 * Provider skill adapters should use this to describe the origin of each
 * skill markdown file without leaking provider-specific folder names into route
 * contracts. `repo` is used for Codex repository lookup locations, while
 * `project` is used for providers that treat workspace-local skills as project
 * scoped.
 */
export type ProviderSkillScope = 'user' | 'project' | 'plugin' | 'repo' | 'admin' | 'system';

/**
 * Shared input accepted by provider skill listing operations.
 *
 * Routes pass `workspacePath` when a caller wants project/repository skills for
 * a specific folder. Providers should fall back to the backend process cwd when
 * this option is omitted.
 */
export type ProviderSkillListOptions = {
  workspacePath?: string;
};

/**
 * One supporting file bundled with an uploaded provider skill.
 *
 * `relativePath` is resolved below the installed skill directory and must never
 * be absolute or contain traversal segments. Text files may use `utf8`; binary
 * scripts and assets should use `base64` so JSON transport does not corrupt
 * their bytes.
 */
export type ProviderSkillCreateFile = {
  relativePath: string;
  content: string;
  encoding: 'utf8' | 'base64';
};

/**
 * One skill markdown payload submitted for provider-managed installation.
 *
 * `content` is the raw markdown body that will be written to `SKILL.md`.
 * `directoryName` lets callers control the target folder name explicitly when
 * they want stable filesystem paths that differ from the markdown front matter
 * `name` field. `fileName` is optional upload metadata used only as a final
 * fallback when no directory name or front matter name is present. `files`
 * carries scripts, references, and other files from a complete skill folder.
 */
export type ProviderSkillCreateEntry = {
  content: string;
  directoryName?: string;
  fileName?: string;
  files?: ProviderSkillCreateFile[];
};

/**
 * Shared input accepted by provider skill creation operations.
 *
 * The service layer batches multiple skill definitions in one request. Each
 * entry can contain only markdown or a complete skill folder.
 */
export type ProviderSkillCreateInput = {
  entries: ProviderSkillCreateEntry[];
};

export type ProviderSkillRemoveInput = {
  directoryName: string;
};

/**
 * Normalized skill record returned by provider skill adapters.
 *
 * The `command` value is the exact invocation text the selected provider expects
 * for this skill. Claude plugin skills use a namespaced command such as
 * `/plugin-name:skill-name`, while Codex skills use the `$skill-name` form.
 * `sourcePath` points to the skill markdown file that produced the record so
 * callers can distinguish duplicate skill names across scopes.
 */
export type ProviderSkill = {
  provider: LLMProvider;
  name: string;
  description: string;
  command: string;
  scope: ProviderSkillScope;
  sourcePath: string;
  pluginName?: string;
  pluginId?: string;
};

//----------------- PROVIDER COMMAND TYPES ------------
/**
 * One command a provider advertises for its own slash menu.
 *
 * Unlike a {@link ProviderSkill}, a provider command is not read from a
 * `SKILL.md`. It is whatever the provider's runtime announced at session
 * creation (agy's ACP `available_commands_update`), so the app can show a
 * command it cannot execute itself: picking one inserts the command text into
 * the composer, exactly like a skill.
 */
export type ProviderCommand = {
  /** The provider's own command name, without a leading slash (`goal`, `swarm`). */
  name: string;
  /** The provider's sentence describing what the command does. */
  description?: string;
};

/** Shared input accepted by provider command listings. */
export type ProviderCommandListOptions = {
  /** Restrict the answer to one app session's resident commands. */
  sessionId?: string;
};

/**
 * Internal source descriptor consumed by shared provider skill discovery logic.
 *
 * Concrete provider adapters build these records from their native lookup rules.
 * The shared skills provider then scans `rootDir` for child skill markdown files
 * and uses `commandForSkill` or `commandPrefix` to produce the provider-specific
 * invocation command. Set `recursive` only when a provider stores skills under
 * arbitrary nested folders below the source root.
 */
export type ProviderSkillSource = {
  scope: ProviderSkillScope;
  rootDir: string;
  recursive?: boolean;
  commandPrefix?: '/' | '$';
  commandForSkill?: (skillName: string) => string;
  pluginName?: string;
  pluginId?: string;
};

// ---------------------------
//----------------- SHARED ERROR TYPES ------------
/**
 * Optional metadata used when constructing application-level errors.
 *
 * `statusCode` should reflect the HTTP response status, while `code` identifies
 * the stable machine-readable error category.
 */
export type AppErrorOptions = {
  code?: string;
  statusCode?: number;
  details?: unknown;
};

// ---------------------------
//----------------- MCP TYPES ------------
/**
 * Scope where an MCP server definition is stored and resolved.
 *
 * `user` is global for a user account, `local` is provider-local, and `project`
 * is tied to a specific project path.
 */
export type McpScope = 'user' | 'local' | 'project';

/**
 * Transport protocol used by an MCP server definition.
 */
export type McpTransport = 'stdio' | 'http' | 'sse';

/**
 * Normalized MCP server model exposed to frontend and route handlers.
 *
 * Provider adapters should map provider-native config to this structure before
 * returning results.
 */
export type ProviderMcpServer = {
  provider: LLMProvider;
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  envVars?: string[];
  bearerTokenEnvVar?: string;
  envHttpHeaders?: Record<string, string>;
};

/**
 * Payload for create/update MCP server operations.
 *
 * Routes and services should accept this type, validate it, and then persist it
 * through provider-specific MCP repositories.
 */
export type UpsertProviderMcpServerInput = {
  name: string;
  scope?: McpScope;
  transport: McpTransport;
  workspacePath?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  envVars?: string[];
  bearerTokenEnvVar?: string;
  envHttpHeaders?: Record<string, string>;
};

// ---------------------------
//----------------- PROVIDER AUTH TYPES ------------
/**
 * Authentication status result returned by provider health checks.
 *
 * This shape is consumed by settings/status endpoints to report installation and
 * credential state for each provider.
 */
export type ProviderAuthStatus = {
  installed: boolean;
  provider: LLMProvider;
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error?: string;
};

// ---------------------------
//----------------- SHARED DATABASE CREDENTIAL TYPES ------------
/**
 * Safe credential view returned by credential listing APIs.
 *
 * This intentionally excludes the raw credential secret while still exposing
 * metadata needed for UI rendering and management operations.
 */
export type CredentialPublicRow = {
  id: number;
  credential_name: string;
  credential_type: string;
  description: string | null;
  created_at: string;
  is_active: number;
};

/**
 * Result returned after creating a credential record.
 *
 * Use this return shape when callers need the created id and display metadata,
 * but must never receive the stored secret value.
 */
export type CreateCredentialResult = {
  id: number | bigint;
  credentialName: string;
  credentialType: string;
};

// ---------------------------

//----------------- PROVIDER SETTINGS SURFACE ------------
/**
 * One reading of a provider-owned settings surface. `version` is the content
 * proof a save must echo (the settings API renders it as the ETag); everything
 * else is the provider's own panel data, forwarded verbatim.
 */
export type ProviderSettingsReading = { version: string } & Record<string, unknown>;

/**
 * A provider-owned settings surface: the model file its own CLI reads.
 *
 * Same seam shape as `shell`/`tokenUsage`/`sessionAddress`: the provider states
 * WHERE its panel lives (`mountPath`) and HOW to read/write it, so the settings
 * module mounts the data without branching on a provider id. `write` receives
 * the raw request body and the optional `If-Match` version; validation and the
 * 409 conflict belong to the provider's own file layer.
 */
export interface IProviderSettingsSurface {
  /** The path segment the settings API mounts this surface under (e.g. `codebuddy`). */
  readonly mountPath: string;
  /** GET reading; `version` becomes the response ETag. */
  read(): ProviderSettingsReading;
  /** PUT: a version-guarded replacement of the surface's model list. */
  write(input: {
    body: unknown;
    headerVersion?: string | undefined;
  }): ProviderSettingsReading | Promise<ProviderSettingsReading>;
  /** POST `<mountPath>/models/test`; absent when the surface has no probe. */
  test?(input: { body: unknown }): Promise<Record<string, unknown>>;
}

//----------------- PROVIDER LAUNCH METADATA ------------
/**
 * The launch metadata one provider persists and reads back for a session.
 *
 * Providers differ here: agy binds a session to the service profile (and model)
 * its offer belonged to, while every other provider has no such identity to
 * record. Stating that difference as a provider-owned capability keeps both the
 * creation route and the restore assembly from naming a provider: they read the
 * facet off the provider object and persist/read whatever it declares.
 *
 * Absence is the fail-closed answer — a provider with no facet records nothing
 * at creation and reports no recorded profile at restore, even if a row carries
 * a leftover value.
 */
export interface IProviderLaunchMetadata {
  /** Persists the provider-specific metadata a session is created under. */
  bindSessionMetadata(input: {
    sessionId: string;
    selection: Pick<SessionLaunchSelection, 'model' | 'serviceProfileId'>;
  }): void;
  /** The service profile this session's row recorded, or null when it has none. */
  recordedServiceProfileId(sessionId: string): string | null;
}

//----------------- PROVIDER CONVERSATION SEARCH ------------
/** One highlighted range inside a search hit. */
export type ProviderConversationSearchHighlight = {
  start: number;
  end: number;
};

/** The snippet and highlight ranges a search hit is rendered with. */
export type ProviderConversationSearchSnippet = {
  snippet: string;
  highlights: ProviderConversationSearchHighlight[];
};

/** One matched transcript message, in the provider-neutral search shape. */
export type ProviderConversationSearchMatch = {
  role: string;
  snippet: string;
  highlights: ProviderConversationSearchHighlight[];
  timestamp: string | null;
  provider: string;
  messageUuid?: string | null;
};

/** One app session's search hit set, in the provider-neutral search shape. */
export type ProviderConversationSearchResult = {
  sessionId: string;
  provider: string;
  sessionSummary: string;
  matches: ProviderConversationSearchMatch[];
};

/**
 * The app session row a provider's own transcript parser reads.
 *
 * Declared structurally, like {@link ProviderTokenUsageSession}, so a provider
 * directory parses its transcript without importing the database repository.
 */
export type ProviderConversationSearchSession = {
  session_id: string;
  provider: string;
  provider_session_id?: string | null;
  jsonl_path: string;
  custom_name?: string | null;
};

/**
 * The shared scan state one parser reads while it walks its own transcript.
 *
 * The scan owns which files to visit, the query match and snippet rendering,
 * and the per-search caches; the parser owns the row format. `totalMatches` is
 * mutable because a parser must stop adding hits once the call's limit is
 * reached, and the pre-index caches belong to the parser that asked for them.
 */
export interface ProviderConversationSearchRuntime {
  matchesQuery(text: string): boolean;
  buildSnippet(text: string): ProviderConversationSearchSnippet;
  /** The scan's own path spelling, so a parser's file key compares equal. */
  normalizeComparablePath(inputPath: string): string;
  readonly limit: number;
  totalMatches: number;
  isAborted(): boolean;
  readonly matchedSessionKeys: ReadonlySet<string>;
  readonly claudeSessionsByFileKey: Map<string, ProviderConversationSearchSession[]>;
  readonly claudeFileResultsCache: Map<string, Map<string, ProviderConversationSearchResult>>;
}

/**
 * One provider's native conversation-search strategy, mounted beside the
 * implementation as `IProvider.conversationSearch`.
 *
 * A provider whose runtime writes a transcript this service can parse mounts a
 * facet; the shared orchestration then treats parseable providers as whatever
 * the registry holds instead of naming them. `parse` owns the row format.
 * `indexSessionsForFile` is the optional pre-index a parser needs when several
 * app sessions share one transcript file — the shared scan still decides WHICH
 * files to visit, the facet decides what its parser sees there.
 *
 * Absent facet means "this provider's transcript is not searchable", and a
 * session row of that provider is dropped from the scan rather than parsed by a
 * neighboring provider's reader.
 */
export interface IProviderConversationSearch {
  readonly provider: string;
  parse(
    session: ProviderConversationSearchSession,
    runtime: ProviderConversationSearchRuntime,
  ): Promise<ProviderConversationSearchResult | null>;
  indexSessionsForFile?(
    provider: string,
    fileKey: string,
    sessions: ProviderConversationSearchSession[],
    runtime: ProviderConversationSearchRuntime,
  ): void;
}
