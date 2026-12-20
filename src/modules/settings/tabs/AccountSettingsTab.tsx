/**
 * Settings → Account: the signed-in principal's own identity and password (PW-03).
 *
 * Both install modes reach the same operation through `useAuth().changePassword`:
 * a shared instance re-signs the current browser (new cookie + CSRF, so this tab
 * stays signed in while every other device is refused), and a single-user install
 * replaces the stored JWT. The form is deliberately local — no global session
 * state — so a wrong current password renders inline and never logs the user out;
 * the server answers 400 for that, and only a 401 takes the expiry path.
 *
 * The password policy is enforced on the server. The client mirrors the cheap
 * checks (required, minimum length, matching confirmation) to answer before a
 * round trip, then maps the server's failure CODE to the same inline vocabulary.
 */

import { useState } from 'react';
import type { FormEvent } from 'react';
import { KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/modules/auth';
import type { PasswordChangeFailureCode } from '@/modules/auth';
import AccountGithubLinkSection from '@/modules/settings/tabs/AccountGithubLinkSection';
import GithubOAuthConfigSection from '@/modules/settings/tabs/GithubOAuthConfigSection';

/** The same floor account creation and the server-side policy use. */
const PASSWORD_MIN_LENGTH = 6;

type InlineError = 'currentRequired' | 'tooShort' | 'mismatch' | 'unchanged' | PasswordChangeFailureCode;

/** The client-side checks plus the server's failure classes, as one inline vocabulary. */
function isValidInlineError(value: unknown): value is InlineError {
  return typeof value === 'string' && [
    'currentRequired',
    'tooShort',
    'mismatch',
    'unchanged',
    'invalidCurrent',
    'policy',
    'sessionExpired',
    'network',
    'unknown',
  ].includes(value);
}

export default function AccountSettingsTab() {
  const { t } = useTranslation('settings');
  const { user, sharedInstance, sharedInstanceRole, sharedInstanceCsrfToken, changePassword, logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<InlineError | null>(null);
  const [success, setSuccess] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // A saved OAuth configuration must be visible to the Link block immediately.
  const [githubRevision, setGithubRevision] = useState(0);

  const username = user?.username ?? '';

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSuccess(false);

    if (currentPassword.length === 0) {
      setError('currentRequired');
      return;
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setError('tooShort');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('mismatch');
      return;
    }
    if (newPassword === currentPassword) {
      setError('unchanged');
      return;
    }

    setIsSaving(true);
    try {
      const result = await changePassword(currentPassword, newPassword);
      if (!result.success) {
        setError(isValidInlineError(result.code) ? result.code : 'unknown');
        return;
      }
      // The plaintext never outlives the request, and success is a banner, not a
      // navigation: the signed-in session is exactly what the operation preserved.
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setError(null);
      setSuccess(true);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section data-testid="account-settings" className="space-y-6">
      <header className="space-y-1">
        <h2 className="text-base font-semibold text-foreground">{t('account.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('account.description')}</p>
      </header>

      <div className="flex flex-col gap-1 rounded-xl border border-border p-4 text-sm">
        <span className="text-muted-foreground">{t('account.signedInAs', { username })}</span>
        {sharedInstance && sharedInstanceRole !== null && (
          <span data-testid="account-role" className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5" />
            {t('account.roleLabel', { role: t(`sharedInstanceUsers.roles.${sharedInstanceRole}`) })}
          </span>
        )}
        {/*
          The one visible way out of the signed-in session. It goes through the
          shipped `useAuth().logout` facade so both install modes keep their own
          semantics (a shared instance invalidates the server cookie with its
          CSRF token; a single-user install clears the stored JWT); the tab never
          touches cookies or CSRF itself.
        */}
        <button
          type="button"
          data-testid="account-logout"
          onClick={() => logout()}
          className="mt-2 inline-flex w-fit items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <LogOut className="h-4 w-4" />
          {t('auth:logout.button')}
        </button>
      </div>

      {sharedInstance && (
        <AccountGithubLinkSection
          csrfToken={sharedInstanceCsrfToken}
          isOwner={sharedInstanceRole === 'owner'}
          revision={githubRevision}
        />
      )}

      {sharedInstance && sharedInstanceRole === 'owner' && (
        <GithubOAuthConfigSection
          csrfToken={sharedInstanceCsrfToken}
          onSaved={() => setGithubRevision((value) => value + 1)}
        />
      )}

      {error !== null && (
        <div
          role="alert"
          data-testid="account-error"
          data-code={error}
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground"
        >
          {t(`account.errors.${error}`)}
        </div>
      )}

      {success && (
        <div
          role="status"
          data-testid="account-success"
          className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground"
        >
          {t('account.success')}
        </div>
      )}

      <form
        data-testid="account-password-form"
        onSubmit={(event) => void handleSubmit(event)}
        className="max-w-md space-y-3 rounded-xl border border-border p-4"
      >
        <h3 className="text-sm font-medium text-foreground">{t('account.passwordTitle')}</h3>
        <p className="text-xs text-muted-foreground">{t('account.passwordDescription')}</p>

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('account.currentPassword')}</span>
          <input
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            className="h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('account.newPassword')}</span>
          <input
            name="newPassword"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            className="h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('account.confirmPassword')}</span>
          <input
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            className="h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
          />
        </label>

        <button
          type="submit"
          disabled={isSaving}
          className="flex h-9 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
        >
          <KeyRound className="h-4 w-4" />
          {isSaving ? t('account.saving') : t('account.changePassword')}
        </button>
      </form>
    </section>
  );
}
