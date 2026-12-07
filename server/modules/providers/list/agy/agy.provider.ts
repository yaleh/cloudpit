import { AgyProviderAuth } from '@/modules/providers/list/agy/agy-auth.provider.js';
import { AgyMcpProvider } from '@/modules/providers/list/agy/agy-mcp.provider.js';
import { AgyProviderModels } from '@/modules/providers/list/agy/agy-models.provider.js';
import { AgyShellProvider } from '@/modules/providers/list/agy/agy-shell.provider.js';
import { AgySkillsProvider } from '@/modules/providers/list/agy/agy-skills.provider.js';
import { AgyHostDriver } from '@/modules/providers/list/agy/host/agy-host-driver.provider.js';
import { agyPerRunRuntime } from '@/modules/providers/list/agy/host/agy-runtime.provider.js';
import { AgySessionSynchronizer } from '@/modules/providers/list/agy/sessions/agy-session-synchronizer.provider.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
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
 * session history, summaries-db synchronizer), the resident ACP host driver
 * mounted by M2, and the per-run headless fallback mounted here (M5).
 *
 * Both lifecycle paths are real, and the session row decides which serves a
 * turn: `resident` (the default for a new session) routes through
 * {@link AgyHostDriver}/{@link agyPerRunRuntime}'s host facet, while a session
 * explicitly created `per-run` runs one `agy --print` process per turn through
 * {@link agyPerRunRuntime}.
 */
export class AgyProvider extends AbstractProvider {
  readonly runtime: IProviderRuntime = agyPerRunRuntime;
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
