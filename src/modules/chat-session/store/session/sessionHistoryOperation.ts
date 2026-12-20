/**
 * The older-history operation ledger: one request identity per accepted read, the
 * attempts it spent, and the cursor-scoped failure latch that keeps passive scroll
 * reports from reopening a cursor whose bounded retry is exhausted.
 *
 * Pure state, deliberately: the store owns one ledger per session, the command
 * groups drive the transitions, and the criterion can replay them without a
 * network or a React render. The read itself — classification and the single
 * automatic retry — stays in `sessionHistoryPage` / `sessionOlderPageRead`; this
 * module adds identity and the latch, never a second retry layer.
 *
 * Invariant 6 of `docs/proposals/proposal-transcript-browsing-operation-coordination.md`.
 */

import type { SessionSlot } from '@/modules/chat-session/store/core/sessionStoreSlot';
import type { SessionHistoryFailure } from '@/modules/chat-session/store/core/sessionHistoryPage';

/** Which read a failure was latched for. */
export type OlderPageReadStrategy = 'older' | 'window' | 'all';

/**
 * The states one accepted read moves through. `aborted` is deliberately not
 * `failed`: a takeover or session switch must never be drawn as an error.
 */
export type OlderPageOperationPhase =
  | 'accepted'
  | 'loading'
  | 'retrying'
  | 'success'
  | 'failed'
  | 'aborted'
  | 'zero-progress';

/** Who asked for the read: a passive/automatic path, or an explicit press. */
export type OlderPageOperationOrigin = 'automatic' | 'explicit';

export type OlderPageOperationKey = {
  sessionId: string;
  strategy: OlderPageReadStrategy;
  /** The cursor/window revision the read consumed, as a comparable string. */
  cursorRevision: string;
};

export type OlderPageFailureLatch = OlderPageOperationKey & {
  requestId: number;
  phase: 'failed' | 'zero-progress';
};

export type OlderPageOperation = {
  requestId: number;
  key: OlderPageOperationKey;
  origin: OlderPageOperationOrigin;
  phase: OlderPageOperationPhase;
  /** Transport attempts issued by this chain (0 before the first). */
  attempts: number;
  failure: SessionHistoryFailure | null;
};

export type OlderPageOperationLedger = {
  /** The id the next admitted chain receives. Attempts never allocate one. */
  nextRequestId: number;
  current: OlderPageOperation | null;
  latch: OlderPageFailureLatch | null;
};

export type OlderPageOperationAdmission =
  | { admitted: true; ledger: OlderPageOperationLedger; operation: OlderPageOperation }
  | { admitted: false; ledger: OlderPageOperationLedger; latch: OlderPageFailureLatch };

export const createOlderPageOperationLedger = (): OlderPageOperationLedger => ({
  nextRequestId: 1,
  current: null,
  latch: null,
});

/**
 * The cursor a read of `strategy` consumes. The tail strategy reads `offset`/`total`;
 * the id-anchored window reads around its first row, so its identity is the start
 * index plus that row's id. A revision changes only when the window moved.
 */
export function olderPageCursorRevision(
  slot: SessionSlot,
  strategy: OlderPageReadStrategy,
): string {
  if (strategy === 'window') {
    const first = slot.serverMessages[0];
    return `start:${slot.startIndex}:${typeof first?.id === 'string' ? first.id : ''}`;
  }
  if (strategy === 'all') return `total:${slot.total}`;
  return `offset:${slot.offset}:total:${slot.total}`;
}

export function sameOlderPageCursor(a: OlderPageOperationKey, b: OlderPageOperationKey): boolean {
  return a.sessionId === b.sessionId
    && a.strategy === b.strategy
    && a.cursorRevision === b.cursorRevision;
}

/**
 * Accepts a read, unless an automatic path reopens the exact cursor whose bounded
 * retry already failed. An explicit press always starts a new chain and clears the
 * latch; the automatic retry inside the reader never allocates a new request id.
 */
export function admitOlderPageOperation(
  ledger: OlderPageOperationLedger,
  key: OlderPageOperationKey,
  origin: OlderPageOperationOrigin,
): OlderPageOperationAdmission {
  if (origin === 'automatic' && ledger.latch && sameOlderPageCursor(ledger.latch, key)) {
    return { admitted: false, ledger, latch: ledger.latch };
  }
  const requestId = ledger.nextRequestId;
  const operation: OlderPageOperation = { requestId, key, origin, phase: 'accepted', attempts: 0, failure: null };
  return {
    admitted: true,
    ledger: {
      nextRequestId: requestId + 1,
      current: operation,
      latch: origin === 'explicit' ? null : ledger.latch,
    },
    operation,
  };
}

/** Records an attempt inside the current chain; the first is `loading`, later ones `retrying`. */
export function noteOlderPageAttempt(
  ledger: OlderPageOperationLedger,
  requestId: number,
  attempt: number,
): OlderPageOperationLedger {
  const current = ledger.current;
  if (!current || current.requestId !== requestId) return ledger;
  return {
    ...ledger,
    current: {
      ...current,
      attempts: Math.max(current.attempts, attempt),
      phase: attempt > 1 ? 'retrying' : 'loading',
    },
  };
}

export type OlderPageOperationSettlement =
  | { phase: 'success' }
  | { phase: 'aborted' }
  | { phase: 'failed' | 'zero-progress'; failure: SessionHistoryFailure | null };

/**
 * Settles a chain by request id; a superseded id is a no-op, so a late page cannot
 * overwrite the read that replaced it. Failure latches the cursor, success clears
 * the latch, and an abort does neither — superseded work is not an answer.
 */
export function settleOlderPageOperation(
  ledger: OlderPageOperationLedger,
  requestId: number,
  settlement: OlderPageOperationSettlement,
): OlderPageOperationLedger {
  const current = ledger.current;
  if (!current || current.requestId !== requestId) return ledger;
  const settled: OlderPageOperation = {
    ...current,
    phase: settlement.phase,
    failure: 'failure' in settlement ? settlement.failure : null,
  };
  if (settlement.phase === 'success') return { ...ledger, current: settled, latch: null };
  if (settlement.phase === 'aborted') return { ...ledger, current: settled };
  return { ...ledger, current: settled, latch: { ...current.key, requestId, phase: settlement.phase } };
}

export function isOlderPageOperationLatched(
  ledger: OlderPageOperationLedger,
  key: OlderPageOperationKey,
): boolean {
  return ledger.latch !== null && sameOlderPageCursor(ledger.latch, key);
}

/** Per-session storage, created by the store so every command group shares one ledger. */
export type OlderPageOperationLedgerStore = {
  read(sessionId: string): OlderPageOperationLedger;
  write(sessionId: string, ledger: OlderPageOperationLedger): void;
};

export function createOlderPageOperationLedgerStore(): OlderPageOperationLedgerStore {
  const ledgers = new Map<string, OlderPageOperationLedger>();
  return {
    read: (sessionId) => ledgers.get(sessionId) ?? createOlderPageOperationLedger(),
    write: (sessionId, ledger) => { ledgers.set(sessionId, ledger); },
  };
}

/** Whether the slot's current cursor (for one strategy) is under a latched failure. */
export function isOlderPageReadLatched(
  store: OlderPageOperationLedgerStore,
  sessionId: string,
  slot: SessionSlot | undefined,
  strategy: OlderPageReadStrategy = 'older',
): boolean {
  if (!slot) return false;
  return isOlderPageOperationLatched(
    store.read(sessionId),
    { sessionId, strategy, cursorRevision: olderPageCursorRevision(slot, strategy) },
  );
}

/** The result shape the ledger needs; every older-read result carries these fields. */
export type OlderPageOperationOutcome = {
  aborted: boolean;
  failure: SessionHistoryFailure | null;
  prependedCount?: number;
  slot: { hasMore: boolean };
};

function settlementOf(
  strategy: OlderPageReadStrategy,
  result: OlderPageOperationOutcome,
): OlderPageOperationSettlement {
  if (result.aborted) return { phase: 'aborted' };
  if (result.failure) return { phase: 'failed', failure: result.failure };
  // Only the tail-offset strategy can show "no rows prepended while more remain";
  // the id-anchored window read reports its own success/failure.
  if (strategy === 'older' && result.prependedCount === 0 && result.slot.hasMore) {
    return { phase: 'zero-progress', failure: null };
  }
  return { phase: 'success' };
}

export type OlderPageOperationRun<T extends OlderPageOperationOutcome> =
  | { admitted: false; result: null }
  | { admitted: true; operation: OlderPageOperation; result: T };

/**
 * Runs one read under the ledger: admit, note each attempt, settle the final state.
 * The read stays in `readOlderPage` / `readOlderWindow`; this wrapper only gives it
 * identity and the latch — the single bounded retry belongs to the reader.
 */
export async function runOlderPageOperation<T extends OlderPageOperationOutcome>(
  operations: OlderPageOperationLedgerStore,
  sessionId: string,
  slot: SessionSlot,
  strategy: OlderPageReadStrategy,
  origin: OlderPageOperationOrigin,
  read: (onAttempt: (attempt: number) => void) => Promise<T>,
): Promise<OlderPageOperationRun<T>> {
  const key = { sessionId, strategy, cursorRevision: olderPageCursorRevision(slot, strategy) };
  const admission = admitOlderPageOperation(operations.read(sessionId), key, origin);
  operations.write(sessionId, admission.ledger);
  if (!admission.admitted) return { admitted: false, result: null };
  const { requestId } = admission.operation;
  const result = await read((attempt) => {
    operations.write(sessionId, noteOlderPageAttempt(operations.read(sessionId), requestId, attempt));
  });
  operations.write(
    sessionId,
    settleOlderPageOperation(operations.read(sessionId), requestId, settlementOf(strategy, result)),
  );
  return { admitted: true, operation: admission.operation, result };
}
