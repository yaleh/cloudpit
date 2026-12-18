#!/usr/bin/env node
// Shared-instance concurrency harness (GOAL-067 / MU-10).
//
// Two things live here, both about the SAME question: under real concurrency,
// does every accepted write land exactly once and in per-user order?
//
//   1. `createMessageJournal(databasePath)` — the durable persistence boundary
//      the concurrency criteria hand their provider-runtime seam. It is a real
//      SQLite table with a UNIQUE `(user_id, user_seq)` and a transaction that
//      assigns the next per-user sequence, so "no loss" and "per-user order"
//      are read back from committed bytes rather than from an in-memory count.
//
//   2. `--check` — a self-contained, CI-rerunnable concurrency reading. It
//      spawns one child process per user (each opening the same database),
//      appends `--messages` rows concurrently, then asserts the persisted count
//      equals what was sent and that every user's sequence is contiguous.
//
// Usage:
//   node scripts/shared-instance/concurrency-harness.mjs --check [--users N] [--messages M] [--json]
//   node scripts/shared-instance/concurrency-harness.mjs --worker <db> <user> <messages>
// Exit codes: 0 = no loss and per-user order held; 1 = a lost/duplicated/
// out-of-order message; 2 = usage error.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

const SELF = fileURLToPath(import.meta.url);
const TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS concurrency_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    content TEXT NOT NULL,
    user_seq INTEGER NOT NULL,
    at TEXT NOT NULL,
    UNIQUE(user_id, user_seq)
  );
`;

/**
 * The durable message journal a runtime seam writes through.
 *
 * @param {string} databasePath
 */
export function createMessageJournal(databasePath) {
  const db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 15000');
  db.exec(TABLE_SQL);

  const nextSeq = db.prepare(
    'SELECT COALESCE(MAX(user_seq), 0) + 1 AS seq FROM concurrency_messages WHERE user_id = ?',
  );
  const insert = db.prepare(
    'INSERT INTO concurrency_messages (user_id, session_id, content, user_seq, at) VALUES (?, ?, ?, ?, ?)',
  );
  // IMMEDIATE serializes the read-modify-write across processes: two writers
  // cannot both read the same MAX(user_seq) and then both claim it.
  const append = db.transaction((input) => {
    const row = /** @type {{ seq: number }} */ (nextSeq.get(input.userId));
    insert.run(input.userId, input.sessionId, input.content, row.seq, new Date().toISOString());
    return row.seq;
  });

  return {
    append(/** @type {{userId: string, sessionId: string, content: string}} */ input) {
      return append.immediate(input);
    },
    rows() {
      return db.prepare('SELECT user_id, session_id, content, user_seq FROM concurrency_messages ORDER BY id ASC').all();
    },
    count() {
      const row = /** @type {{ count: number }} */ (db.prepare('SELECT COUNT(*) AS count FROM concurrency_messages').get());
      return row.count;
    },
    close() {
      db.close();
    },
  };
}

/** One worker process: append `messages` rows for one user, then report.
 * @param {string} databasePath
 * @param {string} userId
 * @param {number} messages
 */
async function runWorker(databasePath, userId, messages) {
  const journal = createMessageJournal(databasePath);
  for (let index = 0; index < messages; index += 1) {
    journal.append({ userId, sessionId: `${userId}:session`, content: `${userId}#${index}` });
    await new Promise((resolve) => setImmediate(resolve));
  }
  journal.close();
  process.stdout.write(`__WORKER__${JSON.stringify({ userId, messages })}\n`);
}

/** @param {string} databasePath @param {string} userId @param {number} messages */
function spawnWorker(databasePath, userId, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SELF, '--worker', databasePath, userId, String(messages)], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) reject(new Error(`worker ${userId} exited ${code}`));
      else resolve(stdout);
    });
  });
}

/**
 * @param {{users?: number, messages?: number}} [options]
 * @returns {Promise<{ok: boolean, report: {users: number, messagesPerUser: number, sent: number, persisted: number, perUserContiguous: boolean, uniqueContents: number, elapsedMs: number}}>}
 */
export async function runConcurrencyCheck(options = {}) {
  const users = options.users ?? 6;
  const messages = options.messages ?? 20;
  const directory = mkdtempSync(path.join(os.tmpdir(), 'shared-instance-harness-'));
  const databasePath = path.join(directory, 'journal.db');
  const startedAt = Date.now();
  try {
    await Promise.all(
      Array.from({ length: users }, (_unused, index) => spawnWorker(databasePath, `user-${index}`, messages)),
    );
    const journal = createMessageJournal(databasePath);
    const rows = /** @type {Array<{user_id: string, user_seq: number, content: string}>} */ (journal.rows());
    const count = journal.count();
    journal.close();

    /** @type {Map<string, number[]>} */
    const perUser = new Map();
    for (const row of rows) {
      const seqs = perUser.get(row.user_id) ?? [];
      seqs.push(row.user_seq);
      perUser.set(row.user_id, seqs);
    }
    const contiguous = [...perUser.values()].every((seqs) =>
      seqs.every((seq, index) => seq === index + 1),
    );
    const contents = new Set(rows.map((row) => row.content));
    const report = {
      users,
      messagesPerUser: messages,
      sent: users * messages,
      persisted: count,
      perUserContiguous: contiguous,
      uniqueContents: contents.size,
      elapsedMs: Date.now() - startedAt,
    };
    return { ok: count === users * messages && contiguous && contents.size === count, report };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** @param {string[]} argv */
async function main(argv) {
  if (argv[0] === '--worker') {
    const [, databasePath, userId, messages] = argv;
    await runWorker(databasePath, userId, Number(messages));
    return 0;
  }
  if (!argv.includes('--check')) {
    process.stderr.write('usage: concurrency-harness.mjs --check [--users N] [--messages M] [--json]\n');
    return 2;
  }
  /** @param {string} flag @param {number} fallback */
  const read = (flag, fallback) => {
    const index = argv.indexOf(flag);
    return index === -1 ? fallback : Number(argv[index + 1]);
  };
  const { ok, report } = await runConcurrencyCheck({
    users: read('--users', 6),
    messages: read('--messages', 20),
  });
  if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(report)}\n`);
  else {
    process.stdout.write(
      `shared-instance concurrency: sent=${report.sent} persisted=${report.persisted} `
        + `perUserContiguous=${report.perUserContiguous} elapsed=${report.elapsedMs}ms\n`,
    );
  }
  return ok ? 0 : 1;
}

if (process.argv[1] === SELF) {
  process.exitCode = await main(process.argv.slice(2));
}
