import { getConnection } from '@/modules/database/core/index.js';

/**
 * The read/write surface for the agy edit-fork projection source.
 *
 * WHY ITS OWN FILE. The row is written by `providerSessionBindingDb` inside the
 * very transaction that retires the old provider session and moves the binding;
 * a helper owned by `session-binding.db.ts` itself would grow that already
 * ratcheted file with a second table's vocabulary. The table is a leaf: it has
 * no foreign key, no index beyond its primary key, and exactly one reader (the
 * agy transcript reader).
 *
 * The write helper takes the live connection so it can join the binding
 * transaction. The read/delete helpers use the shared connection because their
 * callers (the history reader, the detach path) are not already inside one.
 */

/** The one row this surface stores. */
export type SessionEditForkSourceRow = {
  session_id: string;
  parent_provider_session_id: string;
  parent_jsonl_path: string;
  fork_message_id: string;
  created_at: string;
};

export type WriteSessionEditForkSourceInput = {
  sessionId: string;
  parentProviderSessionId: string;
  parentJsonlPath: string;
  /** The provider step id the fork cut at, e.g. `step-2`. */
  forkMessageId: string;
};

/** The connection type the transactional helper accepts. */
type Database = ReturnType<typeof getConnection>;

/**
 * Whether the table exists yet.
 *
 * A caller can read a transcript before `initializeDatabase()` has run (a
 * criterion that points the reader at a bare JSONL fixture, for instance). The
 * projection simply does not apply then; it must not turn a missing table into
 * a transcript failure.
 */
function tableExists(db: Database): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_edit_fork_sources'")
      .get(),
  );
}

/**
 * Upserts one session's fork source inside the caller's transaction.
 *
 * `ON CONFLICT(session_id)` keeps the table at one row per session: a second
 * fork on the same session replaces the source rather than accumulating, which
 * matches the one-level projection this build supports.
 */
export function writeSessionEditForkSource(
  db: Database,
  input: WriteSessionEditForkSourceInput,
): void {
  db.prepare(
    `INSERT INTO session_edit_fork_sources (
       session_id, parent_provider_session_id, parent_jsonl_path, fork_message_id
     ) VALUES (?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       parent_provider_session_id = excluded.parent_provider_session_id,
       parent_jsonl_path = excluded.parent_jsonl_path,
       fork_message_id = excluded.fork_message_id,
       created_at = CURRENT_TIMESTAMP`,
  ).run(input.sessionId, input.parentProviderSessionId, input.parentJsonlPath, input.forkMessageId);
}

/** Deletes one session's fork source inside the caller's transaction. */
export function deleteSessionEditForkSource(db: Database, sessionId: string): void {
  db.prepare('DELETE FROM session_edit_fork_sources WHERE session_id = ?').run(sessionId);
}

export const sessionEditForkSourcesDb = {
  /**
   * The fork source the history reader projects through, or null when this
   * conversation was not created by an edit fork.
   *
   * A missing table reads as "no fork source" (see {@link tableExists}); any
   * other database error propagates rather than silently dropping the prefix.
   */
  read(sessionId: string): SessionEditForkSourceRow | null {
    const db = getConnection();
    if (!tableExists(db)) {
      return null;
    }
    const row = db
      .prepare(
        `SELECT session_id, parent_provider_session_id, parent_jsonl_path, fork_message_id, created_at
         FROM session_edit_fork_sources
         WHERE session_id = ?
         LIMIT 1`,
      )
      .get(sessionId) as SessionEditForkSourceRow | undefined;
    return row ?? null;
  },

  /** Removes one session's fork source outside a binding transaction. */
  delete(sessionId: string): void {
    const db = getConnection();
    if (!tableExists(db)) {
      return;
    }
    deleteSessionEditForkSource(db, sessionId);
  },
};
