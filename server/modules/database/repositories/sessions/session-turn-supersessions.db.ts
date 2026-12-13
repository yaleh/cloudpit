import { getConnection } from '@/modules/database/core/index.js';

/**
 * The explicit-intent ledger behind a provider's read-side supersession.
 *
 * WHY ITS OWN FILE. The row is written by the transport when a `chat.edit-send`
 * replacement run finishes, and read by the CodeBuddy history reader on every
 * fetch. Burying it in `sessions.db.ts` would grow that already ratcheted file
 * with a second table's vocabulary; the table is a leaf (no foreign key, no
 * index beyond its primary key), so it gets its own surface.
 *
 * WHAT IT RECORDS, AND WHAT IT DOES NOT. A row means "the user explicitly chose
 * to replace this prompt through the edit action, and the replacement run
 * finished". It is evidence of intent, not an inference: nothing derives it from
 * text similarity, and a plain `chat.send` after an abort never writes it. The
 * reader therefore only hides superseded rows when this ledger says so.
 */

/** The table this surface owns. Shared with the migration that creates it. */
export const SESSION_TURN_SUPERSESSIONS_TABLE_NAME = 'session_turn_supersessions';

/**
 * `(session_id, superseded_user_row_id)` is the primary key on purpose: one
 * explicit replacement of one prompt is one row, however many times the same
 * edit is repeated.
 */
export const SESSION_TURN_SUPERSESSIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS ${SESSION_TURN_SUPERSESSIONS_TABLE_NAME} (
    session_id TEXT NOT NULL,
    superseded_user_row_id TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (session_id, superseded_user_row_id)
);
`;

/** The one row this surface stores. */
export type SessionTurnSupersessionRow = {
  session_id: string;
  superseded_user_row_id: string;
  created_at: string;
};

/**
 * Applies the ledger to a raw transcript row list.
 *
 * A named row was replaced through the user's own edit action; it and every row
 * up to the next user turn are no longer part of the live conversation, even
 * though the file still holds them. The next user turn must exist — a
 * replacement that never started produced none, and hiding the old turn then
 * would erase history nobody replaced. Nothing is inferred from text: without a
 * ledger row a plain resend after an abort is two turns. Pure, reads no DB.
 */
export function projectSupersededTranscriptRows<Row extends Record<string, unknown>>(
  rows: readonly Row[],
  supersededUserRowIds: readonly string[],
): Row[] {
  const dropped = new Set<number>();
  for (const id of supersededUserRowIds) {
    const start = rows.findIndex(
      (row) => row.type === 'message' && row.role === 'user' && row.id === id,
    );
    const next = rows.findIndex(
      (row, index) => index > start && row.type === 'message' && row.role === 'user',
    );
    if (start < 0 || next < 0) {
      continue;
    }
    for (let index = start; index < next; index += 1) {
      dropped.add(index);
    }
  }
  return dropped.size === 0 ? [...rows] : rows.filter((_, index) => !dropped.has(index));
}

export type RecordSessionTurnSupersessionInput = {
  sessionId: string;
  /** The user row of the transcript that the explicit edit replaced. */
  supersededUserRowId: string;
};

type Database = ReturnType<typeof getConnection>;

/**
 * Whether the table exists yet.
 *
 * The history reader can be pointed at a transcript before
 * `initializeDatabase()` has run (a criterion reading a bare JSONL fixture, for
 * instance). A missing table simply means "no explicit supersession"; it must
 * never turn a history fetch into a failure.
 */
function tableExists(db: Database): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(SESSION_TURN_SUPERSESSIONS_TABLE_NAME),
  );
}

export const sessionTurnSupersessionsDb = {
  /**
   * Records one explicit replacement. Idempotent: repeating the same edit
   * (same session, same replaced prompt) leaves exactly one row.
   */
  record(input: RecordSessionTurnSupersessionInput): void {
    const sessionId = input.sessionId.trim();
    const supersededUserRowId = input.supersededUserRowId.trim();
    if (!sessionId || !supersededUserRowId) {
      return;
    }
    getConnection()
      .prepare(
        `INSERT INTO ${SESSION_TURN_SUPERSESSIONS_TABLE_NAME} (
           session_id, superseded_user_row_id
         ) VALUES (?, ?)
         ON CONFLICT(session_id, superseded_user_row_id) DO NOTHING`,
      )
      .run(sessionId, supersededUserRowId);
  },

  /** Every explicit replacement recorded for one session, oldest first. */
  listBySession(sessionId: string): SessionTurnSupersessionRow[] {
    const db = getConnection();
    if (!tableExists(db)) {
      return [];
    }
    return db
      .prepare(
        `SELECT session_id, superseded_user_row_id, created_at
         FROM ${SESSION_TURN_SUPERSESSIONS_TABLE_NAME}
         WHERE session_id = ?
         ORDER BY created_at, superseded_user_row_id`,
      )
      .all(sessionId) as SessionTurnSupersessionRow[];
  },

  /** The replaced user-row ids the read-side projection consumes. */
  listSupersededUserRowIds(sessionId: string): string[] {
    return this.listBySession(sessionId).map((row) => row.superseded_user_row_id);
  },

  /** Removes every explicit replacement recorded for one session. */
  deleteBySession(sessionId: string): void {
    const db = getConnection();
    if (!tableExists(db)) {
      return;
    }
    db.prepare(
      `DELETE FROM ${SESSION_TURN_SUPERSESSIONS_TABLE_NAME} WHERE session_id = ?`,
    ).run(sessionId);
  },
};
