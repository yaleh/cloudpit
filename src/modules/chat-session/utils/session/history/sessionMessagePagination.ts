import type { NormalizedMessage } from '@/shared/types';

export const SESSION_MESSAGES_PAGE_SIZE = 20;

/**
 * Rows requested per *older*-page fetch — the page size for the upward path only.
 *
 * Deliberately separate from {@link SESSION_MESSAGES_PAGE_SIZE}: that constant sizes the
 * latest/first page, whose single-page shape AC-110 pins on the pane it opens on, while this
 * one sizes the pages the window-edge prefetch below asks for. Sharing one number would couple
 * the two criteria and move the first screen out from under AC-110.
 *
 * 50 is the criterion's own floor. It is also wider than one full desktop screen of the seeded
 * transcript's rows, so a single prefetch refills the band it was armed from and a steady
 * scroll does not become a request per wheel tick.
 */
export const OLDER_MESSAGES_PAGE_SIZE = 50;

/**
 * How close to the loaded window's top edge an upward intent must be to ask for an older page.
 *
 * The auto-load used to arm two screens before the edge (`OLDER_PAGE_PREFETCH_VIEWPORTS = 2`), so
 * a steady scroll asked for the next page long before the reader reached the loaded window's top.
 * That contract is superseded: a page is asked for only when an upward gesture actually arrives
 * at the top, so ordinary mid-window scrolling never issues a read the reader did not reach for.
 * The few pixels of lead cover a report that lands inside the first row rather than exactly at 0.
 */
export const OLDER_PAGE_TOP_EDGE_PX = 120;

/** What the upward path should do at one reported scroll position — see {@link planOlderPageTopEdge}. */
export type OlderPageTopEdgePlan = 'trigger' | 'hold' | 'release';

/**
 * Which end of the transcript a direction-bearing input asks the viewport to
 * move toward.
 *
 * `older` reaches for earlier history (what the older-page dispatcher answers);
 * `newer` reaches for the tail. The direction is explicit rather than inferred
 * from geometry: a downward gesture near the top must not count as asking for an
 * older page merely because `scrollTop` lies inside the prefetch band, and an
 * upward gesture on a first page too short to scroll still counts even though no
 * `scroll` report will ever arrive.
 */
export type TranscriptScrollDirection = 'older' | 'newer' | 'none';

/**
 * The keys a browser scrolls a scroller up with. Kept beside the direction
 * contract because the two halves are read together: a key in this list is
 * `older` intent, and the controller detaches at its press.
 */
export const TRANSCRIPT_OLDER_SCROLL_KEYS: readonly string[] = ['ArrowUp', 'PageUp', 'Home'];

/** The down half — the keys that move a scroller's viewport toward the tail. */
export const TRANSCRIPT_NEWER_SCROLL_KEYS: readonly string[] = ['ArrowDown', 'PageDown', 'End', ' ', 'Spacebar'];

/** Every key that scrolls a scroller — the union the pane's intent listener watches. */
export const TRANSCRIPT_SCROLL_KEYS: readonly string[] = [
  ...TRANSCRIPT_OLDER_SCROLL_KEYS,
  ...TRANSCRIPT_NEWER_SCROLL_KEYS,
];

/**
 * The raw input shapes the transcript's listeners see, normalized for direction
 * judgement. One resolver keeps wheel, touch, key and scrollbar (the bare
 * `scroll` a drag produces) on the same contract, so the dispatcher cannot end
 * up with one source asking for older history and another silently not.
 */
export type TranscriptScrollInput =
  | { source: 'wheel'; deltaY: number }
  /** `deltaY` is the finger's translation since the touch started, in CSS pixels. */
  | { source: 'touch'; deltaY: number }
  | { source: 'key'; key: string }
  /** A scroll report's own offset change; the scrollbar path has no other signal. */
  | { source: 'scroll'; previousTop: number; nextTop: number; tolerancePx?: number };

/**
 * Resolves a raw input into the direction it asks the transcript to move.
 *
 * The signs differ per source because the events are expressed in different
 * frames: a wheel-up is a negative `deltaY`, while a finger dragged *down* pulls
 * older content into view. A `scroll` report is judged by the offset it moved,
 * with an optional tolerance so a sub-pixel report is not read as a gesture.
 */
export function resolveTranscriptScrollDirection(input: TranscriptScrollInput): TranscriptScrollDirection {
  switch (input.source) {
    case 'wheel':
      if (!Number.isFinite(input.deltaY) || input.deltaY === 0) return 'none';
      return input.deltaY < 0 ? 'older' : 'newer';
    case 'touch':
      if (!Number.isFinite(input.deltaY) || input.deltaY === 0) return 'none';
      return input.deltaY > 0 ? 'older' : 'newer';
    case 'key':
      if (TRANSCRIPT_OLDER_SCROLL_KEYS.includes(input.key)) return 'older';
      if (TRANSCRIPT_NEWER_SCROLL_KEYS.includes(input.key)) return 'newer';
      return 'none';
    case 'scroll': {
      const tolerance = input.tolerancePx ?? 0;
      const delta = input.nextTop - input.previousTop;
      if (delta < -tolerance) return 'older';
      if (delta > tolerance) return 'newer';
      return 'none';
    }
  }
}

/**
 * Decides what the upward path should do at one reported scroll position.
 *
 * `trigger` asks for an older page only at the loaded window's top edge, where an upward intent
 * has actually arrived; mid-window scrolling, downward input and the app's own prepend restore
 * are all `release` and never start a read. While a fetch is in flight or pending, the position
 * it was armed at is the reference: anything at or above it is `hold` (a repeat of the same
 * arrival), and only a position below it is `release`, which re-arms the next gesture. Pure so the
 * edge and the hold can be tested without a DOM.
 */
export function planOlderPageTopEdge(input: {
  scrollTop: number;
  /** The position an in-flight or pending older-page fetch was armed at, or null when idle. */
  armedAtScrollTop: number | null;
}): OlderPageTopEdgePlan {
  if (input.armedAtScrollTop !== null) {
    return input.scrollTop > input.armedAtScrollTop ? 'release' : 'hold';
  }
  return input.scrollTop <= OLDER_PAGE_TOP_EDGE_PX ? 'trigger' : 'release';
}

export type SessionMessagesRequestOptions = {
  limit?: number | null;
  offset?: number;
};

export type LatestPageMergeResult = {
  messages: NormalizedMessage[];
  overlapLength: number;
};

export type LatestPageBridgeRequest = {
  limit: number;
  offset: number;
};

export type LatestPagePagination = {
  offset: number;
  hasMore: boolean;
};

export type OlderPageMergeResult = {
  messages: NormalizedMessage[];
  overlapLength: number;
  prependedCount: number;
};

// The unified session-history URL is declared with the rest of the endpoints;
// it is re-exported here because the pagination tests cover its shape.
export { sessionMessagesUrl as buildSessionMessagesUrl } from '@/shared/api';

function serializedValue(value: unknown): string {
  if (value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Persisted IDs are preferred, but some provider readers (notably Codex)
 * generate fresh IDs on every read. The fallback uses stable transcript fields
 * and deliberately excludes enrichment such as toolResult, which may change
 * when the provider finishes writing a turn.
 */
export function messagesRepresentSamePersistedRow(
  first: NormalizedMessage,
  second: NormalizedMessage,
): boolean {
  if (first.id === second.id) return true;
  if (
    first.provider !== second.provider
    || first.kind !== second.kind
    || first.timestamp !== second.timestamp
    || first.role !== second.role
  ) {
    return false;
  }

  if (first.toolId || second.toolId) return first.toolId === second.toolId;
  if (first.rowid !== undefined || second.rowid !== undefined) return first.rowid === second.rowid;
  if (first.sequence !== undefined || second.sequence !== undefined) return first.sequence === second.sequence;

  return (
    (first.content ?? '') === (second.content ?? '')
    && (first.text ?? '') === (second.text ?? '')
    && (first.toolName ?? '') === (second.toolName ?? '')
    && (first.commandName ?? '') === (second.commandName ?? '')
    && (first.parentToolUseId ?? '') === (second.parentToolUseId ?? '')
    && serializedValue(first.toolInput) === serializedValue(second.toolInput)
  );
}

/** Returns the longest cached-suffix/latest-prefix overlap. */
export function findLatestPageOverlapLength(
  cachedMessages: NormalizedMessage[],
  latestMessages: NormalizedMessage[],
): number {
  const maximum = Math.min(cachedMessages.length, latestMessages.length);

  for (let length = maximum; length > 0; length--) {
    const cachedStart = cachedMessages.length - length;
    let matches = true;
    for (let index = 0; index < length; index++) {
      if (!messagesRepresentSamePersistedRow(cachedMessages[cachedStart + index], latestMessages[index])) {
        matches = false;
        break;
      }
    }
    if (matches) return length;
  }

  return 0;
}

/**
 * Plans the next finite bridge chunk when a single turn added at least one
 * complete latest page. The common case asks for exactly the reported missing
 * rows plus one anchor; later chunks handle provider totals that omit rows.
 */
export function planLatestPageBridge(
  cachedMessages: NormalizedMessage[],
  latestMessages: NormalizedMessage[],
  previousTotal: number,
  nextTotal: number,
  bridgeRowsFetched = 0,
): LatestPageBridgeRequest | null {
  if (
    cachedMessages.length === 0
    || latestMessages.length === 0
    || findLatestPageOverlapLength(cachedMessages, latestMessages) > 0
  ) {
    return null;
  }

  const addedCount = Math.max(0, nextTotal - previousTotal);
  const predictedMissingRows = Math.max(
    0,
    addedCount - latestMessages.length - bridgeRowsFetched,
  );
  const preferredLimit = bridgeRowsFetched === 0
    ? Math.max(1, predictedMissingRows + 1)
    : SESSION_MESSAGES_PAGE_SIZE;

  return {
    offset: latestMessages.length + bridgeRowsFetched,
    limit: preferredLimit,
  };
}

/**
 * Returns true once a backward bridge has reached the time range already
 * represented by the cached tail. This prevents a rewritten transcript with
 * no semantic ID overlap from walking backward through old history forever.
 */
export function hasReachedCachedTailTimeBoundary(
  cachedMessages: NormalizedMessage[],
  fetchedMessages: NormalizedMessage[],
): boolean {
  const cachedNewest = cachedMessages[cachedMessages.length - 1];
  const fetchedOldest = fetchedMessages[0];
  if (!cachedNewest || !fetchedOldest) return false;

  const cachedNewestTime = Date.parse(cachedNewest.timestamp);
  const fetchedOldestTime = Date.parse(fetchedOldest.timestamp);
  if (!Number.isFinite(cachedNewestTime) || !Number.isFinite(fetchedOldestTime)) {
    return false;
  }

  return fetchedOldestTime <= cachedNewestTime;
}

/**
 * Atomically replaces the overlapping cached tail with the latest persisted
 * window while retaining every already-loaded older row.
 */
export function mergeLatestServerPage(
  cachedMessages: NormalizedMessage[],
  latestMessages: NormalizedMessage[],
): LatestPageMergeResult {
  if (cachedMessages.length === 0) {
    return { messages: latestMessages, overlapLength: 0 };
  }
  if (latestMessages.length === 0) {
    return { messages: cachedMessages, overlapLength: 0 };
  }

  const overlapLength = findLatestPageOverlapLength(cachedMessages, latestMessages);
  if (overlapLength === 0) {
    return { messages: cachedMessages, overlapLength: 0 };
  }

  return {
    messages: [
      ...cachedMessages.slice(0, cachedMessages.length - overlapLength),
      ...latestMessages,
    ],
    overlapLength,
  };
}

/**
 * Reconciles a tail-offset older-page response with the cached suffix when the
 * transcript grew while that request was in flight. With no overlap the page
 * is treated as the normal immediately-preceding page.
 */
export function mergeOlderServerPage(
  cachedMessages: NormalizedMessage[],
  olderMessages: NormalizedMessage[],
): OlderPageMergeResult {
  const maximum = Math.min(cachedMessages.length, olderMessages.length);
  let overlapLength = 0;

  for (let length = maximum; length > 0; length--) {
    const olderStart = olderMessages.length - length;
    let matches = true;
    for (let index = 0; index < length; index++) {
      if (!messagesRepresentSamePersistedRow(olderMessages[olderStart + index], cachedMessages[index])) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlapLength = length;
      break;
    }
  }

  const prependedCount = olderMessages.length - overlapLength;
  return {
    messages: [
      ...olderMessages.slice(0, prependedCount),
      ...cachedMessages,
    ],
    overlapLength,
    prependedCount,
  };
}

/** Preserves the cached oldest-page boundary after a successful tail stitch. */
export function resolveLatestPagePagination(
  previousMessageCount: number,
  mergedMessageCount: number,
  previousHasMore: boolean,
  oldestFetchedPageHasMore: boolean,
): LatestPagePagination {
  return {
    offset: mergedMessageCount,
    hasMore: previousMessageCount === 0
      ? oldestFetchedPageHasMore
      : previousHasMore && oldestFetchedPageHasMore,
  };
}
