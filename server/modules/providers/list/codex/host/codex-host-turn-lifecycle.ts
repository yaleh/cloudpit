/**
 * The lifecycle seam of the Codex resident host driver: the single settlement
 * point for one resident turn.
 *
 * WHY THIS IS ITS OWN FILE. A turn's `pending` promise, its `turn` lease and
 * the blocked-session card it may leave open are one state machine, and before
 * the split that machine was spread across five private methods on the driver
 * (`beginTurn`, `settleTurn`, `addTurnLease`, `removeTurnLease`,
 * `bindQueuedTurn`) that every verb called into. The rules are subtle and
 * load-bearing — the `turn` lease must be released exactly once no matter which
 * path settles, and a queued FIFO head binds differently from a dispatched turn
 * — so they belong together, with the driver delegating instead of duplicating
 * them.
 *
 * WHAT STAYS BEHIND. Turning an app-server frame into a status (`normalizeTurnStatus`,
 * `readTurnErrorMessage`) stays in the notification dispatcher: this module owns
 * what "settled" means, not how the protocol spells a terminal frame.
 */
import type { ResidentSession, CodexTurnStatus } from '@/modules/providers/list/codex/host/codex-host-driver.contract.js';
import type { PendingTurn } from '@/modules/providers/list/codex/host/codex-host-driver.contract.js';
import { CodexResidentBlockedTurns } from '@/modules/providers/list/codex/host/codex-resident-blocked-events.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';

/** What the lifecycle needs from the driver that owns it. */
export type CodexHostTurnLifecycleDeps = {
  /** The manager's sink; null before `startHost`. */
  sink: () => IProviderHostDriverSink | null;
};

/**
 * The turn state machine of one driver instance.
 *
 * The lease serial and the open-block ledger are instance state on purpose: the
 * criteria construct several drivers in one process, and a shared counter or map
 * would let one instance release or resolve another's lease.
 */
export class CodexHostTurnLifecycle {
  /** Serial for the `turn` lease's `runId`; unique per turn of this instance. */
  private turnSerial = 0;
  /** Which failed/interrupted turn left a blocked-session card open, per session. */
  private readonly blockedTurns = new CodexResidentBlockedTurns();

  constructor(private readonly deps: CodexHostTurnLifecycleDeps) {}

  /** Registers the waiter before `turn/start`, so an early notification cannot be missed. */
  begin(session: ResidentSession, threadId: string): PendingTurn {
    let resolve!: () => void;
    const promise = new Promise<void>((settle) => {
      resolve = settle;
    });
    const pending: PendingTurn = { threadId, turnId: null, promise, resolve };
    session.pending = pending;
    return pending;
  }

  /**
   * Applies one `turn/started` to the session.
   *
   * A turn nobody dispatched directly is bound to the queue's FIFO head: after a
   * normal completion the app-server drains the queue by itself (E2), and after
   * an interrupt it answers our explicit `thread/queue/start` (E3). Either way
   * the FIFO head is what it is running.
   */
  handleStarted(session: ResidentSession, turnId: string | null): void {
    session.turnStatus = 'inProgress';
    session.activeTurnId = turnId ?? session.activeTurnId;
    if (!session.pending && turnId) {
      this.bindQueuedTurn(session, turnId);
    } else if (session.pending && !session.pending.turnId && turnId) {
      // A direct `turn/start` whose reply has not landed yet: bind the id.
      session.pending.turnId = turnId;
    }
  }

  /** Settles one turn; the single point at which its lease is released. */
  settle(
    session: ResidentSession,
    status: CodexTurnStatus,
    turnId?: string | null,
    errorMessage?: string,
  ): void {
    session.turnStatus = status;
    this.blockedTurns.noteTurnSettled(session.appSessionId, status, turnId ?? null, errorMessage);
    if (turnId) {
      session.activeTurnId = turnId;
    }
    // The single settlement point, so the `turn` lease is released exactly once:
    // a terminal notification, an interrupt, an unbind, a close and a
    // self-reported exit all arrive here.
    this.removeLease(session);
    const pending = session.pending;
    if (!pending) {
      return;
    }
    if (!pending.turnId && turnId) {
      pending.turnId = turnId;
    }
    session.activeTurnId = pending.turnId ?? session.activeTurnId;
    session.pending = null;
    // The bound entry leaves the queue only once its turn is terminal.
    session.queue.settleBoundTurn();
    pending.resolve();
  }

  /**
   * Reports the `turn` lease for a session that is starting one.
   *
   * The run id is unique per turn of this instance, so a lease that survived an
   * earlier settlement cannot make the manager's replacement rule mistake this
   * turn for that one.
   */
  addLease(session: ResidentSession): void {
    this.removeLease(session);
    const runId = `codex-turn-${++this.turnSerial}`;
    session.turnLeaseRunId = runId;
    this.deps.sink()?.leaseAdded(session.appSessionId, { kind: 'turn', runId });
  }

  /** Releases this session's `turn` lease, at most once. */
  removeLease(session: ResidentSession): void {
    if (!session.turnLeaseRunId) {
      return;
    }
    session.turnLeaseRunId = null;
    this.deps.sink()?.leaseRemoved(session.appSessionId, 'turn');
  }

  /** The session is going away: withdraw whatever blocked-session card it left open. */
  clearSession(appSessionId: string): void {
    this.blockedTurns.clearSession(appSessionId);
  }

  /** Binds the queue's FIFO head to a `turn/started` nobody dispatched. */
  private bindQueuedTurn(session: ResidentSession, turnId: string): void {
    const entry = session.queue.takeForTurnStarted();
    if (!entry) {
      return;
    }
    entry.onBound?.(turnId);
    session.pending = {
      threadId: session.threadId ?? '',
      turnId,
      promise: entry.promise,
      resolve: entry.resolve,
    };
  }
}
