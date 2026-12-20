/**
 * The durable command-receipt RESTART / adjudication criteria (GOAL-071 / AC-548).
 *
 * WHAT IS REAL HERE. Every reading is taken against a TEMPORARY ON-DISK SQLite file created by the
 * shipped initializer (`initializeDatabase`), not an in-memory fake. A "restart" is the same
 * production sequence a process restart performs: `closeConnection()` and then a fresh
 * `initializeDatabase()` over the SAME file. The repository under test is the production
 * composition of the pure contract (`durable-command-receipt.ts`) and the shipped SQLite tables,
 * so the test drives the exact seam the server will.
 *
 * THE READINGS, in the order the AC names them:
 *   · accepted and terminal rows survive the restart (identity + history intact);
 *   · a prior boot's POST-DISPATCH non-terminal rows become `unknown`, with an explicit reason
 *     and an evidence reference persisted on the row, while a pre-dispatch `accepted` row is kept;
 *   · `unknown` is not replayed automatically — it is terminal, manual-review data — and a second
 *     adjudication is idempotent;
 *   · retention is bounded: the sweep removes only receipts strictly past `retain_until`, keeps
 *     one exactly on the boundary, and cascades the removed receipt's history.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/command-receipts/tests/durable-command-receipt-restart.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase } from '@/modules/database/index.js';

import {
  CommandReceiptContractError,
  canAutoReplay,
  classifyCommandOutcome,
  isFailureState,
  replayPolicy,
} from '../durable-command-receipt.js';
import { createDurableCommandReceiptRepository } from '../durable-command-receipt-repository.js';

const T0 = '2026-12-21T00:00:00.000Z';
const T1 = '2026-12-21T00:00:01.000Z';
const T2 = '2026-12-21T00:00:02.000Z';
/** Accepted with a 1s retention bound: already expired when the sweep runs at T0. */
const EXPIRED = '2026-12-20T23:00:00.000Z';
/** Accepted with a 1s bound that lands EXACTLY on T0 — the strict `<` sweep must keep it. */
const BOUNDARY = '2026-12-20T23:59:59.000Z';

async function withTempDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'command-receipt-restart-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(directory, { recursive: true, force: true });
  }
}

/** The restart sequence: drop the connection, then re-run the shipped initializer on the same file. */
async function restart(): Promise<void> {
  closeConnection();
  await initializeDatabase();
}

test('accepted and terminal receipts survive a real process restart', async () => {
  await withTempDatabase(async () => {
    const bootOne = createDurableCommandReceiptRepository({ bootId: 'boot-1' });
    bootOne.accept({ commandId: 'cmd-accepted', clientCorrelationId: 'client-1', at: T0, evidenceRef: 'receipt-row:cmd-accepted' });
    bootOne.accept({ commandId: 'cmd-done', at: T0, evidenceRef: 'receipt-row:cmd-done' });
    const succeeded = bootOne.transition('cmd-done', {
      to: 'succeeded',
      at: T1,
      evidenceKind: 'provider-observed',
      evidenceRef: 'provider:result-ok',
      providerMessageId: 'provider-msg-1',
      runId: 'run-1',
    });
    assert.equal(succeeded.state, 'succeeded');

    await restart();

    const bootTwo = createDurableCommandReceiptRepository({ bootId: 'boot-2' });
    const accepted = bootTwo.read('cmd-accepted');
    assert.ok(accepted, 'the accepted row must be readable after the restart');
    assert.equal(accepted.state, 'accepted');
    assert.equal(accepted.identifiers.commandId, 'cmd-accepted');
    assert.equal(accepted.identifiers.clientCorrelationId, 'client-1');
    assert.equal(accepted.identifiers.deliveryId, null);
    assert.equal(accepted.history.length, 1);
    assert.equal(accepted.history[0].evidence.kind, 'cloudpit-local');
    assert.equal(accepted.history[0].evidence.ref, 'receipt-row:cmd-accepted');

    const done = bootTwo.read('cmd-done');
    assert.ok(done, 'the terminal row must be readable after the restart');
    assert.equal(done.state, 'succeeded');
    assert.equal(done.identifiers.providerMessageId, 'provider-msg-1');
    assert.equal(done.identifiers.runId, 'run-1');
    assert.equal(done.history.length, 2);
    assert.equal(done.history[1].evidence.kind, 'provider-observed');
    assert.equal(done.history[1].evidence.ref, 'provider:result-ok');
    // Only the pre-dispatch accepted command is non-terminal after the restart.
    assert.deepEqual(bootTwo.listNonTerminal().map((receipt) => receipt.identifiers.commandId), ['cmd-accepted']);
  });
});

test("a prior boot's post-dispatch non-terminal rows become unknown with an explicit reason", async () => {
  await withTempDatabase(async () => {
    const bootOne = createDurableCommandReceiptRepository({ bootId: 'boot-1' });
    bootOne.accept({ commandId: 'cmd-dispatching', at: T0 });
    bootOne.transition('cmd-dispatching', {
      to: 'dispatching',
      at: T0,
      evidenceKind: 'cloudpit-local',
      evidenceRef: 'dispatch-marker',
      delivery: { deliveryId: 'delivery-1', targetSessionId: 'session-b' },
    });
    bootOne.accept({ commandId: 'cmd-queued', at: T0 });
    bootOne.transition('cmd-queued', {
      to: 'queued',
      at: T0,
      evidenceKind: 'provider-observed',
      evidenceRef: 'provider:queue-ack',
    });
    bootOne.accept({ commandId: 'cmd-fresh', at: T0 });

    await restart();

    const bootTwo = createDurableCommandReceiptRepository({ bootId: 'boot-2' });
    const adjudication = bootTwo.adjudicatePriorBoot({ priorBootId: 'boot-1', at: T1 });
    assert.deepEqual(adjudication.unknown.slice().sort(), ['cmd-dispatching', 'cmd-queued']);
    assert.deepEqual(adjudication.kept, ['cmd-fresh']);

    for (const [commandId, priorState] of [
      ['cmd-dispatching', 'dispatching'],
      ['cmd-queued', 'queued'],
    ] as const) {
      const receipt = bootTwo.read(commandId);
      assert.ok(receipt);
      assert.equal(receipt.state, 'unknown');
      const last = receipt.history[receipt.history.length - 1];
      assert.equal(last.from, priorState);
      assert.equal(last.to, 'unknown');
      assert.equal(last.evidence.kind, 'restart-adjudication');
      assert.match(last.evidence.ref, /^restart-adjudication:boot-2:command_receipts\//);
    }

    const fresh = bootTwo.read('cmd-fresh');
    assert.ok(fresh);
    assert.equal(fresh.state, 'accepted', 'a pre-dispatch accepted row is not unknowable and must be kept');
    assert.equal(fresh.history.length, 1);

    // The explicit reason and evidence pointer live ON THE ROW, not only in memory.
    const row = getConnection()
      .prepare('SELECT state, adjudication_reason, adjudication_evidence_ref FROM command_receipts WHERE command_id = ?')
      .get('cmd-dispatching') as {
        state: string;
        adjudication_reason: string | null;
        adjudication_evidence_ref: string | null;
      };
    assert.equal(row.state, 'unknown');
    assert.match(String(row.adjudication_reason), /prior boot boot-1/);
    assert.match(String(row.adjudication_reason), /dispatching/);
    assert.match(String(row.adjudication_evidence_ref), /^restart-adjudication:boot-2:command_receipts\/cmd-dispatching$/);
  });
});

test('unknown is never automatically dispatched and a second adjudication is idempotent', async () => {
  await withTempDatabase(async () => {
    const bootOne = createDurableCommandReceiptRepository({ bootId: 'boot-1' });
    bootOne.accept({ commandId: 'cmd-x', at: T0 });
    bootOne.transition('cmd-x', {
      to: 'running',
      at: T0,
      evidenceKind: 'provider-observed',
      evidenceRef: 'provider:started',
    });

    await restart();

    const bootTwo = createDurableCommandReceiptRepository({ bootId: 'boot-2' });
    bootTwo.adjudicatePriorBoot({ priorBootId: 'boot-1', at: T1 });
    const unknown = bootTwo.read('cmd-x');
    assert.ok(unknown);
    assert.equal(unknown.state, 'unknown');

    // `unknown` is its own outcome: not a failure, and never an automatic retry.
    assert.equal(classifyCommandOutcome(unknown.state), 'unknown');
    assert.equal(isFailureState(unknown.state), false);
    assert.equal(replayPolicy(unknown.state), 'forbidden');
    assert.equal(canAutoReplay(unknown.state), false);

    // No dispatch transition is legal out of unknown; a retry write fails closed.
    assert.throws(
      () =>
        bootTwo.transition('cmd-x', {
          to: 'dispatching',
          at: T2,
          evidenceKind: 'cloudpit-local',
          evidenceRef: 'retry',
        }),
      (error: unknown) => error instanceof CommandReceiptContractError && error.code === 'illegal-transition',
    );

    // A second boot's adjudication finds nothing to flip — the history does not grow.
    const second = bootTwo.adjudicatePriorBoot({ priorBootId: 'boot-1', at: T2 });
    assert.deepEqual(second.unknown, []);
    assert.deepEqual(second.kept, []);
    assert.equal(bootTwo.read('cmd-x')?.history.length, unknown.history.length);
  });
});

test('retention is bounded: the sweep keeps the boundary and cascades removed history', async () => {
  await withTempDatabase(async () => {
    const repository = createDurableCommandReceiptRepository({
      bootId: 'boot-1',
      retentionMs: 1_000,
    });
    repository.accept({ commandId: 'cmd-expired', at: EXPIRED });
    repository.accept({ commandId: 'cmd-boundary', at: BOUNDARY });
    repository.accept({ commandId: 'cmd-live', at: T2 });

    const retained = getConnection()
      .prepare('SELECT retain_until FROM command_receipts WHERE command_id = ?')
      .get('cmd-live') as { retain_until: number };
    assert.equal(retained.retain_until, Date.parse(T2) + 1_000, 'the persisted retention bound must be the accept instant + retention');

    const swept = repository.sweepExpired(Date.parse(T0));
    assert.equal(swept, 1, 'only the receipt strictly past its bound is swept');
    assert.equal(repository.read('cmd-expired'), null);
    assert.equal(repository.read('cmd-boundary')?.state, 'accepted', 'a receipt exactly on the boundary is retained');
    assert.equal(repository.read('cmd-live')?.state, 'accepted');

    const orphaned = getConnection()
      .prepare('SELECT COUNT(*) AS count FROM command_receipt_transitions WHERE command_id = ?')
      .get('cmd-expired') as { count: number };
    assert.equal(orphaned.count, 0, 'the swept receipt\'s history is cascaded away');
  });
});
