/**
 * AC-1 (gap-shared-instance-github-account-auth): the GitHub identity + OAuth
 * attempt tables, driven against a REAL SQLite file.
 *
 * The criterion pins four properties through the shipped repository, never a
 * re-implementation:
 *
 *   · `(provider, provider_subject)` is unique, so one GitHub subject can never be
 *     attached to two local accounts, and one account binds at most one identity;
 *   · a fresh database and a pre-feature database both end usable after migrations,
 *     and re-running migrations neither throws nor creates a second table;
 *   · an OAuth attempt expires and is redeemed exactly once — a second consumption
 *     of the same state fails;
 *   · neither table carries a GitHub access token column.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(tmpdir(), 'shared-instance-github-identities-'));

const { closeConnection, getConnection } = await import('@/modules/database/core/index.js');
const { initializeDatabase } = await import('@/modules/database/init-db.js');
const { runMigrations } = await import('@/modules/database/index.js');
const { INIT_SCHEMA_SQL } = await import('@/modules/database/schema.js');
const { githubIdentitiesDb } = await import('@/modules/database/repositories/auth/github-identities.js');

after(async () => {
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

/** Runs `build` against a fresh database file, then drops the connection. */
async function withDatabase(name: string, build: () => Promise<void>): Promise<void> {
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, name);
  try {
    await build();
  } finally {
    closeConnection();
  }
}

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

const tableExists = (name: string): boolean =>
  (getConnection().prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as { c: number }).c === 1;

const columnNames = (table: string): string[] =>
  (getConnection().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name);

function insertUser(username: string, role = 'reader'): number {
  const result = getConnection()
    .prepare('INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, ?, ?)')
    .run(username, 'test-hash', role, 'active');
  return Number(result.lastInsertRowid);
}

test('fresh database: identity mapping is unique per subject and per account', async () => {
  await withDatabase('fresh.db', async () => {
    await initializeDatabase();
    assert.ok(tableExists('shared_instance_github_identities'), 'the identity table is created');
    assert.ok(tableExists('shared_instance_oauth_attempts'), 'the attempt table is created');

    const alice = insertUser('alice');
    const bob = insertUser('bob');

    const first = githubIdentitiesDb.createIdentity({ provider: 'github', providerSubject: '1001', userId: alice, providerUsername: 'alice-gh' });
    assert.ok(first, 'a first mapping is written');
    assert.equal(first?.provider_username, 'alice-gh');

    // One GitHub subject cannot be attached to a second local account.
    const sameSubjectOtherUser = githubIdentitiesDb.createIdentity({ provider: 'github', providerSubject: '1001', userId: bob, providerUsername: 'alice-gh' });
    assert.equal(sameSubjectOtherUser, null, 'a subject already bound must be refused');

    // One local account cannot bind a second identity for the same provider.
    const sameUserOtherSubject = githubIdentitiesDb.createIdentity({ provider: 'github', providerSubject: '2002', userId: alice, providerUsername: 'alice-alt' });
    assert.equal(sameUserOtherSubject, null, 'a second identity for the same account must be refused');

    assert.equal(githubIdentitiesDb.findByIdentity('github', '1001')?.user_id, alice);
    assert.equal(githubIdentitiesDb.findForUser('github', alice)?.provider_subject, '1001');

    // A different provider is a different identity namespace.
    assert.ok(githubIdentitiesDb.createIdentity({ provider: 'gitlab', providerSubject: '1001', userId: bob, providerUsername: 'bob-gl' }));
  });
});

test('a pre-feature database gains the tables, and a second migration is a no-op', async () => {
  await withDatabase('upgrade.db', async () => {
    const db = getConnection();
    db.exec(INIT_SCHEMA_SQL);

    // The tables are created by migrations, not the init schema; prove the "old" shape.
    assert.equal(tableExists('shared_instance_github_identities'), false, 'fixture: table must be absent before migrating');
    assert.equal(tableExists('shared_instance_oauth_attempts'), false, 'fixture: table must be absent before migrating');

    runMigrations(db);
    assert.ok(tableExists('shared_instance_github_identities'), 'migration creates the identity table');
    assert.ok(tableExists('shared_instance_oauth_attempts'), 'migration creates the attempt table');

    const user = insertUser('legacy-owner', 'owner');
    assert.ok(githubIdentitiesDb.createIdentity({ provider: 'github', providerSubject: '3003', userId: user, providerUsername: 'legacy' }));

    // Re-running must neither throw nor duplicate the tables, and must preserve data.
    runMigrations(db);
    const tables = db
      .prepare("SELECT name, COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('shared_instance_github_identities', 'shared_instance_oauth_attempts') GROUP BY name")
      .all() as Array<{ name: string; c: number }>;
    assert.equal(tables.length, 2, 'both tables still exist exactly once');
    for (const row of tables) assert.equal(row.c, 1, `${row.name} must not be duplicated`);
    assert.equal(githubIdentitiesDb.findByIdentity('github', '3003')?.user_id, user, 'migration preserves existing mappings');
  });
});

test('an OAuth attempt is redeemable exactly once and refuses an expired state', async () => {
  await withDatabase('attempts.db', async () => {
    await initializeDatabase();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    // Future attempt: the first consumption succeeds, the second (replay) fails.
    githubIdentitiesDb.createAttempt({
      stateHash: sha256Hex('live-state'),
      purpose: 'login',
      userId: null,
      pkceVerifier: 'verifier-live',
      expiresAt: new Date(now + 60_000).toISOString(),
    });
    const redeemed = githubIdentitiesDb.consumeAttempt(sha256Hex('live-state'), nowIso);
    assert.ok(redeemed, 'a live, unconsumed attempt is redeemable');
    assert.equal(redeemed?.purpose, 'login');
    assert.equal(githubIdentitiesDb.consumeAttempt(sha256Hex('live-state'), nowIso), null, 'a redeemed state cannot be replayed');

    // Expired attempt: never redeemable, even though nobody consumed it.
    githubIdentitiesDb.createAttempt({
      stateHash: sha256Hex('expired-state'),
      purpose: 'bind',
      userId: null,
      pkceVerifier: 'verifier-expired',
      expiresAt: new Date(now - 1_000).toISOString(),
    });
    assert.equal(githubIdentitiesDb.consumeAttempt(sha256Hex('expired-state'), nowIso), null, 'an expired attempt is refused');

    // Expired + consumed rows can be purged; a live attempt survives.
    githubIdentitiesDb.createAttempt({
      stateHash: sha256Hex('fresh-state'),
      purpose: 'login',
      userId: null,
      pkceVerifier: 'verifier-fresh',
      expiresAt: new Date(now + 60_000).toISOString(),
    });
    const purged = githubIdentitiesDb.purgeAttempts(nowIso);
    assert.equal(purged, 2, 'the consumed and expired rows are purged');
    assert.ok(githubIdentitiesDb.consumeAttempt(sha256Hex('fresh-state'), nowIso), 'the live attempt survives the purge');
  });
});

test('neither identity nor attempt table carries a GitHub access token column', async () => {
  await withDatabase('columns.db', async () => {
    await initializeDatabase();
    for (const table of ['shared_instance_github_identities', 'shared_instance_oauth_attempts']) {
      const columns = columnNames(table);
      for (const forbidden of ['token', 'access_token', 'credential', 'secret']) {
        assert.equal(
          columns.some((column) => column.toLowerCase().includes(forbidden)),
          false,
          `${table} must not carry a ${forbidden} column (columns: ${columns.join(', ')})`,
        );
      }
    }
  });
});
