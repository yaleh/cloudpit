/**
 * GitHub identity mapping + short-lived OAuth attempt store (shared instance).
 *
 * TWO tables, deliberately NOT `user_credentials`:
 *
 *   1. `shared_instance_github_identities` maps `(provider, provider_subject)` to a
 *      local `users.id`. The GitHub numeric user id is the subject; the GitHub
 *      username is a display value only, never an identity key. `UNIQUE(provider,
 *      provider_subject)` is what makes one GitHub subject impossible to attach to
 *      two local accounts; `UNIQUE(user_id, provider)` caps a local account at one
 *      GitHub identity per provider.
 *   2. `shared_instance_oauth_attempts` holds ONE short-lived row per authorization
 *      started (login or bind): the SHA-256 of the `state` (never the plaintext),
 *      the purpose, the local account a bind is for, the PKCE verifier, and an
 *      absolute expiry. `state_hash` is UNIQUE, and consumption is a single
 *      conditional UPDATE, so a state can be redeemed exactly once.
 *
 * The DDL constants are executed by `migrations.ts`; they are exported here so the
 * narrow repository owns its tables rather than widening `schema.ts`'s budget.
 * `CREATE TABLE IF NOT EXISTS` makes a second startup a no-op.
 *
 * NO TOKEN IS STORED. Nothing in either table is a GitHub access token; the token
 * exists only in memory while the callback exchanges the code and reads `/user`.
 */

import { getConnection } from '@/modules/database/core/index.js';

export const SHARED_INSTANCE_GITHUB_IDENTITIES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS shared_instance_github_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  provider_subject TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  provider_username TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(provider, provider_subject),
  UNIQUE(user_id, provider),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_shared_instance_github_identities_user
  ON shared_instance_github_identities(user_id);
`;

export const SHARED_INSTANCE_OAUTH_ATTEMPTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS shared_instance_oauth_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL,
  user_id INTEGER,
  pkce_verifier TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_shared_instance_oauth_attempts_expires
  ON shared_instance_oauth_attempts(expires_at);
`;

/** Both feature tables, in one string so `migrations.ts` executes them together. */
export const SHARED_INSTANCE_GITHUB_TABLES_SCHEMA_SQL =
  SHARED_INSTANCE_GITHUB_IDENTITIES_TABLE_SCHEMA_SQL + SHARED_INSTANCE_OAUTH_ATTEMPTS_TABLE_SCHEMA_SQL;

export type OAuthAttemptPurpose = 'login' | 'bind';

export type GithubIdentityRecord = {
  id: number;
  provider: string;
  provider_subject: string;
  user_id: number;
  provider_username: string;
  created_at: string;
};

export type OAuthAttemptRecord = {
  id: number;
  state_hash: string;
  purpose: string;
  user_id: number | null;
  pkce_verifier: string;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
};

export type CreateIdentityInput = {
  provider: string;
  providerSubject: string;
  userId: number;
  providerUsername: string;
};

export type CreateAttemptInput = {
  stateHash: string;
  purpose: OAuthAttemptPurpose;
  userId: number | null;
  pkceVerifier: string;
  expiresAt: string;
};

const IDENTITY_COLUMNS =
  'SELECT id, provider, provider_subject, user_id, provider_username, created_at FROM shared_instance_github_identities';
const ATTEMPT_COLUMNS =
  'SELECT id, state_hash, purpose, user_id, pkce_verifier, expires_at, consumed_at, created_at FROM shared_instance_oauth_attempts';

/** True for a value SQLite rejected as a UNIQUE violation. */
function isUniqueConstraint(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && String((error as { code: unknown }).code).startsWith('SQLITE_CONSTRAINT');
}

export const githubIdentitiesDb = {
  /** The identity row for a GitHub subject, or undefined when unbound. */
  findByIdentity(provider: string, providerSubject: string): GithubIdentityRecord | undefined {
    return getConnection()
      .prepare(IDENTITY_COLUMNS + ' WHERE provider = ? AND provider_subject = ?')
      .get(provider, providerSubject) as GithubIdentityRecord | undefined;
  },

  /** The identity a local account has bound for a provider, or undefined. */
  findForUser(provider: string, userId: number): GithubIdentityRecord | undefined {
    return getConnection()
      .prepare(IDENTITY_COLUMNS + ' WHERE provider = ? AND user_id = ?')
      .get(provider, userId) as GithubIdentityRecord | undefined;
  },

  /**
   * Inserts a mapping. Returns null when a UNIQUE constraint refuses it (the
   * subject is already bound, or the account already has an identity) — the DB
   * constraint, not a check-then-write, is what guarantees uniqueness.
   */
  createIdentity(input: CreateIdentityInput): GithubIdentityRecord | null {
    const db = getConnection();
    try {
      const result = db
        .prepare('INSERT INTO shared_instance_github_identities (provider, provider_subject, user_id, provider_username) VALUES (?, ?, ?, ?)')
        .run(input.provider, input.providerSubject, input.userId, input.providerUsername);
      return db
        .prepare(IDENTITY_COLUMNS + ' WHERE id = ?')
        .get(Number(result.lastInsertRowid)) as GithubIdentityRecord | undefined ?? null;
    } catch (error) {
      if (isUniqueConstraint(error)) return null;
      throw error;
    }
  },

  /** Removes the account's identity for a provider. Returns true when a row was deleted. */
  deleteForUser(provider: string, userId: number): boolean {
    return getConnection()
      .prepare('DELETE FROM shared_instance_github_identities WHERE provider = ? AND user_id = ?')
      .run(provider, userId).changes > 0;
  },

  /** Records one authorization attempt. */
  createAttempt(input: CreateAttemptInput): void {
    getConnection()
      .prepare('INSERT INTO shared_instance_oauth_attempts (state_hash, purpose, user_id, pkce_verifier, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(input.stateHash, input.purpose, input.userId, input.pkceVerifier, input.expiresAt);
  },

  /**
   * Redeems a state exactly once: the conditional UPDATE only matches a row that is
   * still unconsumed and unexpired. A second call (or an expired row) matches zero
   * rows and returns null; the caller cannot tell an expired state from a replayed
   * or forged one, which is the intended single opaque refusal.
   */
  consumeAttempt(stateHash: string, nowIso: string): OAuthAttemptRecord | null {
    const db = getConnection();
    const result = db
      .prepare('UPDATE shared_instance_oauth_attempts SET consumed_at = ? WHERE state_hash = ? AND consumed_at IS NULL AND expires_at > ?')
      .run(nowIso, stateHash, nowIso);
    if (result.changes !== 1) return null;
    return db
      .prepare(ATTEMPT_COLUMNS + ' WHERE state_hash = ?')
      .get(stateHash) as OAuthAttemptRecord | undefined ?? null;
  },

  /** Deletes consumed and expired attempts; returns how many were removed. */
  purgeAttempts(nowIso: string): number {
    return getConnection()
      .prepare('DELETE FROM shared_instance_oauth_attempts WHERE consumed_at IS NOT NULL OR expires_at <= ?')
      .run(nowIso).changes;
  },
};
