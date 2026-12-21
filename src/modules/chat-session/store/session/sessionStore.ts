/**
 * The session-keyed message store, React-free.
 *
 * One `createSessionStore()` owns every per-session slot (server rows, realtime
 * rows, delivery rows, the merged projection, pagination and the outline
 * cache), the one write path per command (`notify`), and a subscription seam.
 * `useSessionStore` is only the `useSyncExternalStore` binding; the read path
 * lives in `sessionStoreSelectors.ts`.
 *
 * Command -> write path: every mutation goes through the slot it names and then
 * `notify(sessionId)`; `setActiveSession` moves the pointer without a bump.
 * The commands live in the sibling `sessionStore*Commands` modules, each built
 * against the same `SessionStoreContext` this file creates; state stays here, so
 * a command module never holds a module-level `Map` and the split relocates
 * code without moving ownership.
 */
/**
 * Session-keyed message store.
 *
 * Holds per-session state in a Map keyed by sessionId.
 * Session switch = change activeSessionId pointer. No clearing. Old data stays.
 * WebSocket handler = store.appendRealtime(msg.sessionId, msg). One line.
 * No localStorage for messages. Backend JSONL is the source of truth.
 */

import type { NormalizedMessage, SessionTurnOutline } from '@/shared/types';
import {
  ensureSessionOutline,
  requestSessionOutline,
  type EnsureOutlineOptions,
} from '@/modules/chat-session/store/core/sessionOutline';
import { createSessionStoreSelectors } from '@/modules/chat-session/utils/session/history/sessionStoreSelectors';
import {
  createEmptySlot,
  type SessionSlot,
} from '@/modules/chat-session/store/core/sessionStoreSlot';
import type {
  OlderPageFailureCode,
  OlderPageFailureSource,
} from '@/modules/chat-session/utils/session/history/olderHistoryState';
import { computeMerged } from '@/modules/chat-session/store/core/sessionStoreRows';
import type { SessionStoreContext } from '@/modules/chat-session/store/core/sessionStoreContext';
import { createHistoryCommands } from '@/modules/chat-session/store/session/sessionStoreHistoryCommands';
import { createStreamCommands } from '@/modules/chat-session/store/session/sessionStoreStreamCommands';
import { createRealtimeCommands } from '@/modules/chat-session/store/session/sessionStoreRealtimeCommands';
import { createDeliveryCommands } from '@/modules/chat-session/store/session/sessionStoreDeliveryCommands';
import { createWindowCommands } from '@/modules/chat-session/store/session/sessionStoreWindowCommands';
import {
  createOlderPageOperationLedgerStore,
  isOlderPageReadLatched,
} from '@/modules/chat-session/store/session/sessionHistoryOperation';

export type { SessionStatus, SessionSlot } from '@/modules/chat-session/store/core/sessionStoreSlot';
export type { ScrubWindowPage } from '@/modules/chat-session/store/session/sessionStoreWindow';
export { applyCommandLifecycleToRows, residentPendingRow } from '@/modules/chat-session/store/session/sessionStoreTokenUsage';

// ─── Stale threshold ─────────────────────────────────────────────────────────

const STALE_THRESHOLD_MS = 30_000;

// ─── Hook ────────────────────────────────────────────────────────────────────

export function createSessionStore() {
  const slotMap = new Map<string, SessionSlot>();
  let activeSessionId: string | null = null;
  let version = 0;
  const listeners = new Set<() => void>();
  // Bump once per change to the ACTIVE session — the binding subscribes to it.
  // Session ids are stable for the whole conversation lifetime (the backend
  // allocates them before the first send), so slots are keyed directly with
  // no alias/redirect indirection.
  const bump = (): void => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  const notify = (sessionId: string): void => {
    if (sessionId === activeSessionId) {
      bump();
    }
  };

  const setActiveSession = (sessionId: string | null): void => {
    activeSessionId = sessionId;
  };

  const getSlot = (sessionId: string): SessionSlot => {
    const store = slotMap;
    if (!store.has(sessionId)) {
      store.set(sessionId, createEmptySlot());
    }
    return store.get(sessionId)!;
  };

  /** The slot if a command has already created it; a settle/edit never mints one. */
  const findSlot = (sessionId: string): SessionSlot | undefined => slotMap.get(sessionId);

  /**
   * The bar's older-page failure reading, per session.
   *
   * A failed read is a fact about the session's history, not about one React
   * render, so it lives beside the slots: switching away and back must not
   * resurrect a failure, and a takeover (`aborted`) is never recorded.
   */
  const olderPageFailures = new Map<string, { code: OlderPageFailureCode; source: OlderPageFailureSource }>();
  const setOlderPageFailure = (
    sessionId: string,
    source: OlderPageFailureSource,
    code: OlderPageFailureCode,
  ): void => {
    olderPageFailures.set(sessionId, { code, source });
    notify(sessionId);
  };
  const clearOlderPageFailure = (sessionId: string): void => {
    if (olderPageFailures.delete(sessionId)) notify(sessionId);
  };
  const getOlderPageFailure = (sessionId: string): OlderPageFailureCode | null =>
    olderPageFailures.get(sessionId)?.code ?? null;
  const getOlderPageFailureSource = (sessionId: string): OlderPageFailureSource =>
    olderPageFailures.get(sessionId)?.source ?? 'older';

  const olderPageOperations = createOlderPageOperationLedgerStore();
  const context: SessionStoreContext = {
    getSlot,
    findSlot,
    notify,
    setOlderPageFailure,
    clearOlderPageFailure,
  };

  const {
    fetchFromServer,
    readFullTranscript,
    fetchMore,
    refreshLatestFromServer,
    jumpToLatest,
  } = createHistoryCommands(context, olderPageOperations);
  const { updateStreaming, finalizeStreaming, addResidentPending } = createStreamCommands(context);
  const { truncateAt, appendRealtime } = createRealtimeCommands(context);
  const { applyCommandLifecycle, applyDeliveries } = createDeliveryCommands(context);
  const {
    loadWindowAround,
    fetchScrubWindow,
    applyScrubWindow,
    loadBefore,
    loadAfter,
  } = createWindowCommands(context, olderPageOperations);

  /**
   * Check if a session's data is stale (>30s old).
   */
  const isStale = (sessionId: string) => {
    const slot = slotMap.get(sessionId);
    if (!slot) return true;
    return Date.now() - slot.fetchedAt > STALE_THRESHOLD_MS;
  };

  // The read path is a separate owner (`sessionStoreSelectors.ts`): pure
  // projections over one slot, with no write of their own.
  const {
    getBufferedRealtimeCount,
    getMessages,
    getTurnInterrupted,
    getOutlineState,
    getOutline,
  } = createSessionStoreSelectors((sessionId: string) => slotMap.get(sessionId));
  /** The raw slot (status, pagination, outline) for one session. */
  const getSessionSlot = (sessionId: string): SessionSlot | undefined => slotMap.get(sessionId);

  /**
   * Ensures a session's user-turn outline is read.
   *
   * The TTL and single-flight rules live in {@link ensureSessionOutline}: a `ready`
   * read is reused within the window, a `not-indexed` read never is, concurrent calls
   * join one request, and a failed refresh keeps the last good turns. `force` is the
   * drawer's retry; `fetchOutline` is the compatibility alias the on-demand search
   * resolution calls (it reads unless a fresh ready answer is already held).
   */
  const ensureOutline = (sessionId: string, options?: EnsureOutlineOptions): Promise<SessionTurnOutline | null> => {
    const slot = getSlot(sessionId);
    return ensureSessionOutline({
      state: slot.outlineState,
      sessionId,
      read: requestSessionOutline,
      now: () => Date.now(),
      maxAgeMs: options?.maxAgeMs,
      force: options?.force,
      onChange: () => notify(sessionId),
    });
  };

  /** Compatibility alias: read on demand, honouring the freshness window. */
  const fetchOutline = (sessionId: string): Promise<SessionTurnOutline | null> => {
    return ensureOutline(sessionId);
  };

  return {
    fetchFromServer,
    readFullTranscript,
    fetchMore,
    appendRealtime,
    truncateAt,
    refreshLatestFromServer,
    setActiveSession,
    isStale,
    updateStreaming,
    finalizeStreaming,
    addResidentPending,
    applyCommandLifecycle,
    applyDeliveries,
    loadWindowAround,
    fetchScrubWindow,
    applyScrubWindow,
    loadBefore,
    loadAfter,
    jumpToLatest,
    getBufferedRealtimeCount,
    getMessages,
    getSessionSlot,
    getOlderPageFailure,
    getOlderPageFailureSource,
    setOlderPageFailure,
    clearOlderPageFailure,
    /** The request identity/attempts/outcome of the last older read, for review. */
    getOlderPageOperation: (sessionId: string) => olderPageOperations.read(sessionId).current,
    /** Whether the slot's current older-page cursor is under a latched failure. */
    isOlderPageCursorLatched: (sessionId: string) => isOlderPageReadLatched(olderPageOperations, sessionId, slotMap.get(sessionId)),
    getTurnInterrupted,
    ensureOutline,
    fetchOutline,
    getOutlineState,
    getOutline,
    /** The binding's subscription seam: a version bump means the active slot moved. */
    getVersion: () => version,
    /** Bumps the active session after a fact beside the slot changed (the source ledger). */
    notifySession: notify,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The merged transcript, exposed for the pure scenario surface.
 *
 * A thin alias of {@link computeMerged} — the very function the store's own
 * projection runs — so the "refresh / live / history merge is order-stable"
 * property is asserted against production code and not a copy of it.
 */
export function mergeSessionRows(
  server: NormalizedMessage[],
  realtime: NormalizedMessage[],
  serverWindowStart = 0,
): NormalizedMessage[] {
  return computeMerged(server, realtime, serverWindowStart);
}

export type SessionStore = ReturnType<typeof createSessionStore>;
