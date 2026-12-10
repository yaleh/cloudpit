import { DshProviderAuth } from '@/modules/providers/list/dsh/auth.js';
import {
  DshHostDriver,
  type DshHostDriverLaunchOptions,
  type DshHostPort,
} from '@/modules/providers/list/dsh/acp/driver.js';
import type { DshPermissionDecision } from '@/modules/providers/list/dsh/acp/host.js';
import { resolveDshHome } from '@/modules/providers/list/dsh/config.js';
import { DshMcpProvider } from '@/modules/providers/list/dsh/mcp.js';
import { DshProviderModels } from '@/modules/providers/list/dsh/models.js';
import { DshSessionsProvider, DshSessionSynchronizer } from '@/modules/providers/list/dsh/sessions.js';
import { DshSkillsProvider } from '@/modules/providers/list/dsh/skills.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import type {
  IProviderHostDriver,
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
 * sessions. M2 mounts that process as {@link DshHostDriver} (`hostDriver`
 * below), and the capability row now declares `resident`; this facet exists
 * because `IProvider` requires one. A turn that reaches it is asking for a
 * per-run path this provider does not implement, so it refuses with a readable
 * error instead of silently spawning a second `dsh` beside the ACP host.
 */
export class DshRuntimeProvider implements IProviderRuntime {
  async run(
    _command: string,
    _options: AnyRecord,
    _writer: ProviderRuntimeWriter,
    _context: ProviderRuntimeContext,
  ): Promise<unknown> {
    throw new AppError(
      'DSH sessions are driven by the resident ACP transport; a per-run turn is not supported.',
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
 * Construction seams for the resident ACP driver.
 *
 * Production passes none: the driver resolves the user's explicit DSH_HOME
 * through {@link resolveDshHome}, launches the exact-pinned package through
 * `npx`, and opens hosts through the process-wide session-host manager. Tests
 * point every one of those at a throwaway tree.
 */
export type DshProviderOptions = {
  /** An explicit per-user DSH_HOME; defaults to the measured resolution. */
  dshHome?: string;
  /** A fully built driver, when the caller wants to share one. */
  driver?: DshHostDriver;
  launch?: DshHostDriverLaunchOptions;
  /** `null` disables on-demand host starts (the driver-only criteria do this). */
  hostPort?: DshHostPort | null;
  permissionDecision?: DshPermissionDecision;
};

/**
 * The DSH provider (id `dsh`).
 *
 * M1 mounted the read-only surface; M2 adds the resident multiplexed ACP host
 * driver behind `hostDriver`. The host is the only execution path: the runtime
 * facet refuses a per-run turn, and the capability row declares `resident`
 * only, so a turn is routed to the driver or fails closed.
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

  /** The concrete driver, for callers that need its reading verbs. */
  readonly residentHostDriver: DshHostDriver;

  /** The same instance under the facet every provider mounts. */
  readonly hostDriver: IProviderHostDriver;

  constructor(options: DshProviderOptions = {}) {
    super('dsh');
    this.residentHostDriver = options.driver ?? new DshHostDriver({
      dshHome: options.dshHome ?? resolveDshHome().home,
      launch: options.launch,
      hostPort: options.hostPort === undefined ? sessionHostManager : options.hostPort,
      permissionDecision: options.permissionDecision,
      // The live `configOptions` array is runtime data the model facet already
      // caches; the driver records every complete array it receives.
      recordConfigOptions: (configOptions) => this.models.recordConfigOptions(configOptions),
    });
    this.hostDriver = this.residentHostDriver;
  }
}
