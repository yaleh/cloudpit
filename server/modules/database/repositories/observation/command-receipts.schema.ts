/**
 * The durable command-receipt tables (GOAL-071 / AC-548).
 *
 * This module is DELIBERATELY dependency-free: no imports, only SQL string constants.
 * `server/modules/database/init-db.ts` applies `COMMAND_RECEIPTS_SCHEMA_SQL` beside
 * `INIT_SCHEMA_SQL` on every boot, so a fresh database gains the tables through the same
 * shipped initializer that creates every other table. The schema criterion
 * (`scripts/check-command-receipt-schema.mjs`) imports THIS module through `tsx` and
 * drives the exact DDL and sweep statement below against a real temporary SQLite file,
 * so the check cannot pass against a hand-copied second schema.
 *
 * WHAT IS NOT STORED. A receipt is evidence POINTERS plus command identity — never a
 * prompt, assistant text, tool output or transcript body. `command_receipts` carries the
 * five identifiers, the current state, the target session, the boots/timestamps that make
 * retention bounded, and the explicit restart-adjudication reason/ref. The append-only
 * `command_receipt_transitions` log records (from, to, evidence kind/ref, provider message)
 * with `UNIQUE(command_id, to_state)`, which is what makes a duplicate terminal write a
 * no-op instead of a second terminal row.
 */

/** One row per command: current identity + state, bounded retention, adjudication evidence. */
export const COMMAND_RECEIPTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS command_receipts (
    command_id TEXT PRIMARY KEY NOT NULL,
    client_correlation_id TEXT,
    delivery_id TEXT,
    run_id TEXT,
    provider_message_id TEXT,
    state TEXT NOT NULL,
    target_session_id TEXT,
    boot_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    retain_until INTEGER NOT NULL,
    adjudication_reason TEXT,
    adjudication_evidence_ref TEXT,
    CHECK (state IN ('accepted', 'dispatching', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown')),
    CHECK (client_correlation_id IS NULL OR client_correlation_id <> command_id),
    CHECK (delivery_id IS NULL OR delivery_id <> command_id),
    CHECK (run_id IS NULL OR run_id <> command_id),
    CHECK (provider_message_id IS NULL OR provider_message_id <> command_id),
    CHECK (client_correlation_id IS NULL OR delivery_id IS NULL OR client_correlation_id <> delivery_id),
    CHECK (client_correlation_id IS NULL OR run_id IS NULL OR client_correlation_id <> run_id),
    CHECK (client_correlation_id IS NULL OR provider_message_id IS NULL OR client_correlation_id <> provider_message_id),
    CHECK (delivery_id IS NULL OR run_id IS NULL OR delivery_id <> run_id),
    CHECK (delivery_id IS NULL OR provider_message_id IS NULL OR delivery_id <> provider_message_id),
    CHECK (run_id IS NULL OR provider_message_id IS NULL OR run_id <> provider_message_id)
);
CREATE INDEX IF NOT EXISTS idx_command_receipts_state ON command_receipts(state);
CREATE INDEX IF NOT EXISTS idx_command_receipts_retain_until ON command_receipts(retain_until);
`;

/**
 * Append-only transition log. `to_state` is unique per command: every stage of a command's
 * life is entered at most once, so a duplicate terminal write is discarded by
 * `INSERT OR IGNORE` and the history never grows a second terminal row.
 */
export const COMMAND_RECEIPT_TRANSITIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS command_receipt_transitions (
    command_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    from_state TEXT,
    to_state TEXT NOT NULL,
    evidence_kind TEXT NOT NULL,
    evidence_ref TEXT NOT NULL,
    provider_message_id TEXT,
    at INTEGER NOT NULL,
    PRIMARY KEY (command_id, seq),
    UNIQUE (command_id, to_state),
    FOREIGN KEY (command_id) REFERENCES command_receipts(command_id) ON DELETE CASCADE,
    CHECK (from_state IS NULL OR from_state IN ('accepted', 'dispatching', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown')),
    CHECK (to_state IN ('accepted', 'dispatching', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown')),
    CHECK (evidence_kind IN ('cloudpit-local', 'provider-observed', 'restart-adjudication'))
);
`;

/** The exact DDL the shipped initializer applies; the checker executes this verbatim. */
export const COMMAND_RECEIPTS_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
${COMMAND_RECEIPTS_TABLE_SCHEMA_SQL}
${COMMAND_RECEIPT_TRANSITIONS_TABLE_SCHEMA_SQL}
`;

/**
 * The retention bound: a receipt is swept once `retain_until` is strictly before the
 * sweep instant. Strict `<` keeps a receipt exactly on the boundary, matching the
 * audit-log retention rule. Shared with the SQLite repository so the criterion and the
 * shipped sweep cannot diverge.
 */
export const COMMAND_RECEIPT_SWEEP_SQL = `
DELETE FROM command_receipts WHERE retain_until < ?
`;
