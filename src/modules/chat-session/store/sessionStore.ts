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
 */
/**
 * Session-keyed message store.
 *
 * Holds per-session state in a Map keyed by sessionId.
 * Session switch = change activeSessionId pointer. No clearing. Old data stays.
 * WebSocket handler = store.appendRealtime(msg.sessionId, msg). One line.
 * No localStorage for messages. Backend JSONL is the source of truth.
 */

import type { DeliveryView, LLMProvider, NormalizedMessage, SessionTurnOutline } from '@/shared/types';
import { createLiveRowId, isLiveRowId } from '@/modules/chat-transcript';
import {
  ensureSessionOutline,
  requestSessionOutline,
  type EnsureOutlineOptions,
} from '@/modules/chat-session/store/sessionOutline';
import { createSessionStoreSelectors } from '@/modules/chat-session/utils/session/history/sessionStoreSelectors';
import { upsertLiveToolRow } from '@/modules/chat-session/utils/session/liveToolRowUpsert';
import {
  hasReachedCachedTailTimeBoundary,
  mergeLatestServerPage,
  mergeOlderServerPage,
  planLatestPageBridge,
  resolveLatestPagePagination,
  SESSION_MESSAGES_PAGE_SIZE,
} from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import { pickFresherTokenUsage } from '@/modules/chat-session/utils/session/freshness/tokenUsageFreshness';
import {
  classifySessionHistoryError,
  readOlderPageWithRetry,
  requestSessionHistoryPage,
  type SessionHistoryFailure,
} from '@/modules/chat-session/store/sessionHistoryPage';
import {
  EMPTY,
  createEmptySlot,
  type SessionSlot,
} from '@/modules/chat-session/store/sessionStoreSlot';
import {
  applyCommandLifecycleToRows,
  hasEquivalentTokenUsage,
  pruneRealtimeSupersededByServer,
  residentPendingRow,
  sameDeliveryRows,
} from '@/modules/chat-session/store/sessionStoreTokenUsage';
import {
  deliveryRowsFromSnapshot,
  withoutRowsSupersededBySnapshot,
} from '@/modules/chat-session/store/sessionStoreDelivery';
import { computeMerged, liveThoughtRowToExtend } from '@/modules/chat-session/store/sessionStoreRows';
import {
  applyTurnInterrupted,
  applyWindowPage,
  clampIndex,
  olderPagePrecedesCachedHistory,
  recomputeMergedIfNeeded,
  requestSessionWindow,
  trimWindowToCap,
  unionWindowBack,
  unionWindowFront,
  windowIdOf,
  type ScrubWindowPage,
} from '@/modules/chat-session/store/sessionStoreWindow';

export type { SessionStatus, SessionSlot } from '@/modules/chat-session/store/sessionStoreSlot';
export type { ScrubWindowPage } from '@/modules/chat-session/store/sessionStoreWindow';
export { applyCommandLifecycleToRows, residentPendingRow } from '@/modules/chat-session/store/sessionStoreTokenUsage';

function enqueueHistoryMutation<T>(
  slot: SessionSlot,
  operation: () => Promise<T>,
): Promise<T> {
  const result = slot._historyMutationQueue.then(operation);
  slot._historyMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

type LatestHistoryRefreshResult = {
  applied: boolean;
  changed: boolean;
  deferred: boolean;
};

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

/**
 * Fetches and atomically applies a bounded persisted-tail reconciliation.
 * Every request is finite. Claude/Codex bridge discovery may use more than one
 * bounded chunk because their response `total` omits paginated tool results.
 */
async function refreshLatestSlotFromServer(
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

// ─── Stale threshold ─────────────────────────────────────────────────────────

const STALE_THRESHOLD_MS = 30_000;

const MAX_REALTIME_MESSAGES = 500;

// ─── Hook ────────────────────────────────────────────────────────────────────

export function createSessionStore() {
  const slotMap = new Map<string, SessionSlot>();
  let activeSessionId: string | null = null;
  let version = 0;
  const listeners = new Set<() => void>();
  // Outside React, memoisation is identity: the store is created once and its
  // commands are stable by construction. Named without a `use` prefix — a
  // non-hook function calling a `use*` name is an oxlint rules-of-hooks error.
  const stable = <T>(callback: T, _deps?: readonly unknown[]): T => callback;
  const memo = <T>(factory: () => T, _deps?: readonly unknown[]): T => factory();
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

  const getSlot = stable((sessionId: string): SessionSlot => {
    const store = slotMap;
    if (!store.has(sessionId)) {
      store.set(sessionId, createEmptySlot());
    }
    return store.get(sessionId)!;
  }, []);

  /**
   * Fetch messages from the provider sessions endpoint and populate serverMessages.
   *
   * Provider and project metadata are resolved server-side from `sessionId`.
   * The endpoint returns the standard `{ success, data }` envelope.
   */
  const fetchFromServer = stable(async (
    sessionId: string,
    opts: {
      limit?: number | null;
      offset?: number;
      canRequest?: CanRequestHistory;
    } = {},
  ) => {
    const slot = getSlot(sessionId);
    slot.status = 'loading';
    notify(sessionId);

    return enqueueHistoryMutation(slot, async () => {
      const { canRequest = () => true, ...requestOptions } = opts;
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
        slot.status = 'idle';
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

        notify(sessionId);
        return slot;
      } catch (error) {
        console.error(`[SessionStore] fetch failed for ${sessionId}:`, error);
        slot.status = 'error';
        notify(sessionId);
        return slot;
      }
    });
  }, [getSlot, notify]);

  /**
   * Load older (paginated) messages and prepend to serverMessages.
   */
  /** Reads the complete persisted transcript without mutating the visible session slot. */
  const readFullTranscript = stable(async (
    sessionId: string,
    opts: { canRequest?: CanRequestHistory } = {},
  ): Promise<NormalizedMessage[] | null> => {
    const canRequest = opts.canRequest ?? (() => true);
    if (!canRequest()) return null;
    const data = await requestSessionHistoryPage(sessionId, { limit: null, offset: 0 });
    return canRequest() ? data.messages : null;
  }, []);

  const fetchMore = stable(async (
    sessionId: string,
    opts: {
      limit?: number;
      canRequest?: CanRequestHistory;
      /** Overrides the automatic retry pause; tests pass `0`. */
      retryDelayMs?: number;
    } = {},
  ): Promise<OlderPageFetchResult> => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      let prependedCount = 0;
      let changed = false;
      let failure: SessionHistoryFailure | null = null;
      let aborted = false;
      const canRequest = opts.canRequest ?? (() => true);
      if (!slot.hasMore || !canRequest()) return { slot, prependedCount, failure: null, aborted: false };

      try {
        // A tail-relative offset can shift while JSONL is still growing. One
        // bounded latest-page reconciliation realigns the cache, after which
        // the older-page request is retried once with the new raw-row offset.
        for (let attempt = 0; attempt < 2 && slot.hasMore; attempt++) {
          if (!canRequest()) {
            aborted = true;
            break;
          }

          const cachedMessages = slot.serverMessages;
          const expectedTotal = slot.total;
          const read = await readOlderPageWithRetry(
            () => requestSessionHistoryPage(sessionId, {
              limit: opts.limit ?? SESSION_MESSAGES_PAGE_SIZE,
              offset: slot.offset,
            }),
            { retryDelayMs: opts.retryDelayMs },
          );
          if (!('value' in read)) {
            failure = read.failure;
            aborted = read.failure.aborted;
            break;
          }
          const data = read.value;
          // A late page must not mutate a slot whose reader took over mid-flight.
          if (!canRequest()) {
            aborted = true;
            break;
          }
          const olderMerge = mergeOlderServerPage(cachedMessages, data.messages);
          const shiftedWhileFetching = data.total !== expectedTotal
            || olderMerge.overlapLength > 0
            || !olderPagePrecedesCachedHistory(data.messages, cachedMessages);

          if (shiftedWhileFetching) {
            if (!canRequest()) {
              aborted = true;
              break;
            }
            // A second shifted page made no progress: report it rather than
            // returning a bare zero the bar cannot distinguish from success.
            if (attempt > 0) break;
            const latestResult = await refreshLatestSlotFromServer(
              sessionId,
              slot,
              SESSION_MESSAGES_PAGE_SIZE,
              canRequest,
            );
            changed = changed || latestResult.changed;
            if (!canRequest()) {
              aborted = true;
              break;
            }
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

        if (changed) notify(sessionId);
        // A superseded read is not a failure the reader should see.
        if (aborted) return { slot, prependedCount, failure: null, aborted: true };
        return { slot, prependedCount, failure, aborted: false };
      } catch (error) {
        const classified = classifySessionHistoryError(error);
        console.error(`[SessionStore] fetchMore failed for ${sessionId}:`, error);
        if (changed) notify(sessionId);
        if (classified.aborted) return { slot, prependedCount, failure: null, aborted: true };
        return { slot, prependedCount, failure: classified, aborted: false };
      }
    });
  }, [getSlot, notify]);

  /**
   * Append a realtime (WebSocket) message to the correct session slot.
   * This works regardless of which session is actively viewed.
   */
  /**
   * Drops the message carrying `anchorId` and everything after it.
   *
   * Sent when an already-sent message is edited: the replacement streams in
   * from the provider, so the rows it supersedes have to go first or the
   * transcript shows the question twice. Runs on every subscribed client, not
   * just the one that made the edit.
   */
  const truncateAt = stable((sessionId: string, anchorId: string) => {
    const slot = slotMap.get(sessionId);
    if (!slot) return;

    // The replacement is looked up first: when the anchor itself is not in the
    // window we still have one, and it is what tells us a cut happened at all.
    const replacements = slot.realtimeMessages.filter(
      (message) => message.replacesAnchorId === anchorId,
    );
    const cutIndex = slot.serverMessages.findIndex(
      (message) => message.transcriptAnchorId === anchorId,
    );

    // The anchor is outside the window this client holds — it was edited from
    // a detached/older page, or it exists only as a live row. There is no old
    // server row here to drop, but the replacement still needs a floor: it can
    // only be persisted after every row the window ends on, so the absolute
    // cut is the window's own end. An anchor with no replacement at all names
    // no cut this client can honour; leave the store untouched.
    if (cutIndex < 0) {
      if (replacements.length === 0) return;
      slot.realtimeMessages = [
        { ...replacements[replacements.length - 1], replacesAfterRowCount: slot.endIndex },
      ];
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
      return;
    }

    // Absolute history subscript, not a page subscript: the page this cut is
    // applied to is not the page the persisted replacement will be read from.
    const absoluteCut = slot.startIndex + cutIndex;
    slot.serverMessages = slot.serverMessages.slice(0, cutIndex);
    // Anything already streamed belonged to the turn being replaced — except
    // the replacement itself. The client that made the edit appends its
    // optimistic echo before the server acknowledges, so clearing live rows
    // outright took the message the user had just sent with it, and it only
    // came back when the run finished and the transcript was re-read.
    // Only the last one: a send that was refused leaves its echo behind, so a
    // second attempt at the same message would otherwise survive the cut
    // alongside the abandoned first and show the user both.
    slot.realtimeMessages = replacements.length > 0
      // Stamped here because this is the only place that knows how much of the
      // conversation survived, which is what tells the echo apart from the
      // turns it now sits after.
      ? [{ ...replacements[replacements.length - 1], replacesAfterRowCount: absoluteCut }]
      : EMPTY;
    // `total` counts what the server would serve; it is about to be re-fetched
    // anyway, but leaving it high makes the pager offer pages that do not exist.
    // The window now ends at the cut, so its absolute end moves with it.
    slot.endIndex = slot.startIndex + slot.serverMessages.length;
    slot.total = slot.endIndex;
    slot.offset = slot.serverMessages.length;
    slot.attached = true;
    slot.anchorIndex = clampIndex(slot.anchorIndex, slot.startIndex, slot.endIndex);
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [notify]);

  /**
   * Adds one realtime row to the record.
   *
   * A block-keyed assistant `text` row is not added but *settles in place* when
   * this client is already streaming that same block: the server's terminal text
   * frame is the whole block's text, so appending it would draw the reply twice —
   * once as the live row still accumulating, once as the frame that just ended
   * it — with whatever tool row arrived between them keeping the two apart. The
   * live row is rewritten into the server's frame (its id, its text, its
   * timestamp), which is the same join the persisted row makes on the next
   * refresh, so the block is one row in all three states.
   */
  const appendRealtime = stable((sessionId: string, msg: NormalizedMessage) => {
    const slot = getSlot(sessionId);
    const normalizedMessage =
      msg.sessionId === sessionId
        ? msg
        : { ...msg, sessionId };

    if (normalizedMessage.blockKey && normalizedMessage.kind === 'text' && normalizedMessage.role === 'assistant') {
      const liveIndex = slot.realtimeMessages.findIndex(
        m => m.blockKey === normalizedMessage.blockKey && m.kind === 'stream_delta',
      );
      if (liveIndex >= 0) {
        const settled: NormalizedMessage = {
          ...normalizedMessage,
          blockKey: normalizedMessage.blockKey,
        };
        slot.realtimeMessages = [...slot.realtimeMessages];
        slot.realtimeMessages[liveIndex] = settled;
        slot.blockKeyByRowId.set(settled.id, settled.blockKey as string);
        recomputeMergedIfNeeded(slot);
        notify(sessionId);
        return;
      }
    }

    // A turn's thought arrives as many `agent_thought_chunk` frames, all
    // carrying the same thought key. Fold them onto the row the first frame
    // minted — appending each frame's text in arrival order — so the turn draws
    // ONE thought block rather than one block per frame. A tool row between two
    // segments ends the fold: thinking, acting, thinking again is two blocks.
    if (normalizedMessage.kind === 'thinking' && normalizedMessage.blockKey) {
      const thoughtIndex = liveThoughtRowToExtend(slot.realtimeMessages, normalizedMessage.blockKey);
      if (thoughtIndex >= 0) {
        const existing = slot.realtimeMessages[thoughtIndex];
        const merged: NormalizedMessage = {
          ...existing,
          content: (existing.content ?? '') + (normalizedMessage.content ?? ''),
        };
        slot.realtimeMessages = [...slot.realtimeMessages];
        slot.realtimeMessages[thoughtIndex] = merged;
        recomputeMergedIfNeeded(slot);
        notify(sessionId);
        return;
      }
    }

    // A tool frame for a call this client already drew updates that row in
    // place (see `upsertLiveToolRow`): one call draws one `tool_use` row and
    // one `tool_result` row, not one row per preview/progress frame.
    const toolRows = upsertLiveToolRow(slot.realtimeMessages, normalizedMessage);
    if (toolRows) {
      slot.realtimeMessages = toolRows;
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
      return;
    }

    let updated = [...slot.realtimeMessages, normalizedMessage];
    if (updated.length > MAX_REALTIME_MESSAGES) {
      updated = updated.slice(-MAX_REALTIME_MESSAGES);
    }
    slot.realtimeMessages = updated;
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [getSlot, notify]);

  /**
   * Refreshes only the persisted tail and stitches it onto the contiguous
   * cached suffix. Large turns request a small offset bridge rather than the
   * whole transcript, and the final state is applied atomically.
   */
  const refreshLatestFromServer = stable(async (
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
  }, [getSlot, notify]);

  /**
   * Check if a session's data is stale (>30s old).
   */
  const isStale = stable((sessionId: string) => {
    const slot = slotMap.get(sessionId);
    if (!slot) return true;
    return Date.now() - slot.fetchedAt > STALE_THRESHOLD_MS;
  }, []);

  /**
   * Update or create the message the session is streaming into (accumulated text
   * so far).
   *
   * The row is selected by what it *is* — the one turn in flight — rather than by
   * a per-session constant, because the id it is created with is the id it keeps
   * for the rest of its life: `finalizeStreaming` settles the row instead of
   * re-minting it, so a second turn must not find the first one's row here and
   * write over the reply it just finished.
   */
  const updateStreaming = stable((
    sessionId: string,
    accumulatedText: string,
    msgProvider: LLMProvider,
    opts: { blockKey?: string; timestamp?: string } = {},
  ) => {
    const slot = getSlot(sessionId);
    const { blockKey, timestamp } = opts;

    if (blockKey) {
      // A block that already settled must not be reopened by a straggling delta:
      // the terminal text frame is the block's whole content, and resurrecting
      // the live row here would put a second copy of it beside the settled one.
      const settled = slot.realtimeMessages.find(m => m.blockKey === blockKey);
      if (settled && settled.kind !== 'stream_delta') {
        return;
      }
      const existing = settled ?? null;
      const msg: NormalizedMessage = {
        ...existing,
        id: existing?.id ?? createLiveRowId(sessionId),
        blockKey,
        sessionId,
        // The block keeps the timestamp of its first frame. Re-stamping it on
        // every flush is what made the live row sort *after* the persisted echo
        // of the same reply, leaving the two non-adjacent (a tool row between
        // them) and so uncollapsible by the adjacent-echo pass.
        timestamp: existing?.timestamp ?? timestamp ?? new Date().toISOString(),
        provider: msgProvider,
        kind: 'stream_delta',
        content: accumulatedText,
      };
      slot.realtimeMessages = [...slot.realtimeMessages];
      if (existing) {
        slot.realtimeMessages[slot.realtimeMessages.findIndex(m => m.id === existing.id)] = msg;
      } else {
        slot.realtimeMessages.push(msg);
      }
      slot.blockKeyByRowId.set(msg.id, blockKey);
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
      return;
    }

    const existingIndex = slot.realtimeMessages.findIndex(m => m.kind === 'stream_delta' && isLiveRowId(m.id));
    const existing = existingIndex >= 0 ? slot.realtimeMessages[existingIndex] : null;
    const msg: NormalizedMessage = {
      ...existing,
      id: existing?.id ?? createLiveRowId(sessionId),
      sessionId,
      timestamp: new Date().toISOString(),
      provider: msgProvider,
      kind: 'stream_delta',
      content: accumulatedText,
    };
    if (existingIndex >= 0) {
      slot.realtimeMessages = [...slot.realtimeMessages];
      slot.realtimeMessages[existingIndex] = msg;
    } else {
      slot.realtimeMessages = [...slot.realtimeMessages, msg];
    }
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [getSlot, notify]);

  /**
   * Finalize streaming: convert the streaming message to a regular text message.
   *
   * The row's own id is kept. It is the transcript's React key, and a key that
   * changes here is an unmount followed by a mount on the very frame the turn
   * settles: the freshly inserted row is laid out at its `content-visibility`
   * intrinsic height for that frame, the pane's content collapses under a
   * viewport that is still on the bottom, and the browser clamps the offset to
   * the top — a jump the user sees and nothing reports. Settling the row in
   * place is what keeps the node it is drawn into.
   */
  const finalizeStreaming = stable((sessionId: string, opts: { blockKey?: string } = {}) => {
    const slot = slotMap.get(sessionId);
    if (!slot) return;
    const { blockKey } = opts;
    const idx = blockKey
      ? slot.realtimeMessages.findIndex(m => m.blockKey === blockKey && m.kind === 'stream_delta')
      : slot.realtimeMessages.findIndex(m => m.kind === 'stream_delta' && isLiveRowId(m.id));
    if (idx >= 0) {
      const stream = slot.realtimeMessages[idx];
      slot.realtimeMessages = [...slot.realtimeMessages];
      slot.realtimeMessages[idx] = {
        ...stream,
        kind: 'text',
        role: 'assistant',
      };
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
    }
  }, [notify]);

  /**
   * Records a message this client sent into a resident process that was already
   * in a turn.
   *
   * The row is a realtime row like any other — it is what makes the message
   * appear in the record the moment it is sent, before the process has said
   * anything about it — but its kind is `command_lifecycle`, which is the
   * dialect's name for what it is: a command being held by a process, not a
   * turn. The id is a live-row id, which is what tells this client's own row
   * apart from the rows the same dialect serves back over REST.
   *
   * The uuid is left null. The host owns it and has not named it yet; the row
   * picks it up from the host's own `queued` event
   * ({@link applyCommandLifecycle}), which is also the only thing that makes the
   * withdrawal button addressable.
   */
  const addResidentPending = stable((sessionId: string, text: string) => {
    const slot = getSlot(sessionId);
    // The row's shape lives in `residentPendingRow`, the same builder the pure
    // scenario surface mints it with. The absent uuid is what
    // `applyCommandLifecycle` matches the host's first `queued` event against.
    slot.realtimeMessages = [...slot.realtimeMessages, residentPendingRow(sessionId, text)];
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [getSlot, notify]);

  /**
   * Applies one `command_lifecycle` event from the host to the row it is about.
   *
   * The first `queued` event is also the adoption: the host's uuid names *a*
   * command, and the only row this client has that is waiting for one is the
   * oldest of its own without a uuid — a resident session accepts one command at
   * a time, and a process that had two in flight would have to answer which is
   * which, which its own queue does in order. Adopting in arrival order is
   * therefore the same order the host's queue reports.
   *
   * A command the session's activity snapshot has ALREADY named is a different
   * case, and takes the branch above: the frame's `commandUuid` is the delivery
   * `deliveryId` of a row the snapshot drew, so the event folds into that row
   * rather than minting a second one. Two channels, one row per delivery.
   *
   * What each state does to the row's text, and why the row itself stays:
   *
   *  - `queued` is the only state where the process has not taken the message
   *    yet, so it plainly holds the text.
   *  - `started` keeps the text too. It says the process dequeued the command
   *    into a turn, not that the turn's own rows are on screen — those reach
   *    this client asynchronously, over the socket or on the next history read,
   *    and until they do this row is the only thing carrying the message.
   *    Emptying it here is what made a busy-send message disappear before its
   *    replacement existed; the row is retired by
   *    {@link retireDeliveredResidentPending} once those rows are actually
   *    visible, which is the same "the replacement is visible" key the voice
   *    side uses for a delivered caption.
   *  - `cancelled` drops the text: the message left the record with the queue,
   *    and the state's own notice — the sentence saying it was taken back —
   *    leaves no message of its own to draw. The row stays especially here: a
   *    row that simply vanished would leave "did that go out?" unanswerable.
   *  - `completed` removes the row outright: the command ran, so the turn's own
   *    rows are the record and this one has nothing left to say.
   */
  const applyCommandLifecycle = stable((
    sessionId: string,
    event: { commandUuid: string; state: 'queued' | 'started' | 'cancelled' | 'completed' },
  ) => {
    const slot = slotMap.get(sessionId);
    if (!slot) return;

    // A delivery the snapshot already named: fold into THAT row. This is what
    // keeps the transition period honest — the legacy frame and the snapshot are
    // two statements about one delivery, and keying both on the delivery id is
    // what makes them one row instead of two.
    const at = event.commandUuid
      ? slot.deliveryRows.findIndex((row) => row.deliveryId === event.commandUuid)
      : -1;
    if (at >= 0) {
      const row = slot.deliveryRows[at];
      if (row.commandState === event.state) return;
      slot.deliveryRows = event.state === 'completed'
        ? slot.deliveryRows.filter((_candidate, index) => index !== at)
        : slot.deliveryRows.map((candidate, index) => (index === at
          ? { ...candidate, content: event.state === 'cancelled' ? '' : candidate.content, commandState: event.state }
          : candidate));
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
      return;
    }

    // The fold itself lives in `applyCommandLifecycleToRows`, which the pure
    // scenario surface replays the same timeline through. It hands back the same
    // array when the event names no row, which is this callback's no-op signal.
    const next = applyCommandLifecycleToRows(slot.realtimeMessages, event);
    if (next === slot.realtimeMessages) return;
    slot.realtimeMessages = next;

    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [notify]);

  /**
   * Replaces a session's pending-delivery rows with the rows a whole activity
   * snapshot states.
   *
   * The one writer of `slot.deliveryRows`, and the reason the transcript's
   * pending rows survive a reconnect: they are DERIVED from the snapshot rather
   * than accumulated from a run's frames, so a client that reconnects mid-queue
   * draws the queue the server just handed it, with nobody replaying a stream at
   * it. The session is created on demand — exactly as `appendRealtime` does —
   * because the activity feed and the history read are independent, and a
   * snapshot that arrives first must still draw.
   *
   * A no-op when the snapshot states what the session already holds: activity
   * frames ride every revision of the session, including ones about its task
   * table, and re-notifying the transcript for those would redraw it for free.
   */
  const applyDeliveries = stable((sessionId: string, deliveries: readonly DeliveryView[]) => {
    if (!sessionId) return;
    const slot = getSlot(sessionId);

    const derived = deliveryRowsFromSnapshot(sessionId, deliveries);
    const deliveryRows = sameDeliveryRows(derived, slot.deliveryRows) ? slot.deliveryRows : derived;
    const realtimeMessages = withoutRowsSupersededBySnapshot(slot.realtimeMessages, deliveries);
    if (deliveryRows === slot.deliveryRows && realtimeMessages === slot.realtimeMessages) {
      return;
    }

    slot.deliveryRows = deliveryRows;
    slot.realtimeMessages = realtimeMessages;
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [getSlot, notify]);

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
  const loadWindowAround = stable(async (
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
  }, [getSlot, notify]);

  /**
   * Reads an id-anchored window for the drawn scrollbar's drag and applies it,
   * returning the whole page so the scrub's loader can keep it for a later
   * back-and-forth drag. The navigation jump keeps using {@link loadWindowAround};
   * this exists only so a drag's window can be cached and re-applied.
   */
  const fetchScrubWindow = stable(async (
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
  }, [getSlot, notify]);

  /**
   * Puts a window the scrub already read back on screen without a network read —
   * the cache hit a drag back into a previously visited stretch of the
   * conversation resolves to.
   */
  const applyScrubWindow = stable((sessionId: string, cached: ScrubWindowPage): void => {
    const slot = getSlot(sessionId);
    void enqueueHistoryMutation(slot, async () => {
      const anchor = cached.messages.findIndex((message) => windowIdOf(message) === cached.id);
      applyWindowPage(slot, cached, cached.startIndex + Math.max(0, anchor));
      trimWindowToCap(slot);
      slot.fetchedAt = Date.now();
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
    });
  }, [getSlot, notify]);

  /**
   * Extends the window toward the front by re-reading around its first row with
   * `after: 0`. The anchor id — not an offset — is what keeps the extension
   * flush with the existing window when `total` moved underneath it.
   */
  const loadBefore = stable(async (
    sessionId: string,
    opts: { limit?: number; canRequest?: CanRequestHistory; retryDelayMs?: number } = {},
  ): Promise<OlderWindowReadResult> => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      const first = slot.serverMessages[0];
      if (!first || slot.startIndex === 0 || (opts.canRequest && !opts.canRequest())) {
        return { slot, failure: null, aborted: false };
      }
      try {
        const read = await readOlderPageWithRetry(
          () => requestSessionWindow(sessionId, {
            around: windowIdOf(first),
            before: opts.limit ?? SESSION_MESSAGES_PAGE_SIZE,
            after: 0,
          }),
          { retryDelayMs: opts.retryDelayMs },
        );
        if (!('value' in read)) {
          return { slot, failure: read.failure.aborted ? null : read.failure, aborted: read.failure.aborted };
        }
        const page = read.value;
        if (opts.canRequest && !opts.canRequest()) {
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
        notify(sessionId);
        return { slot, failure: null, aborted: false };
      } catch (error) {
        const classified = classifySessionHistoryError(error);
        console.error(`[SessionStore] older window read failed for ${sessionId}:`, error);
        return { slot, failure: classified.aborted ? null : classified, aborted: classified.aborted };
      }
    });
  }, [getSlot, notify]);

  /**
   * Extends the window toward the newer rows by re-reading around its last row
   * with `before: 0`. When the extension reaches the newest row the slot
   * re-attaches and the buffered realtime rows fold back into the rendered list,
   * deduped against the window by id.
   */
  const loadAfter = stable(async (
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
  }, [getSlot, notify]);

  /**
   * Drops the held window and re-pins to the newest page, folding the realtime
   * buffer back into the rendered list. The explicit "take me to the end" move,
   * as opposed to {@link loadAfter}, which walks there one page at a time.
   */
  const jumpToLatest = stable(async (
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
        notify(sessionId);
        return slot;
      } catch (error) {
        console.error(`[SessionStore] jump to latest failed for ${sessionId}:`, error);
        return slot;
      }
    });
  }, [getSlot, notify]);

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
  const ensureOutline = stable((sessionId: string, options?: EnsureOutlineOptions): Promise<SessionTurnOutline | null> => {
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
  }, [getSlot, notify]);

  /** Compatibility alias: read on demand, honouring the freshness window. */
  const fetchOutline = stable((sessionId: string): Promise<SessionTurnOutline | null> => {
    return ensureOutline(sessionId);
  }, [ensureOutline]);

  return memo(() => ({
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
    getTurnInterrupted,
    ensureOutline,
    fetchOutline,
    getOutlineState,
    getOutline,
    /** The binding's subscription seam: a version bump means the active slot moved. */
    getVersion: () => version,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  }), [
    fetchFromServer, readFullTranscript, fetchMore, appendRealtime, truncateAt, refreshLatestFromServer,
    setActiveSession, isStale, updateStreaming, finalizeStreaming,
    addResidentPending, applyCommandLifecycle,
    applyDeliveries,
    loadWindowAround, fetchScrubWindow, applyScrubWindow, loadBefore, loadAfter, jumpToLatest,
    getBufferedRealtimeCount, getMessages, getSessionSlot, ensureOutline, fetchOutline, getOutlineState, getOutline,
  ]);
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
