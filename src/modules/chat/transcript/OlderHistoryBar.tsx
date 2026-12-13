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
 * The old surface had three shapes for this: an inline paginated row, a legacy
 * two-link row with literal `|` separators, and a blue `Load all` pill that
 * appeared only while the pane sat at the top and auto-faded after 2.5 s. The
 * completion notice below is the only survivor of that timer, and it now lives
 * in the same state machine that owns the rest of the bar.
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

const linkClass = 'text-blue-600 underline hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300';
const disabledLinkClass = `${linkClass} disabled:cursor-wait disabled:opacity-60`;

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

  return (
    <div
      data-older-history={state}
      data-older-history-shown={shown}
      data-older-history-total={total}
      className={state === 'exhausted' && !loadAllJustFinished
        ? undefined
        : 'border-b border-gray-200 py-2 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400'}
    >
      {loadAllJustFinished && (
        <div className="mb-1 flex items-center justify-center space-x-2 text-green-600 dark:text-green-400">
          <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
          </svg>
          <span>{t('session.messages.allLoaded')}</span>
        </div>
      )}

      {state === 'loading' && (
        <div className="flex items-center justify-center space-x-2">
          <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
          <p className="text-sm">
            {isLoadingAllMessages ? t('session.messages.loadingAll') : t('session.loading.olderMessages')}
          </p>
        </div>
      )}

      {state === 'page' && (
        <>
          {total > 0 && (
            <span>{t('session.messages.showingOf', { shown, total })}{' '}</span>
          )}
          <button type="button" onClick={onLoadOlderPage} className={disabledLinkClass}>
            {t('session.messages.loadEarlier')}
          </button>
          {total > 0 && (
            <>
              <span aria-hidden="true" className="px-2 text-gray-400 dark:text-gray-500">·</span>
              <button type="button" onClick={onLoadAllMessages} className={disabledLinkClass}>
                {t('session.messages.loadAll')} ({total})
              </button>
            </>
          )}
        </>
      )}

      {state === 'local' && (
        <>
          {total > 0 && (
            <span>{t('session.messages.showingOf', { shown, total })}{' '}</span>
          )}
          <button type="button" onClick={onShowEarlier} className={linkClass}>
            {t('session.messages.showEarlier')}
          </button>
          <span aria-hidden="true" className="px-2 text-gray-400 dark:text-gray-500">·</span>
          <button type="button" onClick={onShowAll} className={linkClass}>
            {t('session.messages.showAll')}
          </button>
        </>
      )}
    </div>
  );
}
