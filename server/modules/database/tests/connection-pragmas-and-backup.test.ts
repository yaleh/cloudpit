/**
 * Criterion file: SQLite connections wait for locks, use WAL, and back up
 * online.
 *
 * Three arms drive the shipping code against temp databases:
 *   - the shared connection reads back `journal_mode=wal`, `busy_timeout=5000`
 *     and `synchronous=1` (NORMAL) on a fresh temp database;
 *   - a writer waits for a lock another connection holds instead of failing
 *     with `database is locked`, and a copy with `busy_timeout=0` reds;
 *   - `AssetPathStore.backup()` reads committed WAL content back from the
 *     snapshot, while `fs.copyFileSync` (the old implementation) loses the
 *     table entirely.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test server/modules/database/tests/connection-pragmas-and-backup.test.ts
 */
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';

import Database from 'better-sqlite3';

import { closeConnection, getConnection } from '@/modules/database/index.js';
import { createAppAssetPathStore } from '../../cli/asset-migration-store.js';

const requireFromHere = createRequire(import.meta.url);
const BETTER_SQLITE3_PATH = requireFromHere.resolve('better-sqlite3');

type TestContext = { after(callback: () => void): void };

const LOCK_HOLDER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const Database = require(workerData.betterSqlite3Path);
const database = new Database(workerData.dbPath);
database.pragma('journal_mode = WAL');
database.exec('BEGIN IMMEDIATE');
database.prepare('INSERT INTO lock_probe (value) VALUES (?)').run(workerData.value);
parentPort.postMessage('locked');
setTimeout(() => {
  database.exec('COMMIT');
  database.close();
  parentPort.postMessage('committed');
}, workerData.holdMs);
`;

type LockHolder = {
  worker: Worker;
  /** Resolves after the worker commits and releases the write lock. */
  committed: Promise<void>;
};

/**
 * Holds an immediate write transaction from a WORKER THREAD: better-sqlite3 is
 * synchronous, so an in-process timer could never commit while the main thread
 * is blocked waiting inside `run()`.
 *
 * Both promises are created when the worker starts, so the `committed` message
 * can never be emitted before a listener is attached.
 */
function startLockHolder(dbPath: string, holdMs: number, value: string): Promise<LockHolder> {
  const worker = new Worker(LOCK_HOLDER_SOURCE, {
    eval: true,
    workerData: { dbPath, holdMs, value, betterSqlite3Path: BETTER_SQLITE3_PATH },
  });
  let resolveLocked!: () => void;
  let rejectLocked!: (error: Error) => void;
  const locked = new Promise<void>((resolve, reject) => {
    resolveLocked = resolve;
    rejectLocked = reject;
  });
  let resolveCommitted!: () => void;
  let rejectCommitted!: (error: Error) => void;
  const committed = new Promise<void>((resolve, reject) => {
    resolveCommitted = resolve;
    rejectCommitted = reject;
  });
  worker.on('message', (message) => {
    if (message === 'locked') {
      resolveLocked();
    } else if (message === 'committed') {
      resolveCommitted();
    } else {
      const error = new Error(`lock holder: unexpected ${String(message)}`);
      rejectLocked(error);
      rejectCommitted(error);
    }
  });
  worker.once('error', (error) => {
    rejectLocked(error);
    rejectCommitted(error);
  });
  return locked.then(() => ({ worker, committed }));
}

function createTempDatabase(t: TestContext): { dir: string; dbPath: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sqlite-connection-pragmas-'));
  t.after(() => {
    closeConnection();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath: path.join(dir, 'auth.db') };
}

test('the shared connection uses WAL, a 5000ms busy timeout and NORMAL synchronous', (t) => {
  const { dbPath } = createTempDatabase(t);
  closeConnection();

  const connection = getConnection(dbPath);

  const journalMode = connection.pragma('journal_mode', { simple: true });
  const busyTimeout = connection.pragma('busy_timeout', { simple: true });
  const synchronous = connection.pragma('synchronous', { simple: true });
  console.log(`journal_mode=${String(journalMode)} busy_timeout=${String(busyTimeout)} synchronous=${String(synchronous)}`);

  assert.equal(journalMode, 'wal');
  assert.equal(busyTimeout, 5000);
  assert.equal(synchronous, 1, 'synchronous=NORMAL is 1');
});

test('a writer waits for a held lock (busy_timeout) and succeeds; busy_timeout=0 reds', async (t) => {
  const { dbPath } = createTempDatabase(t);
  closeConnection();

  // Initialize the schema through the shipping connection, then free the
  // singleton so the lock holder below is the only writer.
  const initial = getConnection(dbPath);
  initial.exec('CREATE TABLE IF NOT EXISTS lock_probe (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)');
  closeConnection();

  // The protected connection is the shipping one; open it BEFORE the lock is
  // held so its pragmas are in place for the write that must wait.
  const protectedConnection = getConnection(dbPath);

  const holdMs = 300;
  const holder = await startLockHolder(dbPath, holdMs, 'held');
  let waitedMs = 0;
  try {
    const startedAt = Date.now();
    protectedConnection.prepare('INSERT INTO lock_probe (value) VALUES (?)').run('waited');
    waitedMs = Date.now() - startedAt;
  } finally {
    await holder.committed;
  }

  console.log(`busy_timeout=5000: write waited ${waitedMs}ms and committed without SQLITE_BUSY`);
  assert.ok(waitedMs >= holdMs / 2, `the write should have waited for the lock, waited ${waitedMs}ms`);
  assert.ok(waitedMs < 5000, `the write should have succeeded well inside the 5000ms timeout, waited ${waitedMs}ms`);
  assert.equal(
    (protectedConnection.prepare('SELECT count(*) AS n FROM lock_probe').get() as { n: number }).n,
    2,
  );

  // Falsification: the same write on a connection whose busy_timeout is 0
  // (the pre-fix default) must surface SQLITE_BUSY immediately.
  const secondHolder = await startLockHolder(dbPath, holdMs, 'held-again');
  const unprotected = new Database(dbPath);
  unprotected.pragma('busy_timeout = 0');
  let failure: (Error & { code?: string }) | undefined;
  try {
    unprotected.prepare('INSERT INTO lock_probe (value) VALUES (?)').run('must-fail');
  } catch (error) {
    failure = error as Error & { code?: string };
  } finally {
    unprotected.close();
    await secondHolder.committed;
  }

  console.log(`busy_timeout=0: write threw ${failure?.code ?? 'no-code'} ${failure?.message ?? 'no-error'}`);
  assert.ok(failure, 'a busy_timeout=0 connection must not silently succeed while a lock is held');
  assert.match(failure.message, /database is locked|SQLITE_BUSY/);
});

test('backup() captures committed WAL rows; a raw file copy loses them', (t) => {
  const { dir, dbPath } = createTempDatabase(t);
  closeConnection();

  // Keep the live connection open so the committed row stays in the -wal
  // sidecar instead of being checkpointed into the main database file.
  const live = getConnection(dbPath);
  live.exec('CREATE TABLE IF NOT EXISTS scheduled_messages (id TEXT PRIMARY KEY, options TEXT NOT NULL)');
  const options = JSON.stringify({ attachments: [{ path: '/legacy/photo.png' }] });
  live
    .prepare('INSERT INTO scheduled_messages (id, options) VALUES (?, ?)')
    .run('scheduled-1', options);
  assert.ok(existsSync(`${dbPath}-wal`), 'the WAL sidecar must exist while the writer is open');

  const store = createAppAssetPathStore({ databasePath: dbPath, jsonFilePaths: [] });
  const [backupPath] = store.backup();
  assert.ok(backupPath, 'the database must be backed up');

  const onlineBackup = new Database(backupPath, { readonly: true });
  try {
    const row = onlineBackup
      .prepare('SELECT options FROM scheduled_messages WHERE id = ?')
      .get('scheduled-1') as { options: string } | undefined;
    assert.ok(row, 'the online backup must contain the committed row');
    assert.equal(row.options, options);
  } finally {
    onlineBackup.close();
  }

  // Falsification: fs.copyFileSync (the pre-fix implementation) copies only the
  // main database file, so the committed table is absent from the snapshot.
  const rawCopyPath = path.join(dir, 'raw-copy.db');
  copyFileSync(dbPath, rawCopyPath);
  const rawCopy = new Database(rawCopyPath, { readonly: true });
  let rawCopyFailure: Error | undefined;
  try {
    rawCopy.prepare('SELECT options FROM scheduled_messages WHERE id = ?').get('scheduled-1');
  } catch (error) {
    rawCopyFailure = error as Error;
  } finally {
    rawCopy.close();
  }
  console.log(`fs.copyFileSync snapshot: ${rawCopyFailure?.message ?? 'read the row (unexpected)'}`);
  assert.ok(rawCopyFailure, 'a raw file copy must not see the WAL row; otherwise this criterion cannot discriminate');
  assert.match(rawCopyFailure.message, /no such table|database is locked|malformed|SQLITE_/);

  // Restore works once every connection is stopped: copy the snapshot back and
  // read the row from the live path.
  closeConnection();
  store.restore([backupPath]);
  const restored = new Database(dbPath, { readonly: true });
  try {
    const count = (restored.prepare('SELECT count(*) AS n FROM scheduled_messages').get() as { n: number }).n;
    assert.equal(count, 1, 'the restored database must contain the backed-up row');
  } finally {
    restored.close();
  }
});
