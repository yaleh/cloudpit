/**
 * Settings → Account → GitHub OAuth configuration (Owner-only).
 *
 * The form edits the non-secret fields and a WRITE-ONLY secret: the reading says
 * only whether a secret is stored (plus a mask), and a blank secret field omits it
 * from the save so the stored value survives. The callback URL is derived by the
 * server from the public origin, shown read-only, and copyable.
 *
 * Saving is version-checked (409 → reload) and role-checked (403 → forbidden). A
 * successful save calls `onSaved` so the Link section re-reads the new state.
 */

import { useTranslation } from 'react-i18next';

import { useCopyFeedback } from '@/modules/settings/hooks/useCopyFeedback';
import { useGithubOAuthConfig } from '@/modules/settings/hooks/useGithubOAuthConfig';

type GithubOAuthConfigSectionProps = {
  csrfToken: string | null;
  /** Bumps the Link section's revision so it re-reads after a save. */
  onSaved?: () => void;
};

const INPUT_CLASS = 'h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground';
const BUTTON_CLASS =
  'inline-flex w-fit items-center rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60';

export default function GithubOAuthConfigSection({ csrfToken, onSaved }: GithubOAuthConfigSectionProps) {
  const { t } = useTranslation('settings');
  const { reading, draft, status, error, updateDraft, save } = useGithubOAuthConfig(csrfToken, true);
  const { copied, copy } = useCopyFeedback('GitHub OAuth callback URL');

  const handleSave = async (): Promise<void> => {
    if (await save()) onSaved?.();
  };

  const errorKey = error === 'conflict' ? 'githubConfigConflict'
    : error === 'forbidden' ? 'githubConfigForbidden'
      : error === 'load' ? 'githubConfigLoadError'
        : 'githubConfigSaveError';
  const errorTestId = error === 'conflict' ? 'github-config-conflict'
    : error === 'forbidden' ? 'github-config-forbidden'
      : 'github-config-error';

  return (
    <section data-testid="github-oauth-config" className="max-w-md space-y-3 rounded-xl border border-border p-4">
      <header className="space-y-1">
        <h3 className="text-sm font-medium text-foreground">{t('account.githubConfigTitle')}</h3>
        <p className="text-xs text-muted-foreground">{t('account.githubConfigDescription')}</p>
      </header>

      {draft === null ? (
        <span data-testid="github-oauth-config-loading" className="text-sm text-muted-foreground">
          {status === 'loading' ? t('account.githubConfigLoading') : t('account.githubConfigLoadError')}
        </span>
      ) : (
        <form
          data-testid="github-config-form"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          className="space-y-3"
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">{t('account.githubConfigClientId')}</span>
            <input
              data-testid="github-config-client-id"
              className={INPUT_CLASS}
              value={draft.clientId}
              onChange={(event) => updateDraft({ clientId: event.target.value })}
              autoComplete="off"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">{t('account.githubConfigClientSecret')}</span>
            <input
              data-testid="github-config-client-secret"
              type="password"
              className={INPUT_CLASS}
              value={draft.clientSecret}
              placeholder={t('account.githubConfigClientSecretHint')}
              onChange={(event) => updateDraft({ clientSecret: event.target.value })}
              autoComplete="new-password"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">{t('account.githubConfigPublicOrigin')}</span>
            <input
              data-testid="github-config-public-origin"
              className={INPUT_CLASS}
              value={draft.publicOrigin}
              onChange={(event) => updateDraft({ publicOrigin: event.target.value })}
              autoComplete="off"
            />
            <span className="text-xs text-muted-foreground">{t('account.githubConfigPublicOriginHint')}</span>
          </label>

          {reading !== null && (
            <>
              <div className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">{t('account.githubConfigCallbackUrl')}</span>
                <div className="flex items-center gap-2">
                  <code data-testid="github-config-callback-url" className="break-all text-xs text-foreground">
                    {reading.callbackUrl ?? ''}
                  </code>
                  <button
                    type="button"
                    data-testid="github-config-copy"
                    onClick={() => void copy(reading.callbackUrl ?? '')}
                    className={BUTTON_CLASS}
                  >
                    {copied ? t('account.githubConfigCopied') : t('account.githubConfigCopy')}
                  </button>
                </div>
              </div>
              <dl data-testid="github-config-meta" className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <dt>{t('account.githubConfigSource')}</dt>
                <dd data-testid="github-config-source">{reading.source}</dd>
                <dt>{t('account.githubConfigVersion')}</dt>
                <dd data-testid="github-config-version">{reading.version}</dd>
                <dt>{t('account.githubConfigSecret')}</dt>
                <dd data-testid="github-config-secret">{reading.secret.set ? reading.secret.masked : '—'}</dd>
              </dl>
              {reading.warnings.map((warning) => (
                <p key={warning} data-testid="github-config-warning" className="text-xs text-destructive">
                  {warning}
                </p>
              ))}
            </>
          )}

          <div className="flex items-center gap-2">
            <button type="submit" data-testid="github-config-save" disabled={status === 'saving'} className={BUTTON_CLASS}>
              {status === 'saving' ? t('account.githubConfigSaving') : t('account.githubConfigSave')}
            </button>
            <button
              type="button"
              data-testid="github-config-clear-secret"
              onClick={() => updateDraft({ clientSecret: '' })}
              className={BUTTON_CLASS}
            >
              {t('account.githubConfigClearSecret')}
            </button>
          </div>
        </form>
      )}

      {error !== null && (
        <div
          role="alert"
          data-testid={errorTestId}
          data-code={error}
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground"
        >
          {t(`account.${errorKey}`)}
        </div>
      )}
    </section>
  );
}
