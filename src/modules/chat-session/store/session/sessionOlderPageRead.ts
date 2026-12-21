/**
 * Older-page reads over one session slot.
 *
 * The store owns the slots and the single write path (`notify`); this module
 * owns the bounded automatic retry and the classified failure an older-page
 * read reports back to the controller. Kept beside the store rather than
 * inside it so the store file does not grow every time the read gains a
 * failure arm.
 */
import type { SessionSlot } from '@/modules/chat-session/store/core/sessionStoreSlot';
import { readTranscriptSourceAccess } from '@/modules/chat-session/store/core/sessionSourceAccess';
import {
  classifySessionHistoryError,
  readOlderPageWithRetry,
  requestSessionHistoryPage,
  type SessionHistoryFailure,
} from '@/modules/chat-session/store/core/sessionHistoryPage';
import {
  mergeOlderServerPage,
  SESSION_MESSAGES_PAGE_SIZE,
} from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import { pickFresherTokenUsage } from '@/modules/chat-session/utils/session/freshness/tokenUsageFreshness';
import type { OlderPageFailureCode } from '@/modules/chat-session/utils/session/history/olderHistoryState';
import {
  clampIndex,
  olderPagePrecedesCachedHistory,
  recomputeMergedIfNeeded,
  requestSessionWindow,
  trimWindowToCap,
  unionWindowFront,
  windowIdOf,
} from '@/modules/chat-session/store/session/sessionStoreWindow';

/**
 * What an older-page read reports back to the controller.
 *
 * `prependedCount === 0` with `hasMore` still true is a failure of its own
 * (the page overlapped the cache twice), so callers cannot use a bare count to
 * distinguish "nothing older" from "the read made no progress". `aborted` is a
 * superseded read — a takeover or session switch — and must never be drawn as an
 * error.
 */
export type OlderPageFetchResult = {
  slot: SessionSlot;
  prependedCount: number;
  failure: SessionHistoryFailure | null;
  aborted: boolean;
};

export type OlderWindowReadResult = {
  slot: SessionSlot;
  failure: SessionHistoryFailure | null;
  aborted: boolean;
};

type CanRequestHistory = () => boolean;

export type OlderPageReadOptions = {
  limit?: number;
  /** Overrides the automatic retry pause; tests pass `0`. */
  retryDelayMs?: number;
  /** Reports each transport attempt to the operation ledger. */
  onAttempt?: (attempt: number) => void;
};

export type OlderPageReadDeps = {
  canRequest: CanRequestHistory;
  notify: (sessionId: string) => void;
  /** Records (or clears) the bar's failure reading; the store owns it per session. */
  setFailure: (code: OlderPageFailureCode) => void;
  clearFailure: () => void;
  /** Reconciles the cache against the latest persisted page (store-owned). */
  refreshLatest: (
    sessionId: string,
    slot: SessionSlot,
    limit: number,
    canRequest: CanRequestHistory,
  ) => Promise<{ applied: boolean; changed: boolean; deferred: boolean }>;
};

/**
 * Reads one older page into `slot`.
 *
 * A tail-relative offset can shift while JSONL is still growing. One bounded
 * latest-page reconciliation realigns the cache, after which the older-page
 * request is retried once with the new raw-row offset.
 */
export async function readOlderPage(
  sessionId: string,
  slot: SessionSlot,
  options: OlderPageReadOptions,
  deps: OlderPageReadDeps,
): Promise<OlderPageFetchResult> {
  const { canRequest } = deps;
  let prependedCount = 0;
  let changed = false;
  let failure: SessionHistoryFailure | null = null;
  deps.clearFailure();
  /** A superseded read is not a failure the reader should see. */
  const abort = (): OlderPageFetchResult => {
    if (changed) deps.notify(sessionId);
    return { slot, prependedCount, failure: null, aborted: true };
  };
  if (!slot.hasMore || !canRequest()) return { slot, prependedCount, failure: null, aborted: false };

  try {
    for (let attempt = 0; attempt < 2 && slot.hasMore; attempt++) {
      if (!canRequest()) return abort();

      const cachedMessages = slot.serverMessages;
      const expectedTotal = slot.total;
      const read = await readOlderPageWithRetry(
        () => requestSessionHistoryPage(sessionId, {
          limit: options.limit ?? SESSION_MESSAGES_PAGE_SIZE,
          offset: slot.offset,
        }),
        { retryDelayMs: options.retryDelayMs, onAttempt: options.onAttempt },
      );
      if (!('value' in read)) {
        failure = read.failure;
        break;
      }
      const data = read.value;
      // A late page must not mutate a slot whose reader took over mid-flight.
      if (!canRequest()) return abort();
      // A page whose source is missing/unreadable/stale cannot describe the
      // conversation. Record the reading and keep the held rows exactly as they
      // are — the semantic anchor survives the failed read — and report no
      // progress failure: the source notice owns this state.
      const sourceReading = readTranscriptSourceAccess(data.sourceAvailability ?? null);
      slot.sourceAvailability = data.sourceAvailability ?? null;
      if (sourceReading.preserveRows) {
        deps.notify(sessionId);
        return { slot, prependedCount: 0, failure: null, aborted: false };
      }
      const olderMerge = mergeOlderServerPage(cachedMessages, data.messages);
      const shiftedWhileFetching = data.total !== expectedTotal
        || olderMerge.overlapLength > 0
        || !olderPagePrecedesCachedHistory(data.messages, cachedMessages);

      if (shiftedWhileFetching) {
        // A second shifted page made no progress: report it rather than
        // returning a bare zero the bar cannot distinguish from success.
        if (attempt > 0) break;
        const latestResult = await deps.refreshLatest(
          sessionId,
          slot,
          SESSION_MESSAGES_PAGE_SIZE,
          canRequest,
        );
        changed = changed || latestResult.changed;
        if (!canRequest()) return abort();
        if (!latestResult.applied) break;
        continue;
      }

      slot.serverMessages = olderMerge.messages;
      slot.hasMore = data.hasMore;
      slot.total = data.total;
      slot.startIndex = Math.max(0, slot.startIndex - olderMerge.prependedCount);
      slot.endIndex = slot.startIndex + slot.serverMessages.length;
      slot.offset = Math.max(0, slot.total - slot.startIndex);
      slot.anchorIndex = clampIndex(slot.anchorIndex, slot.startIndex, slot.endIndex);
      prependedCount = olderMerge.prependedCount;
      if (data.tokenUsage !== undefined) {
        slot.tokenUsage = pickFresherTokenUsage(slot.tokenUsage, data.tokenUsage);
      }
      recomputeMergedIfNeeded(slot);
      changed = true;
      break;
    }

    if (changed) deps.notify(sessionId);
    if (failure?.aborted) return { slot, prependedCount, failure: null, aborted: true };
    // A page that made no progress while history remains is the silent revert
    // the bar's `error` state exists to end.
    if (failure) deps.setFailure('failed');
    else if (prependedCount === 0 && slot.hasMore) deps.setFailure('zero-progress');
    return { slot, prependedCount, failure, aborted: false };
  } catch (error) {
    const classified = classifySessionHistoryError(error);
    console.error(`[SessionStore] fetchMore failed for ${sessionId}:`, error);
    if (changed) deps.notify(sessionId);
    if (classified.aborted) return { slot, prependedCount, failure: null, aborted: true };
    deps.setFailure('failed');
    return { slot, prependedCount, failure: classified, aborted: false };
  }
}

export type OlderWindowReadOptions = {
  limit?: number;
  canRequest?: CanRequestHistory;
  retryDelayMs?: number;
  /** Reports each transport attempt to the operation ledger. */
  onAttempt?: (attempt: number) => void;
};

/**
 * Extends the window toward the front by re-reading around its first row with
 * `after: 0`. The anchor id — not an offset — is what keeps the extension
 * flush with the existing window when `total` moved underneath it.
 */
export async function readOlderWindow(
  sessionId: string,
  slot: SessionSlot,
  options: OlderWindowReadOptions,
  deps: {
    notify: (sessionId: string) => void;
    setFailure: (code: OlderPageFailureCode) => void;
    clearFailure: () => void;
  },
): Promise<OlderWindowReadResult> {
  deps.clearFailure();
  const first = slot.serverMessages[0];
  if (!first || slot.startIndex === 0 || (options.canRequest && !options.canRequest())) {
    return { slot, failure: null, aborted: false };
  }
  try {
    const read = await readOlderPageWithRetry(
      () => requestSessionWindow(sessionId, {
        around: windowIdOf(first),
        before: options.limit ?? SESSION_MESSAGES_PAGE_SIZE,
        after: 0,
      }),
      { retryDelayMs: options.retryDelayMs, onAttempt: options.onAttempt },
    );
    if (!('value' in read)) {
      if (!read.failure.aborted) deps.setFailure('failed');
      return { slot, failure: read.failure.aborted ? null : read.failure, aborted: read.failure.aborted };
    }
    const page = read.value;
    if (options.canRequest && !options.canRequest()) {
      return { slot, failure: null, aborted: true };
    }
    slot.serverMessages = unionWindowFront(slot.serverMessages, page.messages);
    slot.startIndex = page.startIndex;
    slot.endIndex = slot.startIndex + slot.serverMessages.length;
    slot.total = page.total;
    slot.hasMore = page.hasMoreBefore;
    slot.offset = Math.max(0, slot.total - slot.startIndex);
    slot.attached = slot.endIndex >= slot.total;
    slot.anchorIndex = clampIndex(slot.anchorIndex, slot.startIndex, slot.endIndex);
    trimWindowToCap(slot);
    slot.fetchedAt = Date.now();
    recomputeMergedIfNeeded(slot);
    deps.notify(sessionId);
    return { slot, failure: null, aborted: false };
  } catch (error) {
    const classified = classifySessionHistoryError(error);
    console.error(`[SessionStore] older window read failed for ${sessionId}:`, error);
    if (!classified.aborted) deps.setFailure('failed');
    return { slot, failure: classified.aborted ? null : classified, aborted: classified.aborted };
  }
}
