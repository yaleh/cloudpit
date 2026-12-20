/**
 * Persistence for one-time browser-session handoff grants
 * (gap-shared-instance-headless-browser-session).
 *
 * A row holds only the SHA-256 hash of the ticket, the account it was issued to
 * and the account facts at issue time (`role`, `session_version`). The plaintext
 * ticket exists only in the issuing response and the private 0600 file the caller
 * writes it to. `expires_at` / `created_at` / `consumed_at` / `revoked_at` are
 * integer epoch milliseconds.
 *
 * `consume` and `revoke` are single conditional UPDATEs, so the database decides
 * first-use / revocation exactly once even when two exchanges race; the caller
 * only has to believe a `true` answer. The store is the storage primitive: TTL,
 * account re-read and cookie issuance belong to `browser-session-handoff.ts`.
 */

import { getConnection } from '@/modules/database/index.js';

/** A stored grant exactly as it comes back from SQLite (snake_case columns). */
export type BrowserSessionGrantRow = {
  id: number;
  user_id: number;
  token_hash: string;
  role: string;
  session_version: number;
  session_ttl_ms: number;
  expires_at: number;
  created_at: number;
  consumed_at: number | null;
  revoked_at: number | null;
};

export type InsertBrowserSessionGrantInput = {
  userId: number;
  tokenHash: string;
  role: string;
  sessionVersion: number;
  sessionTtlMs: number;
  expiresAt: number;
  createdAt: number;
};

/** The port the handoff service resolves and consumes grants through. */
export type BrowserSessionGrantStore = {
  insert(input: InsertBrowserSessionGrantInput): number;
  findById(id: number): BrowserSessionGrantRow | undefined;
  findByHash(tokenHash: string): BrowserSessionGrantRow | undefined;
  /** Marks an unused, unrevoked grant consumed; true only for the one winning call. */
  consume(id: number, consumedAt: number): boolean;
  /** Marks a grant revoked; true when this call changed a still-live row. */
  revoke(id: number, revokedAt: number): boolean;
};

const GRANT_COLUMNS =
  'id, user_id, token_hash, role, session_version, session_ttl_ms, expires_at, created_at, consumed_at, revoked_at';

export const sharedInstanceBrowserSessionGrantsDb: BrowserSessionGrantStore = {
  insert(input: InsertBrowserSessionGrantInput): number {
    const result = getConnection()
      .prepare(
        `INSERT INTO shared_instance_browser_session_grants
           (user_id, token_hash, role, session_version, session_ttl_ms, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.userId,
        input.tokenHash,
        input.role,
        input.sessionVersion,
        input.sessionTtlMs,
        input.expiresAt,
        input.createdAt,
      );
    return Number(result.lastInsertRowid);
  },

  findById(id: number): BrowserSessionGrantRow | undefined {
    return getConnection()
      .prepare(`SELECT ${GRANT_COLUMNS} FROM shared_instance_browser_session_grants WHERE id = ?`)
      .get(id) as BrowserSessionGrantRow | undefined;
  },

  findByHash(tokenHash: string): BrowserSessionGrantRow | undefined {
    return getConnection()
      .prepare(`SELECT ${GRANT_COLUMNS} FROM shared_instance_browser_session_grants WHERE token_hash = ?`)
      .get(tokenHash) as BrowserSessionGrantRow | undefined;
  },

  consume(id: number, consumedAt: number): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE shared_instance_browser_session_grants
            SET consumed_at = ?
          WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL`,
      )
      .run(consumedAt, id);
    return result.changes > 0;
  },

  revoke(id: number, revokedAt: number): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE shared_instance_browser_session_grants
            SET revoked_at = ?
          WHERE id = ? AND revoked_at IS NULL`,
      )
      .run(revokedAt, id);
    return result.changes > 0;
  },
};
