import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import { CodexProviderAuth } from '@/modules/providers/list/codex/codex-auth.provider.js';
import {
  CodexForkProvider,
  CodexSessionSynchronizer,
  CodexSessionsProvider,
  CodexTokenUsageProvider,
} from '@/modules/providers/list/codex/sessions/index.js';
import { CodexAppServerConnection } from '@/modules/providers/list/codex/app-server/index.js';
import {
  codexMcpGatewayLaunch,
  CodexHostDriver,
  codexRuntime,
} from '@/modules/providers/list/codex/host/index.js';
import type { CodexResidentHostPort } from '@/modules/providers/list/codex/host/index.js';
import { CodexConversationSearchProvider } from '@/modules/providers/list/codex/codex-conversation-search.provider.js';
import { CodexProviderModels } from '@/modules/providers/list/codex/codex-models.provider.js';
import { CodexMcpProvider } from '@/modules/providers/list/codex/codex-mcp.provider.js';
import { CodexShellProvider } from '@/modules/providers/list/codex/codex-shell.provider.js';
import { CodexSkillsProvider } from '@/modules/providers/list/codex/codex-skills.provider.js';
import { readMcpGatewayClientTarget } from '@/shared/ports/mcp-gateway-client.port.js';
import type {
  IProviderAuth,
  IProviderFork,
  IProviderHostDriver,
  IProviderModels,
  IProviderRuntime,
  IProviderSessionAddress,
  IProviderSessionSynchronizer,
  IProviderShell,
  IProviderSkills,
  IProviderSessions,
  IProviderTokenUsage,
} from '@/shared/interfaces.js';
import type { SessionAddress, SessionAddressContext } from '@/shared/types.js';

/**
 * What the Codex address strategy needs to know about the live driver.
 *
 * A named port rather than the concrete driver so the strategy is exercisable
 * without a process: the criterion hands it a reader over the same ownership
 * facts the driver exposes, and a mount that predates the driver stays valid.
 */
export type CodexAddressDeliverabilityReader = {
  /** True exactly while this server hosts a live, queue-capable app-server thread. */
  isThreadDeliverable(threadId: string): boolean;
};

/**
 * Codex's address: the hosted app-server thread id, published only when this
 * server can actually queue a turn into it.
 *
 * `thread/resume` succeeding is NOT enough — resume proves a rollout exists,
 * not that anybody is listening. The reader is the driver's own ownership and
 * liveness check, and a thread that fails it stays unavailable with a stable
 * reason instead of a string another daemon would never receive.
 */
export function createCodexSessionAddressStrategy(
  reader: CodexAddressDeliverabilityReader,
): IProviderSessionAddress {
  return {
    resolve(context: SessionAddressContext): SessionAddress {
      const unavailable = (reason: SessionAddress['reason']): SessionAddress => ({
        value: null,
        available: false,
        reason,
        kind: 'queue-thread',
        lifetime: 'thread',
      });
      if (!context.hostLive) {
        return unavailable('host-not-running');
      }
      if (!context.providerSessionId) {
        return unavailable('no-provider-session');
      }
      if (!reader.isThreadDeliverable(context.providerSessionId)) {
        return unavailable('thread-not-deliverable');
      }
      return {
        value: context.providerSessionId,
        available: true,
        reason: null,
        kind: 'queue-thread',
        lifetime: 'thread',
      };
    },
  };
}

/**
 * The composition inputs the Codex provider is constructed with.
 *
 * `resolveHostManager` is the session-host manager the resident driver registers
 * hosts in, resolved at driver-construction time from the composition root
 * (`session-hosts-wiring.ts`). It is a resolver rather than the manager itself
 * so the driver is built when the provider is first used — after the root has
 * installed the composition — instead of while this module is still evaluating.
 * A process that never installs one gets `null`, and the driver's on-demand
 * start fails closed with a readable refusal.
 */
export type CodexProviderComposition = {
  readonly resolveHostManager: () => CodexResidentHostPort | null;
};

export class CodexProvider extends AbstractProvider {
  readonly runtime: IProviderRuntime = codexRuntime;
  readonly models: IProviderModels = new CodexProviderModels();
  readonly mcp = new CodexMcpProvider();
  readonly auth: IProviderAuth = new CodexProviderAuth();
  readonly skills: IProviderSkills = new CodexSkillsProvider();
  readonly sessions: IProviderSessions = new CodexSessionsProvider();
  readonly fork: IProviderFork = new CodexForkProvider();
  readonly sessionSynchronizer: IProviderSessionSynchronizer = new CodexSessionSynchronizer();
  readonly shell: IProviderShell = new CodexShellProvider();
  readonly tokenUsage: IProviderTokenUsage = new CodexTokenUsageProvider();
  /** Native transcript parsing, expressed by this provider rather than a shared table. */
  readonly conversationSearch = new CodexConversationSearchProvider();

  readonly #composition: CodexProviderComposition;
  #residentHostDriver: CodexHostDriver | null = null;
  #sessionAddress: IProviderSessionAddress | null = null;

  constructor(composition: CodexProviderComposition) {
    super('codex');
    this.#composition = composition;
  }

  /**
   * Process ownership: the resident host driver.
   *
   * Built on first use with the session-host manager the composition root
   * supplied, so an on-demand start (`provider-runtime.service.startResidentSession`,
   * reached by the host route and the restore pass) opens a host this manager
   * tracks. Codex declares `resident` in `provider-capabilities.service.ts`
   * (`lifecycleModes: ['per-run', 'resident']`, default `resident`), so the
   * dispatch routes a turn here; the driver is mounted and reachable for that
   * path.
   */
  get residentHostDriver(): CodexHostDriver {
    return (this.#residentHostDriver ??= new CodexHostDriver({
      host: this.#composition.resolveHostManager() ?? undefined,
      /**
       * The connection factory is the injection point for this server's `/mcp`
       * gateway. It runs when a host is opened (long after `server/index.ts` read
       * the settings file and installed the port), so the target is resolved per
       * spawn rather than captured at module load — the provider singletons are
       * built before that reading exists.
       *
       * The port fails closed: an uninstalled reader (a focused criterion, a
       * process without a composition root) yields `null` and the launch goes
       * through untouched.
       */
      createConnection: (launch) =>
        new CodexAppServerConnection({
          launch: codexMcpGatewayLaunch(launch, readMcpGatewayClientTarget()),
        }),
    }));
  }

  /** The same instance under the facet every provider mounts; see the Claude mount. */
  get hostDriver(): IProviderHostDriver {
    return this.residentHostDriver;
  }

  /**
   * The address facet: the hosted thread id, readable only while the driver
   * owns a live queue-capable connection for it.
   */
  get sessionAddress(): IProviderSessionAddress {
    return (this.#sessionAddress ??= createCodexSessionAddressStrategy({
      isThreadDeliverable: (threadId) => this.residentHostDriver.isThreadDeliverable(threadId),
    }));
  }
}
