import { getConnection } from '@/modules/database/core/index.js';

/**
 * The agy service-profile binding column's read/write surface.
 *
 * WHY ITS OWN FILE. `sessions.db.ts` is over the size ratchet's pin and may only
 * shrink, so a new column's write path does not belong there. This sibling
 * speaks only the one column (`service_profile_id`) plus the model it is paired
 * with — deliberately NOT the Codex `model_provider_id` column, which is a
 * different binding contract.
 *
 * The column is added by `runMigrations` (`ensureColumns`), not by the schema
 * literal, because an existing install has to gain it in place. A reader must
 * therefore run after `initializeDatabase()`; every caller in the server does.
 *
 * The pair is written together on purpose: a session's model and the profile it
 * was selected under are one stored fact. A rebind that changed only the profile
 * would leave the old model naming a catalog that no longer offers it.
 */

/** The one row this surface reads. */
export type SessionProfileBindingRow = {
  provider: string;
  model: string | null;
  service_profile_id: string | null;
};

export const sessionProfileBindingDb = {
  /**
   * The model and profile one session row records, or null when no row exists.
   *
   * This is the restore read: it answers from the row alone, so reordering the
   * service profiles in Settings cannot change what an existing session resolves
   * to.
   */
  read(sessionId: string): SessionProfileBindingRow | null {
    const row = getConnection()
      .prepare(
        `SELECT provider, model, service_profile_id
         FROM sessions
         WHERE session_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(sessionId) as SessionProfileBindingRow | undefined;
    return row ?? null;
  },

  /**
   * Writes the model + profile pair on an existing row.
   *
   * Returns false when no session row matched, which is the ordinary "the
   * session gateway has not allocated this id yet" answer rather than an error.
   */
  write(
    sessionId: string,
    binding: { model: string; serviceProfileId: string },
  ): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE sessions
         SET model = ?, service_profile_id = ?, updated_at = CURRENT_TIMESTAMP
         WHERE session_id = ?`,
      )
      .run(binding.model, binding.serviceProfileId, sessionId);
    return result.changes > 0;
  },
};
