import { existsSync } from 'node:fs';
import path from 'node:path';

import { AgyProviderAuth } from '@/modules/providers/list/agy/agy-auth.provider.js';
import { AgyConversationSearchProvider } from '@/modules/providers/list/agy/agy-conversation-search.provider.js';
import { AgyLaunchMetadataProvider } from '@/modules/providers/list/agy/agy-launch-metadata.provider.js';
import { AgyMcpProvider } from '@/modules/providers/list/agy/agy-mcp.provider.js';
import { AgyProviderModels } from '@/modules/providers/list/agy/agy-models.provider.js';
import { AgyShellProvider } from '@/modules/providers/list/agy/agy-shell.provider.js';
import { AgySkillsProvider } from '@/modules/providers/list/agy/agy-skills.provider.js';
import { AgyTokenUsageProvider } from '@/modules/providers/list/agy/agy-token-usage.provider.js';
import { AgyForkProvider } from '@/modules/providers/list/agy/sessions/agy-fork.provider.js';
import { AgyHostDriver, type AgyHostDriverOptions } from '@/modules/providers/list/agy/host/agy-host-driver.provider.js';
import { readAgyAvailableCommandsUnion } from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import { AgySessionSynchronizer } from '@/modules/providers/list/agy/sessions/agy-session-synchronizer.provider.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
import { resolveAgyDataRoots } from '@/modules/providers/list/agy/sessions/agy-summaries-db.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import { readConnectedClientCount } from '@/shared/ports/connected-clients.port.js';
import { AppError } from '@/shared/utils.js';
import type {
  AnyRecord,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionAddress,
  SessionAddressContext,
} from '@/shared/types.js';
import type {
  IProviderAuth,
  IProviderCommands,
  IProviderFork,
  IProviderHostDriver,
  IProviderMcp,
  IProviderModels,
  IProviderRuntime,
  IProviderSessionAddress,
  IProviderSessionSynchronizer,
  IProviderShell,
  IProviderSkills,
  IProviderSessions,
  IProviderTokenUsage,
} from '@/shared/interfaces.js';

/**
 * agy's address: the conversation id its own `send_message` verb takes, valid
 * exactly while `brain/<conversation-id>/` exists on disk.
 *
 * The directory — not the app session id and not the summary row — is the
 * measured fact that agy still owns the conversation. `brainRoot` is a thunk so
 * a criterion can point it at a temporary tree, and production re-resolves the
 * user's home on every call rather than capturing it at module load.
 */
export function createAgySessionAddressStrategy(
  brainRoot: () => string = () => resolveAgyDataRoots().brainRoot,
): IProviderSessionAddress {
  return {
    resolve(context: SessionAddressContext): SessionAddress {
      const unavailable = (reason: SessionAddress['reason']): SessionAddress => ({
        value: null,
        available: false,
        reason,
        kind: 'conversation-id',
        lifetime: 'conversation',
      });
      if (!context.hostLive) {
        return unavailable('host-not-running');
      }
      if (!context.providerSessionId) {
        return unavailable('no-provider-session');
      }
      if (!existsSync(path.join(brainRoot(), context.providerSessionId))) {
        return unavailable('conversation-not-found');
      }
      return {
        value: context.providerSessionId,
        available: true,
        reason: null,
        kind: 'conversation-id',
        lifetime: 'conversation',
      };
    },
  };
}

/**
 * The resident-only runtime face for agy.
 *
 * agy has exactly one lifecycle mode after the A decision (2026-12-08):
 * `resident`, served by {@link AgyHostDriver}. An earlier build also mounted a
 * per-run headless runtime, and the model capability it alone offered (custom
 * model ids) is the reason that path was removed rather than kept as a fallback.
 *
 * This object exists because `IProvider` requires a runtime facet, not because
 * there is a per-run path left. Any caller that reaches it is asking for a
 * per-run turn the provider does not implement, so it refuses in a way the
 * session layer can surface instead of silently spawning a second `agy` process
 * beside the resident ACP one. Session creation refuses an explicit `per-run`
 * earlier (the capability row lists only `resident`), and the legacy-row
 * migration moves stored `per-run` agy sessions to `resident`; this is the last
 * line of defence, stated as the resident-only error.
 */
const agyResidentOnlyRuntime: IProviderRuntime = {
  async run(
    _command: string,
    _options: AnyRecord,
    _writer: ProviderRuntimeWriter,
    _context: ProviderRuntimeContext,
  ): Promise<unknown> {
    throw new AppError(
      'Antigravity sessions are resident-only; a per-run turn is not supported. Reopen the session (legacy per-run rows are migrated to resident) or start a new one.',
      { code: 'AGY_RESIDENT_ONLY', statusCode: 409 },
    );
  },
  /** No per-run process exists to abort; resident cancels go through the host driver. */
  abort(): boolean {
    return false;
  },
};

/**
 * The Antigravity (agy) provider.
 *
 * Registration + read facets (auth, models, MCP user scope, skills, shell,
 * session history, summaries-db synchronizer) and the resident ACP host driver
 * mounted by M2.
 *
 * agy is RESIDENT-ONLY: a new session is created `resident` and the capability
 * row lists no other mode. A legacy row whose stored mode was `per-run` is
 * migrated to `resident` by `migrateAgySessionsToResident`; a turn that still
 * reaches the runtime facet is refused with `AGY_RESIDENT_ONLY` rather than
 * spawning a second process beside the ACP conversation holder.
 */
export class AgyProvider extends AbstractProvider {
  readonly runtime: IProviderRuntime = agyResidentOnlyRuntime;
  readonly models: IProviderModels = new AgyProviderModels();
  readonly mcp: IProviderMcp = new AgyMcpProvider();
  readonly auth: IProviderAuth = new AgyProviderAuth();
  readonly skills: IProviderSkills = new AgySkillsProvider();
  readonly sessions: IProviderSessions = new AgySessionsProvider();
  /**
   * Transcript branching over the private store (AC-506): a new provider
   * conversation copied from the source's whole store, never ACP `session/fork`.
   *
   * Mounting this facet does NOT itself make forking a user-visible capability;
   * the frontend reads `supportsSessionForking`, which the AC-507 real app
   * acceptance flipped on after proving the whole path. This face is what that
   * acceptance (and a direct caller) drives.
   */
  readonly fork: IProviderFork = new AgyForkProvider();
  readonly sessionSynchronizer: IProviderSessionSynchronizer = new AgySessionSynchronizer();
  readonly shell: IProviderShell = new AgyShellProvider();
  /**
   * Provider-owned launch metadata: the (model, service profile) pair a session
   * was created under, read back at restore.
   */
  readonly launchMetadata = new AgyLaunchMetadataProvider();
  /** Native transcript parsing, expressed by this provider rather than a shared table. */
  readonly conversationSearch = new AgyConversationSearchProvider();
  /**
   * Historical usage: the whole session and newest request aggregated from the
   * session's transcript rows (the live `usage_update` frame is a separate,
   * realtime channel the composer merges with this reading).
   */
  readonly tokenUsage: IProviderTokenUsage = new AgyTokenUsageProvider();

  /**
   * The address facet: agy's `send_message` conversation id, published only
   * while the brain directory proves agy still owns it.
   */
  readonly sessionAddress: IProviderSessionAddress = createAgySessionAddressStrategy();

  /**
   * The commands the live ACP server advertised for its resident sessions.
   *
   * The reading is per-conversation state the host driver owns, so this facet is
   * a thin merge over it: the composer fetches one list and the route answers an
   * empty one before any resident session has been opened. Nothing here executes
   * a command — a provider command is inserted into the composer like a skill.
   */
  readonly commands: IProviderCommands = {
    listCommands: async (options) => readAgyAvailableCommandsUnion(
      this.residentHostDriver.readAvailableCommands(),
      options?.sessionId,
    ),
  };

  /**
   * Process ownership: one `agy acp` process per app session.
   *
   * Mounted with the process-wide manager so an on-demand start (the host
   * route, the restore pass, or a cold resident turn) opens a host this process
   * tracks. The capability row declares `resident` only because the fake and
   * real arms of M2 both measured two turns on one pid/session.
   */
  readonly residentHostDriver: AgyHostDriver;

  /** The same instance under the facet every provider mounts. */
  readonly hostDriver: IProviderHostDriver;

  constructor(options: { recordResolvedModel?: AgyHostDriverOptions['recordResolvedModel'] } = {}) {
    super('agy');
    this.residentHostDriver = new AgyHostDriver({
      host: sessionHostManager,
      // Read at call time: a resident turn can outlive the page that opened it,
      // and the answer the permission bridge needs is whether anyone is watching
      // *now*.
      connectedClientCount: () => readConnectedClientCount(),
      // The catalog-backed built-in resolver: a custom/legacy model id falls back
      // to a built-in the ACP server advertises ON THE SESSION'S ROUTE. The
      // gateway route normalizes onto the measured static default; the official
      // route answers null so an unverified id never reaches `session/set_model`.
      resolveBuiltinModel: (modelId, route) =>
        (this.models as AgyProviderModels).resolveBuiltinModelId(modelId, route),
      // The turn-time guard reports a model the live session did not advertise;
      // the adapter drops that profile's cached catalog so the picker rediscovers
      // the gateway's current list on its next read.
      invalidateProfileCatalog: (serviceProfileId) =>
        (this.models as AgyProviderModels).invalidateProfileCatalog(serviceProfileId, 'unknown-model'),
      // The composition root's repair recorder: the driver states the fallback,
      // the service decides whether the row may be rewritten under the profile.
      ...(options.recordResolvedModel ? { recordResolvedModel: options.recordResolvedModel } : {}),
    });
    this.hostDriver = this.residentHostDriver;
  }
}
