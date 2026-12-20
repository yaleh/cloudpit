/**
 * Settings → Account: the GitHub binding section (gap-shared-instance-github-account-auth).
 *
 * Self-service for every role: it reads the caller's OWN binding and, for it, can
 * start a bind or remove it. The server keys both actions on the session
 * principal, so this surface never takes a target account id — a Reader, Writer or
 * Owner cannot unbind somebody else by editing the request.
 *
 * The CSRF token is the one the session was issued with; when it is absent (a
 * tab that never completed login) the section renders its loading state and sends
 * no request, rather than forging an unsafe call.
 */

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { fetchGithubLink, navigateToGithub, startGithubBind, unlinkGithub } from '@/modules/auth';
import type { GithubLinkStatus } from '@/modules/auth';

type AccountGithubLinkSectionProps = {
  csrfToken: string | null;
  /** Injecting the navigation keeps jsdom out of `window.location.assign` in tests. */
  navigate?: (url: string) => void;
};

const BUTTON_CLASS =
  'inline-flex w-fit items-center rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60';

export default function AccountGithubLinkSection({ csrfToken, navigate = navigateToGithub }: AccountGithubLinkSectionProps) {
  const { t } = useTranslation('settings');
  const [status, setStatus] = useState<GithubLinkStatus | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (typeof csrfToken !== 'string') return undefined;
    let cancelled = false;
    void fetchGithubLink(csrfToken).then((next) => {
      if (!cancelled) setStatus(next);
    });
    return () => {
      cancelled = true;
    };
  }, [csrfToken]);

  const connect = async (): Promise<void> => {
    setBusy(true);
    setError(false);
    const url = await startGithubBind(csrfToken);
    if (url === null) {
      setError(true);
      setBusy(false);
      return;
    }
    navigate(url);
  };

  const disconnect = async (): Promise<void> => {
    setBusy(true);
    setError(false);
    if (await unlinkGithub(csrfToken)) {
      setStatus({ linked: false, username: null });
    } else {
      setError(true);
    }
    setBusy(false);
  };

  return (
    <section data-testid="account-github" className="max-w-md space-y-3 rounded-xl border border-border p-4">
      <h3 className="text-sm font-medium text-foreground">{t('account.githubTitle')}</h3>
      <p className="text-xs text-muted-foreground">{t('account.githubDescription')}</p>
      {status === null ? (
        <span data-testid="account-github-loading" className="text-sm text-muted-foreground">
          {t('account.githubLoading')}
        </span>
      ) : status.linked ? (
        <div className="flex items-center justify-between gap-3">
          <span data-testid="account-github-linked" className="text-sm text-foreground">
            {t('account.githubLinkedAs', { username: status.username })}
          </span>
          <button type="button" data-testid="account-github-unlink" onClick={() => void disconnect()} disabled={busy} className={BUTTON_CLASS}>
            {t('account.githubUnlink')}
          </button>
        </div>
      ) : (
        <button type="button" data-testid="account-github-connect" onClick={() => void connect()} disabled={busy} className={BUTTON_CLASS}>
          {t('account.githubConnect')}
        </button>
      )}
      {error && (
        <div role="alert" data-testid="account-github-error" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground">
          {t('account.githubError')}
        </div>
      )}
    </section>
  );
}
