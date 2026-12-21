/**
 * The bounded persisted-tail reconciliation behind `refreshLatestFromServer`
 * and the older-page read's shifted-history retry.
 *
 * Kept beside the store rather than inside it: it is the one history read with
 * an offset-bridging loop, and the store file should not grow every time that
 * loop learns another truncation case.
 */

import type { NormalizedMessage } from '@/shared/types';
import { requestSessionHistoryPage } from '@/modules/chat-session/store/core/sessionHistoryPage';
import { readTranscriptSourceAccess } from '@/modules/chat-session/store/core/sessionSourceAccess';
import {
  applyTurnInterrupted,
  olderPagePrecedesCachedHistory,
  recomputeMergedIfNeeded,
} from '@/modules/chat-session/store/session/sessionStoreWindow';
import {
  hasEquivalentTokenUsage,
  pruneRealtimeSupersededByServer,
} from '@/modules/chat-session/store/session/sessionStoreTokenUsage';
import type { SessionSlot } from '@/modules/chat-session/store/core/sessionStoreSlot';
import type { CanRequestHistory } from '@/modules/chat-session/store/core/sessionStoreContext';
import {
  hasReachedCachedTailTimeBoundary,
  mergeLatestServerPage,
  mergeOlderServerPage,
  planLatestPageBridge,
  resolveLatestPagePagination,
} from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import { pickFresherTokenUsage } from '@/modules/chat-session/utils/session/freshness/tokenUsageFreshness';

export type LatestHistoryRefreshResult = {
  applied: boolean;
  changed: boolean;
  deferred: boolean;
};

/**
 * Fetches and atomically applies a bounded persisted-tail reconciliation.
 * Every request is finite. Claude/Codex bridge discovery may use more than one
 * bounded chunk because their response `total` omits paginated tool results.
 */
export async function refreshLatestSlotFromServer(
  sessionId: string,
  slot: SessionSlot,
  limit: number,
  canRequest: CanRequestHistory = () => true,
): Promise<LatestHistoryRefreshResult> {
  if (!canRequest()) {
    return { applied: false, changed: false, deferred: true };
  }

  // A detached window is history the reader is holding still; refreshing the
  // persisted tail would replace it and yank the view out from under them.
  if (!slot.attached) {
    return { applied: false, changed: false, deferred: false };
  }

  const previousServerMessages = slot.serverMessages;
  const previousTotal = slot.total;
  const previousHasMore = slot.hasMore;
  const latestPage = await requestSessionHistoryPage(sessionId, {
    limit,
    offset: 0,
  });
  if (!canRequest()) {
    return { applied: false, changed: false, deferred: true };
  }

  // A source that is missing, unreadable or still changing cannot describe the
  // conversation: report the reading on the slot and keep the rows the reader is
  // looking at. The refresh is refused (`applied: false`) rather than applied as
  // an empty page — the semantic anchor is not carried out from under them.
  const sourceReading = readTranscriptSourceAccess(latestPage.sourceAvailability ?? null);
  slot.sourceAvailability = latestPage.sourceAvailability ?? null;
  if (sourceReading.preserveRows) {
    return { applied: false, changed: false, deferred: false };
  }

  let nextServerMessages: NormalizedMessage[] | null = null;
  let nextHasMore = previousHasMore;

  // A page with no older rows is the complete authoritative transcript. This
  // also removes cached rows after a provider-side truncation.
  if (!latestPage.hasMore) {
    nextServerMessages = latestPage.messages;
    nextHasMore = false;
  } else if (previousServerMessages.length === 0) {
    nextServerMessages = latestPage.messages;
    nextHasMore = true;
  } else {
    let fetchedWindow = latestPage.messages;
    let oldestFetchedPage = latestPage;
    let bridgeRowsFetched = 0;
    let reachedStartOfHistory = false;
    let mergedPage = mergeLatestServerPage(previousServerMessages, fetchedWindow);

    while (
      mergedPage.overlapLength === 0
      && !hasReachedCachedTailTimeBoundary(previousServerMessages, fetchedWindow)
    ) {
      const bridgeRequest = planLatestPageBridge(
        previousServerMessages,
        latestPage.messages,
        previousTotal,
        latestPage.total,
        bridgeRowsFetched,
      );
      if (!bridgeRequest) break;
      if (!canRequest()) {
        return { applied: false, changed: false, deferred: true };
      }

      const bridgePage = await requestSessionHistoryPage(sessionId, bridgeRequest);
      if (!canRequest()) {
        return { applied: false, changed: false, deferred: true };
      }
      if (bridgePage.total !== latestPage.total) {
        console.warn(`[SessionStore] History changed while bridging ${sessionId}; retaining cached suffix.`);
        return { applied: false, changed: false, deferred: false };
      }
      if (bridgePage.messages.length === 0) break;

      const bridgeMerge = mergeOlderServerPage(fetchedWindow, bridgePage.messages);
      if (
        bridgeMerge.overlapLength > 0
        || !olderPagePrecedesCachedHistory(bridgePage.messages, fetchedWindow)
      ) {
        console.warn(`[SessionStore] History shifted while bridging ${sessionId}; retaining cached suffix.`);
        return { applied: false, changed: false, deferred: false };
      }

      fetchedWindow = bridgeMerge.messages;
      oldestFetchedPage = bridgePage;
      bridgeRowsFetched += bridgePage.messages.length;
      mergedPage = mergeLatestServerPage(previousServerMessages, fetchedWindow);

      if (!bridgePage.hasMore) {
        reachedStartOfHistory = true;
        break;
      }
    }

    if (reachedStartOfHistory) {
      nextServerMessages = fetchedWindow;
      nextHasMore = false;
    } else if (mergedPage.overlapLength > 0) {
      nextServerMessages = mergedPage.messages;
      nextHasMore = resolveLatestPagePagination(
        previousServerMessages.length,
        nextServerMessages.length,
        previousHasMore,
        oldestFetchedPage.hasMore,
      ).hasMore;
    }
  }

  applyTurnInterrupted(slot, latestPage);

  let changed = false;
  if (latestPage.tokenUsage !== undefined) {
    const nextTokenUsage = pickFresherTokenUsage(slot.tokenUsage, latestPage.tokenUsage);
    if (!hasEquivalentTokenUsage(nextTokenUsage, slot.tokenUsage)) {
      slot.tokenUsage = nextTokenUsage;
      changed = true;
    }
  }

  if (!nextServerMessages) {
    console.warn(`[SessionStore] Could not bridge latest history for ${sessionId}; retaining cached suffix.`);
    return { applied: false, changed, deferred: false };
  }

  slot.serverMessages = nextServerMessages;
  slot.total = latestPage.total;
  slot.offset = nextServerMessages.length;
  slot.hasMore = nextHasMore;
  slot.startIndex = Math.max(0, slot.total - nextServerMessages.length);
  slot.endIndex = slot.total;
  slot.attached = true;
  slot.anchorIndex = Math.max(slot.startIndex, slot.endIndex - 1);
  slot.fetchedAt = Date.now();
  ({
    serverMessages: slot.serverMessages,
    realtimeMessages: slot.realtimeMessages,
  } = pruneRealtimeSupersededByServer(
    slot.serverMessages,
    slot.realtimeMessages,
    slot.blockKeyByRowId,
    slot.startIndex,
  ));
  recomputeMergedIfNeeded(slot);

  return { applied: true, changed: true, deferred: false };
}
