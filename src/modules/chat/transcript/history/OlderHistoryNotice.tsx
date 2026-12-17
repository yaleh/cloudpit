import { createPortal } from 'react-dom';
import { Check, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { OlderHistoryNoticeReading } from '@/modules/chat/transcript/history/useOlderHistoryNotice';

/**
 * The drawn pane-level notice.
 *
 * A status, not a control — no button, no second `[data-older-history]`
 * marker. Portalled to the document so it stays on screen while the control it
 * reports for does not.
 */
export function OlderHistoryNotice({ reading }: { reading: OlderHistoryNoticeReading }): React.ReactPortal | null {
  const { t } = useTranslation('chat');
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      data-older-history-notice={reading.kind}
      data-older-history-notice-shown={reading.shown}
      data-older-history-notice-total={reading.total}
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4"
    >
      <span className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-lg">
        {reading.kind === 'all' ? (
          <>
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t('session.messages.allLoaded')}
          </>
        ) : (
          <>
            <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t('session.messages.showingOf', { shown: reading.shown, total: reading.total })}
          </>
        )}
      </span>
    </div>,
    document.body,
  );
}
