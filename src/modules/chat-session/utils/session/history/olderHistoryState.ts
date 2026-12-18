/**
 * The transcript's older-history reading: one state, derived from the inputs that
 * actually decide whether older rows exist and how they can be reached.
 *
 * The transcript used to answer this question three times — a paginated store
 * row, a legacy non-paginated row that widened a second render window, and a
 * transient overlay pill on a 2.5 s timer. They disagreed whenever the store
 * and that second window moved independently, which is how a long session could
 * show a blue button in one moment and two link texts in the next. Every
 * caller now reads this one selector, so "what does the top of the transcript
 * offer" has a single answer:
 *
 * - `loading`   — an older page or the full transcript is in flight.
 * - `error`     — the last older-page read failed; the bar shows a short reason
 *                 and a manual Retry, and keeps the last count.
 * - `page`      — a network older page remains; the controls say "Load earlier
 *                 messages" / "Load all messages".
 * - `local`     — every row is already held; only the drawn window must widen,
 *                 so the controls say "Show earlier messages" / "Show all
 *                 messages" and perform no I/O.
 * - `exhausted` — nothing older is left to reveal.
 *
 * Two counts describe the client's progress and they are deliberately *not* the
 * same number:
 *
 * - `loaded` counts **raw persisted rows held** — every `serverMessages` row the
 *   store window carries, folded or not. It is the progress reading (the
 *   `{loaded} / {total}` chip and the progress track), because it is the count
 *   that can actually reach the server's persisted total.
 * - `shown` counts the **folded rows the transcript draws**. Thinking bursts and
 *   Monitor runs collapse several raw rows into one drawn row, so `shown` trails
 *   `loaded` and can never be used as progress: a 319-row session drew 222 rows,
 *   and a bar that reported `shown` stalled at `222 / 319` forever.
 *
 * Both are clamped to `total`: a session whose live rows outnumber the persisted
 * total (the observed `Showing 355 of 314`) must never be drawn as a count
 * larger than the total it claims to describe.
 */

/**
 * Why the older-history control is in its `error` state.
 *
 * `failed` is a transport/server refusal (5xx, 429, timeout, 4xx) that outlived
 * the one automatic retry; `zero-progress` is a page that overlapped the cache
 * twice and could not be prepended — the case that used to revert silently.
 */
export type OlderPageFailureCode = 'failed' | 'zero-progress';

/** Which read the bar's manual Retry replays: an older page or `Load all`. */
export type OlderPageFailureSource = 'older' | 'all';

export type OlderHistoryState = 'loading' | 'error' | 'page' | 'local' | 'exhausted';

export type OlderHistoryInput = {
  /** A network older page is in flight (the guarded dispatcher's own flag). */
  isLoadingMoreMessages: boolean;
  /** The full-transcript read is in flight. */
  isLoadingAllMessages?: boolean;
  /** The SessionStore says an older page exists. */
  hasMoreMessages: boolean;
  /** The store has been read in full; no older page remains to fetch. */
  allMessagesLoaded: boolean;
  /**
   * Folded rows the client holds for the session — the SessionStore window's
   * merged rows. Used only to decide `local` (a drawn window narrower than the
   * rows that are held), never as the progress numerator.
   */
  heldMessageCount: number;
  /** Folded rows the transcript draws out of that held window. */
  drawnMessageCount: number;
  /**
   * Raw persisted rows held — `slot.serverMessages.length`, before thinking
   * bursts and Monitor runs fold them. Absent falls back to the folded held
   * count, which is what a standalone render (and the pre-pagination store)
   * has.
   */
  loadedMessageCount?: number;
  /** The server's persisted total; `0` (or absent) falls back to the loaded count. */
  totalMessages: number;
  /** Set when the last older-page read failed; cleared by the next attempt. */
  olderPageError?: OlderPageFailureCode | null;
  /**
   * Which read failed — one network older page or the full transcript. The
   * status surface reports the failure the reader actually asked for, so
   * "older messages" and "all messages" never share one failure sentence.
   */
  olderPageFailureSource?: OlderPageFailureSource;
};

export type OlderHistoryReading = {
  state: OlderHistoryState;
  /**
   * The state the same inputs settle into once an in-flight read lands.
   *
   * The bar keeps its actions drawn while a page is on its way — a slow
   * automatic prefetch must not leave the reader without a manual entry — and
   * needs to know which settled state those actions belong to in order to label
   * them (`Load earlier` vs `Show earlier`) before the read lands. Equal to
   * `state` whenever `state` is not `loading`.
   */
  resting: Exclude<OlderHistoryState, 'loading'>;
  /** Raw persisted rows held, never larger than `total`. The progress numerator. */
  loaded: number;
  /** Folded rows the transcript draws, never larger than `total`. */
  shown: number;
  /** The conversation's total: the server's reading, or the loaded rows without one. */
  total: number;
  /** Rows a press would reveal (held rows or an older page), never negative. */
  remaining: number;
  /** The localized reason the bar renders in the `error` state. */
  error?: OlderPageFailureCode | null;
  /** The read the failure belongs to (`older` page vs `all`); always present. */
  failureSource: OlderPageFailureSource;
};

const countOf = (value: number | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
};

export function selectOlderHistory(input: OlderHistoryInput): OlderHistoryReading {
  const held = countOf(input.heldMessageCount);
  const drawn = Math.min(held, countOf(input.drawnMessageCount));
  const rawLoaded = countOf(input.loadedMessageCount ?? input.heldMessageCount);
  const total = input.totalMessages > 0 ? countOf(input.totalMessages) : rawLoaded;
  const reachable = Math.min(held, total);
  const loaded = Math.min(rawLoaded, total);
  const shown = Math.min(drawn, total);

  // Loading wins over every settled state: a press must not be offered twice
  // while its page is on the way, and the bar says why nothing is happening.
  // A read that failed outranks the pagination states — it must not fall back
  // to a page control that promises a press the last one already lost. While a
  // read is in flight the settled state is still computed, so the bar can keep
  // the actions drawn under the spinner with the labels their landing state
  // carries (a Retry in flight keeps offering Retry).
  const resting: Exclude<OlderHistoryState, 'loading'> = input.olderPageError
    ? 'error'
    : input.hasMoreMessages && !input.allMessagesLoaded
      ? 'page'
      : held > drawn
        ? 'local'
        : 'exhausted';
  const state: OlderHistoryState = input.isLoadingMoreMessages || input.isLoadingAllMessages
    ? 'loading'
    : resting;

  return {
    state,
    resting,
    loaded,
    shown,
    total,
    remaining: Math.max(0, reachable - shown),
    error: input.olderPageError ?? null,
    failureSource: input.olderPageFailureSource ?? 'older',
  };
}
