/**
 * AC (MU-09, GOAL-067): the shared-instance approval/operation ledger.
 *
 * Drives the REAL ledger over a REAL migrated SQLite database and pins the
 * properties the task names:
 *
 *   · every row carries actor, role, capability, target, decision, result and a
 *     timestamp, and the table refuses UPDATE/DELETE (append-only);
 *   · one idempotency key decides once — sequential repeats and concurrent
 *     submissions both collapse onto the first row and the second is
 *     `idempotent`;
 *   · a Reader is denied by the ONE gate before any business state is written,
 *     while Writer and Owner decisions are attributed to their role;
 *   · query/export carry no request payload or secret (auditable by MU-11);
 *   · single-user mode writes nothing and applies the decision exactly once.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-ledger-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
process.env.SHARED_INSTANCE = '1';

const { closeConnection, getConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { approvalLedger } = await import('../shared-instance/approval-ledger.js');

const writer = userDb.createAccount({ username: 'writer', passwordHash: 'hash', role: 'writer' });
const reader = userDb.createAccount({ username: 'reader', passwordHash: 'hash', role: 'reader' });
const owner = userDb.createAccount({ username: 'owner', passwordHash: 'hash', role: 'owner' });

function rowCount(): number {
  const row = getConnection()
    .prepare('SELECT COUNT(*) AS count FROM shared_instance_approval_ledger')
    .get() as { count: number };
  return row.count;
}

after(async () => {
  closeConnection();
  delete process.env.SHARED_INSTANCE;
  await rm(tempDirectory, { recursive: true, force: true });
});

test('an approval record carries actor, role, capability, target, decision, result and timestamp', async () => {
  const applied: string[] = [];
  const outcome = await approvalLedger.decide(
    { userId: writer.id, surface: 'rest', target: 'req-fields', idempotencyKey: 'key-fields', decision: 'allow' },
    () => {
      applied.push('applied');
      return 'applied';
    },
  );

  assert.equal(outcome.status, 'applied');
  assert.deepEqual(applied, ['applied']);
  const entry = outcome.entry;
  assert.ok(entry, 'a first decision must return its durable row');
  assert.equal(entry.actorUserId, String(writer.id));
  assert.equal(entry.actorRole, 'writer');
  assert.equal(entry.capability, 'message.write');
  assert.equal(entry.surface, 'rest');
  assert.equal(entry.operation, 'approvals.decide.rest');
  assert.equal(entry.target, 'req-fields');
  assert.equal(entry.decision, 'allow');
  assert.equal(entry.result, 'applied');
  assert.equal(Number.isNaN(Date.parse(entry.at)), false, 'the row must carry a parseable timestamp');
});

test('the ledger is append-only: UPDATE and DELETE are refused by the database', () => {
  const row = approvalLedger.query({ target: 'req-fields' })[0];
  assert.ok(row);
  assert.throws(
    () => getConnection().prepare('UPDATE shared_instance_approval_ledger SET decision = ? WHERE id = ?').run('deny', row.id),
    /append-only/,
  );
  assert.throws(
    () => getConnection().prepare('DELETE FROM shared_instance_approval_ledger WHERE id = ?').run(row.id),
    /append-only/,
  );
  assert.equal(approvalLedger.query({ target: 'req-fields' }).length, 1, 'history survives a refused mutation');
});

test('a repeated idempotency key applies once and returns the idempotent row', async () => {
  let calls = 0;
  const input = {
    userId: writer.id,
    surface: 'ws' as const,
    target: 'req-dup',
    idempotencyKey: 'key-dup',
    decision: 'allow' as const,
  };
  const first = await approvalLedger.decide(input, () => {
    calls += 1;
    return 'applied';
  });
  const second = await approvalLedger.decide(input, () => {
    calls += 1;
    return 'applied';
  });

  assert.equal(first.status, 'applied');
  assert.equal(second.status, 'idempotent');
  assert.equal(calls, 1, 'the second submission must not apply again');
  assert.equal(approvalLedger.query({ target: 'req-dup' }).length, 1);
  assert.equal(second.entry?.id, first.entry?.id);
});

test('two concurrent submissions of one key apply exactly once', async () => {
  let calls = 0;
  const input = {
    userId: writer.id,
    surface: 'mcp' as const,
    target: 'req-race',
    idempotencyKey: 'key-race',
    decision: 'allow' as const,
  };
  const [a, b] = await Promise.all([
    approvalLedger.decide(input, async () => {
      calls += 1;
      return 'applied' as const;
    }),
    approvalLedger.decide(input, async () => {
      calls += 1;
      return 'applied' as const;
    }),
  ]);

  assert.equal(calls, 1, 'only one concurrent submission may reach the effect');
  assert.deepEqual([a.status, b.status].sort(), ['applied', 'idempotent']);
  assert.equal(approvalLedger.query({ target: 'req-race' }).length, 1);
});

test('a Reader is denied by the gate before any business state is written', async () => {
  let applied = 0;
  const outcome = await approvalLedger.decide(
    { userId: reader.id, surface: 'rest', target: 'req-reader', idempotencyKey: 'key-reader', decision: 'allow' },
    () => {
      applied += 1;
      return 'applied';
    },
  );

  assert.equal(outcome.status, 'denied');
  assert.equal(outcome.reason, 'reader-not-whitelisted');
  assert.equal(applied, 0, 'a refused Reader must not reach the business layer');
  assert.equal(outcome.entry?.result, 'denied');
  assert.equal(outcome.entry?.actorRole, 'reader');
  assert.equal(outcome.entry?.capability, 'message.write');
});

test('Owner management events are attributed to the Owner and its capability', () => {
  const outcome = approvalLedger.record({
    userId: owner.id,
    surface: 'rest',
    operation: 'accounts.update-role',
    target: 'user:2',
    idempotencyKey: 'key-owner-role',
    decision: 'allow',
  });

  assert.equal(outcome.status, 'applied');
  assert.equal(outcome.entry?.actorRole, 'owner');
  assert.equal(outcome.entry?.capability, 'account.manage');
  assert.equal(outcome.entry?.operation, 'accounts.update-role');
  assert.equal(outcome.entry?.target, 'user:2');
});

test('query and export carry no request payload or secret', async () => {
  await approvalLedger.decide(
    { userId: writer.id, surface: 'ws', target: 'req-secret', idempotencyKey: 'key-secret', decision: 'deny' },
    () => 'applied',
  );

  const exported = JSON.stringify(approvalLedger.exportLedger({ target: 'req-secret' }));
  assert.equal(exported.includes('correct horse'), false);
  assert.equal(exported.includes('secret-token'), false);

  const entries = approvalLedger.query({ actorUserId: String(writer.id) });
  assert.ok(entries.length >= 1);
  for (const entry of entries) {
    assert.equal('input' in entry, false);
    assert.equal('message' in entry, false);
    assert.equal('answers' in entry, false);
  }

  const byTime = approvalLedger.query({ since: new Date(0).toISOString() });
  assert.ok(byTime.length >= entries.length, 'time-window queries return the rows');
});

test('single-user mode applies the decision without writing a ledger row', async () => {
  const before = rowCount();
  // `0` is the explicit one-release escape hatch; blank/unset now resolve to the
  // multi-user default (ADR-008), so single-user must be named.
  process.env.SHARED_INSTANCE = '0';
  let applied = 0;
  try {
    const outcome = await approvalLedger.decide(
      { userId: writer.id, surface: 'rest', target: 'req-single', idempotencyKey: 'key-single', decision: 'allow' },
      () => {
        applied += 1;
        return 'applied';
      },
    );
    assert.equal(outcome.status, 'applied');
    assert.equal(outcome.entry, null);
  } finally {
    process.env.SHARED_INSTANCE = '1';
  }
  assert.equal(applied, 1);
  assert.equal(rowCount(), before, 'single-user mode must not grow the ledger');
});
