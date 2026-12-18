import { useCallback, useRef } from 'react';
import { ArrowUp, Check, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { OlderHistoryReading } from '@/modules/chat-session';
import { OlderHistoryNotice } from '@/modules/chat/transcript/history/OlderHistoryNotice';
import { useOlderHistoryNotice } from '@/modules/chat/transcript/history/useOlderHistoryNotice';

/**
 * The single older-history control at the top of the transcript.
 *
 * One state selector feeds this component, and it renders exactly one surface
 * per pane, carrying its state on `data-older-history` so a test or an e2e
 * reading never has to match the copy. The four states are the selector's, not
 * a second decision made here:
 *
 * - `loading` — a press is already on its way; the bar reports it with a
 *   spinner and keeps the actions drawn but `aria-disabled` (a slow automatic
 *   prefetch must not leave the reader without a manual entry — a press that
 *   lands in this window is queued by the dispatcher, never fired twice). A
 *   full-transcript read is not a page the dispatcher can queue behind, so it
 *   shows the spinner alone.
 * - `error` — the last older-page read failed. The last count stays on screen
 *   and a manual `Retry` is offered; the reason is short copy, never raw JSON.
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
 * tabular `{loaded} / {total}` reading and a thin progress track, then an
 * outlined primary pill with an up-arrow and a ghost secondary action. Every
 * colour is a design token, so light and dark read from the same classes.
 *
 * The progress numerator is `loaded` — raw persisted rows held — not `shown`,
 * the folded rows the transcript draws. Folding (thinking bursts, Monitor runs)
 * is a rendering detail: a 319-row session can draw 222 rows, and a progress
 * reading off `shown` would never reach its total. `shown` stays on the marker
 * as `data-older-history-shown` for readers that need the drawn count.
 */
type OlderHistoryBarProps = {
  olderHistory: OlderHistoryReading;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  /** The guarded older-page dispatcher; absent in a standalone render. */
  onLoadOlderPage?: () => void;
  onLoadAllMessages: () => void;
  /** Manual retry after an older-page failure; unlimited and resets the budget. */
  onRetry?: () => void;
  /** Widens the drawn window by one step; no I/O. */
  onShowEarlier: () => void;
  /** Draws every held row; no I/O. */
  onShowAll: () => void;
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
// A press during an in-flight page is still accepted (the dispatcher queues one), so the
// control is `aria-disabled` and dimmed — never a real `disabled` that would swallow it.
const busyButtonClass = 'opacity-60';
const dividerClass = 'h-4 w-px bg-border max-[480px]:hidden';

export default function OlderHistoryBar({
  olderHistory,
  isLoadingAllMessages,
  loadAllJustFinished,
  onLoadOlderPage,
  onLoadAllMessages,
  onRetry,
  onShowEarlier,
  onShowAll,
}: OlderHistoryBarProps) {
  const { t } = useTranslation('chat');
  const { state, resting, loaded, shown, total, failureSource } = olderHistory;
  const errorCode = olderHistory.error ?? 'failed';

  // The notice surface and its lifecycle live in `olderHistoryNotice`; the bar
  // only supplies the operation reading and the ref the hook reads to decide
  // whether a page load left the control on screen.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { notice, markExplicitLoad, markLocalReveal } = useOlderHistoryNotice({
    state,
    resting,
    shown,
    total,
    isLoadingAllMessages,
    errorCode: olderHistory.error ?? null,
    failureSource,
    loadAllJustFinished,
    rootRef,
  });

  /** The explicit press paths remember themselves so their own load is reported. */
  const handleLoadOlderPage = useCallback(() => {
    markExplicitLoad();
    onLoadOlderPage?.();
  }, [markExplicitLoad, onLoadOlderPage]);
  const handleLoadAllMessages = useCallback(() => {
    markExplicitLoad();
    onLoadAllMessages();
  }, [markExplicitLoad, onLoadAllMessages]);
  const handleRetry = useCallback(() => {
    markExplicitLoad();
    onRetry?.();
  }, [markExplicitLoad, onRetry]);

  // Local reveals widen the drawn window over rows already held; marking them
  // lets the status surface report held-row copy instead of a network success.
  const handleShowEarlier = useCallback(() => {
    markLocalReveal('earlier');
    onShowEarlier();
  }, [markLocalReveal, onShowEarlier]);
  const handleShowAll = useCallback(() => {
    markLocalReveal('all');
    onShowAll();
  }, [markLocalReveal, onShowAll]);

  const loadedOf = t('session.messages.loadedOf', { loaded, total });
  const progressPercent = total > 0 ? Math.min(100, (loaded / total) * 100) : 0;
  // `exhausted` is a zero-height marker unless the completed-read notice needs to be
  // drawn; the notice is a claim about the *read*, so it waits until every persisted row
  // is held — never while a network page is still outstanding.
  const allLoaded = total > 0 && loaded >= total;
  const markerOnly = state === 'exhausted' && !(loadAllJustFinished && allLoaded);

  // While an older *page* is on its way the actions stay drawn, carrying the
  // labels of the state they will settle into, and are only announced as
  // disabled. A full-transcript read is different: it is not a page the
  // dispatcher can queue behind, so the bar shows its spinner alone.
  const actionsBusy = state === 'loading';
  const actionState = actionsBusy ? resting : state;
  const actionsVisible = (actionState === 'page' || actionState === 'local')
    && !(actionsBusy && isLoadingAllMessages);

  const countChip = total > 0 ? (
    <span data-older-history-count className={countChipClass}>
      <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only">{loadedOf}</span>
      <span className="tabular-nums">
        <span className="font-semibold text-foreground">{loaded}</span> / {total}
      </span>
      <span
        data-older-history-progress
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={loaded}
        aria-label={loadedOf}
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
    actionState === 'page'
      ? { label: t('session.messages.loadEarlier'), onClick: handleLoadOlderPage }
      : { label: t('session.messages.showEarlier'), onClick: handleShowEarlier };
  const secondary =
    actionState === 'page'
      ? { label: `${t('session.messages.loadAll')} (${total})`, onClick: handleLoadAllMessages }
      : { label: t('session.messages.showAll'), onClick: handleShowAll };
  const buttonBusy = actionsBusy ? busyButtonClass : '';

  return (
    <>
      <div
        ref={rootRef}
        data-older-history={state}
        data-older-history-loaded={loaded}
        data-older-history-shown={shown}
        data-older-history-total={total}
        className={markerOnly ? undefined : rootClass}
      >
        {!markerOnly && (
          <div className={capsuleClass}>
            <div className={metaRowClass}>
              {loadAllJustFinished && allLoaded && (
                <span className={doneChipClass}>
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {t('session.messages.allLoaded')}
                </span>
              )}

              {countChip}

              {countChip && (state === 'loading' || state === 'error' || state === 'page' || state === 'local') && (
                <span aria-hidden="true" className={dividerClass} />
              )}
            </div>

            {state === 'loading' && (
              <span
                key="older-history-loading"
                className="inline-flex h-7 items-center gap-1.5 px-1 text-xs text-muted-foreground max-[480px]:justify-center"
              >
                <span
                  aria-hidden="true"
                  className="h-[13px] w-[13px] shrink-0 animate-spin rounded-full border-2 border-border border-t-foreground/70"
                />
                <span>
                  {isLoadingAllMessages ? t('session.messages.loadingAll') : t('session.loading.olderMessages')}
                </span>
              </span>
            )}

            {actionState === 'error' && (
              <div className={actionsRowClass}>
                <span
                  data-older-history-error={errorCode}
                  className="max-w-[22rem] px-1 text-xs text-muted-foreground max-[480px]:w-full max-[480px]:text-center"
                >
                  {errorCode === 'zero-progress'
                    ? t('session.messages.olderPageErrorNoProgress')
                    : t('session.messages.olderPageError')}
                </span>
                <button
                  type="button"
                  onClick={handleRetry}
                  aria-disabled={actionsBusy || undefined}
                  className={`${primaryButtonClass} ${buttonBusy}`}
                >
                  {t('session.messages.retry')}
                </button>
              </div>
            )}

            {actionsVisible && (
              <div key="older-history-actions" className={actionsRowClass}>
                <button
                  type="button"
                  onClick={primary.onClick}
                  aria-disabled={actionsBusy || undefined}
                  className={`${primaryButtonClass} ${buttonBusy}`}
                >
                  <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {primary.label}
                </button>
                <button
                  type="button"
                  onClick={secondary.onClick}
                  aria-disabled={actionsBusy || undefined}
                  className={`${secondaryButtonClass} ${buttonBusy}`}
                >
                  {secondary.label}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {notice !== null && (
        <OlderHistoryNotice
          reading={notice}
          onRetry={onRetry !== undefined ? handleRetry : undefined}
        />
      )}
    </>
  );
}
