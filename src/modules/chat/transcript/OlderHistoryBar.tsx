import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Check, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { OlderHistoryReading } from '@/modules/chat-session';

/**
 * The single older-history control at the top of the transcript.
 *
 * One state selector feeds this component, and it renders exactly one surface
 * per pane, carrying its state on `data-older-history` so a test or an e2e
 * reading never has to match the copy. The four states are the selector's, not
 * a second decision made here:
 *
 * - `loading` — the press is already on its way; the bar reports it and offers
 *   nothing to press again.
 * - `page` — a network older page remains. `Load earlier messages` reads one
 *   page; `Load all messages` reads the rest.
 * - `local` — every row is already held and only the drawn window is narrower
 *   than the held rows. `Show earlier messages` / `Show all messages` widen it
 *   without a network read.
 * - `exhausted` — nothing older is left. The marker stays (a zero-height
 *   element) because "no older page" is a reading too, and readers of the
 *   instrument (the AC-110 e2e case) assert it directly.
 *
 * Visually it is a quiet History capsule: a count chip with a History icon, a
 * tabular `{shown} / {total}` reading and a thin progress track, then an
 * outlined primary pill with an up-arrow and a ghost secondary action. Every
 * colour is a design token, so light and dark read from the same classes.
 */
type OlderHistoryBarProps = {
  olderHistory: OlderHistoryReading;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  /** The guarded older-page dispatcher; absent in a standalone render. */
  onLoadOlderPage?: () => void;
  onLoadAllMessages: () => void;
  /** Widens the drawn window by one step; no I/O. */
  onShowEarlier: () => void;
  /** Draws every held row; no I/O. */
  onShowAll: () => void;
};

/**
 * How long the pane-level notice stays after a load. The criterion's floor is
 * 2.5 s; the extra margin keeps the reading true while the criterion's own poll
 * takes its second sample.
 */
const NOTICE_VISIBLE_MS = 4_000;
/**
 * An explicit press is remembered this long, so a page whose loading flag was
 * coalesced into the same commit as its widened window can still be reported as
 * the control's own load rather than as an automatic one.
 */
const EXPLICIT_LOAD_WINDOW_MS = 2_000;

type OlderHistoryNoticeReading = { kind: 'page' | 'all'; shown: number; total: number };

/**
 * Whether the in-flow control is inside the pane's viewport right now.
 *
 * The bar lives in the scroll content, so the anchor restore that keeps the
 * reader's row in place can carry the control out of view. When that happens the
 * control cannot be the feedback, and the pane-level notice takes over. A
 * standalone render (no scroll pane above the bar) has no viewport to leave, so
 * it reads as visible and no notice is invented there.
 */
const isBarInsideViewport = (element: HTMLElement | null): boolean => {
  if (!element) return false;
  const pane = element.closest('.chat-messages-pane');
  if (!(pane instanceof HTMLElement)) return true;
  const paneBox = pane.getBoundingClientRect();
  const barBox = element.getBoundingClientRect();
  return barBox.height > 0 && barBox.bottom > paneBox.top && barBox.top < paneBox.bottom;
};

const rootClass = 'flex justify-center px-4 py-2.5';
const capsuleClass =
  'inline-flex max-w-full flex-wrap items-center gap-1 rounded-full border border-border/60 bg-card/80 p-1 shadow-sm max-[480px]:w-full max-[480px]:flex-col max-[480px]:items-stretch max-[480px]:rounded-2xl';
// Desktop: the wrapper vanishes with `contents`, so the chips and the actions
// stay direct children of the capsule's one flex line. Phone: it becomes the
// first of the card's two rows (check/count), and the actions wrapper the second.
const metaRowClass =
  'contents max-[480px]:flex max-[480px]:w-full max-[480px]:items-center max-[480px]:justify-center max-[480px]:gap-1';
const actionsRowClass =
  'contents max-[480px]:flex max-[480px]:w-full max-[480px]:flex-wrap max-[480px]:items-center max-[480px]:justify-center max-[480px]:gap-1';
const countChipClass =
  'inline-flex h-7 items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs text-muted-foreground max-[480px]:flex-1 max-[480px]:justify-center';
const doneChipClass =
  'inline-flex h-7 items-center gap-1.5 rounded-full bg-green-500/10 px-2.5 text-xs font-medium text-green-700 dark:text-green-400 max-[480px]:shrink-0 max-[480px]:justify-center';
const primaryButtonClass =
  'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-2.5 text-xs font-semibold text-foreground shadow-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-[480px]:justify-center';
const secondaryButtonClass =
  'inline-flex h-7 items-center whitespace-nowrap rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-[480px]:justify-center';
const dividerClass = 'h-4 w-px bg-border max-[480px]:hidden';

export default function OlderHistoryBar({
  olderHistory,
  isLoadingAllMessages,
  loadAllJustFinished,
  onLoadOlderPage,
  onLoadAllMessages,
  onShowEarlier,
  onShowAll,
}: OlderHistoryBarProps) {
  const { t } = useTranslation('chat');
  const { state, shown, total } = olderHistory;

  /**
   * The bar's own load result, reported outside the scroller.
   *
   * The anchor restore (AC-216) keeps the row the reader was on in place, which
   * for an explicit older-page press means the control that was pressed scrolls
   * above the viewport: the updated count and the completed-read chip ride with
   * it, so the press looks inert. This notice is the second feedback surface —
   * it is portalled out of the scroll content, carries `data-older-history-notice`
   * (never a second `[data-older-history]` control), and lives for
   * `NOTICE_VISIBLE_MS` or until the reader's next gesture.
   */
  const rootRef = useRef<HTMLDivElement | null>(null);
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
  }, [state, shown, total, loadAllJustFinished, showNotice]);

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
  const handleLoadOlderPage = useCallback(() => {
    markExplicitLoad();
    onLoadOlderPage?.();
  }, [markExplicitLoad, onLoadOlderPage]);
  const handleLoadAllMessages = useCallback(() => {
    markExplicitLoad();
    onLoadAllMessages();
  }, [markExplicitLoad, onLoadAllMessages]);

  const showing = t('session.messages.showingOf', { shown, total });
  const progressPercent = total > 0 ? Math.min(100, (shown / total) * 100) : 0;
  // `exhausted` is a zero-height marker unless the completed-read notice needs
  // to be drawn; nothing about the marker itself is visible.
  const markerOnly = state === 'exhausted' && !loadAllJustFinished;

  const countChip = total > 0 ? (
    <span data-older-history-count className={countChipClass}>
      <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only">{showing}</span>
      <span className="tabular-nums">
        <span className="font-semibold text-foreground">{shown}</span> / {total}
      </span>
      <span
        data-older-history-progress
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={shown}
        aria-label={showing}
        className="h-[3px] w-[34px] shrink-0 overflow-hidden rounded-full bg-border/70"
      >
        <span
          className="block h-full rounded-full bg-primary/85"
          style={{ width: `${progressPercent}%` }}
        />
      </span>
    </span>
  ) : null;

  const primary =
    state === 'page'
      ? { label: t('session.messages.loadEarlier'), onClick: handleLoadOlderPage }
      : { label: t('session.messages.showEarlier'), onClick: onShowEarlier };
  const secondary =
    state === 'page'
      ? { label: `${t('session.messages.loadAll')} (${total})`, onClick: handleLoadAllMessages }
      : { label: t('session.messages.showAll'), onClick: onShowAll };

  // Portalled out of the scroll content, which is the whole point: the control
  // can be above the viewport while this stays on screen. It is a status, not a
  // control — no button, no second `[data-older-history]` marker.
  const noticeNode = notice === null || typeof document === 'undefined' ? null : createPortal(
    <div
      data-older-history-notice={notice.kind}
      data-older-history-notice-shown={notice.shown}
      data-older-history-notice-total={notice.total}
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4"
    >
      <span className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-lg">
        {notice.kind === 'all' ? (
          <>
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t('session.messages.allLoaded')}
          </>
        ) : (
          <>
            <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t('session.messages.showingOf', { shown: notice.shown, total: notice.total })}
          </>
        )}
      </span>
    </div>,
    document.body,
  );

  return (
    <>
      <div
        ref={rootRef}
        data-older-history={state}
        data-older-history-shown={shown}
        data-older-history-total={total}
        className={markerOnly ? undefined : rootClass}
      >
        {!markerOnly && (
          <div className={capsuleClass}>
            <div className={metaRowClass}>
              {loadAllJustFinished && (
                <span className={doneChipClass}>
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {t('session.messages.allLoaded')}
                </span>
              )}

              {countChip}

              {countChip && (state === 'loading' || state === 'page' || state === 'local') && (
                <span aria-hidden="true" className={dividerClass} />
              )}
            </div>

            {state === 'loading' && (
              <span className="inline-flex h-7 items-center gap-1.5 px-1 text-xs text-muted-foreground max-[480px]:justify-center">
                <span
                  aria-hidden="true"
                  className="h-[13px] w-[13px] shrink-0 animate-spin rounded-full border-2 border-border border-t-foreground/70"
                />
                <span>
                  {isLoadingAllMessages ? t('session.messages.loadingAll') : t('session.loading.olderMessages')}
                </span>
              </span>
            )}

            {(state === 'page' || state === 'local') && (
              <div className={actionsRowClass}>
                <button type="button" onClick={primary.onClick} className={primaryButtonClass}>
                  <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {primary.label}
                </button>
                <button type="button" onClick={secondary.onClick} className={secondaryButtonClass}>
                  {secondary.label}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {noticeNode}
    </>
  );
}
