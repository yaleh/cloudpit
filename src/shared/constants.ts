import {
  Activity,
  Bell, Bot, BrainCircuit,
  GitBranch,
  Globe,
  Info,
  KeyRound,
  Laptop,
  ListChecks,
  Mic,
  MonitorPlay,
  Palette,
  Plug,
  Rocket,
  User,
  Users,
} from 'lucide-react';
import type { ComponentType } from 'react';

import type {
  ApprovalDecisionChannel,
  FileStatusCode,
  LLMProvider,
  McpProvider,
  McpScope,
  McpTransport,
  QuayInFlightPhase,
  SettingsMainTab,
} from '@/shared/types';

/**
 * Every setting the server stores for a user, plus its key union.
 *
 * Declared here rather than in the settings store so `constants.ts` (which needs
 * the key union for `PROVIDER_PERMISSION_PREFERENCE_KEYS`) does not have to
 * import the settings package — that would make the root depend on a subpackage
 * while every subpackage already depends on the root.
 */
export type UserPreferences = {
  // The light/dark theme, the composer's send key and `voiceShortcuts` are
  // DEVICE settings and deliberately absent here: see
  // `src/shared/settings/deviceSettings.ts`. They are not written to, or
  // hydrated from, the account copy.
  userLanguage: string;
  tasksEnabled: boolean;
  projectSortOrder: 'name' | 'date';
  claudePermissions: unknown;
  cursorPermissions: unknown;
  codexPermissions: unknown;
  opencodePermissions: unknown;
  agyPermissions: unknown;
  codebuddyPermissions: unknown;
  dshPermissions: unknown;
  codeEditorSettings: unknown;
  uiPreferences: unknown;
  selectedProvider: string;
};

export type UserPreferenceKey = keyof UserPreferences;

/** The four buckets the git changes view sorts working-tree files into. */
type GitStatusFileGroup = 'modified' | 'added' | 'deleted' | 'untracked';

//----------------- BRANDING ------------

/**
 * Font stack used to render the Cloudpit wordmark consistently wherever the brand name
 * appears as text. Apply it inline so the wordmark does not inherit a themed font.
 */
export const CLOUDCLI_WORDMARK_FONT_FAMILY =
  'ui-sans-serif, system-ui, sans-serif, Apple Color Emoji, Segoe UI Emoji, Segoe UI Symbol, Noto Color Emoji';

/**
 * The product's brand identity under the Cloudpit name. User-visible surfaces (the auth
 * screens, sidebar footer and About tab) read `name` instead of spelling the product name
 * again, so a future brand change has one source. The distribution identity (npm package and
 * desktop artifact) lives in `package.json`.
 */
export const BRAND = {
  name: 'Cloudpit',
  shortName: 'Cloudpit',
  packageName: '@yalehwang/cloudpit',
  repository: 'yaleh/cloudpit',
  scheme: 'cloudpit',
} as const;

// ---------------------------
//----------------- APPLICATION VERSION ------------

/**
 * Version of the installed package, baked into the client bundle at build time.
 * Compare it with the version reported by `/health` to detect a package that was
 * updated without restarting the server. Empty outside a Vite build (for example
 * under the `tsx` test runner), where no build-time value is injected.
 */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

// ---------------------------
//----------------- SETTINGS NAVIGATION ------------

/** The five groups a settings tab belongs to; a later grouping pass consumes them. */
export type SettingsTabGroup = 'models' | 'personal' | 'access' | 'tools' | 'system';

/** Shape of one entry in `SETTINGS_MAIN_TABS`; only that constant needs it. */
export type SettingsMainTabMeta = {
  id: SettingsMainTab;
  /** Translation key under the `settings` namespace (`mainTabs.*`). */
  labelKey: string;
  /** English copy used when the locale has not translated this tab yet. */
  defaultLabel: string;
  keywords: string;
  icon: ComponentType<{ className?: string }>;
  group: SettingsTabGroup;
  /** A shared-instance Reader may open this tab: it cannot change server state. */
  readerAllowed: boolean;
  /** Only an Owner of a shared instance may open this tab. */
  ownerOnly: boolean;
};

/**
 * The ONE ordered list of top-level settings tabs. The settings sidebar, the command
 * palette's settings group, the deep-link whitelist (`normalizeMainTab`) and the
 * shared-instance Reader's allowed set all derive from it, so those four can no
 * longer drift apart. Array order is the sidebar's visible order.
 */
export const SETTINGS_MAIN_TABS: SettingsMainTabMeta[] = [
  { id: 'agents', labelKey: 'mainTabs.agents', defaultLabel: 'Agents', keywords: 'agents subagents claude code', icon: Bot, group: 'models', readerAllowed: false, ownerOnly: false },
  { id: 'appearance', labelKey: 'mainTabs.appearance', defaultLabel: 'Appearance', keywords: 'appearance theme dark light language', icon: Palette, group: 'personal', readerAllowed: true, ownerOnly: false },
  { id: 'thisDevice', labelKey: 'mainTabs.thisDevice', defaultLabel: 'This device', keywords: 'this device theme send key voice shortcuts local', icon: Laptop, group: 'personal', readerAllowed: true, ownerOnly: false },
  { id: 'account', labelKey: 'mainTabs.account', defaultLabel: 'Account', keywords: 'account username role password identity', icon: User, group: 'personal', readerAllowed: true, ownerOnly: false },
  { id: 'git', labelKey: 'mainTabs.git', defaultLabel: 'Git', keywords: 'git github commits', icon: GitBranch, group: 'tools', readerAllowed: false, ownerOnly: false },
  { id: 'api', labelKey: 'mainTabs.apiTokens', defaultLabel: 'API Tokens', keywords: 'api tokens auth keys', icon: KeyRound, group: 'access', readerAllowed: false, ownerOnly: false },
  { id: 'remoteAccess', labelKey: 'mainTabs.remoteAccess', defaultLabel: 'Remote Access', keywords: 'remote access tunnel host network share', icon: Globe, group: 'access', readerAllowed: false, ownerOnly: false },
  { id: 'voice', labelKey: 'mainTabs.voice', defaultLabel: 'Voice', keywords: 'voice microphone vad realtime speech', icon: Mic, group: 'models', readerAllowed: false, ownerOnly: false },
  { id: 'tasks', labelKey: 'mainTabs.tasks', defaultLabel: 'Tasks', keywords: 'tasks taskmaster', icon: ListChecks, group: 'tools', readerAllowed: false, ownerOnly: false },
  { id: 'inference', labelKey: 'mainTabs.inference', defaultLabel: 'Inference', keywords: 'inference llm profiles gateway model api key', icon: BrainCircuit, group: 'models', readerAllowed: false, ownerOnly: false },
  { id: 'cockpit', labelKey: 'mainTabs.cockpit', defaultLabel: 'Cockpit', keywords: 'cockpit operators fleet', icon: Rocket, group: 'tools', readerAllowed: false, ownerOnly: false },
  { id: 'browser', labelKey: 'mainTabs.browser', defaultLabel: 'Browser', keywords: 'browser playwright chromium automation', icon: MonitorPlay, group: 'tools', readerAllowed: false, ownerOnly: false },
  { id: 'plugins', labelKey: 'mainTabs.plugins', defaultLabel: 'Plugins', keywords: 'plugins extensions integrations', icon: Plug, group: 'tools', readerAllowed: false, ownerOnly: false },
  { id: 'notifications', labelKey: 'mainTabs.notifications', defaultLabel: 'Notifications', keywords: 'notifications alerts push', icon: Bell, group: 'system', readerAllowed: false, ownerOnly: false },
  { id: 'about', labelKey: 'mainTabs.about', defaultLabel: 'About', keywords: 'about version info', icon: Info, group: 'system', readerAllowed: true, ownerOnly: false },
  { id: 'diagnostics', labelKey: 'mainTabs.diagnostics', defaultLabel: 'Diagnostics', keywords: 'diagnostics logs health debug', icon: Activity, group: 'system', readerAllowed: false, ownerOnly: false },
  { id: 'sharedInstanceUsers', labelKey: 'mainTabs.sharedInstanceUsers', defaultLabel: 'Users & Roles', keywords: 'users roles accounts shared instance owner', icon: Users, group: 'access', readerAllowed: false, ownerOnly: true },
];

/** @returns true when `value` names one of the registered settings tabs. */
export function isSettingsMainTab(value: unknown): value is SettingsMainTab {
  return typeof value === 'string' && SETTINGS_MAIN_TABS.some((tab) => tab.id === value);
}

/**
 * The tabs a principal may see: a Reader keeps only `readerAllowed` tabs, and an
 * owner-only tab is dropped unless the current principal can manage accounts.
 * This is visibility, never authorization — the server gate still refuses a write.
 */
export function visibleSettingsTabs({
  readOnly,
  canManageAccounts,
}: {
  readOnly: boolean;
  canManageAccounts: boolean;
}): SettingsMainTabMeta[] {
  if (readOnly) {
    return SETTINGS_MAIN_TABS.filter((tab) => tab.readerAllowed);
  }

  return SETTINGS_MAIN_TABS.filter((tab) => !tab.ownerOnly || canManageAccounts);
}

// ---------------------------
//----------------- CHAT REASONING EFFORT ------------

/**
 * Sentinel effort value meaning "use whatever the model defaults to". The composer's model
 * menu renders it as the first choice and the provider state treats it as "no explicit effort".
 */
export const DEFAULT_EFFORT_VALUE = 'default';

// ---------------------------
//----------------- FILE UPLOAD LIMITS ------------

/** Largest single file the upload endpoint accepts, in megabytes. Source of truth for the two derived limits below. */
export const MAX_FILE_UPLOAD_SIZE_MB = 200;

/** `MAX_FILE_UPLOAD_SIZE_MB` in bytes, for comparing against `File.size` before uploading. */
export const MAX_FILE_UPLOAD_SIZE_BYTES = MAX_FILE_UPLOAD_SIZE_MB * 1024 * 1024;

/** Human-readable form of the size limit, shown in the file tree header and in upload errors. */
export const MAX_FILE_UPLOAD_SIZE_LABEL = `${MAX_FILE_UPLOAD_SIZE_MB}MB`;

// ---------------------------
//----------------- GIT CHANGE GROUPS ------------

/** Shape of one entry in `FILE_STATUS_GROUPS`; only that constant needs it. */
type GitStatusGroupEntry = {
  key: GitStatusFileGroup;
  status: FileStatusCode;
};

/**
 * The order in which the git changes view groups files, and the status code each group holds.
 * Both the change list and the status-grouping helper iterate it so the two stay aligned.
 */
export const FILE_STATUS_GROUPS: GitStatusGroupEntry[] = [
  { key: 'modified', status: 'M' },
  { key: 'added', status: 'A' },
  { key: 'deleted', status: 'D' },
  { key: 'untracked', status: 'U' },
];

// ---------------------------
//----------------- MCP SERVER CAPABILITIES ------------

/** Display name for each provider that can host MCP servers, used in headings and buttons. */
export const MCP_PROVIDER_NAMES: Record<McpProvider, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  opencode: 'OpenCode',
  agy: 'Antigravity',
  codebuddy: 'CodeBuddy',
  dsh: 'DeepSeek',
};

/** Scopes each provider can install an MCP server into; drives the scope selector and validation. */
export const MCP_SUPPORTED_SCOPES: Record<McpProvider, McpScope[]> = {
  claude: ['user', 'project', 'local'],
  cursor: ['user', 'project'],
  codex: ['user', 'project'],
  opencode: ['user', 'project'],
  // agy reads only the user-level `~/.gemini/config/mcp_config.json`; a project
  // scope would be a write no agy process picks up.
  agy: ['user'],
  // Only the user scope is mounted (proposal §5, `~/.codebuddy/.mcp.json`).
  // Project/local scopes were measured on the CLI, but this app's own reader
  // does not model them yet, so the selector must not offer a write it cannot
  // read back.
  codebuddy: ['user'],
  // DSH receives MCP servers only as `session/new` params; the app-owned
  // declaration is the user-scope `~/.agents/mcp_config.json`, so no
  // project/local DSH config exists to write.
  dsh: ['user'],
};

/** Transports each provider can talk to an MCP server over; drives the transport selector and validation. */
export const MCP_SUPPORTED_TRANSPORTS: Record<McpProvider, McpTransport[]> = {
  claude: ['stdio', 'http', 'sse'],
  cursor: ['stdio', 'http'],
  codex: ['stdio', 'http'],
  opencode: ['stdio', 'http'],
  agy: ['stdio'],
  // `initialize` advertises mcpCapabilities {http, sse} and `mcp add -t` accepts
  // all three; the user-scope file stores `type` verbatim (proposal §5).
  codebuddy: ['stdio', 'http', 'sse'],
  // DSH's ACP `initialize` advertises mcpCapabilities {http:true}; the store
  // accepts exactly the stable stdio and Streamable-HTTP declarations.
  dsh: ['stdio', 'http'],
};

/** Transports offered when configuring a global (provider-agnostic) MCP server. */
export const MCP_GLOBAL_SUPPORTED_TRANSPORTS: McpTransport[] = ['stdio', 'http'];

/** Whether a provider honours an MCP server's working-directory setting; the form hides the field when it does not. */
export const MCP_SUPPORTS_WORKING_DIRECTORY: Record<McpProvider, boolean> = {
  claude: false,
  cursor: false,
  codex: true,
  opencode: false,
  agy: false,
  // The user-scope file stores no working-directory key; the CLI's own entries
  // carry only type/command/args/env.
  codebuddy: false,
  // The app-owned `~/.agents/mcp_config.json` declaration carries no cwd; the
  // ACP `session/new` params are the only place DSH sees a server.
  dsh: false,
};

// ---------------------------
//----------------- QUICK SETTINGS PANEL ROWS ------------

/**
 * Class list for one row in the quick settings panel. Shared so plain rows and the clickable
 * toggle row (which appends `cursor-pointer`) stay visually identical.
 */
export const SETTING_ROW_CLASS =
  'flex items-center justify-between p-3 rounded-lg bg-muted/60 hover:bg-accent transition-colors border border-transparent hover:border-border';

// ---------------------------
//----------------- TERMINAL TIMING ------------

/**
 * Delay before the terminal is measured and fitted after it is attached. Gives the browser one
 * layout pass so the initial fit and the resize message sent to the backend use real dimensions.
 */
export const TERMINAL_INIT_DELAY_MS = 100;

// ---------------------------
//----------------- CODE EDITOR DISPLAY SETTINGS ------------

/**
 * The four localStorage keys the code-editor display settings used to live
 * under, kept only so `userSettings` can migrate an existing install onto the
 * stored `codeEditorSettings` preference. Nothing writes them any more.
 */
export const CODE_EDITOR_STORAGE_KEYS = {
  wordWrap: 'codeEditorWordWrap',
  showMinimap: 'codeEditorShowMinimap',
  lineNumbers: 'codeEditorLineNumbers',
  fontSize: 'codeEditorFontSize',
} as const;

/**
 * Values applied when a code-editor setting has never been written. These are
 * the editor's own historical defaults; the settings dialog used to carry its
 * own copy with a different fontSize, so merely opening it rewrote the user's
 * editor font.
 */
export const CODE_EDITOR_DEFAULTS = {
  wordWrap: false,
  showMinimap: true,
  lineNumbers: true,
  fontSize: '12',
} as const;

// ---------------------------
//----------------- PROVIDER TOOL SETTINGS STORAGE ------------

/**
 * Per-provider preference key holding that provider's tool-permission
 * settings, sent with every `chat.send`.
 *
 * `opencode` intentionally maps to its own key even though no settings UI
 * writes it yet: without the entry the lookup would fall through to Claude's
 * key and OpenCode sessions would silently inherit Claude's `skipPermissions`.
 */
export const PROVIDER_PERMISSION_PREFERENCE_KEYS: Record<LLMProvider, UserPreferenceKey> = {
  claude: 'claudePermissions',
  cursor: 'cursorPermissions',
  codex: 'codexPermissions',
  opencode: 'opencodePermissions',
  agy: 'agyPermissions',
  codebuddy: 'codebuddyPermissions',
  dsh: 'dshPermissions',
};

// ---------------------------
//----------------- PROVIDER DESCRIPTORS ------------

/**
 * The capability-matrix fields a provider descriptor may explain.
 *
 * These names are the server matrix's own (`provider-capabilities.service.ts`),
 * so a reason stated under one here answers the same boolean the server
 * measures. This is display data only: the server still decides what a provider
 * supports, and the descriptor only says WHY an absent affordance is absent.
 */
export type UnsupportedCapabilityKey =
  | 'supportsEffort'
  | 'supportsSessionForking'
  | 'supportsCustomModels';

/**
 * Everything the UI needs to render one provider's identity.
 *
 * This is the frontend half of the capability seam: the provider login modal
 * and the transcript header read this table instead of each holding their own
 * `provider === '…'` chain. Adding a provider means adding a row here (and its
 * locale copy), not editing every surface that names a provider.
 *
 * The provider's mark is the one field that does not live here: it is a React
 * component, and keeping the components in the UI package is what stops this
 * root module from importing `src/shared/ui`. The `src/shared/ui/logos/`
 * sub-package holds the matching `PROVIDER_LOGOS` table, keyed by the same
 * `LLMProvider` ids; a new provider adds one row in each table.
 *
 * The table is keyed by `LLMProvider` on purpose: the union is the closed set
 * of selectable providers, and an id outside it (the debug agent's runtime id)
 * is a value this table cannot describe — those callers keep their own
 * identity and use {@link resolveProviderDescriptor} to tell "known provider"
 * apart from "not in this build".
 */
export type ProviderDescriptor = {
  /** The provider's own name, as a user reads it ("Claude", "OpenCode"). */
  displayName: string;
  /** The model vendor this assistant defaults to, when it is not the assistant itself. */
  vendorLabel?: string;
  /** Heading of the provider login dialog. */
  loginTitle: string;
  /** CLI command that opens the provider's login flow. */
  loginCommand: string;
  /** Login command for the hosted platform, when it differs from `loginCommand`. */
  platformLoginCommand?: string;
  /** i18n leaf under the `chat` namespace for a transcript header's provider name. */
  messageLabelKey: string;
  /** Copy to use when a locale has no value for `messageLabelKey`. */
  messageLabelDefault?: string;
  /** Whether the transcript view strips a proposed-plan envelope from assistant text. */
  stripsProposedPlanEnvelope: boolean;
  /** Shell-tab and notice policy for a *resident* session; the view reads it without naming a provider. */
  residentUiPolicy: ResidentUiPolicy;
  /**
   * How the model editor configures a custom model's upstream.
   *
   * `env` renders the env-row editor, `codex-provider` the project provider picker, and
   * `codebuddy-models` the panel managing CodeBuddy's own user-level `models.json`; `none`
   * renders neither. This is the data half of the rule that no view branches on a provider id.
   */
  modelConfigKind: 'env' | 'codex-provider' | 'codebuddy-models' | 'none';
  /** Whether the env editor offers the LLM gateway template for this provider's models. */
  modelEnvGatewayTemplate: boolean;
  /**
   * Whether the model library may add/edit/duplicate custom model rows for this
   * provider. Mirrors the server matrix's `supportsCustomModels`; the server is
   * the enforcement point (409 `MODEL_CUSTOM_UNSUPPORTED`), and this row is what
   * keeps the UI from drawing a form whose submit could only fail. A provider
   * whose runtime selects only its own catalog (agy) answers `false`.
   */
  supportsCustomModels: boolean;
  /**
   * Whether this provider's catalog is produced by its own runtime — a list
   * advertised by a live `session/new`/`session/load` reply, or a gateway
   * profile read — rather than a static table. A tab that regains focus
   * re-reads such a catalog, because another tab/client may have repaired or
   * extended it. The row is the single source for that provider set; no caller
   * keeps its own `provider === '…'` list.
   */
  runtimeModelCatalog: boolean;
  /**
   * Whether a session's establishment is what makes this provider's catalog
   * readable. Until the runtime has answered `session/new`/`session/load` the
   * picker can only offer the one measured fallback row, so the client asks the
   * server once per established session. `false` where the catalog does not
   * depend on a first turn (`agy` reads its gateway profiles up front).
   */
  refreshCatalogOnSessionReady: boolean;
  /**
   * Whether Settings → Agents → Models shows this provider's project-owned upstream
   * provider registry beside the model library. Read by the agents category dispatcher so
   * the panel is chosen from this table rather than from a provider-id branch.
   */
  showsUpstreamProviderRegistry: boolean;
  /** Which permissions panel this provider mounts — a capability token, never a provider id. */
  permissionsPanel?: 'stored-allow-rule' | 'command-lists' | 'app-server-mode';
  /** Extra panels rendered above the model library (service profiles, custom endpoint). */
  modelPanels?: readonly ('service-profiles' | 'custom-endpoint')[];
  /** Settings → Skills mounts the provider skills panel unless this is false. */
  showsProviderSkills?: boolean;
  /** Authenticated-marker dot class in the agent selector; omitted falls back to muted. */
  selectorDotClass?: string;
  /** Provider-owned Settings panel rendered above the model library, when present. */
  settingsPanel?: 'dsh-profile';
  /** Whether the generic provider login modal represents a real login flow. */
  loginMode?: 'cli' | 'settings';
  /**
   * How a permission card can grant a persistent ("always") allow for this provider.
   *
   * `'scope'` sends `scope:'always'` on the decision (the ACP three-option
   * providers such as CodeBuddy map it to `allow_always`); `'remember-entry'` is
   * Claude's stored allow rule (`rememberEntry`); `'none'` offers no persistent
   * allow, so the card draws only once/deny. The approval banner reads this row
   * instead of branching on a provider id.
   */
  alwaysAllowMode: 'scope' | 'remember-entry' | 'none';
  /**
   * Why a capability the matrix measures as `false` is not offered, keyed by
   * the matrix field. The session menu and provider settings render these as a
   * readable note instead of letting the affordance vanish with no explanation.
   * A provider whose matrix value is `true`, or that states no reason, omits the
   * key and stays silent.
   */
  unsupportedCapabilityNotes?: Partial<Record<UnsupportedCapabilityKey, string>>;
};

/** The order the model picker lists assistants in. */
export const PROVIDER_ORDER: readonly LLMProvider[] = ['claude', 'codex', 'cursor', 'opencode', 'codebuddy', 'agy', 'dsh'];

/** One row per selectable provider; see {@link ProviderDescriptor}. */
export const PROVIDER_DESCRIPTORS: Record<LLMProvider, ProviderDescriptor> = {
  claude: {
    displayName: 'Claude',
    vendorLabel: 'Anthropic',
    loginTitle: 'Claude CLI Login',
    loginCommand: 'claude --dangerously-skip-permissions /login',
    messageLabelKey: 'messageTypes.claude',
    stripsProposedPlanEnvelope: false,
    // The resident host holds the conversation and its Shell would resume it.
    residentUiPolicy: { shell: 'closed', notice: 'shown' },
    modelConfigKind: 'env',
    modelEnvGatewayTemplate: true,
    supportsCustomModels: true,
    runtimeModelCatalog: false,
    refreshCatalogOnSessionReady: false,
    showsUpstreamProviderRegistry: false,
    // Claude's "always" is a stored allow rule, carried as `rememberEntry`.
    alwaysAllowMode: 'remember-entry',
    permissionsPanel: 'stored-allow-rule',
    selectorDotClass: 'bg-blue-500',
  },
  cursor: {
    displayName: 'Cursor',
    vendorLabel: 'Cursor',
    loginTitle: 'Cursor CLI Login',
    loginCommand: 'cursor-agent login',
    messageLabelKey: 'messageTypes.cursor',
    stripsProposedPlanEnvelope: false,
    // Not resident-capable (`lifecycleModes`), so this is never consulted.
    residentUiPolicy: { shell: 'open', notice: 'hidden' },
    modelConfigKind: 'env',
    modelEnvGatewayTemplate: false,
    supportsCustomModels: true,
    runtimeModelCatalog: false,
    refreshCatalogOnSessionReady: false,
    showsUpstreamProviderRegistry: false,
    // No persistent grant: the approval card offers once/deny only.
    alwaysAllowMode: 'none',
    permissionsPanel: 'command-lists',
    selectorDotClass: 'bg-purple-500',
  },
  codex: {
    displayName: 'Codex',
    vendorLabel: 'OpenAI',
    loginTitle: 'Codex CLI Login',
    loginCommand: 'codex login',
    platformLoginCommand: 'codex login --device-auth',
    messageLabelKey: 'messageTypes.codex',
    stripsProposedPlanEnvelope: true,
    // A Codex resident session keeps an ordinary terminal: the Shell launches
    // the bare CLI and never resumes the app-server's held thread.
    residentUiPolicy: { shell: 'open', notice: 'hidden' },
    // Codex models bind to a project-owned upstream provider instead of env rows.
    modelConfigKind: 'codex-provider',
    modelEnvGatewayTemplate: false,
    supportsCustomModels: true,
    runtimeModelCatalog: false,
    refreshCatalogOnSessionReady: false,
    showsUpstreamProviderRegistry: true,
    // Codex approvals are app-server decisions with no persistent scope.
    alwaysAllowMode: 'none',
    permissionsPanel: 'app-server-mode',
  },
  opencode: {
    displayName: 'OpenCode',
    vendorLabel: 'OpenCode',
    loginTitle: 'OpenCode CLI Login',
    loginCommand: 'opencode auth login',
    messageLabelKey: 'messageTypes.opencode',
    messageLabelDefault: 'OpenCode',
    stripsProposedPlanEnvelope: false,
    // Not resident-capable (`lifecycleModes`), so this is never consulted.
    residentUiPolicy: { shell: 'open', notice: 'hidden' },
    modelConfigKind: 'none',
    modelEnvGatewayTemplate: false,
    supportsCustomModels: true,
    runtimeModelCatalog: false,
    refreshCatalogOnSessionReady: false,
    showsUpstreamProviderRegistry: false,
    // OpenCode has no persistent approval vocabulary in this build.
    alwaysAllowMode: 'none',
    showsProviderSkills: false,
    selectorDotClass: 'bg-zinc-500',
  },
  agy: {
    displayName: 'Antigravity',
    vendorLabel: 'Google',
    loginTitle: 'Antigravity CLI Login',
    // `agy install` only configures PATH/shell settings; the login flow is the
    // ACP terminal auth (`agy acp --login` logs in with Google, then exits).
    loginCommand: 'agy acp --login',
    messageLabelKey: 'messageTypes.agy',
    messageLabelDefault: 'Antigravity',
    stripsProposedPlanEnvelope: false,
    // agy is resident-only (A decision, 2026-12-08): the ACP process owns the
    // conversation, and a Shell resuming the same conversation would be a
    // second process against it. The launch is the bare `agy` for the same
    // reason, but this row is what closes the tab.
    residentUiPolicy: { shell: 'closed', notice: 'shown' },
    // M1 mounts the read facets only; no custom-model config editor is offered.
    modelConfigKind: 'none',
    modelEnvGatewayTemplate: false,
    supportsCustomModels: false,
    // agy's picker serves the gateway profile catalog, which can be repaired
    // from another tab; a focus re-read covers that. It does not wait for a
    // first turn, so it is not a session-ready refresh provider.
    runtimeModelCatalog: true,
    refreshCatalogOnSessionReady: false,
    showsUpstreamProviderRegistry: false,
    // agy's ACP approval card has no provider-side "always" option (measured
    // 1.5.29: `allow_once`/`deny` only), so the persistent allow is the app's
    // own session grant: the decision carries `scope:'always'`, the broker
    // records it for that app session, and later requests in it are answered
    // without a card. `alwaysAllowMode: 'scope'` is also what draws the
    // "Switch to Bypass Permissions and continue" exit.
    alwaysAllowMode: 'scope',
    modelPanels: ['service-profiles', 'custom-endpoint'],
  },
  codebuddy: {
    displayName: 'CodeBuddy',
    // Tencent's assistant; the model catalog is its own 17-item list (proposal
    // §2.2), so the vendor label names the product owner rather than a model
    // vendor the user selects.
    vendorLabel: 'Tencent',
    loginTitle: 'CodeBuddy CLI Login',
    // There is no `codebuddy auth` subcommand (proposal §1): sign-in happens
    // inside the interactive TUI via `/login`, so the bare CLI is the command
    // the dialog offers. The ACP credential file is read directly by the auth
    // facet; this string is display copy the person runs themselves.
    loginCommand: 'codebuddy',
    messageLabelKey: 'messageTypes.codebuddy',
    messageLabelDefault: 'CodeBuddy',
    stripsProposedPlanEnvelope: false,
    // Resident-only in M2/M4: the ACP process owns the conversation, so a Shell
    // resuming it would be a second process against the same session.
    residentUiPolicy: { shell: 'closed', notice: 'shown' },
    // `set_model` echoes arbitrary ids and the catalog is CodeBuddy's own, so the GENERIC
    // library must not offer a custom-model form (409); a dedicated panel edits models.json.
    modelConfigKind: 'codebuddy-models',
    modelEnvGatewayTemplate: false,
    supportsCustomModels: false,
    // CodeBuddy's 17-row catalog is only ever the runtime's own advertised list
    // (`session/new`/`session/load`), so it is both a runtime catalog and one
    // that a session's establishment makes readable.
    runtimeModelCatalog: true,
    refreshCatalogOnSessionReady: true,
    showsUpstreamProviderRegistry: false,
    // ACP offers `allow_always`; the decision's `scope:'always'` selects it.
    alwaysAllowMode: 'scope',
    // Measured reasons for every capability the server matrix answers false for
    // this provider (one key per false `supports*` field). The session menu and
    // provider settings read these instead of leaving the affordance silently
    // absent; the server matrix remains the source of the booleans themselves.
    unsupportedCapabilityNotes: {
      supportsEffort:
        'Not supported: CodeBuddy accepts a reasoning-effort setting, but no reproducible reasoning-token change was measured (2026-12-11).',
      supportsCustomModels:
        'Not supported: CodeBuddy\'s catalog is its own runtime list; set_model echoes any id, but no endpoint registers a custom model.',
    },
  },
  dsh: {
    displayName: 'DeepSeek',
    vendorLabel: 'DeepSeek',
    loginTitle: 'DeepSeek CLI Login',
    // DSH signs in through the credential document its ACP profile reads; the
    // bare CLI is the command a person runs, and the login dialog only prints it.
    loginCommand: 'dsh',
    messageLabelKey: 'messageTypes.dsh',
    messageLabelDefault: 'DeepSeek',
    stripsProposedPlanEnvelope: false,
    // Resident-only: the multiplexed ACP process owns the conversation, so a
    // Shell resuming it would be a second process against the same journal.
    residentUiPolicy: { shell: 'closed', notice: 'shown' },
    // `set_config_option` accepts only the runtime's own advertised values, so
    // the library must not persist a row this adapter cannot select.
    modelConfigKind: 'none',
    modelEnvGatewayTemplate: false,
    supportsCustomModels: false,
    runtimeModelCatalog: false,
    refreshCatalogOnSessionReady: false,
    showsUpstreamProviderRegistry: false,
    settingsPanel: 'dsh-profile',
    loginMode: 'settings',
    // DSH's ACP permissions are allow/deny only — no persistent grant.
    alwaysAllowMode: 'none',
  },
};

/**
 * What a *resident* session of this provider means for the workspace UI, stated
 * once per provider as typed data. Residency alone is not the rule: Claude's
 * resident host has no terminal-safe entry (closed), while Codex's Shell launches
 * the bare CLI and stays an ordinary terminal (open). Keeping both decisions in
 * one typed row is what lets the view decide without a `provider === '…'` branch.
 */
export type ResidentUiPolicy = {
  /** `'closed'` disables the Shell tab (and attaches the notice); `'open'` keeps a terminal. */
  shell: 'closed' | 'open';
  /** Whether the resident notice is drawn for the closed tab (only read when `shell === 'closed'`). */
  notice: 'shown' | 'hidden';
};

/**
 * The descriptor for a provider id from the wire, or `undefined` when this
 * build has no row for it (the debug agent, a typo, an id from a newer server).
 */
export const resolveProviderDescriptor = (
  provider: string | null | undefined,
): ProviderDescriptor | undefined =>
  provider && Object.prototype.hasOwnProperty.call(PROVIDER_DESCRIPTORS, provider)
    ? PROVIDER_DESCRIPTORS[provider as LLMProvider]
    : undefined;

// ---------------------------
//----------------- APPROVAL DIGEST ------------

/**
 * The decision channels an approval digest reports, in display order.
 *
 * Mirrors the server's `APPROVAL_DECISION_CHANNELS`
 * (`server/modules/providers/shared/base/approval-digest.ts`); the union type is
 * pinned by `src/shared/tests/wireContractTypeSync.test.ts` reading both ends,
 * and this array is the one display order every surface renders.
 */
export const APPROVAL_DECISION_CHANNELS: readonly ApprovalDecisionChannel[] = [
  'client',
  'unattended',
  'timeout',
  'cancelled',
  'view_image_policy',
];

// ---------------------------
//----------------- PERSONAL ACCESS TOKEN SCOPES ------------

/**
 * The seven scopes a personal access token may carry, in the order the create
 * form renders them, each paired with whether it grants write access and with
 * the `settings` i18n leaf that labels it.
 *
 * `cloudpit:read` is the required baseline every token carries and is the only
 * non-writable scope; the six write scopes are opt-in, and checking any of them
 * is what makes the create form raise its write-access risk note. The vocabulary
 * mirrors the server's `ACCESS_TOKEN_SCOPES` (`server/modules/oauth`), which
 * rejects anything outside it. `labelKey` is an alias rather than the raw scope
 * because i18next treats `:` as its namespace separator, so a scope id cannot be
 * used as an i18n key directly.
 */
export const ACCESS_TOKEN_SCOPE_OPTIONS: readonly {
  scope: string;
  writable: boolean;
  labelKey: string;
}[] = [
  { scope: 'cloudpit:read', writable: false, labelKey: 'read' },
  { scope: 'cloudpit:session:send', writable: true, labelKey: 'sessionSend' },
  { scope: 'cloudpit:session:create', writable: true, labelKey: 'sessionCreate' },
  { scope: 'cloudpit:session:control', writable: true, labelKey: 'sessionControl' },
  { scope: 'cloudpit:approve', writable: true, labelKey: 'approve' },
  // gap-mcp-ui-open-session: opens a session in one of the user's browsers. A
  // write scope — it changes what the user's screen shows.
  { scope: 'cloudpit:navigate', writable: true, labelKey: 'navigate' },
  // gap-pat-scope-cockpit-act-ui: confirming a cockpit card runs the option's
  // declared executor, so the honest worst case is stated in the label rather
  // than softened — it can send a message, start a session (which runs commands)
  // or apply a fleet disposition. Appended last, mirroring ACCESS_TOKEN_SCOPES.
  { scope: 'cloudpit:cockpit:act', writable: true, labelKey: 'cockpitAct' },
];

// ---------------------------
//----------------- QUAY PULSE ------------

/*
 * The three visual vocabularies the Quay tab's Loop pulse card and the title bar's pulse
 * trigger/popover share. They live here — not in either component — because a second copy is
 * exactly how the two surfaces would start drawing the same reading differently: the trigger's
 * bars are compared against the card's by class, and the popover's phase badges against the
 * in-flight card's. Every consumer imports these declarations, so equality is structural.
 */

/**
 * Text colour per gantt bar state, on the palette `TimelineBar` and the panel's status dots use.
 *
 * Every state carries its own class: quay publishes *which* states exist but never what colour
 * they are, and two states sharing a colour would make the gantt silently unreadable (a `failed`
 * run indistinguishable from a `timed-out` one).
 */
export const QUAY_STATE_TEXT_CLASSES: Record<string, string> = {
  implementing: 'text-blue-500',
  'fan-in': 'text-violet-500',
  'awaiting-land': 'text-amber-500',
  landed: 'text-green-500',
  completed: 'text-emerald-600',
  failed: 'text-red-600',
  killed: 'text-rose-400',
  'timed-out': 'text-orange-600',
  'exited-not-landed': 'text-yellow-600',
};

/** The colour a bar falls back to when quay publishes a state this build does not know. */
export const QUAY_DEFAULT_STATE_TEXT_CLASS = 'text-gray-400';

/** The state key used when an interval has neither an in-flight phase nor a terminal state. */
export const QUAY_UNKNOWN_STATE = 'unknown';

/**
 * Visible label, colour class and SPOKEN colour per in-flight phase, covering every phase quay
 * publishes (`QuayInFlightPhase`). The phases must render as *different* markers (text, colour
 * and `data-testid`), so a reader — and the test that guards it — can never mistake a task
 * parked in fan-in for one still being implemented. `color` is the same bucket the view
 * contract publishes as a display attribute, kept here so 「红的那个」 and the drawn marker
 * cannot drift apart.
 */
export const QUAY_IN_FLIGHT_PHASE_META: Record<
  QuayInFlightPhase,
  { label: string; className: string; color: string }
> = {
  implementing: {
    label: 'implementing',
    className: 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300',
    color: 'blue',
  },
  'fan-in': {
    label: 'fan-in',
    className: 'bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
    color: 'violet',
  },
  'awaiting-land': {
    label: 'awaiting land',
    className: 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
    color: 'amber',
  },
  landed: {
    label: 'landed',
    className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
    color: 'green',
  },
};

/**
 * The classes every quay task badge shares before its state colour is appended. The in-flight
 * card and the title bar popover both build their badge as `cn(base, colourClass)`; sharing the
 * base is what makes a phase badge in the two surfaces byte-identical.
 */
export const QUAY_TASK_BADGE_BASE_CLASS = 'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium';

/**
 * Badge colour per stored task status that is not an in-flight phase, written the same
 * `bg-X-50 text-X-700 dark:bg-X-950 dark:text-X-300` way as the phase badges. `done` and
 * `superseded` are the folded-away reading; `needs-human` is the one that needs a person.
 */
export const QUAY_TASK_STATUS_BADGE_CLASSES: Record<string, string> = {
  'needs-human': 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  ready: 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300',
  todo: 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300',
  done: 'bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300',
  superseded: 'bg-muted text-muted-foreground',
};

/** The badge colour for a stored status this build does not know. */
export const QUAY_DEFAULT_TASK_STATUS_BADGE_CLASS = 'bg-muted text-muted-foreground';
