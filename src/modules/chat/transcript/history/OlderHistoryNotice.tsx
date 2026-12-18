import { createPortal } from 'react-dom';
import { AlertCircle, Check, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { OlderHistoryNoticeReading } from '@/modules/chat/transcript/history/useOlderHistoryNotice';

/**
 * The drawn pane-level status.
 *
 * It is portalled to the document so it stays on screen while the control it
 * reports for does not. It is not a second older-history control: there is no
 * `[data-older-history]` marker and no page action here. The one exception is
 * the unresolved failure, which carries the same manual Retry as the in-flow
 * bar — an error the bar scrolled away from would otherwise be a status the
 * reader can read but not answer. That Retry belongs to the operation, not to
 * the older-history selector: it replays the failed read through `onRetry`.
 */
export function OlderHistoryNotice({
  reading,
  onRetry,
}: {
  reading: OlderHistoryNoticeReading;
  /** The failed read's manual replay; drawn only for the error status. */
  onRetry?: () => void;
}): React.ReactPortal | null {
  const { t } = useTranslation('chat');
  if (typeof document === 'undefined') return null;

  const source = reading.kind === 'loading'
    ? reading.source
    : reading.kind === 'error'
      ? reading.source
      : reading.kind === 'local'
        ? reading.action
        : undefined;

  let content: React.ReactNode;
  switch (reading.kind) {
    case 'loading':
      content = (
        <>
          <span
            aria-hidden="true"
            className="h-[13px] w-[13px] shrink-0 animate-spin rounded-full border-2 border-border border-t-foreground/70"
          />
          {reading.source === 'all'
            ? t('session.messages.loadingAll')
            : t('session.loading.olderMessages')}
        </>
      );
      break;
    case 'error': {
      const reason = reading.source === 'all'
        ? t('session.messages.olderPageErrorAll')
        : reading.code === 'zero-progress'
          ? t('session.messages.olderPageErrorNoProgress')
          : t('session.messages.olderPageError');
      content = (
        <>
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span data-older-history-notice-error={reading.code}>{reason}</span>
          {onRetry !== undefined && (
            <button
              type="button"
              onClick={onRetry}
              className="pointer-events-auto ml-1 inline-flex h-6 items-center whitespace-nowrap rounded-full border border-border bg-card px-2 text-xs font-semibold text-foreground shadow-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('session.messages.retry')}
            </button>
          )}
        </>
      );
      break;
    }
    case 'all':
      content = (
        <>
          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('session.messages.allLoaded')}
        </>
      );
      break;
    case 'local':
      content = (
        <>
          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {reading.action === 'all'
            ? t('session.messages.allShown')
            : t('session.messages.showingHeld', { shown: reading.shown, total: reading.total })}
        </>
      );
      break;
    case 'page':
      content = (
        <>
          <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('session.messages.showingOf', { shown: reading.shown, total: reading.total })}
        </>
      );
      break;
  }

  return createPortal(
    <div
      data-older-history-notice={reading.kind}
      data-older-history-notice-source={source}
      data-older-history-notice-shown={reading.shown}
      data-older-history-notice-total={reading.total}
      data-older-history-notice-sticky={
        reading.kind === 'loading' || reading.kind === 'error' ? 'true' : undefined
      }
      role="status"
      aria-live={reading.kind === 'error' ? 'assertive' : 'polite'}
      className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4"
    >
      <span className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-full border border-border bg-card/95 px-3 py-1.5 text-center text-xs font-medium text-foreground shadow-lg">
        {content}
      </span>
    </div>,
    document.body,
  );
}
