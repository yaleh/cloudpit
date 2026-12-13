/** The history window: id-anchored page reads, apply/trim/union helpers, the
 * interruption marker, and the merge-cache invalidation. */

import { api } from '@/shared/api';
import type { NormalizedMessage, SessionMessagesQuery } from '@/shared/types';
import { messageAnchorId } from '@/modules/chat-transcript';
import { messagesRepresentSamePersistedRow } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import type { SessionHistoryPage } from '@/modules/chat-session/hooks/sessionHistoryPage';
import { computeMerged } from '@/modules/chat-session/hooks/sessionStoreRows';
import { EMPTY, readMessageTime, type SessionSlot } from '@/modules/chat-session/hooks/sessionStoreSlot';

export const SESSION_HISTORY_REQUEST_TIMEOUT_MS = 30_000;

/**
 * In-memory cap for a detached window. Past it the end farther from the focus
 * is dropped, so a session with thousands of rows never holds more than this
 * many normalized messages at once.
 */
export const MAX_WINDOW_MESSAGES = 500;

export type SessionWindowPage = {
  messages: NormalizedMessage[];
  startIndex: number;
  total: number;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
};

/**
 * One id-anchored window the scrub has read, kept whole so a back-and-forth drag
 * can put it back on screen without reading the server again.
 *
 * `startIndex`/`endIndex` are the raw response's absolute subscripts — the scale
 * a scrub request's ordinal is compared against to decide whether a window the
 * client already holds covers the position being dragged to.
 */
export type ScrubWindowPage = {
  /** The anchor id the window was read around. */
  id: string;
  messages: NormalizedMessage[];
  startIndex: number;
  endIndex: number;
  total: number;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
};

/**
 * Reads the id-anchored window around one message id. Unlike the tail page this
 * response carries an absolute `startIndex`, so the caller positions its window
 * by id rather than by arithmetic on a total that may have moved underneath it.
 */
export async function requestSessionWindow(
  sessionId: string,
  query: SessionMessagesQuery & { around: string },
): Promise<SessionWindowPage> {
  const response = await api.providers.sessionMessages(sessionId, query, {
    signal: AbortSignal.timeout(SESSION_HISTORY_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const body = await response.json();
  const data = body?.data ?? body;
  const messages: NormalizedMessage[] = Array.isArray(data.messages) ? data.messages : [];

  return {
    messages,
    startIndex: typeof data.startIndex === 'number' ? data.startIndex : 0,
    total: typeof data.total === 'number' ? data.total : messages.length,
    hasMoreBefore: Boolean(data.hasMoreBefore),
    hasMoreAfter: Boolean(data.hasMoreAfter),
  };
}

/**
 * The identity the server resolves an `around` id against — the same rule the
 * pane publishes and the jump machinery looks a row up by, defined once in
 * {@link messageAnchorId}. A store row has no `transcriptRowId` (that field is
 * the rendered row's copy of this one), so the rule collapses to "anchor when
 * present, else id" here; the trailing `??` only restates the shape's own
 * guarantee that a store row always has an id, and keeps the return type total.
 */
export function windowIdOf(message: NormalizedMessage): string {
  return messageAnchorId(message) ?? message.id;
}

/** Clamps an absolute subscript into the half-open window `[startIndex, endIndex)`. */
export function clampIndex(index: number, startIndex: number, endIndex: number): number {
  const last = Math.max(startIndex, endIndex - 1);
  return Math.min(Math.max(index, startIndex), last);
}

/**
 * Applies an id-anchored window page to the slot. `offset` is recomputed from
 * the absolute indices so the older-page action (which counts back from the
 * tail) still points at the row just before the window.
 */
export function applyWindowPage(slot: SessionSlot, page: SessionWindowPage, anchorIndex: number): void {
  slot.serverMessages = page.messages;
  slot.total = page.total;
  slot.startIndex = page.startIndex;
  slot.endIndex = page.startIndex + page.messages.length;
  slot.hasMore = page.hasMoreBefore;
  slot.offset = Math.max(0, page.total - page.startIndex);
  slot.attached = slot.endIndex >= page.total;
  slot.anchorIndex = clampIndex(anchorIndex, slot.startIndex, slot.endIndex);
}

/**
 * Keeps the window under {@link MAX_WINDOW_MESSAGES} by dropping the end farther
 * from the focus. Both absolute edges move by exactly what was dropped, so
 * `startIndex`/`endIndex` keep describing the retained rows.
 */
export function trimWindowToCap(slot: SessionSlot): void {
  const length = slot.serverMessages.length;
  if (length <= MAX_WINDOW_MESSAGES) return;

  const anchor = clampIndex(slot.anchorIndex, slot.startIndex, slot.endIndex);
  const olderCount = anchor - slot.startIndex;
  const newerCount = slot.endIndex - 1 - anchor;
  const excess = length - MAX_WINDOW_MESSAGES;

  if (newerCount >= olderCount) {
    // The newer end is farther: drop from it, topping up from the older end only
    // if that alone could not bring the window under the cap.
    const dropNewer = Math.min(excess, newerCount);
    const dropOlder = excess - dropNewer;
    slot.serverMessages = slot.serverMessages.slice(dropOlder, length - dropNewer);
    slot.endIndex -= dropNewer;
    slot.startIndex += dropOlder;
  } else {
    const dropOlder = Math.min(excess, olderCount);
    const dropNewer = excess - dropOlder;
    slot.serverMessages = slot.serverMessages.slice(dropOlder, length - dropNewer);
    slot.startIndex += dropOlder;
    slot.endIndex -= dropNewer;
  }

  slot.offset = Math.max(0, slot.total - slot.startIndex);
}

/**
 * Stitches a page that ends on the cached window's first row in front of it. The
 * boundary row is shared (the page was read `around` it), so the overlap is
 * removed and the rows stay contiguous.
 */
export function unionWindowFront(
  cached: NormalizedMessage[],
  pageMessages: NormalizedMessage[],
): NormalizedMessage[] {
  const pageLast = pageMessages[pageMessages.length - 1];
  const cachedFirst = cached[0];
  const overlap = pageLast && cachedFirst && messagesRepresentSamePersistedRow(pageLast, cachedFirst) ? 1 : 0;
  return [...pageMessages.slice(0, pageMessages.length - overlap), ...cached];
}

/**
 * Stitches a page that starts on the cached window's last row after it, dropping
 * the shared boundary row so the result has no duplicate.
 */
export function unionWindowBack(
  cached: NormalizedMessage[],
  pageMessages: NormalizedMessage[],
): NormalizedMessage[] {
  const pageFirst = pageMessages[0];
  const cachedLast = cached[cached.length - 1];
  const overlap = pageFirst && cachedLast && messagesRepresentSamePersistedRow(pageFirst, cachedLast) ? 1 : 0;
  return [...cached, ...pageMessages.slice(overlap)];
}

export function olderPagePrecedesCachedHistory(
  olderMessages: NormalizedMessage[],
  cachedMessages: NormalizedMessage[],
): boolean {
  const olderNewest = olderMessages[olderMessages.length - 1];
  const cachedOldest = cachedMessages[0];
  if (!olderNewest || !cachedOldest) return true;

  const olderTime = readMessageTime(olderNewest);
  const cachedTime = readMessageTime(cachedOldest);
  return olderTime === null || cachedTime === null || olderTime <= cachedTime;
}

/**
 * Moves each streamed block's identity onto the persisted row that replaces it.
 *
 * The realtime row that carried the `blockKey` is about to be reclaimed by id,
 * and the history read that reclaims it never stamps one (a transcript row has
 * no live stream to belong to). So the key is copied from the block map onto
 * the server row here, while the store still holds both halves of the join. A
 * new array is returned only when something was actually carried, so a refresh
 * that changed nothing leaves the record objects — and their memoized
 * projections — alone.
 */
export function withBlockKeysCarriedOntoServer(
  serverMessages: NormalizedMessage[],
  blockKeyByRowId: Map<string, string>,
): NormalizedMessage[] {
  if (blockKeyByRowId.size === 0) {
    return serverMessages;
  }

  let changed = false;
  const carried = serverMessages.map((message) => {
    if (message.blockKey) {
      return message;
    }
    const blockKey = blockKeyByRowId.get(message.id);
    if (!blockKey) {
      return message;
    }
    changed = true;
    return { ...message, blockKey };
  });

  return changed ? carried : serverMessages;
}

/**
 * Recompute slot.merged only when the input arrays have actually changed
 * (by reference). Returns true if merged was recomputed.
 *
 * Detached from the tail, the realtime rows are buffer, not content: they are
 * excluded from the rendered list and only their own arrival bumps the store.
 */
export function recomputeMergedIfNeeded(slot: SessionSlot): boolean {
  const realtimeSource = slot.attached ? slot.realtimeMessages : EMPTY;
  if (slot.serverMessages === slot._lastServerRef
    && realtimeSource === slot._lastRealtimeRef
    && slot.deliveryRows === slot._lastDeliveryRowsRef) {
    return false;
  }
  slot._lastServerRef = slot.serverMessages;
  slot._lastRealtimeRef = realtimeSource;
  slot._lastDeliveryRowsRef = slot.deliveryRows;
  // The delivery rows join the live end of the merge. They are rows about this
  // session's present, so they render while the window is pinned to the newest
  // turn and buffer with the rest of the realtime rows when it is not — a reader
  // scrolling through history must not see a queue drawn over an old turn.
  const realtime = slot.attached && slot.deliveryRows.length > 0
    ? [...slot.deliveryRows, ...realtimeSource]
    : realtimeSource;
  // `serverMessages` describes a window, not the whole transcript, so the
  // absolute floor stamped on an edited echo only becomes a page subscript
  // once the window's own origin is subtracted. Pass it on every recompute:
  // the window slides between the cut and the refresh that retires the echo.
  slot.merged = computeMerged(slot.serverMessages, realtime, slot.startIndex);
  return true;
}

/**
 * Applies a read's interruption marker, or clears it when the read said null.
 * A page that carries no such key (an older server, a test double) leaves the
 * last reading alone rather than inventing "not interrupted".
 */
export function applyTurnInterrupted(slot: SessionSlot, page: SessionHistoryPage): void {
  if (page.turnInterrupted === undefined) return;
  slot.turnInterrupted = page.turnInterrupted ?? null;
}
