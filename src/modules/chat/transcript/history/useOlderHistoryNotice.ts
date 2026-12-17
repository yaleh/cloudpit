import { useCallback, useEffect, useRef, useState } from 'react';

import type { OlderHistoryState } from '@/modules/chat-session';

/**
 * The lifecycle behind the pane-level older-history notice.
 *
 * The bar lives in the scroll content, so the anchor restore (AC-216) that
 * keeps the reader's row in place can carry the control out of view: the
 * updated count and the completed-read chip scroll away with it and the press
 * looks inert. The notice drawn by `OlderHistoryNotice` is the second feedback
 * surface. This hook watches the reading, remembers the baseline a load started
 * from, and decides whether this commit is a load that must be reported; the
 * bar stays a single component and only renders the result.
 */
export const NOTICE_VISIBLE_MS = 4_000;
/**
 * An explicit press is remembered this long, so a page whose loading flag was
 * coalesced into the same commit as its widened window can still be reported as
 * the control's own load rather than as an automatic one.
 */
export const EXPLICIT_LOAD_WINDOW_MS = 2_000;

export type OlderHistoryNoticeReading = { kind: 'page' | 'all'; shown: number; total: number };

/**
 * Whether the in-flow control is inside the pane's viewport right now.
 *
 * A standalone render (no scroll pane above the bar) has no viewport to leave,
 * so it reads as visible and no notice is invented there.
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
  shown: number;
  total: number;
  loadAllJustFinished: boolean;
  /** The in-flow control, read to decide whether a page load left it on screen. */
  rootRef: { current: HTMLElement | null };
};

export function useOlderHistoryNotice({
  state,
  shown,
  total,
  loadAllJustFinished,
  rootRef,
}: UseOlderHistoryNoticeArgs): {
  notice: OlderHistoryNoticeReading | null;
  markExplicitLoad: () => void;
} {
  const [notice, setNotice] = useState<OlderHistoryNoticeReading | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLoadRef = useRef<{ shown: number; total: number } | null>(null);
  const explicitLoadAtRef = useRef(0);
  const allNoticeFiredRef = useRef(false);

  const showNotice = useCallback((next: OlderHistoryNoticeReading) => {
    setNotice(next);
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, NOTICE_VISIBLE_MS);
  }, []);

  // A load in flight remembers the reading it started from; on the settle commit
  // a grown reading is a successful page. An automatic page only needs the
  // notice when the restore carried the bar out of view; the press the reader
  // made is reported even if its own control stayed on screen.
  useEffect(() => {
    if (state === 'loading') {
      if (pendingLoadRef.current === null) pendingLoadRef.current = { shown, total };
      return;
    }
    const baseline = pendingLoadRef.current;
    if (baseline === null) return;
    pendingLoadRef.current = null;
    if (shown <= baseline.shown && total <= baseline.total) return;
    // The completed-read notice owns the load-all case (it is set in the same commit).
    if (loadAllJustFinished) return;
    const explicit = typeof performance !== 'undefined'
      && performance.now() - explicitLoadAtRef.current <= EXPLICIT_LOAD_WINDOW_MS;
    explicitLoadAtRef.current = 0;
    if (!explicit && isBarInsideViewport(rootRef.current)) return;
    showNotice({ kind: 'page', shown, total });
  }, [state, shown, total, loadAllJustFinished, showNotice, rootRef]);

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
    showNotice({ kind: 'all', shown, total });
  }, [loadAllJustFinished, shown, total, showNotice]);

  // The reader taking the pane back is the notice's other deadline.
  useEffect(() => {
    if (notice === null) return;
    const dismiss = () => {
      if (noticeTimerRef.current !== null) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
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
  }, [notice]);

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
  }, []);

  /** The explicit press paths remember themselves so their own load is reported. */
  const markExplicitLoad = useCallback(() => {
    explicitLoadAtRef.current = typeof performance === 'undefined' ? 1 : performance.now();
  }, []);

  return { notice, markExplicitLoad };
}
