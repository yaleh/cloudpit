import {
  resolveCodebuddyAgentTeamsEnv,
} from '@/modules/providers/list/codebuddy/codebuddy-agent-teams.js';
import { CodebuddyProviderAuth, type CodebuddyProcessSpawn } from '@/modules/providers/list/codebuddy/codebuddy-auth.provider.js';
import { CodebuddyHostDriver, type CodebuddyHostDriverOptions } from '@/modules/providers/list/codebuddy/host/codebuddy-host-driver.js';
import {
  isCodebuddyProbeEntry,
  probeCodebuddyCatalog,
} from '@/modules/providers/list/codebuddy/host/codebuddy-catalog-probe.js';
import { readCodebuddyAvailableCommandsUnion } from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import { CodebuddyMcpProvider } from '@/modules/providers/list/codebuddy/codebuddy-mcp.provider.js';
import { CodebuddyProviderModels } from '@/modules/providers/list/codebuddy/codebuddy-models.provider.js';
import { CodebuddySkillsProvider } from '@/modules/providers/list/codebuddy/codebuddy-skills.provider.js';
import { CodebuddyTokenUsageProvider } from '@/modules/providers/list/codebuddy/codebuddy-token-usage.provider.js';
import { CodebuddyForkProvider } from '@/modules/providers/list/codebuddy/sessions/codebuddy-fork.provider.js';
import {
  CodebuddySessionSynchronizer,
  CodebuddySessionsProvider,
} from '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js';
import {
  createCodebuddyModelsSurface,
  installCodebuddyModelsCatalogPort,
} from '@/modules/providers/list/codebuddy/settings/codebuddy-models.routes.js';
import { createCodebuddyModelsSource } from '@/modules/providers/list/codebuddy/settings/codebuddy-models.settings.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import { readConnectedClientCount } from '@/shared/ports/connected-clients.port.js';
import type {
  IProviderAuth,
  IProviderCommands,
  IProviderFork,
  IProviderHostDriver,
  IProviderMcp,
  IProviderRuntime,
  IProviderSessionSynchronizer,
  IProviderShell,
  IProviderSkills,
  IProviderSessions,
  IProviderTokenUsage,
  ProviderShellLaunchOptions,
} from '@/shared/interfaces.js';
import type {
  AnyRecord,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * CodeBuddy's terminal launch contract.
 *
 * The Shell tab is an ordinary `codebuddy` terminal, never a second door onto a
 * resident conversation: the ACP process (M2) owns its conversation, so a
 * resume id handed to the shell would be a second process on the same session.
 */
export class CodebuddyShellProvider implements IProviderShell {
  readonly displayName = 'CodeBuddy';

  /** Takes the launch options for facet parity and deliberately ignores them. */
  launchCommand(_options: ProviderShellLaunchOptions): string {
    return 'codebuddy';
  }
}

/**
 * CodeBuddy token usage is read from its own transcript rows (`model-usage`
 * for the session's spend, `context-usage` for the newest context snapshot).
 * The live `usage_update` path is separate: the ACP normalizer appends the
 * composer-facing `token_budget` frame.
 *
 * The window is the selected model's `_meta.maxInputTokens`, read through the
 * model catalog this provider already owns; a catalog that has not recorded the
 * model yet yields the measured default inside the reader.
 */
const createCodebuddyTokenUsage = (models: CodebuddyProviderModels): IProviderTokenUsage =>
  new CodebuddyTokenUsageProvider({
    resolveModelContextWindow: async (modelId) => {
      const definition = await models.getSupportedModels();
      const value = modelId ?? definition.DEFAULT;
      return definition.OPTIONS.find((option) => option.value === value)?.contextWindow;
    },
  });

/**
 * The per-run runtime face.
 *
 * CodeBuddy's live path is the resident ACP host driver (`hostDriver` below),
 * mounted by M2. This object exists because `IProvider` requires a runtime
 * facet, not because there is a per-run path: a turn that still reaches it is
 * asking for a headless process the provider does not implement, so it refuses
 * with a readable error instead of silently spawning a second `codebuddy`
 * beside the resident ACP conversation holder.
 *
 * The injected spawn seam is held here and never called: the resident
 * transport is the module that spawns the CLI.
 */
export class CodebuddyRuntimeProvider implements IProviderRuntime {
  constructor(readonly processSpawn?: CodebuddyProcessSpawn) {}

  async run(
    _command: string,
    _options: AnyRecord,
    _writer: ProviderRuntimeWriter,
    _context: ProviderRuntimeContext,
  ): Promise<unknown> {
    throw new AppError(
      'CodeBuddy sessions are driven by the resident ACP host driver; a per-run turn is not supported. Reopen the session or start a new one.',
      { code: 'CODEBUDDY_RESIDENT_ONLY', statusCode: 409 },
    );
  }

  abort(): boolean {
    return false;
  }
}

/**
 * The user-level CodeBuddy `models.json` (`~/.codebuddy/models.json`, or the
 * file under `CODEBUDDY_CONFIG_DIR`). One instance owns the path; the settings
 * surface below edits it, and the model picker reads it through the catalog
 * port installed here so BOTH faces see the same file, at COLD START, before a
 * live `session/new`.
 *
 * The install is at module evaluation, not in the constructor: a criterion that
 * drives the catalog with its own fake installs the fake AFTER importing this
 * module, and a per-construction re-install would silently clobber it.
 */
const codebuddyModelsSource = createCodebuddyModelsSource();

installCodebuddyModelsCatalogPort(codebuddyModelsSource);

export type CodebuddyProviderDependencies = {
  auth?: ConstructorParameters<typeof CodebuddyProviderAuth>[0];
  /** The single process-spawn seam; the read-only facets never invoke it. */
  spawn?: CodebuddyProcessSpawn;
  /** Driver options for the resident host (injected by a criterion). */
  hostDriver?: CodebuddyHostDriverOptions;
};

/**
 * The CodeBuddy provider (id `codebuddy`).
 *
 * M1 registers the read-only surface (auth, runtime model catalog, user-scope
 * MCP, skills, transcript history, projects-directory synchronizer). M2 mounts
 * the resident ACP host driver: one `codebuddy --acp` process per app session,
 * with the conversation held across turns; M4 flips the capability row's
 * lifecycle to `resident` to match it. `rename` stays absent (there is no title
 * write-back reading); `fork` is the measured per-run CLI branch
 * (`codebuddy-fork.provider.ts`), not the resident ACP `session/fork` verb.
 *
 * The capability row declares `resident` as the only mode (proposal §6): the
 * per-run runtime facet below refuses, so declaring it would route a turn to a
 * path this provider does not implement.
 */
export class CodebuddyProvider extends AbstractProvider {
  readonly runtime: IProviderRuntime;
  /** The concrete facet so the resident driver can record its runtime catalog. */
  readonly models = new CodebuddyProviderModels();
  readonly mcp: IProviderMcp = new CodebuddyMcpProvider();
  readonly auth: IProviderAuth;
  readonly skills: IProviderSkills = new CodebuddySkillsProvider();
  readonly sessions: IProviderSessions = new CodebuddySessionsProvider();
  readonly sessionSynchronizer: IProviderSessionSynchronizer = new CodebuddySessionSynchronizer();
  readonly shell: IProviderShell = new CodebuddyShellProvider();
  /** The measured per-run CLI branch, not ACP `session/fork` (-32601). */
  readonly fork: IProviderFork = new CodebuddyForkProvider();
  readonly tokenUsage: IProviderTokenUsage = createCodebuddyTokenUsage(this.models);

  /**
   * The provider-owned models panel. Its mount path and its file rules travel
   * with the provider; the settings router mounts the surface generically.
   */
  readonly settings = createCodebuddyModelsSurface(codebuddyModelsSource);

  /**
   * The slash commands the live ACP server advertised for its resident
   * sessions.
   *
   * The reading is per-conversation state the host driver owns, so this facet
   * is a thin de-duplicating merge over it: the composer fetches one list and
   * the route answers an empty one before any resident session has been
   * opened. Nothing here executes a command — a provider command is inserted
   * into the composer like a skill.
   */
  readonly commands: IProviderCommands = {
    listCommands: async (options) => readCodebuddyAvailableCommandsUnion(
      this.residentHostDriver.readAvailableCommands(),
      options?.sessionId,
    ),
  };

  /** Process ownership: one ACP process per app session. */
  readonly residentHostDriver: CodebuddyHostDriver;

  /** The same instance under the facet every provider mounts. */
  readonly hostDriver: IProviderHostDriver;

  constructor(dependencies: CodebuddyProviderDependencies = {}) {
    super('codebuddy');
    this.runtime = new CodebuddyRuntimeProvider(dependencies.spawn);
    this.auth = new CodebuddyProviderAuth({
      ...(dependencies.auth ?? {}),
      ...(dependencies.spawn && !dependencies.auth?.spawn ? { spawn: dependencies.spawn } : {}),
    });
    const hostDriverOptions = dependencies.hostDriver ?? {};
    const baseLaunch = hostDriverOptions.launch ?? {};
    this.residentHostDriver = new CodebuddyHostDriver({
      // Mounted with the process-wide manager so an on-demand start (the host
      // route, the restore pass, or a cold resident turn) opens a host this
      // process tracks.
      host: sessionHostManager,
      // Read at call time: a resident turn can outlive the page that opened it,
      // and the permission bridge needs to know whether anyone is watching NOW.
      //
      // ViewImage product decision (capability row `supportsImages: true`): the
      // resident path auto-allows the measured image-read step. The image is one
      // the user already attached; a `codebuddy --acp` process can outlive the
      // page, so routing that step through an approval card would make every
      // image turn fail (or hang) with nobody to answer. The allowance is
      // audited (`permission.view_image_auto_allowed`) and remains overridable
      // through `dependencies.hostDriver.permission.autoAllowViewImage`.
      permission: {
        connectedClientCount: () => readConnectedClientCount(),
        autoAllowViewImage: true,
      },
      // The live catalog is runtime data the model facet caches; the driver
      // records the `models` block every `session/new`/`session/load` answers.
      recordAvailableModels: (models, source) => this.models.recordAvailableModels(models, source),
      ...hostDriverOptions,
      // One launch fact for every start path (cold start, resident restore,
      // on-demand start): the driver reads `driverLaunch` whenever a host has no
      // pending launch, and `startResidentSession` copies it into the pending
      // entry, so this is the single place the Agent Teams gate is applied.
      // Always merge the server env — PATH/HOME/credentials must survive — and
      // never inherit an ambient agent-teams value.
      launch: {
        ...baseLaunch,
        env: resolveCodebuddyAgentTeamsEnv(baseLaunch.env ?? process.env),
      },
    });
    this.hostDriver = this.residentHostDriver;

    // Discover the runtime catalog without waiting for the first turn. Wired
    // only when this module was loaded by a server entry point: a unit test
    // (whose argv[1] is the test file) must never spawn a CodeBuddy CLI merely
    // by constructing the provider or reading its models.
    if (isCodebuddyProbeEntry()) {
      this.models.setCatalogProbe(() => probeCodebuddyCatalog({
        launch: { env: resolveCodebuddyAgentTeamsEnv(baseLaunch.env ?? process.env) },
        timeoutMs: 15_000,
      }));
    }
  }
}
