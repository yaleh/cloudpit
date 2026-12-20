/**
 * Settings → Account: the GitHub binding section (gap-shared-instance-github-account-auth).
 *
 * Self-service for every role: it reads the caller's OWN binding and, for it, can
 * start a bind or remove it. The server keys both actions on the session
 * principal, so this surface never takes a target account id — a Reader, Writer or
 * Owner cannot unbind somebody else by editing the request.
 *
 * The CSRF token is the one the session was issued with; when it is absent (a tab
 * that never completed login) the section renders its loading state and sends no
 * request, rather than forging an unsafe call in the browser.
 *
 * With the Owner-editable OAuth configuration, this section also states whether a
 * flow can start at all: an unconfigured instance shows who must configure it, and
 * a configured public origin that differs from the current browser origin disables
 * the button (the callback would land on the other origin).
 */

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { fetchGithubLink, navigateToGithub, startGithubBind, unlinkGithub } from '@/modules/auth';
import type { GithubLinkStatus } from '@/modules/auth';

type AccountGithubLinkSectionProps = {
  csrfToken: string | null;
  /** Owners are told to configure; everyone else is told to ask the Owner. */
  isOwner?: boolean;
  /** Incremented after the Owner saves the OAuth configuration. */
  revision?: number;
  /** Injecting the navigation keeps jsdom out of `window.location.assign` in tests. */
  navigate?: (url: string) => void;
};

type Feedback = 'connected' | 'not_configured' | 'error';

const BUTTON_CLASS =
  'inline-flex w-fit items-center rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60';

/** One-shot feedback from `?github=connected|error&reason=...`, then the URL is cleaned. */
function readGithubCallbackFeedback(): Feedback | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const flag = params.get('github');
  if (flag !== 'connected' && flag !== 'error') return null;
  return flag === 'connected' ? 'connected' : params.get('reason') === 'not_configured' ? 'not_configured' : 'error';
}

function useGithubCallbackFeedback(): Feedback | null {
  const [feedback] = useState(readGithubCallbackFeedback);
  useEffect(() => {
    if (typeof window === 'undefined' || feedback === null) return;
    const params = new URLSearchParams(window.location.search);
    params.delete('github');
    params.delete('reason');
    const search = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${search === '' ? '' : `?${search}`}${window.location.hash}`);
  }, [feedback]);
  return feedback;
}

export default function AccountGithubLinkSection({ csrfToken, isOwner = false, revision = 0, navigate = navigateToGithub }: AccountGithubLinkSectionProps) {
  const { t } = useTranslation('settings');
  const [status, setStatus] = useState<GithubLinkStatus | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const feedback = useGithubCallbackFeedback();

  useEffect(() => {
    if (typeof csrfToken !== 'string') return undefined;
    let cancelled = false;
    void fetchGithubLink(csrfToken).then((next) => {
      if (!cancelled) setStatus(next);
    });
    return () => {
      cancelled = true;
    };
  }, [csrfToken, revision]);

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
      setStatus({ linked: false, username: null, configured: true, publicOrigin: status?.publicOrigin ?? null });
    } else {
      setError(true);
    }
    setBusy(false);
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const originMismatch = status?.configured === true && typeof status.publicOrigin === 'string' && status.publicOrigin !== origin;
  const feedbackKey = feedback === 'connected' ? 'account.githubConnected'
    : feedback === 'not_configured' ? 'account.githubNotConfigured'
      : 'account.githubError';

  return (
    <section data-testid="account-github" className="max-w-md space-y-3 rounded-xl border border-border p-4">
      <h3 className="text-sm font-medium text-foreground">{t('account.githubTitle')}</h3>
      <p className="text-xs text-muted-foreground">{t('account.githubDescription')}</p>
      {feedback !== null && (
        <p
          data-testid="account-github-feedback"
          data-kind={feedback}
          className={`text-sm ${feedback === 'connected' ? 'text-foreground' : 'text-destructive'}`}
        >
          {t(feedbackKey)}
        </p>
      )}
      {status === null ? (
        <span data-testid="account-github-loading" className="text-sm text-muted-foreground">
          {t('account.githubLoading')}
        </span>
      ) : status.configured === false ? (
        <p data-testid="account-github-unconfigured" className="text-sm text-muted-foreground">
          {isOwner ? t('account.githubNeedConfigurationOwner') : t('account.githubNeedConfiguration')}
        </p>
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
        <div className="space-y-2">
          <button type="button" data-testid="account-github-connect" onClick={() => void connect()} disabled={busy || originMismatch} className={BUTTON_CLASS}>
            {t('account.githubConnect')}
          </button>
          {originMismatch && (
            <p data-testid="account-github-origin-mismatch" className="text-xs text-destructive">
              {t('account.githubOriginMismatch', { origin: status.publicOrigin })}
            </p>
          )}
        </div>
      )}
      {error && (
        <div role="alert" data-testid="account-github-error" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground">
          {t('account.githubError')}
        </div>
      )}
    </section>
  );
}
