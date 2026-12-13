import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

import { closeConnection, getConnection } from '@/modules/database/core/index.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { runMigrations } from '@/modules/database/index.js';
import { projectsDb } from '@/modules/database/repositories/sessions/projects.db.js';
import {
  assertDshDiscoveryCreate,
  assertDshProviderBinding,
  auditDshSessionHygiene,
  cleanDshResidentOnlySessions,
  resolveDshCreateLifecycleMode,
} from '@/modules/database/repositories/sessions/dsh-session-hygiene.js';
import { sessionsDb } from '@/modules/database/repositories/sessions/sessions.db.js';

const PROJECT_PATH = '/workspace/dsh-resident-only-hygiene';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'dsh-hygiene-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  // Both raw residual inserts and DSH creation carry an owner, and the sessions
  // table has a foreign key on it; projects is referenced by project_path.
  getConnection()
    .prepare('INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, ?, ?)')
    .run('dsh-hygiene-owner', 'test-hash');
  projectsDb.createProjectPath(PROJECT_PATH);
  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/** Inserts one DSH row as the store would have left it, without going through a creation guard. */
function insertDshRow(input: {
  sessionId: string;
  providerSessionId: string | null;
  lifecycleMode: string;
  jsonlPath: string | null;
  provider?: string;
  ownerUserId?: number | null;
}): void {
  getConnection()
    .prepare(
      `INSERT INTO sessions
         (session_id, provider, provider_session_id, user_id, project_path, jsonl_path, lifecycle_mode, isArchived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    )
    .run(
      input.sessionId,
      input.provider ?? 'dsh',
      input.providerSessionId,
      input.ownerUserId ?? 1,
      PROJECT_PATH,
      input.jsonlPath,
      input.lifecycleMode,
    );
}

test('the migration removes journalless app-id DSH shells and corrects per-run rows', async () => {
  await withIsolatedDatabase(async () => {
    const db = getConnection();

    // Two residues of the shape the task names: provider_session_id repeats the
    // app id and no journal exists. A real journal is never touched.
    insertDshRow({ sessionId: 'dsh-ghost-a', providerSessionId: 'dsh-ghost-a', lifecycleMode: 'resident', jsonlPath: null });
    insertDshRow({ sessionId: 'dsh-ghost-b', providerSessionId: 'dsh-ghost-b', lifecycleMode: 'resident', jsonlPath: null });
    insertDshRow({
      sessionId: 'dsh-legacy-per-run',
      providerSessionId: 'acp-legacy',
      lifecycleMode: 'per-run',
      jsonlPath: '/tmp/dsh-legacy/session.v4.jsonl',
    });
    insertDshRow({
      sessionId: 'dsh-real',
      providerSessionId: 'acp-real',
      lifecycleMode: 'resident',
      jsonlPath: '/tmp/dsh-real/session.v4.jsonl',
    });
    // Sibling providers with the same shapes must be left alone: the hygiene
    // rule is DSH's, not a global one.
    insertDshRow({
      sessionId: 'claude-lookalike',
      providerSessionId: 'claude-lookalike',
      lifecycleMode: 'per-run',
      jsonlPath: null,
      provider: 'claude',
    });
    insertDshRow({
      sessionId: 'codebuddy-lookalike',
      providerSessionId: 'codebuddy-lookalike',
      lifecycleMode: 'per-run',
      jsonlPath: null,
      provider: 'codebuddy',
    });
    insertDshRow({
      sessionId: 'agy-real',
      providerSessionId: 'agy-real',
      lifecycleMode: 'resident',
      jsonlPath: '/tmp/agy-real/session.v4.jsonl',
      provider: 'agy',
    });

    const before = auditDshSessionHygiene(db);
    assert.equal(before.ok, false, 'the seeded table must read red before the migration');
    assert.deepEqual(
      before.residual.map((row) => row.sessionId).sort(),
      ['dsh-ghost-a', 'dsh-ghost-b', 'dsh-legacy-per-run'],
    );

    // Re-running the registered migrations is how a restart reaches this state.
    runMigrations(db);

    const after = auditDshSessionHygiene(db);
    assert.deepEqual(after, { ok: true, residual: [] });

    const rows = db
      .prepare(`SELECT session_id, provider, lifecycle_mode, jsonl_path FROM sessions WHERE session_id IN (?, ?, ?, ?, ?, ?, ?)`)
      .all(
        'dsh-ghost-a',
        'dsh-ghost-b',
        'dsh-legacy-per-run',
        'dsh-real',
        'claude-lookalike',
        'codebuddy-lookalike',
        'agy-real',
      ) as Array<{
        session_id: string;
        provider: string;
        lifecycle_mode: string;
        jsonl_path: string | null;
      }>;

    assert.deepEqual(rows.map((row) => row.session_id).sort(), [
      'agy-real',
      'claude-lookalike',
      'codebuddy-lookalike',
      'dsh-legacy-per-run',
      'dsh-real',
    ]);
    const legacy = rows.find((row) => row.session_id === 'dsh-legacy-per-run');
    assert.equal(legacy?.lifecycle_mode, 'resident', 'a journalled per-run row is corrected, never deleted');
    assert.equal(legacy?.jsonl_path, '/tmp/dsh-legacy/session.v4.jsonl');
    const resident = rows.find((row) => row.session_id === 'dsh-real');
    assert.equal(resident?.lifecycle_mode, 'resident');
    assert.equal(resident?.jsonl_path, '/tmp/dsh-real/session.v4.jsonl');
    const claude = rows.find((row) => row.session_id === 'claude-lookalike');
    assert.equal(claude?.lifecycle_mode, 'per-run', 'Claude rows are outside the DSH resident-only rule');
    assert.equal(claude?.jsonl_path, null);
    const codebuddy = rows.find((row) => row.session_id === 'codebuddy-lookalike');
    assert.equal(codebuddy?.lifecycle_mode, 'per-run', 'Codebuddy rows are outside the DSH resident-only rule');
    const agy = rows.find((row) => row.session_id === 'agy-real');
    assert.equal(agy?.lifecycle_mode, 'resident');
    assert.equal(agy?.jsonl_path, '/tmp/agy-real/session.v4.jsonl');

    // AC-3: the sidebar's project read no longer lists the ghosts, and neither
    // does the history entry point (a deleted row reads as not found).
    const sidebarIds = sessionsDb.getSessionsByProjectPath(PROJECT_PATH).map((row) => row.session_id);
    assert.deepEqual(sidebarIds.sort(), [
      'agy-real',
      'claude-lookalike',
      'codebuddy-lookalike',
      'dsh-legacy-per-run',
      'dsh-real',
    ]);
    // Loaded through the module barrel and only once the rows exist: the
    // providers barrel evaluates the provider registries, which other database
    // tests must not pull in at module load.
    const { sessionsService } = await import('@/modules/providers/index.js');
    await assert.rejects(
      () => sessionsService.fetchHistory('dsh-ghost-a'),
      (error: unknown) => (error as { code?: string }).code === 'SESSION_NOT_FOUND',
    );
  });
});

test('negative control: restoring a residual row makes the guard assertion red again', async () => {
  await withIsolatedDatabase(() => {
    const db = getConnection();
    insertDshRow({ sessionId: 'dsh-ghost-restored', providerSessionId: 'dsh-ghost-restored', lifecycleMode: 'resident', jsonlPath: null });
    insertDshRow({ sessionId: 'dsh-per-run-restored', providerSessionId: 'acp-restored', lifecycleMode: 'per-run', jsonlPath: '/tmp/restored.jsonl' });

    const cleaned = cleanDshResidentOnlySessions(db);
    assert.deepEqual(cleaned, { ghostsRemoved: 1, lifecyclesCorrected: 1 });
    assert.deepEqual(auditDshSessionHygiene(db), { ok: true, residual: [] });

    // Restoring either residue must put the guard back to red.
    insertDshRow({ sessionId: 'dsh-ghost-restored-2', providerSessionId: 'dsh-ghost-restored-2', lifecycleMode: 'resident', jsonlPath: null });
    const ghostRed = auditDshSessionHygiene(db);
    assert.equal(ghostRed.ok, false);
    assert.deepEqual(ghostRed.residual.map((row) => row.sessionId), ['dsh-ghost-restored-2']);

    cleanDshResidentOnlySessions(db);
    assert.equal(auditDshSessionHygiene(db).ok, true);

    insertDshRow({ sessionId: 'dsh-per-run-2', providerSessionId: 'acp-2', lifecycleMode: 'per-run', jsonlPath: '/tmp/two.jsonl' });
    const modeRed = auditDshSessionHygiene(db);
    assert.equal(modeRed.ok, false);
    assert.deepEqual(modeRed.residual.map((row) => row.sessionId), ['dsh-per-run-2']);
  });
});

test('creating a DSH row writes resident and refuses a journalless ghost or a self-bound binding', async () => {
  await withIsolatedDatabase(() => {
    const warn = mock.method(console, 'warn');
    try {

    assert.equal(resolveDshCreateLifecycleMode('dsh', undefined), 'resident', 'an unstated mode must not fall back to the per-run DB default');
    assert.equal(resolveDshCreateLifecycleMode('dsh', 'per-run'), 'resident', 'a per-run request is corrected');
    assert.equal(resolveDshCreateLifecycleMode('claude', undefined), null, 'other providers keep the DB default');
    assert.equal(warn.mock.calls.length, 1, 'the explicit per-run correction is the reading, not a silent rewrite');

    assert.doesNotThrow(() => assertDshDiscoveryCreate({ provider: 'dsh', providerSessionId: 'acp-1', ownerUserId: 1 }));
    assert.doesNotThrow(
      () => assertDshDiscoveryCreate({ provider: 'dsh', providerSessionId: 'acp-1', jsonlPath: '/tmp/legacy/session.v4.jsonl' }),
      'an ownerless discovery row that carries its journal is the legitimate legacy shape',
    );
    assert.doesNotThrow(() => assertDshDiscoveryCreate({ provider: 'claude', providerSessionId: 'x' }));

    assert.throws(
      () => assertDshDiscoveryCreate({ provider: 'dsh', providerSessionId: 'acp-1' }),
      (error: unknown) => (error as { code?: string }).code === 'DSH_GHOST_ROW_REFUSED',
      'an ownerless, journalless row can never serve history',
    );
    assert.throws(
      () => assertDshDiscoveryCreate({ provider: 'dsh', providerSessionId: '   ', ownerUserId: 1 }),
      (error: unknown) => (error as { code?: string }).code === 'DSH_PROVIDER_SESSION_ID_REQUIRED',
    );
    assert.throws(
      () => assertDshProviderBinding({ provider: 'dsh', sessionId: 'same-id', providerSessionId: 'same-id' }),
      (error: unknown) => (error as { code?: string }).code === 'DSH_SELF_BINDING_REFUSED',
    );
    assert.doesNotThrow(() => assertDshProviderBinding({ provider: 'claude', sessionId: 'same-id', providerSessionId: 'same-id' }));

    // The repository-level creation paths honour the same guard.
    sessionsDb.createAppSession('dsh-app-default', 'dsh', PROJECT_PATH, 'app default', undefined, 1);
    assert.equal(sessionsDb.getSessionById('dsh-app-default')?.lifecycle_mode, 'resident');

    sessionsDb.createAppSession('dsh-app-per-run', 'dsh', PROJECT_PATH, 'app per-run', { lifecycleMode: 'per-run' }, 1);
    assert.equal(sessionsDb.getSessionById('dsh-app-per-run')?.lifecycle_mode, 'resident');

    const discoveryId = sessionsDb.createSession(
      'acp-discovered',
      'dsh',
      PROJECT_PATH,
      'discovered',
      undefined,
      undefined,
      '/tmp/discovered/session.v4.jsonl',
      'derived',
      1,
    );
    const discovered = sessionsDb.getSessionById(discoveryId);
    assert.notEqual(discovered?.session_id, 'acp-discovered', 'an owner-scoped DSH row mints its own app id');
    assert.equal(discovered?.provider_session_id, 'acp-discovered');
    assert.equal(discovered?.lifecycle_mode, 'resident', 'a discovered DSH row is not stored as per-run');

    const legacyId = sessionsDb.createSession('acp-ownerless', 'dsh', PROJECT_PATH, 'ownerless', undefined, undefined, '/tmp/legacy/session.v4.jsonl');
    assert.equal(legacyId, 'acp-ownerless', 'an ownerless journalled discovery row keeps the provider id as its app id');
    assert.equal(sessionsDb.getSessionById(legacyId)?.lifecycle_mode, 'resident', 'and is still stored resident');
    assert.throws(
      () => sessionsDb.createSession('acp-ghost', 'dsh', PROJECT_PATH, 'ghost'),
      (error: unknown) => (error as { code?: string }).code === 'DSH_GHOST_ROW_REFUSED',
      'an ownerless row with no journal is refused rather than stored as a ghost',
    );
    assert.throws(
      () => sessionsDb.createSession('', 'dsh', PROJECT_PATH, 'no provider id', undefined, undefined, '/tmp/x.jsonl', 'derived', 1),
      (error: unknown) => (error as { code?: string }).code === 'DSH_PROVIDER_SESSION_ID_REQUIRED',
    );

    sessionsDb.createForkedSession({
      sessionId: 'dsh-fork',
      provider: 'dsh',
      projectPath: PROJECT_PATH,
      customName: null,
      providerSessionId: 'acp-fork',
      jsonlPath: '/tmp/fork/session.v4.jsonl',
      forkedFromSessionId: 'dsh-real',
      model: null,
      effort: null,
      permissionMode: null,
      lifecycleMode: 'per-run',
    });
    assert.equal(sessionsDb.getSessionById('dsh-fork')?.lifecycle_mode, 'resident', 'a per-run source is corrected on the fork');

    assert.throws(
      () => sessionsDb.createForkedSession({
        sessionId: 'dsh-self-fork',
        provider: 'dsh',
        projectPath: PROJECT_PATH,
        customName: null,
        providerSessionId: 'dsh-self-fork',
        jsonlPath: '/tmp/fork2/session.v4.jsonl',
        forkedFromSessionId: 'dsh-real',
        model: null,
        effort: null,
        permissionMode: null,
        lifecycleMode: 'resident',
      }),
      (error: unknown) => (error as { code?: string }).code === 'DSH_SELF_BINDING_REFUSED',
    );

    assert.deepEqual(auditDshSessionHygiene(getConnection()), { ok: true, residual: [] });
    } finally {
      mock.restoreAll();
    }
  });
});
