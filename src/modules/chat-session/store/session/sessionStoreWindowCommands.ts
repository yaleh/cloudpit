/**
 * The id-anchored window commands: jump into the middle of a session, read and
 * re-apply a scrub window, and extend the held window toward either end.
 *
 * They share the slot's mutation queue with the history commands (the context
 * supplies it), so an extension always sees a settled window.
 */

import { readOlderWindow, type OlderWindowReadResult } from '@/modules/chat-session/store/session/sessionOlderPageRead';
import {
  runOlderPageOperation,
  type OlderPageOperationLedgerStore,
  type OlderPageOperationOrigin,
} from '@/modules/chat-session/store/session/sessionHistoryOperation';
import {
  applyWindowPage,
  clampIndex,
  recomputeMergedIfNeeded,
  requestSessionWindow,
  trimWindowToCap,
  unionWindowBack,
  windowIdOf,
  type ScrubWindowPage,
} from '@/modules/chat-session/store/session/sessionStoreWindow';
import {
  enqueueHistoryMutation,
  type CanRequestHistory,
  type SessionStoreContext,
} from '@/modules/chat-session/store/core/sessionStoreContext';
import { SESSION_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';

export function createWindowCommands(
  context: SessionStoreContext,
  operations: OlderPageOperationLedgerStore,
) {
  const { getSlot, notify, setOlderPageFailure, clearOlderPageFailure } = context;

  /**
   * Loads the id-anchored window around one message id and detaches the slot
   * from the tail.
   *
   * Any realtime rows already held stay in the buffer — neither dropped nor
   * rendered — until a later window read reaches the newest row again, which
   * re-attaches the slot (see {@link loadAfter}). This is what lets a reader
   * jump into the middle of a running session without losing the turns arriving
   * behind them.
   */
  const loadWindowAround = async (
    sessionId: string,
    id: string,
    opts: { before?: number; after?: number; canRequest?: CanRequestHistory } = {},
  ) => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      const canRequest = opts.canRequest ?? (() => true);
      if (!canRequest()) return slot;
      slot.status = 'loading';
      notify(sessionId);
      try {
        const page = await requestSessionWindow(sessionId, {
          around: id,
          before: opts.before,
          after: opts.after,
        });
        if (!canRequest()) {
          slot.status = 'idle';
          notify(sessionId);
          return slot;
        }
        const located = page.messages.findIndex((message) => windowIdOf(message) === id);
        applyWindowPage(slot, page, page.startIndex + Math.max(0, located));
        trimWindowToCap(slot);
        slot.fetchedAt = Date.now();
        slot.status = 'idle';
        recomputeMergedIfNeeded(slot);
        notify(sessionId);
        return slot;
      } catch (error) {
        console.error(`[SessionStore] window read failed for ${sessionId}:`, error);
        slot.status = 'error';
        notify(sessionId);
        return slot;
      }
    });
  };

  /**
   * Reads an id-anchored window for the drawn scrollbar's drag and applies it,
   * returning the whole page so the scrub's loader can keep it for a later
   * back-and-forth drag. The navigation jump keeps using {@link loadWindowAround};
   * this exists only so a drag's window can be cached and re-applied.
   */
  const fetchScrubWindow = async (
    sessionId: string,
    id: string,
    opts: { before?: number; after?: number } = {},
  ): Promise<ScrubWindowPage | null> => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      slot.status = 'loading';
      notify(sessionId);
      try {
        const page = await requestSessionWindow(sessionId, {
          around: id,
          before: opts.before,
          after: opts.after,
        });
        const located = page.messages.findIndex((message) => windowIdOf(message) === id);
        applyWindowPage(slot, page, page.startIndex + Math.max(0, located));
        trimWindowToCap(slot);
        slot.fetchedAt = Date.now();
        slot.status = 'idle';
        recomputeMergedIfNeeded(slot);
        notify(sessionId);
        return {
          id,
          messages: page.messages,
          startIndex: page.startIndex,
          endIndex: page.startIndex + page.messages.length,
          total: page.total,
          hasMoreBefore: page.hasMoreBefore,
          hasMoreAfter: page.hasMoreAfter,
        };
      } catch (error) {
        console.error(`[SessionStore] scrub window read failed for ${sessionId}:`, error);
        slot.status = 'error';
        notify(sessionId);
        return null;
      }
    });
  };

  /**
   * Puts a window the scrub already read back on screen without a network read —
   * the cache hit a drag back into a previously visited stretch of the
   * conversation resolves to.
   */
  const applyScrubWindow = (sessionId: string, cached: ScrubWindowPage): void => {
    const slot = getSlot(sessionId);
    void enqueueHistoryMutation(slot, async () => {
      const anchor = cached.messages.findIndex((message) => windowIdOf(message) === cached.id);
      applyWindowPage(slot, cached, cached.startIndex + Math.max(0, anchor));
      trimWindowToCap(slot);
      slot.fetchedAt = Date.now();
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
    });
  };

  /**
   * Extends the window toward the front by re-reading around its first row with
   * `after: 0`. The anchor id — not an offset — is what keeps the extension
   * flush with the existing window when `total` moved underneath it.
   */
  const loadBefore = async (
    sessionId: string,
    opts: { limit?: number; canRequest?: CanRequestHistory; retryDelayMs?: number; origin?: OlderPageOperationOrigin } = {},
  ): Promise<OlderWindowReadResult> => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      const run = await runOlderPageOperation(operations, sessionId, slot, 'window', opts.origin ?? 'automatic',
        (onAttempt) => readOlderWindow(sessionId, slot, {
          limit: opts.limit,
          canRequest: opts.canRequest,
          retryDelayMs: opts.retryDelayMs,
          onAttempt,
        }, {
          notify,
          setFailure: (code) => setOlderPageFailure(sessionId, 'older', code),
          clearFailure: () => clearOlderPageFailure(sessionId),
        }),
      );
      return run.admitted ? run.result : { slot, failure: null, aborted: false };
    });
  };

  /**
   * Extends the window toward the newer rows by re-reading around its last row
   * with `before: 0`. When the extension reaches the newest row the slot
   * re-attaches and the buffered realtime rows fold back into the rendered list,
   * deduped against the window by id.
   */
  const loadAfter = async (
    sessionId: string,
    opts: { limit?: number; canRequest?: CanRequestHistory } = {},
  ) => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      const last = slot.serverMessages[slot.serverMessages.length - 1];
      if (!last || slot.endIndex >= slot.total || (opts.canRequest && !opts.canRequest())) return slot;
      try {
        const page = await requestSessionWindow(sessionId, {
          around: windowIdOf(last),
          before: 0,
          after: opts.limit ?? SESSION_MESSAGES_PAGE_SIZE,
        });
        if (opts.canRequest && !opts.canRequest()) return slot;
        slot.serverMessages = unionWindowBack(slot.serverMessages, page.messages);
        slot.total = page.total;
        slot.endIndex = slot.startIndex + slot.serverMessages.length;
        slot.hasMore = slot.hasMore || page.hasMoreBefore;
        slot.offset = Math.max(0, slot.total - slot.startIndex);
        slot.attached = slot.endIndex >= slot.total;
        slot.anchorIndex = clampIndex(slot.anchorIndex, slot.startIndex, slot.endIndex);
        trimWindowToCap(slot);
        slot.fetchedAt = Date.now();
        recomputeMergedIfNeeded(slot);
        notify(sessionId);
        return slot;
      } catch (error) {
        console.error(`[SessionStore] newer window read failed for ${sessionId}:`, error);
        return slot;
      }
    });
  };

  return {
    loadWindowAround,
    fetchScrubWindow,
    applyScrubWindow,
    loadBefore,
    loadAfter,
  };
}
