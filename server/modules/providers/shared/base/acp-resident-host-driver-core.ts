import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostCloseReason,
  HostReconfigurePatch,
  HostResidentLaunch,
  HostResidentStartResult,
  HostTurnInput,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { resolveLiveHostFor } from './live-host-resolution.js';
import { runResidentTurn } from './resident-turn-run.js';

/**
 * The lifecycle scaffolding every ACP resident host driver shares.
 *
 * WHY THIS EXISTS. `AgyHostDriver`, `CodebuddyHostDriver` and `DshHostDriver`
 * each grew the same skeleton around a different protocol: the app-session →
 * host map, the per-session pending launch handed from `startResidentSession`
 * to `bind`, the host launch map, the closed-host set, the live-host lookup,
 * the bound-session guard, the open-host guard, the turn lease pair, and the
 * `submit`/`run`/`unbind`/`closeHost`/`startResidentSession` sequencing. Only
 * the protocol hooks (how a process is opened, how a turn is dispatched, how a
 * cancel is expressed, how a patch is applied) genuinely differ; the four-to-
 * twenty-token duplicate scan reported those skeletons as clone groups.
 *
 * This base owns the skeleton and exposes the protocol as abstract hooks. A
 * subclass supplies the hooks and keeps its wire vocabulary; it never declares
 * its own session-host map, pending-launch scan, live-host resolution or
 * bound-session guard.
 *
 * The generic parameters are the subclass's own session row (`Session`), the
 * per-session launch its `startResidentSession` records (`Pending`) and the
 * driver-wide launch facts it was constructed with (`Launch`).
 */

/** The one field every driver session row has: which host serves it. */
export type AcpCoreSessionRow = {
  appSessionId: string;
  hostId: string;
};

/** The one field every per-session launch shares: the conversation it resumes. */
export type AcpCorePendingLaunch = {
  providerSessionId: string | null;
};

/** A session row that can hold the driver's one turn lease. */
export type AcpLeaseHoldingSession = {
  appSessionId: string;
  turnLeaseRunId: string | null;
};

/** The manager read `liveHostFor` falls back to for a host this driver did not open. */
export type AcpLiveHostSnapshotPort = { snapshot(): ProcessHost[] };

/** The manager verb `startResidentSession` needs to open a session's own host. */
export type AcpResidentHostStartPort = {
  openHost(input: {
    provider: string;
    mode: 'resident';
    appSessionId: string;
    driver: unknown;
  }): Promise<ProcessHost>;
};

/**
 * One turn in flight, as `interrupt` sees it.
 *
 * Each protocol expresses its terminal signal differently (agy and codebuddy
 * await a prompt capture, dsh a registered prompt promise), so the seam is a
 * small object rather than the turn state itself: the base only sequences
 * "ask, arm the grace, await the terminal signal, wait for the cancel gate".
 */
export type AcpInFlightTurn = {
  /** Sends the protocol's cancel notification and arms its cancellation gate. */
  requestCancel(): void;
  /** Settles the turn locally as cancelled (the base arms this on its grace timer). */
  settleCancelled(): void;
  /** Resolves when the turn's terminal signal (the real reply, or the local settle) lands. */
  awaitTerminal(): Promise<void>;
  /** Releases the cancellation gate early when the real terminal signal arrived. */
  onTerminal?(): void;
  /** Resolves when the agent has actually finished cancelling (the next-prompt gate). */
  waitForCancellationGate(): Promise<void>;
};

/**
 * The shared lifecycle verbs plus the state every resident ACP driver owns.
 *
 * `submit`, `run`, `startHost`, `bind`, `interrupt`, `reconfigure`, `unbind`,
 * `closeHost` and `startResidentSession` are sequenced here. A driver that must
 * own a verb end to end (dsh's multiplexed owner-scoped `startHost`) overrides
 * it and still reuses the state and guards below.
 */export abstract class AcpResidentHostDriverCore<
  Session extends AcpCoreSessionRow,
  Pending extends AcpCorePendingLaunch,
  Launch,
  Reading = unknown,
> {
  /** Bound conversations by app session id. */
  protected readonly sessions = new Map<string, Session>();
  /** The per-session launch `startResidentSession` leaves for `bind`. */
  protected readonly pendingLaunches = new Map<string, Pending>();
  /** Driver-wide launch facts per host, resolved from the pending launch at `startHost`. */
  protected readonly hostLaunches = new Map<string, Launch>();
  /** Hosts this driver closed; never live again even if the manager still lists them. */
  protected readonly closedHostIds = new Set<string>();
  /** The host record the manager handed to this driver's most recent `startHost`. */
  protected host: ProcessHost | null = null;
  /** The sink of that host; every lease/activity/exit report goes through it. */
  protected sink: IProviderHostDriverSink | null = null;

  protected constructor(protected readonly driverLaunch: Launch) {}

  // ---------------------------
  // required provider surface
  // ---------------------------

  /** Human label for fail-closed sentences (`Agy`, `Codebuddy`, `Dsh`). */
  protected abstract readonly providerLabel: string;
  /** The code the driver reports when `run` finds no host after a cold start. */
  protected abstract readonly notStartedErrorCode: string;
  /** How long `interrupt` waits for a cancel before settling the turn locally. */
  protected abstract readonly interruptGraceMs: number;

  /** The reading `run` returns and the provider read-facet prints. */
  protected abstract readSession(appSessionId: string): Reading;

  /** Runs one turn to its terminal signal and forwards its frames to `writer`. */
  protected abstract dispatchTurn(
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ): Promise<void>;

  /** The turn in flight for an app session, or null when nothing can be stopped. */
  protected abstract inFlightTurnFor(appSessionId: string): AcpInFlightTurn | null;

  /** Applies one reconfigure patch; true when it took effect live. */
  protected abstract applyReconfigurePatch(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<boolean>;

  /** The error a missing bound session throws (provider-specific code and sentence). */
  protected abstract sessionNotBoundError(appSessionId: string): AppError;

  /** The error a request to a closed host throws. */
  protected abstract hostClosedError(): AppError;

  /** The manager snapshot read `liveHostFor` needs; null when this driver has no manager. */
  protected snapshotPort(): AcpLiveHostSnapshotPort | null {
    return null;
  }

  /** The manager port `startResidentSession` needs; null when it was not injected. */
  protected abstract residentHostPort(): unknown | null;

  /** The error thrown when `startResidentSession` has no manager port. */
  protected abstract hostPortMissingError(): AppError;

  /** Resolves (and records) the per-session launch facts, before anything spawns. */
  protected abstract prepareResidentLaunch(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): Pending;

  /** Opens this session's own resident host after `prepareResidentLaunch` succeeded. */
  protected abstract openResidentHost(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): Promise<ProcessHost>;

  // ---------------------------
  // lifecycle hooks
  // ---------------------------

  /**
   * Wires the host launch facts `startHost` recorded before the process starts.
   *
   * A driver that owns `startHost` end to end (dsh) leaves the default no-op.
   */
  protected onHostStart(_host: ProcessHost, _pending: Pending | null): void | Promise<void> {}

  /**
   * Starts (or finds) the process and returns its pid, if this protocol has one.
   * The default starts nothing; a driver that owns `startHost` overrides it.
   */
  protected async openHostProcess(_host: ProcessHost, _pending: Pending | null): Promise<number | null> {
    return null;
  }

  /**
   * Records the binding on the driver's own session map.
   *
   * Returns whether the caller should now ensure a client answers requests for
   * the host (false when the binding was already known).
   */
  protected abstract adoptBinding(
    host: ProcessHost,
    binding: SessionBinding,
    pending: Pending | null,
  ): boolean;

  /** Opens the client/connection for a host once, so a no-turn request is answered. */
  protected abstract ensureClient(hostId: string): void;

  /** Detaches one session on `unbind` (no process stop). */
  protected abstract detachSession(host: ProcessHost, session: Session, message: string): Promise<void>;

  /** Closes one of a host's sessions on `closeHost`. */
  protected abstract closeOneSession(host: ProcessHost, session: Session, message: string): Promise<void>;

  /** Whether any protocol resource (connection/process) remains for a host. */
  protected abstract hasHostResources(hostId: string): boolean;

  /** Drops the host's protocol resources after every session was closed. */
  protected abstract closeHostResources(hostId: string): Promise<void>;

  // ---------------------------
  // shared helpers
  // ---------------------------

  /** The live host serving `appSessionId`, resolved the one shared way. */
  protected liveHostFor(appSessionId: string): ProcessHost | null {
    return resolveLiveHostFor({
      appSessionId,
      own: this.host,
      closedHostIds: this.closedHostIds,
      sessions: this.sessions,
      hostPort: this.snapshotPort(),
    });
  }

  /** The bound session for `appSessionId`, or the driver's own not-bound error. */
  protected requireBoundSession(appSessionId: string): Session {
    const session = this.sessionByAppId(appSessionId);
    if (!session) {
      throw this.sessionNotBoundError(appSessionId);
    }
    return session;
  }

  /**
   * The driver's session row for an app session.
   *
   * Defaults to the base's map; a driver whose state lives in a richer store
   * (DSH's `DshSessionState`) overrides this and `sessionsOnHost` instead of
   * keeping a second lookup beside the store.
   */
  protected sessionByAppId(appSessionId: string): Session | null {
    return this.sessions.get(appSessionId) ?? null;
  }

  /** Every session row bound to one host. Defaults to the base's map. */
  protected sessionsOnHost(hostId: string): Session[] {
    return this.sessionsForHost(hostId);
  }

  /** Refuses a request to a host this driver has already closed. */
  protected requireOpenHost(hostId: string): void {
    if (this.closedHostIds.has(hostId)) {
      throw this.hostClosedError();
    }
  }

  /** The pending launch recorded for one of the host's bindings, when the caller set one. */
  protected pendingLaunchOfHost(host: ProcessHost): Pending | null {
    for (const appSessionId of host.bindings.keys()) {
      const pending = this.pendingLaunches.get(appSessionId);
      if (pending) {
        return pending;
      }
    }
    return null;
  }

  /** This host's launch facts, falling back to the driver-wide launch. */
  protected hostLaunchFor(hostId: string): Launch {
    return this.hostLaunches.get(hostId) ?? this.driverLaunch;
  }

  /** Every session row bound to one host. */
  protected sessionsForHost(hostId: string): Session[] {
    return [...this.sessions.values()].filter((session) => session.hostId === hostId);
  }

  /** Takes the pending launch `bind` consumes (it is one-shot). */
  protected takePendingLaunch(appSessionId: string): Pending | null {
    const pending = this.pendingLaunches.get(appSessionId) ?? null;
    this.pendingLaunches.delete(appSessionId);
    return pending;
  }

  /** Reports the turn lease this driver holds, replacing any lease already named. */
  protected holdTurnLease(session: AcpLeaseHoldingSession & AcpCoreSessionRow, runId: string): void {
    this.releaseTurnLease(session);
    session.turnLeaseRunId = runId;
    this.sink?.leaseAdded(session.appSessionId, { kind: 'turn', runId });
  }

  /** Releases the turn lease, when one is held. */
  protected releaseTurnLease(session: AcpLeaseHoldingSession): void {
    if (!session.turnLeaseRunId) {
      return;
    }
    session.turnLeaseRunId = null;
    this.sink?.leaseRemoved(session.appSessionId, 'turn');
  }

  /** Marks a host as opened again (a restarted host id is reusable). */
  protected clearClosedHost(hostId: string): void {
    this.closedHostIds.delete(hostId);
  }

  // ---------------------------
  // lifecycle verbs
  // ---------------------------

  /**
   * Starts the process and records the launch facts the binding will consume.
   *
   * The protocol-specific half is `onHostStart` + `openHostProcess`; the state
   * half (closed-set reset, host/sink, pending-launch scan, pid) is here.
   */
  async startHost(host: ProcessHost, sink: IProviderHostDriverSink): Promise<ProcessHost> {
    this.clearClosedHost(host.hostId);
    this.host = host;
    this.sink = sink;
    const pending = this.pendingLaunchOfHost(host);
    await this.onHostStart(host, pending);
    const pid = await this.openHostProcess(host, pending);
    if (pid !== null) {
      host.pid = pid;
    }
    return host;
  }

  /** Records the ACP session this binding will adopt, when the caller already knows one. */
  async bind(host: ProcessHost, binding: SessionBinding): Promise<void> {
    const pending = this.takePendingLaunch(binding.appSessionId);
    if (this.adoptBinding(host, binding, pending)) {
      this.ensureClient(host.hostId);
    }
  }

  /** Delivers one turn with no writer (the `IProviderHostDriver` surface). */
  async submit(host: ProcessHost, appSessionId: string, turn: HostTurnInput): Promise<void> {
    await this.dispatchTurn(host, appSessionId, turn, null);
  }

  /**
   * The resident turn entry `provider-runtime.service` dispatches to.
   *
   * Cold dispatch opens this session's own host first; a warm one writes into
   * the process already holding the conversation.
   */
  async run(
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<Reading> {
    return runResidentTurn<Reading>({
      providerLabel: this.providerLabel,
      notStartedErrorCode: this.notStartedErrorCode,
      appSessionId,
      turn,
      writer,
      context,
      liveHostFor: (id) => this.liveHostFor(id),
      startResidentSession: (id, launch) => this.startResidentSession(id, launch),
      dispatchTurn: (host, id, input, turnWriter) => this.dispatchTurn(host, id, input, turnWriter),
      readSession: (id) => this.readSession(id),
    });
  }

  /**
   * Stops the turn in flight, bounded by the driver's interrupt grace.
   *
   * A cancel is a notification; the in-flight prompt is the terminal signal. If
   * it does not settle inside the grace, the base treats the cancel itself as
   * terminal. The process survives either way.
   */
  async interrupt(host: ProcessHost, appSessionId: string): Promise<boolean> {
    void host;
    const turn = this.inFlightTurnFor(appSessionId);
    if (!turn) {
      return false;
    }
    turn.requestCancel();
    const settled = await Promise.race([
      turn.awaitTerminal().then(() => true),
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), this.interruptGraceMs);
      }),
    ]);
    if (settled) {
      // The agent's own reply is the terminal signal that the cancel completed.
      turn.onTerminal?.();
    } else {
      // The server never answered the cancel: settle the turn for this caller.
      turn.settleCancelled();
    }
    // The turn is settled for this caller; the conversation is not free until
    // the agent has actually stopped, which the next prompt's gate waits for.
    await turn.waitForCancellationGate();
    return true;
  }

  /** Applies a model/mode change to the live ACP session; effort differs per protocol. */
  async reconfigure(
    host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<'live' | 'next-turn'> {
    if (host.mode !== 'resident') {
      return 'next-turn';
    }
    return (await this.applyReconfigurePatch(host, appSessionId, patch)) ? 'live' : 'next-turn';
  }

  /** Detaches one session without stopping the process. */
  async unbind(host: ProcessHost, appSessionId: string, reason: HostCloseReason): Promise<void> {
    void reason;
    const session = this.sessionByAppId(appSessionId);
    if (!session) {
      return;
    }
    await this.detachSession(host, session, 'Session unbound.');
  }

  /** Ends every session on the host, then the host's protocol resources. */
  async closeHost(host: ProcessHost, reason: HostCloseReason): Promise<void> {
    void reason;
    const sessions = this.sessionsOnHost(host.hostId);
    if (this.closedHostIds.has(host.hostId) && sessions.length === 0 && !this.hasHostResources(host.hostId)) {
      return;
    }
    this.closedHostIds.add(host.hostId);
    for (const session of sessions) {
      await this.closeOneSession(host, session, 'Host closed.');
    }
    await this.closeHostResources(host.hostId);
  }

  /**
   * Opens this session's own resident process, with no turn behind it.
   * Idempotent: an already-live host is answered rather than duplicated.
   */
  async startResidentSession(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): Promise<HostResidentStartResult> {
    const existing = this.liveHostFor(appSessionId);
    if (existing) {
      return { hostId: existing.hostId, pid: existing.pid };
    }
    if (!this.residentHostPort()) {
      throw this.hostPortMissingError();
    }
    const pending = this.prepareResidentLaunch(appSessionId, launch);
    this.pendingLaunches.set(appSessionId, pending);
    try {
      const host = await this.openResidentHost(appSessionId, launch);
      return { hostId: host.hostId, pid: host.pid };
    } catch (error) {
      this.pendingLaunches.delete(appSessionId);
      throw error;
    }
  }
}
