/**
 * AC (MU-03, GOAL-067 / AC-532): local accounts store only a secure password hash.
 *
 * This criterion drives the REAL account service over a REAL SQLite database. It
 * pins the three properties the task names:
 *
 *   · passwords are stored as a salted scrypt hash and never as plaintext (the
 *     database file is read byte-for-byte, and the service's console output is
 *     spied on, so "not logged" is an assertion rather than a hope);
 *   · hashing the same password twice yields different stored values (random salt);
 *   · the migration that adds `role` / `status` / `session_version` is idempotent
 *     and leaves a pre-existing single-user row as the active owner.
 */

import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-accounts-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { closeConnection, getConnection, initializeDatabase, runMigrations, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { createAccountService } = await import('../shared-instance/accounts.js');
const { scryptPasswordHasher } = await import('../shared-instance/passwords.js');

const accountService = createAccountService({ accounts: userDb });
const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };

after(async () => {
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

test('passwords hash with a random salt and verify only the right plaintext', async () => {
  const password = 'correct horse battery staple';
  const first = await scryptPasswordHasher.hash(password);
  const second = await scryptPasswordHasher.hash(password);

  assert.notEqual(first, second, 'two hashes of one password must differ (random salt)');
  assert.notEqual(first, password, 'the stored form must never be the plaintext');
  assert.match(first, /^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  assert.equal(await scryptPasswordHasher.verify(password, first), true);
  assert.equal(await scryptPasswordHasher.verify('wrong password', first), false);
  assert.equal(await scryptPasswordHasher.verify(password, 'not-a-hash'), false);
});

test('the database stores the hash, not the plaintext, and the service logs no secret', async () => {
  const password = 'unique-plaintext-account-secret';
  const account = await accountService.createAccount(OWNER, { username: 'alice', password, role: 'writer' });
  assert.equal(account.username, 'alice');
  assert.equal(account.role, 'writer');

  const row = getConnection()
    .prepare('SELECT username, password_hash FROM users WHERE username = ?')
    .get('alice') as { username: string; password_hash: string };
  assert.notEqual(row.password_hash, password);
  assert.equal(await scryptPasswordHasher.verify(password, row.password_hash), true);

  // Byte-for-byte: the plaintext must not appear anywhere in the database file.
  const bytes = await readFile(process.env.DATABASE_PATH as string);
  assert.equal(bytes.includes(Buffer.from(password, 'utf8')), false, 'plaintext password must not be stored');

  // Nor in anything the service prints while creating a second account.
  const logged: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  try {
    await accountService.createAccount(OWNER, { username: 'bob', password, role: 'reader' });
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  assert.equal(
    logged.some((line) => line.includes(password)),
    false,
    'the service must never log the plaintext password',
  );
});

test('one password used by two accounts produces two different stored hashes', async () => {
  const password = 'shared-password';
  await accountService.createAccount(OWNER, { username: 'carol', password, role: 'reader' });
  await accountService.createAccount(OWNER, { username: 'dave', password, role: 'writer' });

  const rows = getConnection()
    .prepare("SELECT password_hash FROM users WHERE username IN ('carol','dave') ORDER BY username")
    .all() as { password_hash: string }[];
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].password_hash, rows[1].password_hash);
});

test('the migration adds account columns to a pre-existing single-user database', async () => {
  const { default: Database } = await import('better-sqlite3');
  const legacyPath = path.join(tempDirectory, 'legacy.db');
  const legacy = new Database(legacyPath);
  try {
    legacy.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        last_login DATETIME,
        is_active BOOLEAN DEFAULT 1
      );
    `);
    legacy.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run('legacy', 'bcrypt-hash');

    runMigrations(legacy);

    const columns = new Set(
      (legacy.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((column) => column.name),
    );
    for (const column of ['role', 'status', 'session_version']) {
      assert.ok(columns.has(column), `users.${column} must be added by the migration`);
    }
    const row = legacy
      .prepare("SELECT role, status, session_version FROM users WHERE username = 'legacy'")
      .get() as { role: string; status: string; session_version: number };
    assert.deepEqual(row, { role: 'owner', status: 'active', session_version: 0 });

    // Idempotent: a second run is a no-op, not a duplicate-column error.
    runMigrations(legacy);
  } finally {
    legacy.close();
  }
});
