import { DshProviderAuth } from '@/modules/providers/list/dsh/auth.js';
import { DshMcpProvider } from '@/modules/providers/list/dsh/mcp.js';
import { DshProviderModels } from '@/modules/providers/list/dsh/models.js';
import { DshSessionsProvider, DshSessionSynchronizer } from '@/modules/providers/list/dsh/sessions.js';
import { DshSkillsProvider } from '@/modules/providers/list/dsh/skills.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import type {
  IProviderRuntime,
  IProviderShell,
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
 * DSH's terminal launch contract.
 *
 * The Shell tab is an ordinary `dsh` terminal. The ACP conversation is a
 * different process owned by the M2 transport, so this launch never resumes
 * one — a resume id here would put a second process on the same journal.
 */
export class DshShellProvider implements IProviderShell {
  readonly displayName = 'DeepSeek';

  /** Takes the launch options for facet parity and deliberately ignores them. */
  launchCommand(_options: ProviderShellLaunchOptions): string {
    return 'dsh';
  }
}

/**
 * The per-run runtime face.
 *
 * DSH's measured transport is ACP: one multiplexed process can hold several
 * sessions, and M1 deliberately mounts no resident driver and starts no
 * process. This facet exists because `IProvider` requires one; a turn that
 * reaches it is asking for a per-run path this provider does not implement, so
 * it refuses with a readable error instead of silently spawning a `dsh` beside
 * the (future) ACP conversation holder.
 */
export class DshRuntimeProvider implements IProviderRuntime {
  async run(
    _command: string,
    _options: AnyRecord,
    _writer: ProviderRuntimeWriter,
    _context: ProviderRuntimeContext,
  ): Promise<unknown> {
    throw new AppError(
      'DSH sessions are driven by the resident ACP transport; M1 mounts only the read facets and no per-run turn is supported.',
      { code: 'DSH_RESIDENT_ONLY', statusCode: 409 },
    );
  }

  abort(): boolean {
    return false;
  }
}

/**
 * DSH token usage is not read in M1.
 *
 * The journal carries no measured usage row (a prompt turn was not-evaluated in
 * M0), so the reading says `unsupported` rather than fabricating a zero-spend
 * snapshot.
 */
const dshTokenUsage: IProviderTokenUsage = {
  readSessionUsage(): ProviderTokenUsageReading {
    return {
      used: 0,
      inputTokens: 0,
      outputTokens: 0,
      breakdown: { input: 0, output: 0 },
      unsupported: true,
      message: 'DSH token usage is not read in M1.',
    };
  },
};

/**
 * The DSH provider (id `dsh`).
 *
 * M1 registers the read-only surface only: per-user DSH_HOME resolution and
 * profile/credential reads, the static model fallback plus a live
 * `configOptions` cache, user-scope MCP declarations, `~/.agents/skills`
 * discovery, `compression:none` journal reads and the sessions synchronizer.
 *
 * There is no resident ACP host driver yet (M2) and no per-run process path at
 * all: the runtime facet refuses, which is why the capability row keeps
 * `per-run` — declaring `resident` before its driver exists would route a turn
 * to a driver that is not there. M2 flips the row when it mounts the transport.
 */
export class DshProvider extends AbstractProvider {
  readonly runtime: IProviderRuntime = new DshRuntimeProvider();
  readonly models = new DshProviderModels();
  readonly mcp = new DshMcpProvider();
  readonly auth = new DshProviderAuth();
  readonly skills = new DshSkillsProvider();
  readonly sessions = new DshSessionsProvider();
  readonly sessionSynchronizer = new DshSessionSynchronizer();
  readonly shell: IProviderShell = new DshShellProvider();
  readonly tokenUsage: IProviderTokenUsage = dshTokenUsage;

  constructor() {
    super('dsh');
  }
}
