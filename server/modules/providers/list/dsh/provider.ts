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
import { createDshSessionArtifactStrategy } from '@/modules/providers/list/dsh/sessions/session-artifact-strategy.js';
import { DshOwnerSessionsProvider, DshSessionSynchronizer } from '@/modules/providers/list/dsh/sessions.js';
import { DshSkillsProvider } from '@/modules/providers/list/dsh/skills.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import {
  approvalRequests as sharedApprovalRequests,
  type ApprovalRequestsService,
} from '@/modules/providers/shared/base/approval-requests.service.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import { readConnectedClientCount } from '@/shared/ports/connected-clients.port.js';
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
  ProviderPermissionDecision,
  ProviderRuntimeContext,
  ProviderRuntimePermissionGateway,
  ProviderRuntimeWriter,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { createDshSettingsSource, type DshSettingsSource } from './dsh-settings-service.js';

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
  /**
   * The permission-control facade the browser and MCP approval surfaces reach.
   *
   * The pending requests live in the shared approval registry the bridge arms;
   * these verbs are the SAME registry, so a decision made over the websocket or
   * the MCP `approval_answer` path settles the DSH wait without the caller
   * knowing which provider minted the id. The registry is process-wide and
   * request ids are unique, so a settle for another provider's id is a no-op.
   */
  readonly permissions: ProviderRuntimePermissionGateway = {
    resolve: (
      requestId: string,
      decision: ProviderPermissionDecision,
      decidedBy: string | null = null,
    ): void => {
      sharedApprovalRequests.resolveToolApproval(requestId, decision, decidedBy);
    },
    listPending: (sessionId: string): unknown[] =>
      sharedApprovalRequests.getPendingApprovalsForSession(sessionId),
    classifyMissingApproval: (requestId: string) =>
      sharedApprovalRequests.classifyMissingApproval(requestId),
    readApprovalDecision: (requestId: string) =>
      sharedApprovalRequests.readApprovalDecision(requestId),
  };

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
  /** A fixed settings source for isolated driver tests. */
  settingsSource?: Pick<DshSettingsSource, 'read' | 'readForHost'>;
  /** Production resolves a distinct settings/secret source from each persisted owner id. */
  settingsSourceForUser?: (ownerUserId: number) => Pick<DshSettingsSource, 'read' | 'readForHost'>;
  launch?: DshHostDriverLaunchOptions;
  /** `null` disables on-demand host starts (the driver-only criteria do this). */
  hostPort?: DshHostPort | null;
  permissionDecision?: DshPermissionDecision;
  /** Browsers connected right now; production reads the websocket port. */
  connectedClientCount?: () => number;
  /** Client approval wait ceiling; defaults to the shared approval timeout. */
  approvalTimeoutMs?: number;
  /** The shared pending-approval registry; injectable for an isolated test owner. */
  approvalRequests?: ApprovalRequestsService;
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
  readonly models: DshProviderModels;
  readonly mcp = new DshMcpProvider();
  readonly auth = new DshProviderAuth();
  readonly skills = new DshSkillsProvider();
  /**
   * The per-owner transcript reader. A DSH journal lives under the owning
   * user's own DSH_HOME, so this facet resolves the session row's `user_id` to
   * that owner's `sessions` root and reads through a
   * `DshTranscriptHistoryProvider` rooted there; it never falls back to a
   * global root for an owned row, and never crosses into another owner's root.
   */
  readonly sessions = new DshOwnerSessionsProvider();
  /**
   * The indexer plus its owner-scoped artifact strategy. The strategy is what
   * the shared synchronizer/watcher read for roots, ownership and file matching,
   * so this provider adds no `=== 'dsh'` branch to shared orchestration.
   */
  readonly sessionSynchronizer = Object.assign(new DshSessionSynchronizer(), {
    artifacts: createDshSessionArtifactStrategy(),
  });
  readonly shell: IProviderShell = new DshShellProvider();
  readonly tokenUsage: IProviderTokenUsage = dshTokenUsage;

  /** The concrete driver, for callers that need its reading verbs. */
  readonly residentHostDriver: DshHostDriver;

  /** The same instance under the facet every provider mounts. */
  readonly hostDriver: IProviderHostDriver;

  constructor(options: DshProviderOptions = {}) {
    super('dsh');
    const settingsSourceForUser = (ownerUserId: number) => options.settingsSourceForUser?.(ownerUserId)
      ?? options.settingsSource
      ?? createDshSettingsSource({ userId: ownerUserId });
    this.models = new DshProviderModels((ownerUserId) =>
      settingsSourceForUser(ownerUserId).read().profile.endpoint.model,
    );
    this.residentHostDriver = options.driver ?? new DshHostDriver({
      dshHome: options.dshHome ?? resolveDshHome().home,
      readProfile: (ownerUserId) => settingsSourceForUser(ownerUserId).readForHost(),
      launch: options.launch,
      hostPort: options.hostPort === undefined ? sessionHostManager : options.hostPort,
      permissionDecision: options.permissionDecision,
      // Read at call time: a resident turn can outlive the page that opened it,
      // and the bridge needs to know whether anyone is watching *now*.
      connectedClientCount: options.connectedClientCount ?? (() => readConnectedClientCount()),
      approvalTimeoutMs: options.approvalTimeoutMs,
      approvalRequests: options.approvalRequests,
      // The live `configOptions` array is runtime data the model facet already
      // caches; the driver records every complete array it receives.
      recordConfigOptions: (configOptions, ownerUserId) => this.models.recordConfigOptions(configOptions, ownerUserId),
    });
    this.hostDriver = this.residentHostDriver;
  }
}
