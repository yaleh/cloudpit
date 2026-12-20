import { useState } from 'react';
import type { FormEvent } from 'react';
import { KeyRound, ShieldAlert, Trash2, UserPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/modules/auth';
import type { SharedInstanceRole } from '@/modules/auth';
import { useSharedInstanceAccounts } from '@/modules/settings/tabs/useSharedInstanceAccounts';
import type { SharedInstanceAccount } from '@/modules/settings/tabs/useSharedInstanceAccounts';
import SharedInstanceResetPasswordDialog from '@/modules/settings/tabs/SharedInstanceResetPasswordDialog';

const ROLES: SharedInstanceRole[] = ['reader', 'writer', 'owner'];

/**
 * Owner account management for a shared instance (GOAL-067 / MU-07).
 *
 * The entry is rendered only for an Owner and every unsafe request carries the CSRF
 * token issued at login. Hiding the tab is convenience, not authorization: a
 * Writer/Reader that calls the routes directly receives the server's 403.
 *
 * Nothing secret is rendered or logged here: the password field is written to the
 * create request and cleared, and tokens cross the boundary only as a revoked count.
 */
export default function SharedInstanceUsersSettingsTab() {
  const { t } = useTranslation('settings');
  const { sharedInstanceRole, sharedInstanceCsrfToken } = useAuth();
  const isOwner = sharedInstanceRole === 'owner';
  const controller = useSharedInstanceAccounts(sharedInstanceCsrfToken, isOwner);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<SharedInstanceRole>('reader');
  // Owner reset: the target row whose dialog is open. The dialog owns its fields,
  // so a half-typed reset never reaches the list state or another row's feedback.
  const [resetTarget, setResetTarget] = useState<SharedInstanceAccount | null>(null);

  if (!isOwner) {
    return (
      <section data-testid="shared-instance-users-forbidden" className="flex items-center gap-2 text-sm text-muted-foreground">
        <ShieldAlert className="h-4 w-4" />
        {t('sharedInstanceUsers.notOwner')}
      </section>
    );
  }

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const created = await controller.createAccount({ username, password, role });
    if (created) {
      // The plaintext is cleared as soon as the request settles; it is never put
      // into feedback, state that renders, or a log line.
      setPassword('');
      setUsername('');
      setRole('reader');
    }
  };

  const openReset = (account: SharedInstanceAccount) => {
    setResetTarget(account);
  };

  const closeReset = () => {
    setResetTarget(null);
  };

  return (
    <section data-testid="shared-instance-users" className="space-y-6">
      <header className="space-y-1">
        <h2 className="text-base font-semibold text-foreground">{t('sharedInstanceUsers.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('sharedInstanceUsers.description')}</p>
      </header>

      {controller.feedback && (
        <div
          role="alert"
          data-testid="shared-instance-users-feedback"
          data-tone={controller.feedback.tone}
          className={`rounded-lg border px-3 py-2 text-sm ${
            controller.feedback.tone === 'success'
              ? 'border-border bg-muted/40 text-foreground'
              : 'border-destructive/40 bg-destructive/10 text-foreground'
          }`}
        >
          {controller.feedback.text}
        </div>
      )}

      <form
        data-testid="shared-instance-user-create-form"
        onSubmit={(event) => void handleCreate(event)}
        className="flex flex-col gap-3 rounded-xl border border-border p-4 sm:flex-row sm:flex-wrap sm:items-end"
      >
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('sharedInstanceUsers.username')}</span>
          <input
            name="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="off"
            className="h-9 min-w-0 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
          />
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('sharedInstanceUsers.password')}</span>
          <input
            name="password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
            className="h-9 min-w-0 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
          />
        </label>
        <label className="flex w-32 flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('sharedInstanceUsers.role')}</span>
          <select
            name="role"
            value={role}
            onChange={(event) => setRole(event.target.value as SharedInstanceRole)}
            className="h-9 rounded-lg border border-border bg-background px-2 text-sm text-foreground"
          >
            {ROLES.map((option) => (
              <option key={option} value={option}>{t(`sharedInstanceUsers.roles.${option}`)}</option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={controller.isCreating}
          className="flex h-9 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
        >
          <UserPlus className="h-4 w-4" />
          {controller.isCreating ? t('sharedInstanceUsers.creating') : t('sharedInstanceUsers.create')}
        </button>
      </form>

      <div className="space-y-2">
        {controller.isLoading && <p className="text-sm text-muted-foreground">{t('sharedInstanceUsers.loading')}</p>}
        {!controller.isLoading && controller.accounts.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('sharedInstanceUsers.empty')}</p>
        )}
        <ul className="space-y-2">
          {controller.accounts.map((account) => (
            <li
              key={account.id}
              data-testid={`shared-instance-account-${account.id}`}
              className="flex flex-col gap-3 rounded-xl border border-border p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{account.username}</p>
                <p className="text-xs text-muted-foreground">{t(`sharedInstanceUsers.status.${account.status}`)}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={t('sharedInstanceUsers.roleFor', { username: account.username })}
                  value={account.role}
                  disabled={controller.busyAccountId === account.id}
                  onChange={(event) => void controller.changeRole(account, event.target.value as SharedInstanceRole)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground"
                >
                  {ROLES.map((option) => (
                    <option key={option} value={option}>{t(`sharedInstanceUsers.roles.${option}`)}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={controller.busyAccountId === account.id}
                  onClick={() => void controller.changeStatus(account, account.status === 'active' ? 'disabled' : 'active')}
                  className="h-8 rounded-lg border border-border px-3 text-xs font-medium text-foreground disabled:opacity-60"
                >
                  {account.status === 'active' ? t('sharedInstanceUsers.disable') : t('sharedInstanceUsers.enable')}
                </button>
                <button
                  type="button"
                  data-testid={`shared-instance-account-${account.id}-reset-password`}
                  disabled={controller.busyAccountId === account.id}
                  onClick={() => openReset(account)}
                  className="flex h-8 items-center gap-1 rounded-lg border border-border px-3 text-xs font-medium text-foreground disabled:opacity-60"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {t('sharedInstanceUsers.resetPassword')}
                </button>
                <button
                  type="button"
                  disabled={controller.busyAccountId === account.id}
                  onClick={() => void controller.revokeTokens(account)}
                  className="flex h-8 items-center gap-1 rounded-lg border border-border px-3 text-xs font-medium text-foreground disabled:opacity-60"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('sharedInstanceUsers.revokeTokens')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {resetTarget !== null && (
        <SharedInstanceResetPasswordDialog
          username={resetTarget.username}
          onSubmit={(newPassword) => controller.resetPassword(resetTarget, newPassword)}
          onClose={closeReset}
        />
      )}
    </section>
  );
}
