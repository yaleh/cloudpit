import { AgyProviderAuth } from '@/modules/providers/list/agy/agy-auth.provider.js';
import { AgyMcpProvider } from '@/modules/providers/list/agy/agy-mcp.provider.js';
import { AgyProviderModels } from '@/modules/providers/list/agy/agy-models.provider.js';
import { AgyShellProvider } from '@/modules/providers/list/agy/agy-shell.provider.js';
import { AgySkillsProvider } from '@/modules/providers/list/agy/agy-skills.provider.js';
import { AgyHostDriver } from '@/modules/providers/list/agy/host/agy-host-driver.provider.js';
import { AgySessionSynchronizer } from '@/modules/providers/list/agy/sessions/agy-session-synchronizer.provider.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
import { approvalRequests } from '@/modules/providers/shared/base/approval-requests.service.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import { readConnectedClientCount } from '@/shared/ports/connected-clients.port.js';
import type {
  IProviderAuth,
  IProviderHostDriver,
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
 * M1 mounted the READ facets; M2 adds the resident lifecycle path.
 *
 * The per-run runtime is still unimplemented: a headless `agy --print` fallback
 * belongs to the later milestone (AC-486). A session that is explicitly per-run
 * therefore gets an honest `UNSUPPORTED_PROVIDER` rather than a hung turn, while
 * a resident session is routed to {@link AgyHostDriver} through
 * `IProvider.hostDriver` and never reaches this runtime.
 */
const agyRuntime: IProviderRuntime = {
  async run(
    _command: string,
    _options: AnyRecord,
    _writer: ProviderRuntimeWriter,
    _context: ProviderRuntimeContext,
  ): Promise<unknown> {
    throw new AppError(
      'The Antigravity (agy) per-run runtime is not implemented; resident sessions use the ACP host driver.',
      { code: 'UNSUPPORTED_PROVIDER', statusCode: 501 },
    );
  },
  abort(): boolean {
    return false;
  },
  /**
   * The facet `provider-runtime.service.resolveToolApproval` fans out to.
   *
   * ACP permission requests are answered by the resident driver, and the
   * client's `chat.permission-response` reaches the pending wait through this
   * facet. It is the shared approval registry, not a second one.
   */
  permissions: {
    resolve: approvalRequests.resolveToolApproval,
    listPending: approvalRequests.getPendingApprovalsForSession,
    classifyMissingApproval: approvalRequests.classifyMissingApproval,
    readApprovalDecision: approvalRequests.readApprovalDecision,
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
 * Registration + read facets (auth, models, MCP user scope, skills, shell,
 * session history, summaries-db synchronizer) plus the resident ACP host driver
 * mounted by M2. Permissions, the per-run headless fallback and custom endpoints
 * are later milestones.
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

  /**
   * Process ownership: one `agy acp` process per app session.
   *
   * Mounted with the process-wide manager so an on-demand start (the host
   * route, the restore pass, or a cold resident turn) opens a host this process
   * tracks. The capability row declares `resident` only because the fake and
   * real arms of M2 both measured two turns on one pid/session.
   */
  readonly residentHostDriver: AgyHostDriver = new AgyHostDriver({
    host: sessionHostManager,
    // Read at call time: a resident turn can outlive the page that opened it,
    // and the answer the permission bridge needs is whether anyone is watching
    // *now*.
    connectedClientCount: () => readConnectedClientCount(),
  });

  /** The same instance under the facet every provider mounts. */
  readonly hostDriver: IProviderHostDriver = this.residentHostDriver;

  constructor() {
    super('agy');
  }
}
