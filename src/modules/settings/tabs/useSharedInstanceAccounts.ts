/**
 * The Owner account-management data flow for the shared-instance settings tab.
 *
 * The persistence and refusal rules live on the server (MU-03 `accounts.ts`); this
 * hook only calls them with the CSRF token the login issued and translates the
 * answers into list state plus one feedback line. It never renders or logs a secret:
 * the password goes into the create request and no further, and tokens are only ever
 * revoked by id (the API never returns their raw value).
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { fetchSharedInstance, readSharedInstancePayload } from '@/modules/auth';
import type { SharedInstanceRole } from '@/modules/auth';

const ACCOUNTS_PATH = '/api/shared-instance/accounts';

type AccountStatus = 'active' | 'disabled';

export type SharedInstanceAccount = {
  id: number;
  username: string;
  role: SharedInstanceRole;
  status: AccountStatus;
};

export type SharedInstanceAccountsFeedback = { tone: 'success' | 'error'; text: string };

type SharedInstanceToken = { id: number; kind?: string; revoked_at?: string | null };

type AccountsPayload = {
  success?: boolean;
  accounts?: SharedInstanceAccount[];
  account?: SharedInstanceAccount;
};

type TokensPayload = { success?: boolean; tokens?: SharedInstanceToken[] };

export type SharedInstanceAccountsController = ReturnType<typeof useSharedInstanceAccounts>;

/** @returns the list plus the create/role/status/revoke actions the tab renders. */
export function useSharedInstanceAccounts(csrfToken: string | null, isOwner: boolean) {
  const { t } = useTranslation('settings');
  const [accounts, setAccounts] = useState<SharedInstanceAccount[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [busyAccountId, setBusyAccountId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<SharedInstanceAccountsFeedback | null>(null);

  const call = useCallback(
    async (path: string, options: { method?: string; body?: unknown } = {}) => {
      const response = await fetchSharedInstance(path, { ...options, csrfToken });
      const payload = await readSharedInstancePayload<AccountsPayload | TokensPayload>(response);
      return { ok: response.ok, status: response.status, payload };
    },
    [csrfToken],
  );

  const loadAccounts = useCallback(async () => {
    if (!isOwner) return;
    setIsLoading(true);
    try {
      const { ok, status, payload } = await call(ACCOUNTS_PATH);
      if (!ok || !payload || !('accounts' in payload) || !Array.isArray(payload.accounts)) {
        setFeedback({
          tone: 'error',
          text: status === 403 ? t('sharedInstanceUsers.errors.forbidden') : t('sharedInstanceUsers.errors.load'),
        });
        return;
      }
      setAccounts(payload.accounts);
    } catch {
      setFeedback({ tone: 'error', text: t('sharedInstanceUsers.errors.load') });
    } finally {
      setIsLoading(false);
    }
  }, [call, isOwner, t]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const createAccount = useCallback(
    async (input: { username: string; password: string; role: SharedInstanceRole }): Promise<boolean> => {
      if (isCreating) return false;
      if (input.username.trim().length < 3 || input.password.length < 6) {
        setFeedback({ tone: 'error', text: t('sharedInstanceUsers.errors.credentials') });
        return false;
      }
      setIsCreating(true);
      try {
        const { ok, status, payload } = await call(ACCOUNTS_PATH, {
          method: 'POST',
          body: { username: input.username.trim(), password: input.password, role: input.role },
        });
        if (!ok || !payload || !('account' in payload)) {
          setFeedback({
            tone: 'error',
            text: status === 403 ? t('sharedInstanceUsers.errors.forbidden') : t('sharedInstanceUsers.errors.create'),
          });
          return false;
        }
        const createdName = payload.account?.username ?? input.username.trim();
        setFeedback({ tone: 'success', text: t('sharedInstanceUsers.created', { username: createdName }) });
        await loadAccounts();
        return true;
      } catch {
        setFeedback({ tone: 'error', text: t('sharedInstanceUsers.errors.create') });
        return false;
      } finally {
        setIsCreating(false);
      }
    },
    [call, isCreating, loadAccounts, t],
  );

  const changeRole = useCallback(
    async (account: SharedInstanceAccount, role: SharedInstanceRole) => {
      setBusyAccountId(account.id);
      try {
        const { ok, status } = await call(`${ACCOUNTS_PATH}/${account.id}/role`, {
          method: 'PATCH',
          body: { role },
        });
        setFeedback({
          tone: ok ? 'success' : 'error',
          text: ok
            ? t('sharedInstanceUsers.roleUpdated', { username: account.username })
            : status === 403 ? t('sharedInstanceUsers.errors.forbidden') : t('sharedInstanceUsers.errors.update'),
        });
        if (ok) await loadAccounts();
      } catch {
        setFeedback({ tone: 'error', text: t('sharedInstanceUsers.errors.update') });
      } finally {
        setBusyAccountId(null);
      }
    },
    [call, loadAccounts, t],
  );

  const changeStatus = useCallback(
    async (account: SharedInstanceAccount, status: AccountStatus) => {
      setBusyAccountId(account.id);
      try {
        const { ok, status: httpStatus } = await call(`${ACCOUNTS_PATH}/${account.id}/status`, {
          method: 'POST',
          body: { status },
        });
        setFeedback({
          tone: ok ? 'success' : 'error',
          text: ok
            ? t('sharedInstanceUsers.statusUpdated', { username: account.username })
            : httpStatus === 403 ? t('sharedInstanceUsers.errors.forbidden') : t('sharedInstanceUsers.errors.update'),
        });
        if (ok) await loadAccounts();
      } catch {
        setFeedback({ tone: 'error', text: t('sharedInstanceUsers.errors.update') });
      } finally {
        setBusyAccountId(null);
      }
    },
    [call, loadAccounts, t],
  );

  const resetPassword = useCallback(
    async (account: SharedInstanceAccount, newPassword: string): Promise<boolean> => {
      if (newPassword.length < 6) {
        setFeedback({ tone: 'error', text: t('sharedInstanceUsers.errors.resetPasswordTooShort') });
        return false;
      }
      setBusyAccountId(account.id);
      try {
        const { ok, status } = await call(`${ACCOUNTS_PATH}/${account.id}/password`, {
          method: 'POST',
          body: { newPassword },
        });
        setFeedback({
          tone: ok ? 'success' : 'error',
          text: ok
            ? t('sharedInstanceUsers.resetPasswordSuccess', { username: account.username })
            : status === 403 ? t('sharedInstanceUsers.errors.forbidden') : t('sharedInstanceUsers.errors.resetPassword'),
        });
        if (ok) await loadAccounts();
        return ok;
      } catch {
        setFeedback({ tone: 'error', text: t('sharedInstanceUsers.errors.resetPassword') });
        return false;
      } finally {
        setBusyAccountId(null);
      }
    },
    [call, loadAccounts, t],
  );

  const revokeTokens = useCallback(
    async (account: SharedInstanceAccount) => {
      setBusyAccountId(account.id);
      try {
        const list = await call(`${ACCOUNTS_PATH}/${account.id}/tokens`);
        if (!list.ok) {
          setFeedback({
            tone: 'error',
            text: list.status === 403 ? t('sharedInstanceUsers.errors.forbidden') : t('sharedInstanceUsers.errors.revoke'),
          });
          return;
        }
        const tokens = list.payload && 'tokens' in list.payload && Array.isArray(list.payload.tokens)
          ? list.payload.tokens
          : [];
        let revoked = 0;
        for (const token of tokens.filter((candidate) => !candidate.revoked_at)) {
          const result = await call(`/api/shared-instance/tokens/${token.id}`, { method: 'DELETE' });
          if (result.ok) revoked += 1;
        }
        setFeedback({ tone: 'success', text: t('sharedInstanceUsers.revoked', { count: revoked }) });
      } catch {
        setFeedback({ tone: 'error', text: t('sharedInstanceUsers.errors.revoke') });
      } finally {
        setBusyAccountId(null);
      }
    },
    [call, t],
  );

  return {
    accounts,
    isLoading,
    isCreating,
    busyAccountId,
    feedback,
    createAccount,
    changeRole,
    changeStatus,
    resetPassword,
    revokeTokens,
  };
}
