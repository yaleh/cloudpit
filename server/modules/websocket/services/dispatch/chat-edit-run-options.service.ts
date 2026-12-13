import { sessionsDb } from '@/modules/database/index.js';
import type { AnyRecord } from '@/shared/types.js';

/**
 * Re-applies a session's saved model/effort/mode to a replacement run.
 *
 * A provider that rewrites its own storage before the run (agy) is loaded
 * fresh, and its `session/load` answers the provider's own default — agy
 * reports `qwen` — not the model the conversation was saved with. The
 * server-side session row is the authority for the restore, so the replacement
 * turn cannot depend on whatever a browser happened to have selected.
 *
 * Kept as a leaf so the edit-preparation service stays under its line ceiling;
 * it owns no orchestration, only the read-and-copy of three saved fields.
 */
export function applySavedTurnOptions(sessionId: string, options: AnyRecord): AnyRecord {
  const row = sessionsDb.getSessionById(sessionId);
  if (!row) {
    return options;
  }
  if (row.model) {
    options.model = row.model;
  }
  if (row.effort) {
    options.effort = row.effort;
  }
  if (row.permission_mode) {
    options.permissionMode = row.permission_mode;
  }
  return options;
}
