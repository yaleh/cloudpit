import { AgyProviderAuth } from '@/modules/providers/list/agy/agy-auth.provider.js';
import { AgyMcpProvider } from '@/modules/providers/list/agy/agy-mcp.provider.js';
import { AgyProviderModels } from '@/modules/providers/list/agy/agy-models.provider.js';
import { AgyShellProvider } from '@/modules/providers/list/agy/agy-shell.provider.js';
import { AgySkillsProvider } from '@/modules/providers/list/agy/agy-skills.provider.js';
import { AgySessionSynchronizer } from '@/modules/providers/list/agy/sessions/agy-session-synchronizer.provider.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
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
  ProviderTokenUsageReading,
} from '@/shared/interfaces.js';
import type { AnyRecord, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * M1 mounts the READ facets only.
 *
 * Running a turn (ACP or headless) is M2's subject, so the runtime refuses
 * rather than silently doing nothing: a caller that reaches a run has asked for
 * behaviour this task did not build, and an honest `UNSUPPORTED_PROVIDER`
 * (with the milestone that owns it) is better than a hung turn or a fabricated
 * success.
 */
const agyRuntime: IProviderRuntime = {
  async run(
    _command: string,
    _options: AnyRecord,
    _writer: ProviderRuntimeWriter,
    _context: ProviderRuntimeContext,
  ): Promise<unknown> {
    throw new AppError(
      'The Antigravity (agy) runtime is not implemented in M1; only its read facets are mounted.',
      { code: 'UNSUPPORTED_PROVIDER', statusCode: 501 },
    );
  },
  abort(): boolean {
    return false;
  },
};

/**
 * agy reports token usage on its transcript rows, but the usage service is not
 * part of the read-facet milestone; the reading is explicitly `unsupported`
 * rather than a fabricated zero-spend snapshot.
 */
const agyTokenUsage: IProviderTokenUsage = {
  readSessionUsage(): ProviderTokenUsageReading {
    return {
      used: 0,
      inputTokens: 0,
      outputTokens: 0,
      breakdown: { input: 0, output: 0 },
      unsupported: true,
      message: 'Antigravity token usage is not read in M1.',
    };
  },
};

/**
 * The Antigravity (agy) provider.
 *
 * M1 mounts registration + the read facets: auth, models, MCP (user scope),
 * skills, shell, sessions history and the summaries-db synchronizer. Runtime,
 * permissions, resident lifecycle and the ACP transport are later milestones.
 */
export class AgyProvider extends AbstractProvider {
  readonly runtime: IProviderRuntime = agyRuntime;
  readonly models: IProviderModels = new AgyProviderModels();
  readonly mcp: IProviderMcp = new AgyMcpProvider();
  readonly auth: IProviderAuth = new AgyProviderAuth();
  readonly skills: IProviderSkills = new AgySkillsProvider();
  readonly sessions: IProviderSessions = new AgySessionsProvider();
  readonly sessionSynchronizer: IProviderSessionSynchronizer = new AgySessionSynchronizer();
  readonly shell: IProviderShell = new AgyShellProvider();
  readonly tokenUsage: IProviderTokenUsage = agyTokenUsage;

  constructor() {
    super('agy');
  }
}
