/**
 * The history-read commands: load a page, read the whole transcript, load an
 * older page, reconcile the persisted tail, and jump back to the newest page.
 *
 * Every one of them goes through the slot's own mutation queue and ends in
 * `notify`; the store owns those two, the module owns the request shapes.
 */

import type { NormalizedMessage } from '@/shared/types';
import { requestSessionHistoryPage } from '@/modules/chat-session/store/core/sessionHistoryPage';
import { applyPageSourceAvailability } from '@/modules/chat-session/store/session/sessionSourcePage';
import { readOlderPage, type OlderPageFetchResult } from '@/modules/chat-session/store/session/sessionOlderPageRead';
import {
  runOlderPageOperation,
  type OlderPageOperationLedgerStore,
  type OlderPageOperationOrigin,
} from '@/modules/chat-session/store/session/sessionHistoryOperation';
import {
  applyTurnInterrupted,
  recomputeMergedIfNeeded,
} from '@/modules/chat-session/store/session/sessionStoreWindow';
import { pruneRealtimeSupersededByServer } from '@/modules/chat-session/store/session/sessionStoreTokenUsage';
import {
  enqueueHistoryMutation,
  type CanRequestHistory,
  type SessionStoreContext,
} from '@/modules/chat-session/store/core/sessionStoreContext';
import { refreshLatestSlotFromServer } from '@/modules/chat-session/store/session/sessionStoreHistoryRead';
import { SESSION_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import { pickFresherTokenUsage } from '@/modules/chat-session/utils/session/freshness/tokenUsageFreshness';

export function createHistoryCommands(
  context: SessionStoreContext,
  operations: OlderPageOperationLedgerStore,
) {
  const { getSlot, notify, setOlderPageFailure, clearOlderPageFailure } = context;

  /**
   * Fetch messages from the provider sessions endpoint and populate serverMessages.
   * Provider/project metadata is resolved server-side; the envelope is `{ success, data }`.
   */
  const fetchFromServer = async (
    sessionId: string,
    opts: {
      limit?: number | null;
      offset?: number;
      canRequest?: CanRequestHistory;
      /** Record a failed full read as the bar's error (the `Load all` press). */
      trackOlderPageFailure?: boolean;
    } = {},
  ) => {
    const slot = getSlot(sessionId);
    slot.status = 'loading';
    notify(sessionId);

    return enqueueHistoryMutation(slot, async () => {
      const {
        canRequest = () => true,
        trackOlderPageFailure = false,
        ...requestOptions
      } = opts;
      if (trackOlderPageFailure) clearOlderPageFailure(sessionId);
      if (!canRequest()) {
        slot.status = 'idle';
        notify(sessionId);
        return null;
      }

      try {
        const data = await requestSessionHistoryPage(sessionId, requestOptions);
        if (!canRequest()) {
          slot.status = 'idle';
          notify(sessionId);
          return null;
        }
        const applyRows = applyPageSourceAvailability(slot, data.sourceAvailability);
        if (applyRows) {
          applyTurnInterrupted(slot, data);
          slot.serverMessages = data.messages;
          slot.total = data.total;
          slot.hasMore = data.hasMore;
          slot.offset = (requestOptions.offset ?? 0) + data.messages.length;
          // The page carries its own absolute origin; `total - offset` is the
          // same number on a tail page and stays as the fallback for a server
          // that predates the field.
          slot.startIndex = Math.max(
            0,
            typeof data.startIndex === 'number' ? data.startIndex : slot.total - slot.offset,
          );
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
          if (data.tokenUsage !== undefined) {
            slot.tokenUsage = pickFresherTokenUsage(slot.tokenUsage, data.tokenUsage);
          }
        }
        slot.status = 'idle';

        if (trackOlderPageFailure) clearOlderPageFailure(sessionId);
        notify(sessionId);
        return slot;
      } catch (error) {
        console.error(`[SessionStore] fetch failed for ${sessionId}:`, error);
        slot.status = 'error';
        if (trackOlderPageFailure) setOlderPageFailure(sessionId, 'all', 'failed');
        notify(sessionId);
        return slot;
      }
    });
  };

  /** Reads the complete persisted transcript without mutating the visible session slot. */
  const readFullTranscript = async (
    sessionId: string,
    opts: { canRequest?: CanRequestHistory } = {},
  ): Promise<NormalizedMessage[] | null> => {
    const canRequest = opts.canRequest ?? (() => true);
    if (!canRequest()) return null;
    const data = await requestSessionHistoryPage(sessionId, { limit: null, offset: 0 });
    return canRequest() ? data.messages : null;
  };

  const fetchMore = async (
    sessionId: string,
    opts: {
      limit?: number;
      canRequest?: CanRequestHistory;
      /** Overrides the automatic retry pause; tests pass `0`. */
      retryDelayMs?: number;
      /** A passive path is latched after a final failure; an explicit press is not. */
      origin?: OlderPageOperationOrigin;
    } = {},
  ): Promise<OlderPageFetchResult> => {
    const slot = getSlot(sessionId);
    const canRequest = opts.canRequest ?? (() => true);
    return enqueueHistoryMutation(slot, async () => {
      const run = await runOlderPageOperation(operations, sessionId, slot, 'older', opts.origin ?? 'automatic',
        (onAttempt) => readOlderPage(
          sessionId,
          slot,
          { limit: opts.limit, retryDelayMs: opts.retryDelayMs, onAttempt },
          {
            canRequest, notify,
            refreshLatest: refreshLatestSlotFromServer,
            setFailure: (code) => setOlderPageFailure(sessionId, 'older', code),
            clearFailure: () => clearOlderPageFailure(sessionId),
          },
        ),
      );
      // A suppressed automatic read issues no request: the latched failure stands.
      return run.admitted ? run.result : { slot, prependedCount: 0, failure: null, aborted: false };
    });
  };

  /**
   * Refreshes only the persisted tail and stitches it onto the contiguous
   * cached suffix. Large turns request a small offset bridge rather than the
   * whole transcript, and the final state is applied atomically.
   */
  const refreshLatestFromServer = async (
    sessionId: string,
    opts: {
      limit?: number;
      canRequest?: CanRequestHistory;
    } = {},
  ) => {
    const slot = getSlot(sessionId);

    return enqueueHistoryMutation(slot, async () => {
      try {
        const result = await refreshLatestSlotFromServer(
          sessionId,
          slot,
          opts.limit ?? SESSION_MESSAGES_PAGE_SIZE,
          opts.canRequest,
        );
        if (result.changed) notify(sessionId);
        return { slot, ...result };
      } catch (error) {
        console.error(`[SessionStore] latest refresh failed for ${sessionId}:`, error);
        return { slot, applied: false, changed: false, deferred: false };
      }
    });
  };

  /**
   * Drops the held window and re-pins to the newest page, folding the realtime
   * buffer back into the rendered list. The explicit "take me to the end" move,
   * as opposed to `loadAfter`, which walks there one page at a time.
   */
  const jumpToLatest = async (
    sessionId: string,
    opts: { canRequest?: CanRequestHistory } = {},
  ) => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      const canRequest = opts.canRequest ?? (() => true);
      if (!canRequest()) return slot;
      try {
        const data = await requestSessionHistoryPage(sessionId, {
          limit: SESSION_MESSAGES_PAGE_SIZE,
          offset: 0,
        });
        if (!canRequest()) return slot;
        if (applyPageSourceAvailability(slot, data.sourceAvailability)) {
          slot.serverMessages = data.messages;
          slot.total = data.total;
          slot.hasMore = data.hasMore;
          slot.offset = data.messages.length;
          slot.startIndex = Math.max(
            0,
            typeof data.startIndex === 'number' ? data.startIndex : data.total - data.messages.length,
          );
          slot.endIndex = data.total;
          slot.attached = true;
          slot.anchorIndex = Math.max(slot.startIndex, slot.endIndex - 1);
          slot.fetchedAt = Date.now();
          applyTurnInterrupted(slot, data);
          if (data.tokenUsage !== undefined) {
            slot.tokenUsage = pickFresherTokenUsage(slot.tokenUsage, data.tokenUsage);
          }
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
        }
        notify(sessionId);
        return slot;
      } catch (error) {
        console.error(`[SessionStore] jump to latest failed for ${sessionId}:`, error);
        return slot;
      }
    });
  };

  return {
    fetchFromServer,
    readFullTranscript,
    fetchMore,
    refreshLatestFromServer,
    jumpToLatest,
  };
}
