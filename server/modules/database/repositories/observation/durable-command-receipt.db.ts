/**
 * SQLite persistence for durable command receipts (GOAL-071 / AC-548).
 *
 * The repository owns SQL only: one `command_receipts` row per command plus its append-only
 * `command_receipt_transitions` history. It validates nothing about the command state machine
 * (the command-receipts module does that before calling here), stores no prompt/transcript
 * payload, and never invents a provider fact. `at`/`retain_until` are epoch milliseconds, like
 * the observation tables, so an injected clock is the only clock.
 *
 * Consumers: `server/modules/command-receipts/durable-command-receipt-repository.ts` through the
 * observation subpackage barrel. The table shapes stay private to the database module.
 */
import { getConnection } from '@/modules/database/core/index.js';
import { COMMAND_RECEIPT_SWEEP_SQL } from '@/modules/database/repositories/observation/command-receipts.schema.js';

/** One `command_receipts` row exactly as stored. */
export type CommandReceiptRow = {
  command_id: string;
  client_correlation_id: string | null;
  delivery_id: string | null;
  run_id: string | null;
  provider_message_id: string | null;
  state: string;
  target_session_id: string | null;
  boot_id: string;
  created_at: number;
  updated_at: number;
  retain_until: number;
  adjudication_reason: string | null;
  adjudication_evidence_ref: string | null;
};

/** One `command_receipt_transitions` row exactly as stored. */
export type CommandReceiptTransitionRow = {
  command_id: string;
  seq: number;
  from_state: string | null;
  to_state: string;
  evidence_kind: string;
  evidence_ref: string;
  provider_message_id: string | null;
  at: number;
};

/** The identity/state columns a transition rewrites on the receipt row. */
export type CommandReceiptSnapshot = {
  state: string;
  clientCorrelationId: string | null;
  deliveryId: string | null;
  runId: string | null;
  providerMessageId: string | null;
  targetSessionId: string | null;
  updatedAt: number;
  adjudicationReason: string | null;
  adjudicationEvidenceRef: string | null;
};

export type InsertAcceptedCommandReceiptInput = {
  commandId: string;
  clientCorrelationId: string | null;
  state: string;
  bootId: string;
  createdAt: number;
  updatedAt: number;
  retainUntil: number;
  evidenceKind: string;
  evidenceRef: string;
  at: number;
};

export type AppendCommandReceiptTransitionInput = {
  commandId: string;
  seq: number;
  fromState: string | null;
  toState: string;
  evidenceKind: string;
  evidenceRef: string;
  providerMessageId: string | null;
  at: number;
  snapshot: CommandReceiptSnapshot;
};

const RECEIPT_COLUMNS =
  'command_id, client_correlation_id, delivery_id, run_id, provider_message_id, state, ' +
  'target_session_id, boot_id, created_at, updated_at, retain_until, adjudication_reason, adjudication_evidence_ref';
const TRANSITION_COLUMNS =
  'command_id, seq, from_state, to_state, evidence_kind, evidence_ref, provider_message_id, at';

const NON_TERMINAL_PREDICATE = "state NOT IN ('succeeded', 'failed', 'cancelled', 'unknown')";

export const durableCommandReceiptDb = {
  /** Writes the accepting receipt and its seq-0 `accepted` transition atomically. */
  insertAccepted(input: InsertAcceptedCommandReceiptInput): void {
    const db = getConnection();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO command_receipts
           (command_id, client_correlation_id, delivery_id, run_id, provider_message_id, state,
            target_session_id, boot_id, created_at, updated_at, retain_until, adjudication_reason,
            adjudication_evidence_ref)
         VALUES (?, ?, NULL, NULL, NULL, ?, NULL, ?, ?, ?, ?, NULL, NULL)`,
      ).run(
        input.commandId,
        input.clientCorrelationId,
        input.state,
        input.bootId,
        input.createdAt,
        input.updatedAt,
        input.retainUntil,
      );
      db.prepare(
        `INSERT INTO command_receipt_transitions
           (command_id, seq, from_state, to_state, evidence_kind, evidence_ref, provider_message_id, at)
         VALUES (?, 0, NULL, ?, ?, ?, NULL, ?)`,
      ).run(input.commandId, input.state, input.evidenceKind, input.evidenceRef, input.at);
    })();
  },

  /** The receipt row for `commandId`, or null. */
  readReceiptRow(commandId: string): CommandReceiptRow | null {
    const row = getConnection()
      .prepare(`SELECT ${RECEIPT_COLUMNS} FROM command_receipts WHERE command_id = ?`)
      .get(commandId) as CommandReceiptRow | undefined;
    return row ?? null;
  },

  /** The full transition history, oldest first. */
  readTransitions(commandId: string): CommandReceiptTransitionRow[] {
    return getConnection()
      .prepare(`SELECT ${TRANSITION_COLUMNS} FROM command_receipt_transitions WHERE command_id = ? ORDER BY seq ASC`)
      .all(commandId) as CommandReceiptTransitionRow[];
  },

  /** Every receipt that is not yet terminal — the next boot's adjudication set. */
  listNonTerminalReceipts(): CommandReceiptRow[] {
    return getConnection()
      .prepare(`SELECT ${RECEIPT_COLUMNS} FROM command_receipts WHERE ${NON_TERMINAL_PREDICATE} ORDER BY created_at ASC, command_id ASC`)
      .all() as CommandReceiptRow[];
  },

  /**
   * Appends one transition and rewrites the receipt snapshot atomically. Returns false when
   * `(command_id, to_state)` already exists — the duplicate terminal is idempotent and the
   * history does not grow.
   */
  appendTransition(input: AppendCommandReceiptTransitionInput): boolean {
    const db = getConnection();
    return db.transaction(() => {
      const inserted = db.prepare(
        `INSERT OR IGNORE INTO command_receipt_transitions
           (command_id, seq, from_state, to_state, evidence_kind, evidence_ref, provider_message_id, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.commandId,
        input.seq,
        input.fromState,
        input.toState,
        input.evidenceKind,
        input.evidenceRef,
        input.providerMessageId,
        input.at,
      );
      if (inserted.changes === 0) return false;
      const { snapshot } = input;
      db.prepare(
        `UPDATE command_receipts
            SET state = ?, client_correlation_id = ?, delivery_id = ?, run_id = ?,
                provider_message_id = ?, target_session_id = ?, updated_at = ?,
                adjudication_reason = ?, adjudication_evidence_ref = ?
          WHERE command_id = ?`,
      ).run(
        snapshot.state,
        snapshot.clientCorrelationId,
        snapshot.deliveryId,
        snapshot.runId,
        snapshot.providerMessageId,
        snapshot.targetSessionId,
        snapshot.updatedAt,
        snapshot.adjudicationReason,
        snapshot.adjudicationEvidenceRef,
        input.commandId,
      );
      return true;
    })();
  },

  /** Deletes receipts whose `retain_until` is strictly before `atMs`; cascades their history. */
  sweepExpired(atMs: number): number {
    return getConnection().prepare(COMMAND_RECEIPT_SWEEP_SQL).run(atMs).changes;
  },

  countReceipts(): number {
    const row = getConnection().prepare('SELECT COUNT(*) AS count FROM command_receipts').get() as { count: number };
    return row.count;
  },

  /** The earliest `created_at` (accept instant, epoch ms) across all receipts, or null when empty. */
  oldestCreatedAt(): number | null {
    const row = getConnection()
      .prepare('SELECT MIN(created_at) AS oldest FROM command_receipts')
      .get() as { oldest: number | null };
    return row.oldest;
  },

  countTransitions(commandId: string): number {
    const row = getConnection()
      .prepare('SELECT COUNT(*) AS count FROM command_receipt_transitions WHERE command_id = ?')
      .get(commandId) as { count: number };
    return row.count;
  },
};
