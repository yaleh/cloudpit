import type { Database } from 'better-sqlite3';

/**
 * The resident-only hygiene rules for DSH session rows.
 *
 * DSH's provider capabilities declare `lifecycleModes: ['resident']` and its
 * per-run runtime facet refuses every turn with `DSH_RESIDENT_ONLY`, so a
 * stored `per-run` row, or a row whose `provider_session_id` is merely the app
 * session id with no journal, describes a session the runtime cannot serve.
 * Those rows are residues of earlier milestones and failed starts. This module
 * owns the one-time clean-up, the assertion a reader (and the negative control)
 * uses to prove the table is clean, and the creation guard that keeps new rows
 * from re-entering the same state.
 *
 * It is a leaf: only the `better-sqlite3` type is imported, so both the
 * migration runner and `sessions.db.ts` can use it without adding an import
 * edge to the database module's graph.
 */

/** The one lifecycle mode the DSH resident ACP host implements. */
export const DSH_LIFECYCLE_MODE = 'resident';

/** A tagged refusal from the creation guard, so callers can tell it from an SQL failure. */
function dshGuardError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/** One row that contradicts the resident-only declaration. */
export type DshResidualRow = {
  sessionId: string;
  providerSessionId: string | null;
  lifecycleMode: string | null;
  jsonlPath: string | null;
};

/**
 * The residual-row predicate, shared by the audit and the clean-up so the two
 * cannot drift apart.
 *
 * Two kinds of residue are named, exactly as the task does:
 *
 * - a row whose `provider_session_id` is its own app session id and which has
 *   no journal — a failed start's shell that only the DB remembers;
 * - a row stored as `per-run`, which the DSH runtime refuses to dispatch.
 */
const RESIDUAL_WHERE = `
  provider = 'dsh'
  AND (
    (provider_session_id IS NOT NULL AND provider_session_id = session_id AND jsonl_path IS NULL)
    OR lifecycle_mode IS NULL
    OR lifecycle_mode <> '${DSH_LIFECYCLE_MODE}'
  )`;

function readResidualRows(db: Database): DshResidualRow[] {
  const rows = db
    .prepare(
      `SELECT session_id, provider_session_id, lifecycle_mode, jsonl_path
       FROM sessions
       WHERE ${RESIDUAL_WHERE}
       ORDER BY session_id`,
    )
    .all() as Array<{
      session_id: string;
      provider_session_id: string | null;
      lifecycle_mode: string | null;
      jsonl_path: string | null;
    }>;
  return rows.map((row) => ({
    sessionId: row.session_id,
    providerSessionId: row.provider_session_id,
    lifecycleMode: row.lifecycle_mode,
    jsonlPath: row.jsonl_path,
  }));
}

/**
 * The guard assertion: the table is clean exactly when no row matches the
 * residual predicate.
 *
 * `ok` is a reading of the table, not a claim that the migration ran: a row
 * restored by hand (the negative control) makes it red again, which is what
 * makes it a guard rather than a one-shot report.
 */
export function auditDshSessionHygiene(db: Database): { ok: boolean; residual: DshResidualRow[] } {
  const residual = readResidualRows(db);
  return { ok: residual.length === 0, residual };
}

/**
 * Removes the journalless app-id shells and moves journalled rows onto
 * `resident`.
 *
 * A shell with no journal can never produce history or resume a thread — it is
 * a row only the sidebar can see — so it is deleted. A row with a real journal
 * is kept: its conversation is the user's, and the only defect is the stored
 * lifecycle mode, which is corrected in place. The transaction means a reader
 * never observes the shell half-removed or the mode half-corrected.
 */
export function cleanDshResidentOnlySessions(db: Database): {
  ghostsRemoved: number;
  lifecyclesCorrected: number;
} {
  return db.transaction(() => {
    const ghosts = db
      .prepare(
        `DELETE FROM sessions
         WHERE provider = 'dsh'
           AND provider_session_id IS NOT NULL
           AND provider_session_id = session_id
           AND jsonl_path IS NULL`,
      )
      .run();
    const corrected = db
      .prepare(
        `UPDATE sessions SET lifecycle_mode = '${DSH_LIFECYCLE_MODE}'
         WHERE provider = 'dsh'
           AND (lifecycle_mode IS NULL OR lifecycle_mode <> '${DSH_LIFECYCLE_MODE}')`,
      )
      .run();

    if (ghosts.changes > 0 || corrected.changes > 0) {
      console.log(
        `Running migration: DSH resident-only hygiene removed ${ghosts.changes} journalless residual session(s) `
        + `and corrected ${corrected.changes} lifecycle mode(s)`,
      );
    }
    return { ghostsRemoved: ghosts.changes, lifecyclesCorrected: corrected.changes };
  })();
}

/**
 * The lifecycle mode a new DSH row must be written with.
 *
 * Non-DSH providers are untouched (`null` means "no preference stated", which
 * keeps the column's DB default). DSH is resident-only: a creator that states
 * no mode gets `resident` instead of the column default `per-run`, and a
 * creator that asks for another mode is corrected to `resident` with a warning
 * — the reading the task asks for. `sessionsService.createAppSession` already
 * refuses an explicit unsupported mode before it reaches here; this is the
 * repository-level backstop for every other creation path (discovery, forks).
 */
export function resolveDshCreateLifecycleMode(
  provider: string,
  requested: string | null | undefined,
): string | null {
  if (provider !== 'dsh') {
    return requested ?? null;
  }
  if (requested !== undefined && requested !== null && requested !== DSH_LIFECYCLE_MODE) {
    console.warn('[DSH hygiene] corrected a DSH session row to resident', {
      requested,
      correctedTo: DSH_LIFECYCLE_MODE,
    });
  }
  return DSH_LIFECYCLE_MODE;
}

/**
 * The creation guard for a DSH row discovered from the provider side.
 *
 * Discovery has no app-facing call to validate, so the facts that keep the row
 * out of the residue shape are required here:
 *
 * - the provider's own conversation id, because a row without it has nothing to
 *   resume;
 * - either an owner or a journal. An ownerless row keys itself by the provider
 *   id (the app id is never minted), so an ownerless row *without* a journal is
 *   exactly the ghost the clean-up deletes: it can never serve history and only
 *   the sidebar can see it. An ownerless row that does carry its journal is the
 *   legitimate legacy discovery shape and stays createable.
 *
 * Every refusal is tagged so a caller can tell a guard from an SQL failure.
 */
export function assertDshDiscoveryCreate(input: {
  provider: string;
  providerSessionId: string | null | undefined;
  ownerUserId?: number | null;
  jsonlPath?: string | null;
}): void {
  if (input.provider !== 'dsh') {
    return;
  }
  if (!input.providerSessionId || input.providerSessionId.trim() === '') {
    throw dshGuardError(
      'DSH_PROVIDER_SESSION_ID_REQUIRED',
      'DSH discovery rows require the ACP provider session id; a row without it has no conversation to resume.',
    );
  }
  const hasOwner = typeof input.ownerUserId === 'number'
    && Number.isSafeInteger(input.ownerUserId)
    && input.ownerUserId > 0;
  const hasJournal = typeof input.jsonlPath === 'string' && input.jsonlPath.trim() !== '';
  if (!hasOwner && !hasJournal) {
    throw dshGuardError(
      'DSH_GHOST_ROW_REFUSED',
      'A DSH discovery row with neither an owner nor a journal is a ghost: '
      + 'it would key itself by the provider id and can never serve history or resume.',
    );
  }
}

/**
 * The creation guard for a DSH row that claims a provider conversation.
 *
 * A fork writes both ids at once, so the pair is checkable: the provider id
 * must be present and must not be the app id. That equality is exactly the
 * shape the clean-up removes, and refusing it here keeps the residue from
 * coming back through the only creation path that writes both columns.
 */
export function assertDshProviderBinding(input: {
  provider: string;
  sessionId: string;
  providerSessionId: string | null | undefined;
}): void {
  if (input.provider !== 'dsh') {
    return;
  }
  if (!input.providerSessionId || input.providerSessionId.trim() === '') {
    throw dshGuardError(
      'DSH_PROVIDER_SESSION_ID_REQUIRED',
      'A DSH session row that records a provider conversation needs the ACP provider session id.',
    );
  }
  if (input.providerSessionId === input.sessionId) {
    throw dshGuardError(
      'DSH_SELF_BINDING_REFUSED',
      'Refusing a DSH provider binding that repeats the app session id; '
      + 'the ACP conversation id is provider-generated and must differ.',
    );
  }
}
