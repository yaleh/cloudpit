import { CodebuddyProviderAuth, type CodebuddyProcessSpawn } from '@/modules/providers/list/codebuddy/codebuddy-auth.provider.js';
import { CodebuddyMcpProvider } from '@/modules/providers/list/codebuddy/codebuddy-mcp.provider.js';
import { CodebuddyProviderModels } from '@/modules/providers/list/codebuddy/codebuddy-models.provider.js';
import { CodebuddySkillsProvider } from '@/modules/providers/list/codebuddy/codebuddy-skills.provider.js';
import {
  CodebuddySessionSynchronizer,
  CodebuddySessionsProvider,
} from '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import type {
  IProviderAuth,
  IProviderMcp,
  IProviderModels,
  IProviderRuntime,
  IProviderSessionSynchronizer,
  IProviderShell,
  IProviderSkills,
  IProviderSessions,
  IProviderTokenUsage,
  ProviderShellLaunchOptions,
  ProviderTokenUsageReading,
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
 * CodeBuddy token usage is present in its own transcript rows
 * (`model-usage`, `context-usage`), but the usage facet is outside this
 * read-facet milestone. The reading says `unsupported` rather than fabricating
 * a zero-spend snapshot.
 */
const codebuddyTokenUsage: IProviderTokenUsage = {
  readSessionUsage(): ProviderTokenUsageReading {
    return {
      used: 0,
      inputTokens: 0,
      outputTokens: 0,
      breakdown: { input: 0, output: 0 },
      unsupported: true,
      message: 'CodeBuddy token usage is not read in M1.',
    };
  },
};

/**
 * The runtime face for M1.
 *
 * CodeBuddy's live path is the resident ACP host driver, built by M2. M1 mounts
 * no process at all: this facet refuses a per-run turn with a readable error
 * instead of spawning a CLI, which is exactly the "not installed ⇒ fail closed"
 * rule the milestone asks for.
 *
 * The injected spawn seam is held here and never called in M1. M2's transport
 * is the module that will use it.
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
      'CodeBuddy sessions are driven by the resident ACP host driver, which this milestone does not mount yet (M2). No per-run process is started.',
      { code: 'CODEBUDDY_RUNTIME_NOT_AVAILABLE', statusCode: 409 },
    );
  }

  abort(): boolean {
    return false;
  }
}

export type CodebuddyProviderDependencies = {
  auth?: ConstructorParameters<typeof CodebuddyProviderAuth>[0];
  /** The single process-spawn seam; the read-only facets never invoke it. */
  spawn?: CodebuddyProcessSpawn;
};

/**
 * The CodeBuddy provider (id `codebuddy`).
 *
 * M1 mounts the read-only surface only: registration, auth (file-based, never
 * starting the CLI), the runtime model catalog, user-scope MCP, skills,
 * transcript history and the projects-directory synchronizer. The live ACP
 * host driver is M2's subject; `fork` and `rename` are deliberately absent
 * (`session/fork` answers `-32601`, and there is no title write-back reading).
 */
export class CodebuddyProvider extends AbstractProvider {
  readonly runtime: IProviderRuntime;
  readonly models: IProviderModels = new CodebuddyProviderModels();
  readonly mcp: IProviderMcp = new CodebuddyMcpProvider();
  readonly auth: IProviderAuth;
  readonly skills: IProviderSkills = new CodebuddySkillsProvider();
  readonly sessions: IProviderSessions = new CodebuddySessionsProvider();
  readonly sessionSynchronizer: IProviderSessionSynchronizer = new CodebuddySessionSynchronizer();
  readonly shell: IProviderShell = new CodebuddyShellProvider();
  readonly tokenUsage: IProviderTokenUsage = codebuddyTokenUsage;

  constructor(dependencies: CodebuddyProviderDependencies = {}) {
    super('codebuddy');
    this.runtime = new CodebuddyRuntimeProvider(dependencies.spawn);
    this.auth = new CodebuddyProviderAuth({
      ...(dependencies.auth ?? {}),
      ...(dependencies.spawn && !dependencies.auth?.spawn ? { spawn: dependencies.spawn } : {}),
    });
  }
}
