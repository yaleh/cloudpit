/**
 * Local account authentication for shared-instance mode (GOAL-067 / MU-03).
 *
 * The single-user install Cloudpit ships has one account, no roles and no CSRF. The
 * shared-instance mode (MU-02 `mode.ts`) adds three local roles — Reader, Writer,
 * Owner — and this file is the account half of that: a password hasher whose stored
 * form is a salted scrypt hash (never the plaintext), an account service that
 * authenticates and mutates accounts, and the revocation fan-out that makes a
 * disable / revoke / downgrade take effect on the NEXT request or connection.
 *
 * The service is deliberately pure over an injected `AccountStore` (the SQLite
 * implementation is `modules/database/repositories/auth/users.ts`), so the
 * criterion can drive it against a real database or a fake without a second
 * authentication implementation.
 *
 * Owner-only mutations go through the ONE shared-instance gate (`./gate.ts`) rather
 * than re-deriving a role judgment, so MU-04..MU-06 inherit a single decision table.
 */

import { AppError } from '@/shared/utils.js';

import { authorize } from './gate.js';
import { createPasswordVerifier, scryptPasswordHasher, type PasswordHasher, type PasswordVerifier } from './passwords.js';

/** The three local roles. */
export const ACCOUNT_ROLES = ['reader', 'writer', 'owner'] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];
/** Account lifecycle; `disabled` denies every cookie/token on its next use. */
export const ACCOUNT_STATUSES = ['active', 'disabled'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** A resolved account including its password hash; never leaves this module. */
export type Account = {
  readonly id: number;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: AccountRole;
  readonly status: AccountStatus;
  readonly sessionVersion: number;
};

/** The account projection a route may return: no password hash. */
export type PublicAccount = Omit<Account, 'passwordHash'>;

/** A row as the store returns it (snake_case, exactly the `users` columns). */
export type AccountRecord = {
  id: number;
  username: string;
  password_hash: string;
  role: AccountRole;
  status: AccountStatus;
  session_version: number;
};

export type CreateAccountInput = { username: string; passwordHash: string; role: AccountRole };

/** The persistence port the account service authenticates against. */
export type AccountStore = {
  findAccountByUsername(username: string): AccountRecord | undefined;
  findAccountById(id: number): AccountRecord | undefined;
  listAccounts(): AccountRecord[];
  createAccount(input: CreateAccountInput): AccountRecord;
  updateAccountRole(id: number, role: AccountRole): boolean;
  updateAccountStatus(id: number, status: AccountStatus): boolean;
  bumpSessionVersion(id: number): number;
};

/** @returns true when `value` names one of the three roles. */
export function isAccountRole(value: unknown): value is AccountRole {
  return typeof value === 'string' && (ACCOUNT_ROLES as readonly string[]).includes(value);
}

/** @returns true when `value` names a lifecycle status. */
export function isAccountStatus(value: unknown): value is AccountStatus {
  return typeof value === 'string' && (ACCOUNT_STATUSES as readonly string[]).includes(value);
}

/** Converts a stored row, failing closed on an unknown role/status. */
export function toAccount(record: AccountRecord): Account {
  if (!isAccountRole(record.role) || !isAccountStatus(record.status)) {
    throw new AppError('Account row carries an unknown role or status', {
      code: 'SHARED_INSTANCE_ACCOUNT_INVALID',
      statusCode: 500,
    });
  }
  return {
    id: record.id,
    username: record.username,
    passwordHash: record.password_hash,
    role: record.role,
    status: record.status,
    sessionVersion: record.session_version,
  };
}

/** Drops the password hash before an account crosses the service boundary. */
export function publicAccount(account: Account): PublicAccount {
  const { passwordHash: _passwordHash, ...rest } = account;
  return rest;
}

export type RevocationReason = 'disabled' | 'enable' | 'role-changed' | 'token-revoked' | 'password-changed';
export type RevocationListener = (userId: number, reason: RevocationReason) => void;
export type AccountService = ReturnType<typeof createAccountService>;

/**
 * The account service. Owner-only mutations are authorized by `gate.authorize`, so a
 * Writer/Reader caller is refused with the same reason the rest of the product uses.
 */
export function createAccountService(dependencies: {
  accounts: AccountStore;
  hasher?: PasswordHasher;
  verifier?: PasswordVerifier;
}) {
  const { accounts } = dependencies;
  const hasher = dependencies.hasher ?? scryptPasswordHasher;
  const verifier = dependencies.verifier ?? createPasswordVerifier();
  const listeners = new Set<RevocationListener>();
  const connections = new Map<number, Set<() => void>>();
  let dummyHash: Promise<string> | undefined;

  function closeConnections(userId: number): void {
    const closers = connections.get(userId);
    if (closers === undefined) return;
    connections.delete(userId);
    for (const close of closers) close();
  }

  function notify(userId: number, reason: RevocationReason): void {
    for (const listener of listeners) listener(userId, reason);
    closeConnections(userId);
  }

  function requireOwner(actor: unknown, operation: string): void {
    const decision = authorize(actor, { operation });
    if (!decision.allowed) {
      throw new AppError('Owner role required', {
        code: 'SHARED_INSTANCE_FORBIDDEN',
        statusCode: 403,
        details: { reason: decision.reason },
      });
    }
  }

  return {
    /** Owner-only authorization through the ONE gate; exposed for the token service. */
    requireOwner,

    /** Owner creates an account; the plaintext is hashed and never stored. */
    async createAccount(
      actor: unknown,
      input: { username?: unknown; password?: unknown; role?: unknown },
    ): Promise<PublicAccount> {
      requireOwner(actor, 'accounts.create');
      const username = typeof input.username === 'string' ? input.username.trim() : '';
      const password = typeof input.password === 'string' ? input.password : '';
      if (!username || !password) {
        throw new AppError('Username and password are required', { code: 'SHARED_INSTANCE_CREDENTIALS_REQUIRED', statusCode: 400 });
      }
      if (username.length < 3 || password.length < 6) {
        throw new AppError('Username must be at least 3 characters, password at least 6', {
          code: 'SHARED_INSTANCE_CREDENTIALS_TOO_SHORT',
          statusCode: 400,
        });
      }
      if (!isAccountRole(input.role)) {
        throw new AppError('role must be reader, writer or owner', { code: 'SHARED_INSTANCE_ROLE_INVALID', statusCode: 400 });
      }
      const passwordHash = await hasher.hash(password);
      return publicAccount(toAccount(accounts.createAccount({ username, passwordHash, role: input.role })));
    },

    /**
     * Verifies a username/password pair; a disabled account and an unknown user
     * burn the same scrypt work so the response time does not enumerate usernames.
     */
    async authenticate(usernameInput: unknown, passwordInput: unknown): Promise<Account | null> {
      const username = typeof usernameInput === 'string' ? usernameInput : '';
      const password = typeof passwordInput === 'string' ? passwordInput : '';
      const record = accounts.findAccountByUsername(username);
      if (record === undefined) {
        dummyHash ??= hasher.hash('shared-instance-nonexistent-account');
        await verifier.verify(password, await dummyHash);
        return null;
      }
      const account = toAccount(record);
      if (account.status !== 'active') return null;
      return (await verifier.verify(password, account.passwordHash)).valid ? account : null;
    },

    /** The current public account, or null when the id is unknown. */
    getAccount(userId: number): PublicAccount | null {
      const record = accounts.findAccountById(userId);
      return record === undefined ? null : publicAccount(toAccount(record));
    },

    /** Owner lists every account (public projection only). */
    listAccounts(actor: unknown): PublicAccount[] {
      requireOwner(actor, 'accounts.list');
      return accounts.listAccounts().map((record) => publicAccount(toAccount(record)));
    },

    /** Owner changes a role; the next resolution reads the new role immediately. */
    setRole(actor: unknown, userId: number, role: unknown): boolean {
      requireOwner(actor, 'accounts.update-role');
      if (!isAccountRole(role)) {
        throw new AppError('role must be reader, writer or owner', { code: 'SHARED_INSTANCE_ROLE_INVALID', statusCode: 400 });
      }
      const changed = accounts.updateAccountRole(userId, role);
      if (changed) notify(userId, 'role-changed');
      return changed;
    },

    /** Owner enables/disables; a disabled account denies its next cookie/token/WS request. */
    setStatus(actor: unknown, userId: number, status: unknown): boolean {
      requireOwner(actor, 'accounts.disable');
      if (!isAccountStatus(status)) {
        throw new AppError('status must be active or disabled', { code: 'SHARED_INSTANCE_STATUS_INVALID', statusCode: 400 });
      }
      const changed = accounts.updateAccountStatus(userId, status);
      if (changed) notify(userId, status === 'disabled' ? 'disabled' : 'enable');
      return changed;
    },

    /** Invalidates every outstanding cookie for the user and notifies the revocation fan-out. */
    revokeSessions(userId: number, reason: RevocationReason = 'token-revoked'): number {
      notify(userId, reason);
      return accounts.bumpSessionVersion(userId);
    },

    /** Subscribes to revocations; returns an unsubscribe function. */
    onRevoked(listener: RevocationListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Registers a live connection close callback so a revocation can close it. */
    registerConnection(userId: number, close: () => void): () => void {
      const closers = connections.get(userId) ?? new Set<() => void>();
      closers.add(close);
      connections.set(userId, closers);
      return () => {
        closers.delete(close);
        if (closers.size === 0) connections.delete(userId);
      };
    },

    /** Closes every live connection for `userId` (used by an explicit revoke). */
    closeUserConnections(userId: number): void {
      closeConnections(userId);
    },

    /** Emits a token-revocation so live connections close. */
    notifyTokenRevoked(userId: number): void {
      notify(userId, 'token-revoked');
    },
  };
}
