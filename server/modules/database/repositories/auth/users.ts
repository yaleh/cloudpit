/**
 * User repository.
 *
 * Provides typed CRUD operations for the `users` table.
 * This is a single-user system, but the schema supports multiple
 * users for forward compatibility.
 */

import { getConnection } from '@/modules/database/core/index.js';

type UserRow = {
  id: number;
  username: string;
  password_hash: string;
  created_at: string;
  last_login: string | null;
  is_active: number;
  git_name: string | null;
  git_email: string | null;
  has_completed_onboarding: number;
};

type UserPublicRow = Pick<UserRow, 'id' | 'username' | 'created_at' | 'last_login'>;

type UserGitConfig = {
  git_name: string | null;
  git_email: string | null;
};

type CreateUserResult = {
  id: number | bigint;
  username: string;
};

/** The shared-instance roles (GOAL-067). A stored string is validated at the service edge. */
export type AccountRole = 'reader' | 'writer' | 'owner';
/** Account lifecycle. `disabled` rejects every cookie/token on its next use. */
export type AccountStatus = 'active' | 'disabled';

/**
 * A full account row, including the password hash. Consumed by the shared-instance
 * account service, which is the only caller that may see `password_hash`; every
 * public projection drops it before it reaches a route.
 */
export type AccountRow = {
  id: number;
  username: string;
  password_hash: string;
  role: AccountRole;
  status: AccountStatus;
  session_version: number;
  created_at: string | null;
};

export type CreateAccountInput = {
  username: string;
  passwordHash: string;
  role: AccountRole;
};

/** The explicit account projection; `SELECT *` would leak future columns into public shapes. */
const ACCOUNT_COLUMNS =
  'SELECT id, username, password_hash, role, status, session_version, created_at FROM users';

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const userDb = {
  /** Returns true if at least one user exists in the database. */
  hasUsers(): boolean {
    const db = getConnection();
    const row = db.prepare('SELECT COUNT(*) as count FROM users').get() as {
      count: number;
    };
    return row.count > 0;
  },

  /** Inserts a new user and returns the created ID + username. */
  createUser(username: string, passwordHash: string): CreateUserResult {
    const db = getConnection();
    const result = db
      .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
      .run(username, passwordHash);
    return { id: result.lastInsertRowid, username };
  },

  /**
   * Looks up an active user by username.
   * Returns the full row (including password hash) for auth verification.
   */
  getUserByUsername(username: string): UserRow | undefined {
    const db = getConnection();
    return db
      .prepare('SELECT * FROM users WHERE username = ? AND is_active = 1')
      .get(username) as UserRow | undefined;
  },

  /** Updates the last_login timestamp. Non-fatal — logs but does not throw. */
  updateLastLogin(userId: number): void {
    try {
      const db = getConnection();
      db.prepare(
        'UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?'
      ).run(userId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Failed to update last login', { error: message });
    }
  },

  /** Returns public user fields by ID (no password hash). */
  getUserById(userId: number): UserPublicRow | undefined {
    const db = getConnection();
    return db
      .prepare(
        'SELECT id, username, created_at, last_login FROM users WHERE id = ? AND is_active = 1'
      )
      .get(userId) as UserPublicRow | undefined;
  },

  /** Returns the first active user. Used for single-user mode lookups. */
  getFirstUser(): UserPublicRow | undefined {
    const db = getConnection();
    return db
      .prepare(
        'SELECT id, username, created_at, last_login FROM users WHERE is_active = 1 LIMIT 1'
      )
      .get() as UserPublicRow | undefined;
  },

  /** Stores the user's preferred git name and email. */
  updateGitConfig(
    userId: number,
    gitName: string,
    gitEmail: string
  ): void {
    const db = getConnection();
    db.prepare('UPDATE users SET git_name = ?, git_email = ? WHERE id = ?').run(
      gitName,
      gitEmail,
      userId
    );
  },

  /** Retrieves the user's git identity (name + email). */
  getGitConfig(userId: number): UserGitConfig | undefined {
    const db = getConnection();
    return db
      .prepare('SELECT git_name, git_email FROM users WHERE id = ?')
      .get(userId) as UserGitConfig | undefined;
  },

  /** Marks onboarding as complete for the given user. */
  completeOnboarding(userId: number): void {
    const db = getConnection();
    db.prepare(
      'UPDATE users SET has_completed_onboarding = 1 WHERE id = ?'
    ).run(userId);
  },

  /** Returns true if the user has finished the onboarding flow. */
  hasCompletedOnboarding(userId: number): boolean {
    const db = getConnection();
    const row = db
      .prepare('SELECT has_completed_onboarding FROM users WHERE id = ?')
      .get(userId) as { has_completed_onboarding: number } | undefined;
    return row?.has_completed_onboarding === 1;
  },

  // -------------------------------------------------------------------------
  // Shared-instance accounts (GOAL-067 / MU-03)
  //
  // These reads deliberately do NOT filter `is_active` / `status`: the account
  // service needs the disabled row to answer "disabled" rather than "unknown",
  // and every caller that must deny reads the returned status. The single-user
  // accessors above are untouched, so the default install keeps its behavior.
  // -------------------------------------------------------------------------

  /** Finds an account by username regardless of status (login must see a disabled row). */
  findAccountByUsername(username: string): AccountRow | undefined {
    const db = getConnection();
    return db
      .prepare(ACCOUNT_COLUMNS + ' WHERE username = ?')
      .get(username) as AccountRow | undefined;
  },

  /** Finds an account by id regardless of status. */
  findAccountById(userId: number): AccountRow | undefined {
    const db = getConnection();
    return db
      .prepare(ACCOUNT_COLUMNS + ' WHERE id = ?')
      .get(userId) as AccountRow | undefined;
  },

  /** Every account, oldest first (Owner management listing). */
  listAccounts(): AccountRow[] {
    const db = getConnection();
    return db.prepare(ACCOUNT_COLUMNS + ' ORDER BY id ASC').all() as AccountRow[];
  },

  /** Inserts an active account and returns the stored row (hash only; never the plaintext). */
  createAccount(input: CreateAccountInput): AccountRow {
    const db = getConnection();
    const result = db
      .prepare('INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, ?, ?)')
      .run(input.username, input.passwordHash, input.role, 'active');
    const row = db
      .prepare(ACCOUNT_COLUMNS + ' WHERE id = ?')
      .get(Number(result.lastInsertRowid)) as AccountRow | undefined;
    if (row === undefined) throw new Error('createAccount: inserted row not found');
    return row;
  },

  /** Changes the role. Returns false when no row matched. */
  updateAccountRole(userId: number, role: AccountRole): boolean {
    const db = getConnection();
    return db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId).changes > 0;
  },

  /**
   * Sets lifecycle status and mirrors it onto `is_active`, so the legacy
   * single-user readers (which filter `is_active = 1`) and the shared-instance
   * account service agree on a disabled account.
   */
  updateAccountStatus(userId: number, status: AccountStatus): boolean {
    const db = getConnection();
    const isActive = status === 'active' ? 1 : 0;
    return db
      .prepare('UPDATE users SET status = ?, is_active = ? WHERE id = ?')
      .run(status, isActive, userId).changes > 0;
  },

  /**
   * Writes a new password hash and invalidates every session in the SAME statement:
   * no failure can leave a changed hash accepted by an old cookie. Returns the version.
   */
  changePassword(userId: number, passwordHash: string): { sessionVersion: number } {
    const db = getConnection();
    db.prepare('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?')
      .run(passwordHash, userId);
    const row = db.prepare('SELECT session_version FROM users WHERE id = ?').get(userId) as { session_version: number } | undefined;
    return { sessionVersion: row?.session_version ?? 0 };
  },

  /**
   * Invalidates every outstanding session cookie for the user by bumping
   * `session_version`; a signed cookie carries the version it was minted with.
   * Returns the new version.
   */
  bumpSessionVersion(userId: number): number {
    const db = getConnection();
    db.prepare('UPDATE users SET session_version = session_version + 1 WHERE id = ?').run(userId);
    const row = db
      .prepare('SELECT session_version FROM users WHERE id = ?')
      .get(userId) as { session_version: number } | undefined;
    return row?.session_version ?? 0;
  },
};

