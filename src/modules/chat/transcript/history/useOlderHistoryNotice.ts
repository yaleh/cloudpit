import { useCallback, useEffect, useRef, useState } from 'react';

import type { OlderHistoryState } from '@/modules/chat-session';

/**
 * The lifecycle behind the pane-level older-history status surface.
 *
 * The bar lives in the scroll content, so the anchor restore (AC-216) that
 * keeps the reader's row in place can carry the control out of view. The
 * reader then loses the count, the completed-read chip, the in-flight spinner
 * and the failure/Retry along with it. The notice drawn by `OlderHistoryNotice`
 * is the operation-level surface: it is portalled outside the scroll content,
 * so every accepted operation is reported from its first moment to its result,
 * whether or not the bar is still on screen.
 *
 * The lifecycle is the operation's, not a render's:
 *
 * - `loading` is announced when the selector enters its in-flight arm — the
 *   moment the read is accepted, never after data growth — and stays until the
 *   operation settles. It is sticky: ordinary scrolling must not erase the
 *   fact that a read is pending.
 * - `error` is announced by the selector's settled `error` reading. It is
 *   sticky too: an unresolved failure is exactly the state the reader must not
 *   be able to lose by scrolling, so it is cleared only by the next attempt
 *   (which announces `loading`) or by leaving the failure state.
 * - success is transient, preserving the existing 4 s reading: one older page
 *   and `Load all` report their own copy, and a local reveal (`Show earlier` /
 *   `Show all`) reports held-row semantics that never claim a network read.
 *
 * Exactly one surface draws: the bar remains the only `[data-older-history]`
 * control, and the notice carries no second control marker.
 */
export const NOTICE_VISIBLE_MS = 4_000;
/**
 * An explicit press is remembered this long, so a page whose loading flag was
 * coalesced into the same commit as its widened window can still be reported as
 * the control's own load rather than as an automatic one.
 */
export const EXPLICIT_LOAD_WINDOW_MS = 2_000;

/** Which read a status belongs to: one network page or the full transcript. */
export type OlderHistoryNoticeSource = 'page' | 'all';
/** The read a failure belongs to (`older` page vs `all`). */
export type OlderHistoryFailureSource = 'older' | 'all';
/** The failure's classification, matching the selector's own codes. */
export type OlderHistoryFailureCode = 'failed' | 'zero-progress';

export type OlderHistoryNoticeReading =
  | { kind: 'loading'; source: OlderHistoryNoticeSource; shown: number; total: number }
  | {
      kind: 'error';
      source: OlderHistoryFailureSource;
      code: OlderHistoryFailureCode;
      shown: number;
      total: number;
    }
  | { kind: 'page'; shown: number; total: number }
  | { kind: 'all'; shown: number; total: number }
  | { kind: 'local'; action: 'earlier' | 'all'; shown: number; total: number };

/** Status kinds that stay until the operation resolves or the reader acts. */
export const isStickyNotice = (notice: OlderHistoryNoticeReading | null): boolean =>
  notice !== null && (notice.kind === 'loading' || notice.kind === 'error');

/**
 * Whether the in-flow control is inside the pane's viewport right now.
 *
 * A standalone render (no scroll pane above the bar) has no viewport to leave,
 * so it reads as visible and no success notice is invented there.
 */
const isBarInsideViewport = (element: HTMLElement | null): boolean => {
  if (!element) return false;
  const pane = element.closest('.chat-messages-pane');
  if (!(pane instanceof HTMLElement)) return true;
  const paneBox = pane.getBoundingClientRect();
  const barBox = element.getBoundingClientRect();
  return barBox.height > 0 && barBox.bottom > paneBox.top && barBox.top < paneBox.bottom;
};

type UseOlderHistoryNoticeArgs = {
  /** The selector's four-state reading; `loading` is the in-flight arm. */
  state: OlderHistoryState;
  /** The state the same inputs settle into; `error` is the failure arm. */
  resting: Exclude<OlderHistoryState, 'loading'>;
  shown: number;
  total: number;
  /** The full-transcript read is the in-flight operation. */
  isLoadingAllMessages: boolean;
  /** The failure's classification, for the error status copy. */
  errorCode: OlderHistoryFailureCode | null;
  /** The read the failure belongs to, for the error status copy. */
  failureSource: OlderHistoryFailureSource;
  loadAllJustFinished: boolean;
  /** The in-flow control, read to decide whether a page load left it on screen. */
  rootRef: { current: HTMLElement | null };
};

export function useOlderHistoryNotice({
  state,
  resting,
  shown,
  total,
  isLoadingAllMessages,
  errorCode,
  failureSource,
  loadAllJustFinished,
  rootRef,
}: UseOlderHistoryNoticeArgs): {
  notice: OlderHistoryNoticeReading | null;
  markExplicitLoad: () => void;
  markLocalReveal: (action: 'earlier' | 'all') => void;
} {
  const [notice, setNotice] = useState<OlderHistoryNoticeReading | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLoadRef = useRef<{ shown: number; total: number } | null>(null);
  const explicitLoadAtRef = useRef(0);
  const allNoticeFiredRef = useRef(false);
  const localRevealRef = useRef<{ action: 'earlier' | 'all'; shown: number; total: number } | null>(null);
  const previousStateRef = useRef<OlderHistoryState | null>(null);

  const clearTimer = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
  }, []);

  /** A success reading: visible for `NOTICE_VISIBLE_MS`, dismissible by a gesture. */
  const showTransient = useCallback((next: OlderHistoryNoticeReading) => {
    setNotice(next);
    clearTimer();
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, NOTICE_VISIBLE_MS);
  }, [clearTimer]);

  /** An operation reading: stays until the operation resolves or a new one starts. */
  const showSticky = useCallback((next: OlderHistoryNoticeReading) => {
    clearTimer();
    setNotice(next);
  }, [clearTimer]);

  // The accepted operation first, its result second.
  //
  // A load in flight remembers the reading it started from; on the settle commit
  // a grown reading is a successful page. An automatic page only needs the
  // success notice when the restore carried the bar out of view; the press the
  // reader made is reported even if its own control stayed on screen.
  useEffect(() => {
    const previous = previousStateRef.current;
    previousStateRef.current = state;

    if (state === 'loading') {
      if (pendingLoadRef.current === null) pendingLoadRef.current = { shown, total };
      // The status surface enters loading as soon as the read is accepted — not
      // after its window grows — and stays for as long as the read is pending.
      showSticky({
        kind: 'loading',
        source: isLoadingAllMessages ? 'all' : 'page',
        shown,
        total,
      });
      return;
    }

    const baseline = pendingLoadRef.current;
    pendingLoadRef.current = null;

    if (resting === 'error') {
      // A failure is an unresolved reading, so it is sticky: the reader cannot
      // scroll it away. The next attempt replaces it with `loading`.
      showSticky({
        kind: 'error',
        source: failureSource === 'all' ? 'all' : 'older',
        code: errorCode ?? 'failed',
        shown,
        total,
      });
      return;
    }

    if (baseline !== null) {
      const grew = shown > baseline.shown || total > baseline.total;
      // The completed-read notice owns the load-all case (it is set in the same commit).
      if (grew && !loadAllJustFinished) {
        const explicit = typeof performance !== 'undefined'
          && performance.now() - explicitLoadAtRef.current <= EXPLICIT_LOAD_WINDOW_MS;
        explicitLoadAtRef.current = 0;
        if (explicit || !isBarInsideViewport(rootRef.current)) {
          showTransient({ kind: 'page', shown, total });
          return;
        }
      }
    }

    // A settled commit with no report of its own leaves no stale loading/error.
    if (previous === 'loading' || previous === 'error') setNotice(null);
  }, [
    state,
    resting,
    shown,
    total,
    isLoadingAllMessages,
    errorCode,
    failureSource,
    loadAllJustFinished,
    showSticky,
    showTransient,
    rootRef,
  ]);

  // Load all reports completion through its own flag, which is set in the same
  // commit that settles the window. The completed-read chip lives in the bar and
  // scrolls away with it, so the notice is drawn regardless of bar visibility.
  useEffect(() => {
    if (!loadAllJustFinished) {
      allNoticeFiredRef.current = false;
      return;
    }
    if (allNoticeFiredRef.current) return;
    allNoticeFiredRef.current = true;
    showTransient({ kind: 'all', shown, total });
  }, [loadAllJustFinished, shown, total, showTransient]);

  // A local reveal is a widening of the drawn window over rows the client
  // already holds. It is reported with its own held-row copy, never as a
  // network page: the press is marked here and the commit that grows `shown`
  // is what the reading speaks about.
  useEffect(() => {
    const pending = localRevealRef.current;
    if (pending === null) return;
    // The press and its parent update are batched into this commit; the pending
    // marker is spent here whether or not the drawn window actually moved.
    localRevealRef.current = null;
    if (shown === pending.shown && total === pending.total) return;
    showTransient({ kind: 'local', action: pending.action, shown, total });
  }, [shown, total, showTransient]);

  // The reader taking the pane back is a transient success notice's other
  // deadline. Sticky operation readings deliberately ignore gestures: scrolling
  // must not erase a pending or failed history operation.
  useEffect(() => {
    if (!isStickyNotice(notice) && notice !== null) {
      const dismiss = () => {
        clearTimer();
        setNotice(null);
      };
      const options: AddEventListenerOptions = { passive: true, once: true };
      window.addEventListener('wheel', dismiss, options);
      window.addEventListener('touchstart', dismiss, options);
      window.addEventListener('pointerdown', dismiss, options);
      window.addEventListener('keydown', dismiss, options);
      return () => {
        window.removeEventListener('wheel', dismiss);
        window.removeEventListener('touchstart', dismiss);
        window.removeEventListener('pointerdown', dismiss);
        window.removeEventListener('keydown', dismiss);
      };
    }
    return undefined;
  }, [notice, clearTimer]);

  useEffect(() => () => {
    clearTimer();
  }, [clearTimer]);

  /** The explicit press paths remember themselves so their own load is reported. */
  const markExplicitLoad = useCallback(() => {
    explicitLoadAtRef.current = typeof performance === 'undefined' ? 1 : performance.now();
  }, []);

  /** A local press remembers its baseline so the next drawn commit reports it. */
  const markLocalReveal = useCallback((action: 'earlier' | 'all') => {
    localRevealRef.current = { action, shown, total };
  }, [shown, total]);

  return { notice, markExplicitLoad, markLocalReveal };
}
