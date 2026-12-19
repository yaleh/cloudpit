/**
 * Password credentials for shared-instance accounts (PW-02).
 *
 * Two use cases share one credential service: a user replacing their own password
 * (which must prove the current one) and an Owner resetting somebody else's
 * (authorized through the ONE gate, no current password). Both write through
 * `CredentialStore.changePassword`, which updates the hash and bumps
 * `session_version` in a SINGLE statement, so no failure can leave a changed hash
 * still accepted by an old cookie.
 *
 * The service is pure over injected ports: `AccountService` for the single
 * authorization table, a store for the read/write, and the same composite
 * verifier/hasher the login path uses (a legacy bcrypt row verifies; every write
 * is scrypt).
 */

import { AppError } from '@/shared/utils.js';

import { toAccount } from './accounts.js';
import type { Account, AccountRecord, AccountService } from './accounts.js';
import type { Principal } from './contract.js';
import { createPasswordVerifier, scryptPasswordHasher } from './passwords.js';
import type { PasswordHasher, PasswordVerifier } from './passwords.js';

/** The minimum length a new password must have (the same floor account creation uses). */
export const PASSWORD_MIN_LENGTH = 6;

/** The persistence port this service needs; `userDb` is the production implementation. */
export type CredentialStore = {
  findAccountById(userId: number): AccountRecord | undefined;
  changePassword(userId: number, passwordHash: string): { sessionVersion: number };
};

type CredentialDependencies = {
  accounts: AccountService;
  store: CredentialStore;
  verifier?: PasswordVerifier;
  hasher?: PasswordHasher;
};

export type CredentialChange = {
  readonly account: Account;
};

/**
 * The one password policy for a change: non-empty, at least `PASSWORD_MIN_LENGTH`
 * characters and different from the current password. Returns the validated value.
 */
export function assertAcceptablePassword(current: unknown, next: unknown): string {
  const password = typeof next === 'string' ? next : '';
  if (password.length === 0) {
    throw new AppError('New password is required', {
      code: 'SHARED_INSTANCE_PASSWORD_REQUIRED',
      statusCode: 400,
    });
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new AppError(`New password must be at least ${PASSWORD_MIN_LENGTH} characters`, {
      code: 'SHARED_INSTANCE_PASSWORD_TOO_SHORT',
      statusCode: 400,
    });
  }
  if (typeof current === 'string' && password === current) {
    throw new AppError('New password must differ from the current password', {
      code: 'SHARED_INSTANCE_PASSWORD_UNCHANGED',
      statusCode: 400,
    });
  }
  return password;
}

/** Current-password verification and the atomic write shared by both use cases. */
export function createAccountCredentials(dependencies: CredentialDependencies) {
  const { accounts, store } = dependencies;
  const verifier = dependencies.verifier ?? createPasswordVerifier();
  const hasher = dependencies.hasher ?? scryptPasswordHasher;

  function readAccount(userId: number): Account {
    const record = store.findAccountById(userId);
    if (record === undefined) {
      throw new AppError('Account not found', {
        code: 'SHARED_INSTANCE_ACCOUNT_NOT_FOUND',
        statusCode: 404,
      });
    }
    return toAccount(record);
  }

  async function write(account: Account, current: unknown, next: unknown): Promise<CredentialChange> {
    const passwordHash = await hasher.hash(assertAcceptablePassword(current, next));
    const { sessionVersion } = store.changePassword(account.id, passwordHash);
    return { account: { ...account, passwordHash, sessionVersion } };
  }

  return {
    /**
     * The user proves the current password and replaces it. A wrong current
     * password is 400, NOT 401: 401 is reserved for "no or invalid session", and
     * the browser treats it as an expired login.
     */
    async changeOwn(userId: number, current: unknown, next: unknown): Promise<CredentialChange> {
      const account = readAccount(userId);
      const password = typeof current === 'string' ? current : '';
      const verified = password.length > 0 && (await verifier.verify(password, account.passwordHash)).valid;
      if (!verified) {
        throw new AppError('Current password is incorrect', {
          code: 'SHARED_INSTANCE_PASSWORD_CURRENT_INVALID',
          statusCode: 400,
        });
      }
      return write(account, current, next);
    },

    /** An Owner replaces another account's password without knowing the old one. */
    async resetByOwner(principal: Principal, targetId: number, next: unknown): Promise<CredentialChange> {
      accounts.requireOwner(principal, 'accounts.reset-password');
      if (Number(principal.userId) === targetId) {
        throw new AppError('An Owner must change their own password with the current password', {
          code: 'SHARED_INSTANCE_PASSWORD_SELF_RESET',
          statusCode: 400,
        });
      }
      return write(readAccount(targetId), undefined, next);
    },
  };
}

export type AccountCredentials = ReturnType<typeof createAccountCredentials>;
