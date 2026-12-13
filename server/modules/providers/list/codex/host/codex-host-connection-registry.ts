/**
 * The transport seam of the Codex resident host driver: one app-server
 * connection per host, created lazily and wired once.
 *
 * WHY THIS IS ITS OWN FILE. `codex-host-driver.provider.ts` owned both the
 * orchestration state machine and the raw transport bookkeeping — the
 * `connection`/`connections` maps, the per-host launch, the closed-host set and
 * the three lookups (`connectionFor`, `liveConnectionFor`, `requireConnection`).
 * Those are the only places that reach into `CodexAppServerConnection`, and they
 * change for transport reasons (a new app-server handshake, a different process
 * lifecycle), not for turn/queue/approval reasons. Keeping them in the driver
 * made it the largest fan-out entity in the server class graph for no
 * architectural gain.
 *
 * WHAT STAYS BEHIND. Notification routing, exit recovery and approval attaching
 * remain the driver's: they are about what a frame *means*, not how it arrives.
 * The registry calls back into them at creation time, so the wiring still exists
 * exactly once per connection.
 */
import type {
  CodexAppServerConnection,
  CodexAppServerLaunch,
} from '@/modules/providers/list/codex/app-server/codex-app-server.connection.js';
import { AppError } from '@/shared/utils.js';

/** What the registry needs from the driver that owns it. */
export type CodexHostConnectionRegistryDeps = {
  /** Builds a connection; the criterion injects one over a fake transport. */
  createConnection: (launch: CodexAppServerLaunch) => CodexAppServerConnection;
  /** The driver-wide launch used when a host registered no launch of its own. */
  defaultLaunch: CodexAppServerLaunch;
  /** Routes one app-server notification to the driver's dispatcher. */
  onNotification: (method: string, params: unknown) => void;
  /** Reports that a connection's process went away on its own. */
  onExit: (reason: string) => void;
  /** Called once per connection, before any frame is sent (the approval attach). */
  onCreated: (connection: CodexAppServerConnection) => void;
};

/**
 * One connection per host, with the driver's per-host liveness bookkeeping.
 *
 * The driver is a singleton, so "closed" and "launch" are per host id rather
 * than per instance: closing one resident host must leave every sibling host
 * usable.
 */
export class CodexHostConnectionRegistry {
  private readonly connections = new Map<string, CodexAppServerConnection>();
  private readonly hostLaunches = new Map<string, CodexAppServerLaunch>();
  private readonly closedHostIds = new Set<string>();
  /** The most recently created connection; `requireAlive` prefers it. */
  private latest: CodexAppServerConnection | null = null;

  constructor(private readonly deps: CodexHostConnectionRegistryDeps) {}

  /** The hosts this driver closed; read by the session and turn readers. */
  get closed(): ReadonlySet<string> {
    return this.closedHostIds;
  }

  /** The driver-wide launch; a host without its own launch spawns with this. */
  get defaultLaunch(): CodexAppServerLaunch {
    return this.deps.defaultLaunch;
  }

  /** `closeHost` is terminal for one host, not for this instance. */
  reopen(hostId: string): void {
    this.closedHostIds.delete(hostId);
  }

  isClosed(hostId: string): boolean {
    return this.closedHostIds.has(hostId);
  }

  markClosed(hostId: string): void {
    this.closedHostIds.add(hostId);
  }

  /** Remembers the launch a host was opened with, before `bind` consumes it. */
  registerHostLaunch(hostId: string, launch: CodexAppServerLaunch): void {
    this.hostLaunches.set(hostId, launch);
  }

  /** The connection already created for a host, or undefined before `startHost`. */
  get(hostId: string): CodexAppServerConnection | undefined {
    return this.connections.get(hostId);
  }

  /** Any live connection, preferring the most recently created one. */
  requireAlive(): CodexAppServerConnection {
    const connection = this.latest?.isAlive()
      ? this.latest
      : [...this.connections.values()].find((candidate) => candidate.isAlive()) ?? null;
    if (!connection) {
      throw new AppError('Codex resident host is closed.', {
        code: 'CODEX_APP_SERVER_UNAVAILABLE',
        statusCode: 409,
      });
    }
    return connection;
  }

  /** The connection serving one host, creating and wiring it on first use. */
  connectionFor(hostId: string): CodexAppServerConnection {
    if (this.closedHostIds.has(hostId)) {
      throw new AppError('Codex resident host is closed.', {
        code: 'CODEX_APP_SERVER_UNAVAILABLE',
        statusCode: 409,
      });
    }
    const existing = this.connections.get(hostId);
    if (existing) {
      return existing;
    }
    const connection = this.deps.createConnection(
      this.hostLaunches.get(hostId) ?? this.deps.defaultLaunch,
    );
    this.connections.set(hostId, connection);
    this.latest = connection;
    connection.onNotification((method, params) => this.deps.onNotification(method, params));
    // Every server request (the five approvals and the auxiliary questions) is
    // answered from here, so none can park the process on a client.
    this.deps.onCreated(connection);
    connection.onExit((reason) => this.deps.onExit(reason));
    return connection;
  }

  /** The connection for one host when it can still carry a frame; null otherwise. */
  liveConnectionFor(hostId: string): CodexAppServerConnection | null {
    const connection = this.connections.get(hostId);
    if (this.closedHostIds.has(hostId) || !connection || !connection.isAlive()) {
      return null;
    }
    return connection;
  }

  /** Forgets one host's connection and launch after its process was closed. */
  forget(hostId: string): void {
    const connection = this.connections.get(hostId);
    this.connections.delete(hostId);
    this.hostLaunches.delete(hostId);
    if (this.latest === connection) {
      this.latest = null;
    }
    connection?.close();
  }
}
