/**
 * Owner password-reset dialog for a shared instance (PW-03).
 *
 * The dialog owns only its two password fields and the inline policy checks; the
 * request itself stays with `useSharedInstanceAccounts.resetPassword`, which the
 * tab passes in as `onSubmit`. A rejected reset keeps the dialog open with the
 * failure in the tab's feedback line; only a 200 closes it.
 *
 * The server remains the authorization: this control is rendered for an Owner
 * only, but a Reader/Writer calling the route directly still receives its 403.
 */

import { useState } from 'react';
import type { FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const PASSWORD_MIN_LENGTH = 6;

type ResetError = 'tooShort' | 'mismatch';

type SharedInstanceResetPasswordDialogProps = {
  username: string;
  /** Performs the reset; resolves true only when the server accepted it. */
  onSubmit: (newPassword: string) => Promise<boolean>;
  onClose: () => void;
};

export default function SharedInstanceResetPasswordDialog({
  username,
  onSubmit,
  onClose,
}: SharedInstanceResetPasswordDialogProps) {
  const { t } = useTranslation('settings');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<ResetError | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password.length < PASSWORD_MIN_LENGTH) {
      setError('tooShort');
      return;
    }
    if (password !== confirm) {
      setError('mismatch');
      return;
    }
    const changed = await onSubmit(password);
    if (changed) onClose();
  };

  return (
    <div
      data-escape-layer="true"
      data-testid="shared-instance-reset-password-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={t('sharedInstanceUsers.resetPasswordTitle', { username })}
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-background/80 p-4"
    >
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="w-full max-w-sm space-y-3 rounded-xl border border-border bg-background p-4 shadow-2xl"
      >
        <h3 className="text-sm font-semibold text-foreground">
          {t('sharedInstanceUsers.resetPasswordTitle', { username })}
        </h3>
        <p className="text-xs text-muted-foreground">{t('sharedInstanceUsers.resetPasswordDescription')}</p>

        {error !== null && (
          <p role="alert" data-testid="shared-instance-reset-password-error" className="text-xs text-destructive">
            {t(`sharedInstanceUsers.errors.${error === 'tooShort' ? 'resetPasswordTooShort' : 'resetPasswordMismatch'}`)}
          </p>
        )}

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('sharedInstanceUsers.newPassword')}</span>
          <input
            name="resetPassword"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('sharedInstanceUsers.confirmPassword')}</span>
          <input
            name="resetPasswordConfirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            className="h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
          />
        </label>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg border border-border px-3 text-sm font-medium text-foreground"
          >
            {t('sharedInstanceUsers.resetPasswordCancel')}
          </button>
          <button
            type="submit"
            className="flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground"
          >
            <KeyRound className="h-4 w-4" />
            {t('sharedInstanceUsers.resetPasswordSubmit')}
          </button>
        </div>
      </form>
    </div>
  );
}
