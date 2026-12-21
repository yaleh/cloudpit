/**
 * The command-receipt RETENTION criteria (gap-command-receipt-retention-observability).
 *
 * WHAT IS REAL HERE. Every reading is taken against a TEMPORARY ON-DISK SQLite file created by the
 * shipped initializer (`initializeDatabase`), and the scheduler is driven over the production
 * repository — the same composition the server runs. The clock and the interval scheduler are
 * injected so the boot pass and the cadence are observable without waiting a day.
 *
 * THE READINGS, in the order the AC names them:
 *   · one boot pass plus a registered interval sweep; the receipt exactly on `retain_until` is KEPT
 *     and only a strictly-expired receipt is removed, with its transition history cascaded;
 *   · the diagnostics surface reports the surviving count, the oldest accept instant and the last
 *     sweep's instant/deleted count;
 *   · a throwing sweep is recorded as a failure, logged, and never takes the schedule (or the
 *     process) down; a failing diagnostics READ is logged the same way and stays bounded.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/command-receipts/tests/durable-command-receipt-retention.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase } from '@/modules/database/index.js';

import { createDurableCommandReceiptRepository } from '../durable-command-receipt-repository.js';
import {
  DEFAULT_COMMAND_RECEIPT_SWEEP_INTERVAL_MS,
  startCommandReceiptRetention,
  type CommandReceiptRetentionSource,
} from '../durable-command-receipt-retention.js';

const T0 = '2026-12-21T00:00:00.000Z';
const T2 = '2026-12-21T00:00:02.000Z';
/** Accepted with a 1s retention bound: already expired when the sweep runs at T0. */
const EXPIRED = '2026-12-20T23:00:00.000Z';
/** Accepted with a 1s bound that lands EXACTLY on T0 — the strict `<` sweep must keep it. */
const BOUNDARY = '2026-12-20T23:59:59.000Z';

async function withTempDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'command-receipt-retention-'));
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

/** A capturing scheduler: records the cadence and never arms a real timer. */
function captureInterval(): {
  schedule: (fn: () => void, ms: number) => unknown;
  intervals: Array<{ fn: () => void; ms: number }>;
} {
  const intervals: Array<{ fn: () => void; ms: number }> = [];
  return {
    intervals,
    schedule: (fn, ms) => {
      intervals.push({ fn, ms });
      return { unref() {} };
    },
  };
}

test('a boot pass plus a registered interval keeps the boundary receipt and exposes the readings', async () => {
  await withTempDatabase(async () => {
    const repository = createDurableCommandReceiptRepository({ bootId: 'boot-1', retentionMs: 1_000 });
    repository.accept({ commandId: 'cmd-expired', at: EXPIRED });
    repository.accept({ commandId: 'cmd-boundary', at: BOUNDARY });
    repository.accept({ commandId: 'cmd-live', at: T2 });

    const interval = captureInterval();
    const retention = startCommandReceiptRetention({
      source: repository,
      retentionMs: 1_000,
      now: () => Date.parse(T0),
      startupDelayMs: 0,
      setInterval: interval.schedule,
    });

    // The startup pass ran immediately (startupDelayMs 0) and removed only the strictly-expired row.
    assert.equal(repository.read('cmd-expired'), null);
    assert.equal(repository.read('cmd-boundary')?.state, 'accepted', 'a receipt exactly on its bound is kept');
    assert.equal(repository.read('cmd-live')?.state, 'accepted');
    const orphaned = getConnection()
      .prepare('SELECT COUNT(*) AS count FROM command_receipt_transitions WHERE command_id = ?')
      .get('cmd-expired') as { count: number };
    assert.equal(orphaned.count, 0, "the swept receipt's history is cascaded away");

    // The interval was registered once at the shipped cadence.
    assert.equal(interval.intervals.length, 1);
    assert.equal(interval.intervals[0].ms, DEFAULT_COMMAND_RECEIPT_SWEEP_INTERVAL_MS);

    // The diagnostics reading names what survived and what the boot sweep deleted.
    const reading = retention.diagnostics();
    assert.equal(reading.error, null);
    assert.equal(reading.total, 2);
    assert.equal(reading.oldestAcceptedAt, BOUNDARY);
    assert.equal(reading.retentionMs, 1_000);
    assert.ok(reading.lastSweep);
    assert.equal(reading.lastSweep.ok, true);
    assert.equal(reading.lastSweep.swept, 1, 'the boot pass deleted the one strictly-expired receipt');
    assert.equal(reading.lastSweep.at, T0);
    assert.equal(reading.lastSweep.error, null);

    // A later interval tick runs the same sweep against the fixed clock: nothing still bound is cut.
    interval.intervals[0].fn();
    const tickReading = retention.diagnostics();
    assert.equal(tickReading.lastSweep?.swept, 0);
    assert.equal(tickReading.total, 2);
  });
});

test('a throwing sweep is logged as a failure and never takes the schedule down', () => {
  const intervals = captureInterval();
  const logs: string[] = [];
  const source: CommandReceiptRetentionSource = {
    sweepExpired() {
      throw new Error('sweep exploded');
    },
    countReceipts: () => 0,
    oldestAcceptedAt: () => null,
  };

  const retention = startCommandReceiptRetention({
    source,
    retentionMs: 1_000,
    now: () => Date.parse(T0),
    startupDelayMs: 0,
    setInterval: intervals.schedule,
    log: (message) => logs.push(message),
  });

  // The startup pass threw inside, was recorded, logged — and the interval is still registered.
  const reading = retention.diagnostics();
  assert.ok(reading.lastSweep);
  assert.equal(reading.lastSweep.ok, false);
  assert.equal(reading.lastSweep.swept, 0);
  assert.equal(reading.lastSweep.error, 'sweep exploded');
  assert.equal(intervals.intervals.length, 1, 'the schedule survives a failing sweep');
  assert.ok(logs.some((line) => line.includes('retention sweep failed')), 'the failure is logged');
});

test('a failing diagnostics read is logged and stays bounded instead of throwing', () => {
  const intervals = captureInterval();
  const logs: string[] = [];
  const source: CommandReceiptRetentionSource = {
    sweepExpired: () => 0,
    countReceipts() {
      throw new Error('database is gone');
    },
    oldestAcceptedAt: () => null,
  };

  const retention = startCommandReceiptRetention({
    source,
    retentionMs: 1_000,
    now: () => Date.parse(T0),
    startupDelayMs: 0,
    setInterval: intervals.schedule,
    log: (message) => logs.push(message),
  });

  const reading = retention.diagnostics();
  assert.equal(reading.total, null);
  assert.equal(reading.oldestAcceptedAt, null);
  assert.equal(reading.error, 'database is gone');
  assert.ok(logs.some((line) => line.includes('diagnostics read failed')), 'the read failure is logged');
});
