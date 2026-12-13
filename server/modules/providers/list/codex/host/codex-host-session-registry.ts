/**
 * The session/state seam of the Codex resident host driver: the per-session
 * rows and the launches carried from `startResidentSession` to the `bind` it
 * causes.
 *
 * WHY THIS IS ITS OWN FILE. Before the split the driver kept the row map, the
 * pending-launch map, the thread-id lookup and the "no binding" error inline,
 * and every one of its verbs reached into those maps directly. That made every
 * orchestration method depend on the storage shape. The registry owns the two
 * maps now; the driver keeps the behaviour of a turn and asks for the row it
 * needs.
 *
 * The live-host resolution lives here too, because it is the same question
 * ("which host serves this session?") answered from the same row map.
 */
import type { ProcessHost } from '@/shared/types.js';
import type {
  CodexResidentQueue,
} from '@/modules/providers/list/codex/host/codex-resident-queue.js';
import type {
  CodexThreadDefaults,
  PendingResidentLaunch,
  ResidentSession,
} from '@/modules/providers/list/codex/host/codex-host-driver.contract.js';
import {
  resolveLiveHostFor,
  type LiveHostSnapshotPort,
} from '@/modules/providers/shared/base/live-host-resolution.js';
import { AppError } from '@/shared/utils.js';

/** Inputs to one `bind`: the row facts the manager authorises. */
export type CodexResidentSessionBinding = {
  appSessionId: string;
  hostId: string;
  /** The provider-native thread id; null for a thread that never ran a turn. */
  threadId: string | null;
  threadDefaults: CodexThreadDefaults;
};

/** What the registry needs from the driver that owns it. */
export type CodexHostSessionRegistryDeps = {
  /** Builds one session's queue, wiring it to that session's own host. */
  queueFor: (hostId: string, appSessionId: string) => CodexResidentQueue;
};

/**
 * The bound sessions and pending resident launches of one driver instance.
 *
 * One driver may hold several hosts (the criteria do), so the rows are keyed by
 * app session id and each carries its own host id; nothing here assumes a single
 * `this.host`.
 */
export class CodexHostSessionRegistry {
  private readonly sessions = new Map<string, ResidentSession>();
  /** Launches carried from `startResidentSession` to the `bind` it causes. */
  private readonly pendingLaunches = new Map<string, PendingResidentLaunch>();

  constructor(private readonly deps: CodexHostSessionRegistryDeps) {}

  /** The pending launches, read by `pendingLaunchForHost` while a host starts. */
  get pending(): ReadonlyMap<string, PendingResidentLaunch> {
    return this.pendingLaunches;
  }

  get(appSessionId: string): ResidentSession | undefined {
    return this.sessions.get(appSessionId);
  }

  has(appSessionId: string): boolean {
    return this.sessions.has(appSessionId);
  }

  /** Every bound app session id, for the background-lease exit mapping. */
  ids(): Iterable<string> {
    return this.sessions.keys();
  }

  values(): IterableIterator<ResidentSession> {
    return this.sessions.values();
  }

  /** The sessions a given host serves, for the host-scoped close sweep. */
  forHost(hostId: string): ResidentSession[] {
    return [...this.sessions.values()].filter((session) => session.hostId === hostId);
  }

  forThread(threadId: string): ResidentSession | null {
    for (const session of this.sessions.values()) {
      if (session.threadId === threadId) {
        return session;
      }
    }
    return null;
  }

  require(appSessionId: string): ResidentSession {
    const session = this.sessions.get(appSessionId);
    if (!session) {
      throw new AppError(`No Codex resident session is bound for "${appSessionId}".`, {
        code: 'CODEX_SESSION_NOT_BOUND',
        statusCode: 409,
      });
    }
    return session;
  }

  /** Creates and stores the row for one binding; the queue is the registry's to mint. */
  bind(binding: CodexResidentSessionBinding): ResidentSession {
    const session: ResidentSession = {
      appSessionId: binding.appSessionId,
      hostId: binding.hostId,
      threadId: binding.threadId,
      activeTurnId: null,
      turnStatus: null,
      lastResumeError: null,
      pending: null,
      threadDefaults: binding.threadDefaults,
      turnLeaseRunId: null,
      queue: this.deps.queueFor(binding.hostId, binding.appSessionId),
    };
    this.sessions.set(binding.appSessionId, session);
    return session;
  }

  delete(appSessionId: string): void {
    this.sessions.delete(appSessionId);
  }

  setPending(appSessionId: string, launch: PendingResidentLaunch): void {
    this.pendingLaunches.set(appSessionId, launch);
  }

  pendingFor(appSessionId: string): PendingResidentLaunch | undefined {
    return this.pendingLaunches.get(appSessionId);
  }

  /** Consumes the launch a binding adopts; absent for a caller that already knew the id. */
  takePending(appSessionId: string): PendingResidentLaunch | undefined {
    const launch = this.pendingLaunches.get(appSessionId);
    if (launch) {
      this.pendingLaunches.delete(appSessionId);
    }
    return launch;
  }

  deletePending(appSessionId: string): void {
    this.pendingLaunches.delete(appSessionId);
  }

  /** The live host serving this session, as this driver can see it. */
  liveHostFor(input: {
    appSessionId: string;
    own: ProcessHost | null;
    closedHostIds: ReadonlySet<string>;
    hostPort: LiveHostSnapshotPort | null;
  }): ProcessHost | null {
    return resolveLiveHostFor({
      appSessionId: input.appSessionId,
      own: input.own,
      closedHostIds: input.closedHostIds,
      sessions: this.sessions,
      hostPort: input.hostPort,
    });
  }
}
