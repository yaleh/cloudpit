import { useTranslation } from 'react-i18next';
import { LockIcon } from 'lucide-react';

/**
 * The composer's replacement for a shared-instance Reader (GOAL-067 / MU-08).
 *
 * A Reader may read the conversation — including the live turn as the transcript
 * grows — but cannot send, edit, stop or answer a permission request. The controls
 * are ABSENT rather than disabled: a disabled composer still advertises a write the
 * server refuses, and a missing one matches the server gate's default deny.
 *
 * The line also carries the metadata the reader is allowed to see (which project and
 * conversation this is). It deliberately shows no token, cookie, user id or path.
 */

export type ReaderReadOnlyNoticeProps = {
  role: string | null;
  projectName?: string;
  sessionTitle?: string | null;
  sessionId?: string | null;
};

export default function ReaderReadOnlyNotice({
  role,
  projectName,
  sessionTitle,
  sessionId,
}: ReaderReadOnlyNoticeProps) {
  const { t } = useTranslation();
  const context = [projectName, sessionTitle ?? sessionId ?? null].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );

  return (
    <div
      data-chat-readonly="true"
      data-reader-role={role ?? ''}
      role="note"
      aria-label={t('reader.readOnlyAccess', { defaultValue: 'Read-only access' })}
      className="mx-3 mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
    >
      <LockIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        {t('reader.readOnlyNotice', {
          defaultValue: 'Read-only access: messages are visible but cannot be sent or edited.',
        })}
      </span>
      {context.length > 0 && (
        <span data-reader-metadata="true" className="min-w-0 truncate text-muted-foreground/80">
          {context.join(' · ')}
        </span>
      )}
    </div>
  );
}
