/**
 * The shared-instance approval/operation ledger's SQLite store (GOAL-067 / MU-09).
 *
 * Split from `approval-ledger.ts` so both files stay under the repository's
 * 260-line new-file ceiling. This half owns the row shape, the append-only
 * query surface and the two concurrency guarantees:
 *
 *   · `insert` uses `ON CONFLICT(idempotency_key) DO NOTHING`, so a repeated
 *     submission reads the first row back instead of adding a second;
 *   · the table's `BEFORE UPDATE`/`BEFORE DELETE` triggers (installed by
 *     `schema.ts`) abort, so this port has no mutating verb beyond `insert`.
 *
 * The row stores NO request payload — no tool input, message or answers — only
 * the target id, so an export cannot leak a secret. Consumers: the ledger
 * service in `approval-ledger.ts` and its criteria.
 */

import { getConnection } from '@/modules/database/index.js';

import type { Capability, Role } from './contract.js';

/** The transports that carry an approval decision. */
export const APPROVAL_SURFACES = ['rest', 'ws', 'mcp'] as const;
export type ApprovalSurface = (typeof APPROVAL_SURFACES)[number];

/** What the actor asked for. */
export const APPROVAL_DECISIONS = ['allow', 'deny'] as const;
export type ApprovalDecisionValue = (typeof APPROVAL_DECISIONS)[number];

/** What happened: the first application, a repeat, a gate refusal, or a dead request. */
export const APPROVAL_RESULTS = ['applied', 'idempotent', 'denied', 'expired'] as const;
export type ApprovalResult = (typeof APPROVAL_RESULTS)[number];

/** One durable row, in camelCase. */
export type ApprovalLedgerEntry = {
  readonly id: number;
  readonly at: string;
  readonly actorUserId: string | null;
  readonly actorRole: Role | null;
  readonly capability: Capability | null;
  readonly surface: ApprovalSurface;
  readonly operation: string;
  readonly target: string;
  readonly decision: ApprovalDecisionValue;
  readonly result: ApprovalResult;
  readonly reason: string | null;
  readonly idempotencyKey: string;
};

type ApprovalLedgerRow = {
  id: number;
  at: string;
  actor_user_id: string | null;
  actor_role: Role | null;
  capability: Capability | null;
  surface: ApprovalSurface;
  operation: string;
  target: string;
  decision: ApprovalDecisionValue;
  result: ApprovalResult;
  reason: string | null;
  idempotency_key: string;
};

/** The query an auditor (MU-11) or an export runs. */
export type ApprovalLedgerQuery = {
  readonly actorUserId?: string | null;
  readonly target?: string | null;
  readonly since?: string | null;
  readonly until?: string | null;
  readonly limit?: number;
};

/**
 * The one persistence port; `insert` is the only write verb.
 *
 * `inserted` is the reservation's outcome, not decoration: two processes can
 * both read "no row for this key" and then race the insert, and the loser's
 * `ON CONFLICT DO NOTHING` is a silent no-op. Only the process that really
 * inserted the row may apply the business effect; the loser must report
 * `idempotent` and apply nothing.
 */
export type ApprovalInsertResult = {
  readonly entry: ApprovalLedgerEntry;
  readonly inserted: boolean;
};

export type ApprovalLedgerStore = {
  findByIdempotencyKey(key: string): ApprovalLedgerEntry | null;
  insert(entry: Omit<ApprovalLedgerEntry, 'id'>): ApprovalInsertResult;
  query(filter: ApprovalLedgerQuery): ApprovalLedgerEntry[];
};

const SELECT_COLUMNS = `SELECT id, at, actor_user_id, actor_role, capability, surface, operation,
  target, decision, result, reason, idempotency_key FROM shared_instance_approval_ledger`;

function toEntry(row: ApprovalLedgerRow): ApprovalLedgerEntry {
  return {
    id: row.id,
    at: String(row.at),
    actorUserId: row.actor_user_id,
    actorRole: row.actor_role,
    capability: row.capability,
    surface: row.surface,
    operation: row.operation,
    target: row.target,
    decision: row.decision,
    result: row.result,
    reason: row.reason,
    idempotencyKey: row.idempotency_key,
  };
}

/** The SQLite store over the migrated `shared_instance_approval_ledger` table. */
export function createSqliteApprovalLedgerStore(): ApprovalLedgerStore {
  return {
    findByIdempotencyKey(key) {
      const row = getConnection()
        .prepare(`${SELECT_COLUMNS} WHERE idempotency_key = ?`)
        .get(key) as ApprovalLedgerRow | undefined;
      return row === undefined ? null : toEntry(row);
    },

    insert(entry) {
      const db = getConnection();
      // `ON CONFLICT ... DO NOTHING` is the concurrency guarantee: the winner's
      // row survives and the loser reads it back instead of inserting a second.
      // `changes` says which side of that race this call was on.
      const outcome = db.prepare(
        `INSERT INTO shared_instance_approval_ledger
         (at, actor_user_id, actor_role, capability, surface, operation, target,
          decision, result, reason, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(idempotency_key) DO NOTHING`,
      ).run(
        entry.at,
        entry.actorUserId,
        entry.actorRole,
        entry.capability,
        entry.surface,
        entry.operation,
        entry.target,
        entry.decision,
        entry.result,
        entry.reason,
        entry.idempotencyKey,
      );
      const row = db
        .prepare(`${SELECT_COLUMNS} WHERE idempotency_key = ?`)
        .get(entry.idempotencyKey) as ApprovalLedgerRow;
      return { entry: toEntry(row), inserted: outcome.changes === 1 };
    },

    query(filter) {
      const clauses: string[] = [];
      const values: unknown[] = [];
      if (typeof filter.actorUserId === 'string') {
        clauses.push('actor_user_id = ?');
        values.push(filter.actorUserId);
      }
      if (typeof filter.target === 'string') {
        clauses.push('target = ?');
        values.push(filter.target);
      }
      if (typeof filter.since === 'string') {
        clauses.push('at >= ?');
        values.push(filter.since);
      }
      if (typeof filter.until === 'string') {
        clauses.push('at <= ?');
        values.push(filter.until);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const limit = Number.isSafeInteger(filter.limit) && (filter.limit as number) > 0
        ? ` LIMIT ${Math.floor(filter.limit as number)}`
        : '';
      return (getConnection()
        .prepare(`${SELECT_COLUMNS}${where} ORDER BY id ASC${limit}`)
        .all(...values) as ApprovalLedgerRow[]).map(toEntry);
    },
  };
}
