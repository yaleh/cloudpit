import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection } from '@/modules/database/core/index.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { projectsDb } from '@/modules/database/repositories/sessions/projects.db.js';
import { sessionsDb } from '@/modules/database/repositories/sessions/sessions.db.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'sessions-db-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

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

/** Column names of the sessions table, as SQLite reports them. */
const sessionColumnNames = (): string[] =>
  (
    getConnection().prepare('PRAGMA table_info(sessions)').all() as { name: string }[]
  ).map((row) => row.name);

/** Row count per application table, so "the upgrade did not lose a row" is checkable. */
const rowCounts = (): Record<string, number> =>
  Object.fromEntries(
    (
      getConnection()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[]
    )
      .map((row) => row.name)
      .filter((name) => !name.startsWith('sqlite_'))
      .map((name) => [
        name,
        (
          getConnection().prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get() as { count: number }
        ).count,
      ])
  );

/** Every session row, ordered, ignoring the columns under test. */
const sessionRowsWithoutPermissionMode = (): unknown[] =>
  getConnection()
    .prepare(
      `SELECT session_id, provider, provider_session_id, project_path, jsonl_path,
              custom_name, model, effort, forked_from_session_id, isArchived,
              created_at, updated_at
       FROM sessions
       ORDER BY session_id`
    )
    .all();

/** `session_id` → recorded provenance, for the `mode_source` upgrade arm. */
const sessionModeSourceRows = (): unknown[] =>
  getConnection()
    .prepare(
      `SELECT session_id, permission_mode, mode_source
       FROM sessions
       ORDER BY session_id`
    )
    .all();

test('a fresh database carries the session permission_mode column, unset', async () => {
  await withIsolatedDatabase(() => {
    assert.ok(
      sessionColumnNames().includes('permission_mode'),
      'a fresh sessions table must carry the permission_mode column'
    );

    sessionsDb.createAppSession('session-mode-fresh', 'claude', '/workspace/demo-project');

    // NULL is the honest answer for a session no message has carried a mode
    // with; the reader turns it into "use the provider default".
    assert.equal(sessionsDb.getSessionById('session-mode-fresh')?.permission_mode, null);
  });
});

test('opening a database from before the permission-mode column adds it and keeps every row', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('session-mode-upgrade', 'claude', '/workspace/demo-project', 'Upgrade Session');
    sessionsDb.createSession(
      'session-mode-indexed',
      'codex',
      '/workspace/demo-project',
      'Indexed Session',
      '2026-07-18T09:00:00.000Z',
      '2026-07-18T10:00:00.000Z',
      '/transcripts/session-mode-indexed.jsonl'
    );

    // Settle everything the other startup migrations do before taking the
    // baseline, so the counts below move only if this migration moves them.
    closeConnection();
    await initializeDatabase();

    // The shape the previous release left behind: same table, one column fewer.
    getConnection().exec('ALTER TABLE sessions DROP COLUMN permission_mode');
    assert.ok(
      !sessionColumnNames().includes('permission_mode'),
      'the fixture must really start without the column'
    );

    const countsBefore = rowCounts();
    const rowsBefore = sessionRowsWithoutPermissionMode();

    // The app starts again against that file; migrations run on open.
    closeConnection();
    await initializeDatabase();

    assert.ok(
      sessionColumnNames().includes('permission_mode'),
      'the upgrade must add the permission_mode column'
    );
    assert.deepEqual(rowCounts(), countsBefore, 'no table may gain or lose a row across the upgrade');
    assert.deepEqual(
      sessionRowsWithoutPermissionMode(),
      rowsBefore,
      'the upgrade must leave every existing session row as it was'
    );
    assert.equal(
      sessionsDb.getSessionById('session-mode-upgrade')?.permission_mode,
      null,
      'an upgraded row must read "never sent one" rather than an invented mode'
    );

    // The added column is the real one: writes land on the same rows.
    assert.equal(sessionsDb.setSessionPermissionMode('session-mode-upgrade', 'plan'), true);
    assert.equal(sessionsDb.getSessionById('session-mode-upgrade')?.permission_mode, 'plan');
    assert.equal(sessionsDb.setSessionPermissionMode('session-not-there', 'plan'), false);
  });
});

test('a fresh database carries the session mode_source column, unset until a mode is recorded', async () => {
  await withIsolatedDatabase(() => {
    assert.ok(
      sessionColumnNames().includes('mode_source'),
      'a fresh sessions table must carry the mode_source column'
    );

    sessionsDb.createAppSession('session-mode-source-fresh', 'claude', '/workspace/demo-project');
    sessionsDb.createAppSession(
      'session-mode-source-explicit',
      'claude',
      '/workspace/demo-project',
      'Explicit Session',
      { permissionMode: 'default' },
    );

    // No mode recorded means there is no origin to state.
    assert.equal(sessionsDb.getSessionById('session-mode-source-fresh')?.permission_mode, null);
    assert.equal(sessionsDb.getSessionById('session-mode-source-fresh')?.mode_source, null);

    // A creation selection is a stated choice, so it is recorded as explicit.
    assert.equal(
      sessionsDb.getSessionById('session-mode-source-explicit')?.permission_mode,
      'default',
    );
    assert.equal(sessionsDb.getSessionById('session-mode-source-explicit')?.mode_source, 'explicit');
  });
});

test('opening a database from before the mode_source column adds it and marks recorded modes legacy', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('session-mode-source-upgrade', 'claude', '/workspace/demo-project', 'Upgrade Session');
    sessionsDb.createAppSession('session-mode-source-legacy', 'codex', '/workspace/demo-project', 'Legacy Session');
    // Give the second row a recorded mode before the column exists; the first
    // stays NULL, which is the shape the 65 live resident rows have.
    assert.equal(sessionsDb.setSessionPermissionMode('session-mode-source-legacy', 'plan'), true);

    // Settle the other startup migrations before taking the baseline.
    closeConnection();
    await initializeDatabase();

    // The shape the previous release left behind: same table, one column fewer.
    getConnection().exec('ALTER TABLE sessions DROP COLUMN mode_source');
    assert.ok(
      !sessionColumnNames().includes('mode_source'),
      'the fixture must really start without the column'
    );

    const countsBefore = rowCounts();
    const rowsBefore = sessionRowsWithoutPermissionMode();

    // The app starts again against that file; migrations run on open.
    closeConnection();
    await initializeDatabase();

    assert.ok(
      sessionColumnNames().includes('mode_source'),
      'the upgrade must add the mode_source column'
    );
    assert.deepEqual(rowCounts(), countsBefore, 'no table may gain or lose a row across the upgrade');
    assert.deepEqual(
      sessionRowsWithoutPermissionMode(),
      rowsBefore,
      'the upgrade must leave every existing session row as it was'
    );
    assert.deepEqual(sessionModeSourceRows(), [
      // A recorded mode whose origin predates the column is honestly `legacy`,
      // never an invented `explicit` choice.
      { session_id: 'session-mode-source-legacy', permission_mode: 'plan', mode_source: 'legacy' },
      // A row with no mode has no origin to state.
      { session_id: 'session-mode-source-upgrade', permission_mode: null, mode_source: null },
    ]);

    // The added column is the real one: an explicit send records its source,
    // and an inherited posture never overwrites the null-only row's neighbour.
    assert.equal(sessionsDb.setSessionPermissionMode('session-mode-source-upgrade', 'plan'), true);
    assert.equal(sessionsDb.getSessionById('session-mode-source-upgrade')?.mode_source, 'explicit');
    assert.equal(
      sessionsDb.inheritSessionPermissionMode('session-mode-source-upgrade', 'bypassPermissions'),
      false,
      'an inherited posture must never replace a recorded mode',
    );
    assert.equal(sessionsDb.getSessionById('session-mode-source-upgrade')?.permission_mode, 'plan');
  });
});

test('session archive queries hide archived rows from active project views', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-active', 'claude', '/workspace/demo-project', 'Active Session');
    sessionsDb.createSession('session-archived', 'claude', '/workspace/demo-project', 'Archived Session');
    sessionsDb.updateSessionIsArchived('session-archived', true);

    const activeSessions = sessionsDb.getAllSessions();
    const archivedSessions = sessionsDb.getArchivedSessions();
    const activeProjectSessions = sessionsDb.getSessionsByProjectPath('/workspace/demo-project');
    const allProjectSessions = sessionsDb.getSessionsByProjectPathIncludingArchived('/workspace/demo-project');

    assert.deepEqual(activeSessions.map((session) => session.session_id), ['session-active']);
    assert.deepEqual(archivedSessions.map((session) => session.session_id), ['session-archived']);
    assert.deepEqual(activeProjectSessions.map((session) => session.session_id), ['session-active']);
    assert.deepEqual(
      allProjectSessions.map((session) => session.session_id).sort(),
      ['session-active', 'session-archived'],
    );
    assert.equal(sessionsDb.countSessionsByProjectPath('/workspace/demo-project'), 1);
  });
});

test('createSession reactivates archived rows when the session becomes active again', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-reused', 'claude', '/workspace/demo-project', 'First Name');
    sessionsDb.updateSessionIsArchived('session-reused', true);

    sessionsDb.createSession('session-reused', 'claude', '/workspace/demo-project', 'Updated Name');

    const activeSessions = sessionsDb.getAllSessions();
    const archivedSessions = sessionsDb.getArchivedSessions();
    const restoredSession = sessionsDb.getSessionById('session-reused');

    assert.equal(activeSessions.length, 1);
    assert.equal(activeSessions[0]?.session_id, 'session-reused');
    assert.equal(activeSessions[0]?.custom_name, 'Updated Name');
    assert.equal(archivedSessions.length, 0);
    assert.equal(restoredSession?.isArchived, 0);
  });
});

test("createSession leaves an archived row archived when the transcript has not changed", async () => {
  await withIsolatedDatabase(() => {
    const createdAt = "2026-07-18T09:00:00.000Z";
    const updatedAt = "2026-07-18T10:00:00.000Z";
    const jsonlPath = "/transcripts/session-untouched.jsonl";

    sessionsDb.createSession("session-untouched", "claude", "/workspace/demo-project", "A Name", createdAt, updatedAt, jsonlPath);
    sessionsDb.updateSessionIsArchived("session-untouched", true);

    // A full rescan re-indexes every transcript created since the last scan,
    // changed or not, and hands over the timestamps the file still carries.
    sessionsDb.createSession("session-untouched", "claude", "/workspace/demo-project", "A Name", createdAt, updatedAt, jsonlPath);

    assert.equal(sessionsDb.getSessionById("session-untouched")?.isArchived, 1);
    assert.equal(sessionsDb.getArchivedSessions().length, 1);
    assert.equal(sessionsDb.getAllSessions().length, 0);

    // Actually writing to the session again still brings it back.
    sessionsDb.createSession("session-untouched", "claude", "/workspace/demo-project", "A Name", createdAt, "2026-07-18T11:00:00.000Z", jsonlPath);

    assert.equal(sessionsDb.getSessionById("session-untouched")?.isArchived, 0);
  });
});

test("the upsert path counts an omitted timestamp as activity", async () => {
  await withIsolatedDatabase(() => {
    // An app-created row carries no provider id, so indexing it takes the
    // INSERT ... ON CONFLICT branch rather than the UPDATE above. Its
    // updated_at is CURRENT_TIMESTAMP, which resolves to whole seconds, so a
    // call in the same second is not *newer* -- the omitted timestamp itself
    // has to be what reactivates the row.
    sessionsDb.createAppSession("session-legacy", "claude", "/workspace/demo-project");
    sessionsDb.updateSessionIsArchived("session-legacy", true);

    sessionsDb.createSession("session-legacy", "claude", "/workspace/demo-project", "Indexed Name");

    assert.equal(sessionsDb.getSessionById("session-legacy")?.isArchived, 0);
  });
});

test("the upsert path leaves an archived row alone for a transcript older than it", async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession("session-stale", "claude", "/workspace/demo-project");
    sessionsDb.updateSessionIsArchived("session-stale", true);

    sessionsDb.createSession("session-stale", "claude", "/workspace/demo-project", "Indexed Name", "2026-07-18T09:00:00.000Z", "2026-07-18T10:00:00.000Z", "/transcripts/session-stale.jsonl");

    assert.equal(sessionsDb.getSessionById("session-stale")?.isArchived, 1);
  });
});


test('repository reads normalize SQLite UTC timestamps to ISO strings', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('session-timezone', 'claude', '/workspace/demo-project');

    const row = sessionsDb.getSessionById('session-timezone');
    assert.ok(row?.created_at.endsWith('Z'));
    assert.ok(row?.updated_at.endsWith('Z'));
    assert.match(row?.created_at ?? '', /^\d{4}-\d{2}-\d{2}T/);
    assert.match(row?.updated_at ?? '', /^\d{4}-\d{2}-\d{2}T/);
  });
});

test('recent sessions are globally ordered, paginated, and limited to visible conversations', async () => {
  await withIsolatedDatabase(() => {
    const fixtures: Array<Parameters<typeof sessionsDb.createSession>> = [
      ['session-oldest', 'claude', '/workspace/project-a', 'Oldest', '2026-07-18T09:00:00.000Z', '2026-07-18T10:00:00.000Z'],
      ['session-newest', 'codex', '/workspace/project-b', 'Newest', '2026-07-18T11:00:00.000Z', '2026-07-18T12:00:00.900Z'],
      ['session-same-second', 'claude', '/workspace/project-a', 'Same second, slightly older', '2026-07-18T12:00:00.000Z', '2026-07-18T12:00:00.100Z'],
      ['session-middle', 'claude', '/workspace/project-a', 'Middle', '2026-07-18T10:00:00.000Z', '2026-07-18T11:00:00.000Z'],
      ['session-archived', 'claude', '/workspace/project-a', 'Archived session', '2026-07-18T13:00:00.000Z', '2026-07-18T13:00:00.000Z'],
      ['session-hidden-project', 'claude', '/workspace/project-hidden', 'Archived project session', '2026-07-18T14:00:00.000Z', '2026-07-18T14:00:00.000Z'],
    ];
    fixtures.forEach((fixture) => sessionsDb.createSession(...fixture));

    sessionsDb.updateSessionIsArchived('session-archived', true);
    projectsDb.updateProjectIsArchived('/workspace/project-hidden', true);

    const firstPage = sessionsDb.getRecentSessionsPage(2, 0);
    const secondPage = sessionsDb.getRecentSessionsPage(2, 2);

    assert.equal(firstPage.total, 4);
    assert.deepEqual(
      firstPage.sessions.map((session) => session.session_id),
      ['session-newest', 'session-same-second'],
    );
    assert.equal(secondPage.total, 4);
    assert.deepEqual(
      secondPage.sessions.map((session) => session.session_id),
      ['session-middle', 'session-oldest'],
    );
  });
});

// ---------------------------
//-----------------RESIDENT RESTORE CANDIDATE WINDOW ------------
const HOUR_MS = 60 * 60 * 1000;

/** SQLite's own timestamp form, the shape `CURRENT_TIMESTAMP` writes. */
function sqliteTimestamp(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Writes one restorable-shaped session row straight into the temporary database.
 *
 * Straight SQL because the fixture has to name the exact `updated_at` each row
 * carries: the subject of this case is how activity and project kind order the
 * rows, so a fixture that could only say "now" could not ask the question.
 */
function insertResidentRow(row: {
  sessionId: string;
  projectPath: string;
  updatedAt: number;
  provider?: string;
  providerSessionId?: string | null;
  lifecycleMode?: string;
  isArchived?: number;
}): void {
  getConnection()
    .prepare(
      `INSERT INTO sessions
         (session_id, provider, provider_session_id, project_path, jsonl_path,
          model, effort, permission_mode, lifecycle_mode, forked_from_session_id,
          isArchived, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, ?, ?, ?)`,
    )
    .run(
      row.sessionId,
      row.provider ?? 'agy',
      row.providerSessionId === undefined ? `provider-${row.sessionId}` : row.providerSessionId,
      row.projectPath,
      row.lifecycleMode ?? 'resident',
      row.isArchived ?? 0,
      sqliteTimestamp(row.updatedAt - HOUR_MS),
      sqliteTimestamp(row.updatedAt),
    );
}

test('resident restore candidates prefer a real project over more recent ephemeral sessions', async () => {
  await withIsolatedDatabase(() => {
    const now = Date.now();
    const realProject = '/data/home/yale/work/claudecodeui';
    const ephemeralProject = `/tmp/resident-restore-window-${process.pid}`;

    // The fixtures the restore window must rank.
    projectsDb.createProjectPath(realProject);
    projectsDb.createProjectPath(ephemeralProject);
    insertResidentRow({ sessionId: 'real-newer', projectPath: realProject, updatedAt: now - 2 * HOUR_MS });
    insertResidentRow({ sessionId: 'real-older', projectPath: realProject, updatedAt: now - 10 * HOUR_MS });
    const ephemeralIds: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const sessionId = `ephemeral-${String(index).padStart(2, '0')}`;
      ephemeralIds.push(sessionId);
      // Every ephemeral row is newer than both real rows: a pure recency LIMIT
      // would exclude them last, which is the defect being fixed.
      insertResidentRow({
        sessionId,
        projectPath: ephemeralProject,
        updatedAt: now - (index + 1) * 60_000,
      });
    }

    // Each excluded shape is newer than everything else, so only a WHERE clause
    // (archived / non-resident / provider-id-less / stale) can drop it.
    insertResidentRow({ sessionId: 'excluded-archived', projectPath: ephemeralProject, updatedAt: now, isArchived: 1 });
    insertResidentRow({ sessionId: 'excluded-per-run', projectPath: ephemeralProject, updatedAt: now, lifecycleMode: 'per-run' });
    insertResidentRow({ sessionId: 'excluded-no-provider', projectPath: ephemeralProject, updatedAt: now, providerSessionId: null });
    insertResidentRow({ sessionId: 'excluded-stale', projectPath: ephemeralProject, updatedAt: now - 30 * HOUR_MS });

    const windowMs = 24 * HOUR_MS;
    const limited = sessionsDb.listRestorableResidentSessions({ maxAgeMs: windowMs, limit: 16 });
    console.log(`resident-window limited=${limited.map((row) => row.appSessionId).join(',')}`);

    assert.equal(limited.length, 16, 'the ceiling must still bound the window');
    assert.deepEqual(
      limited.slice(0, 2).map((row) => row.appSessionId),
      ['real-newer', 'real-older'],
      'real rows come first, ordered by activity descending among themselves',
    );
    assert.deepEqual(
      limited.slice(2).map((row) => row.appSessionId),
      ephemeralIds.slice(0, 14),
      'the remaining slots go to the most recent ephemeral rows, newest first',
    );

    const all = sessionsDb.listRestorableResidentSessions({ maxAgeMs: windowMs, limit: 100 });
    console.log(`resident-window all=${all.map((row) => row.appSessionId).join(',')}`);
    assert.deepEqual(
      all.map((row) => row.appSessionId),
      ['real-newer', 'real-older', ...ephemeralIds],
      'filter/window arms stay: excluded shapes absent, both kinds ordered by activity inside themselves',
    );

    // The window still wins over the kind preference: five hours in, the older
    // real row is stale and must not appear even though it outranks ephemeral.
    const narrow = sessionsDb.listRestorableResidentSessions({ maxAgeMs: 5 * HOUR_MS, limit: 100 });
    console.log(`resident-window narrow=${narrow.map((row) => row.appSessionId).join(',')}`);
    assert.deepEqual(narrow.map((row) => row.appSessionId), ['real-newer', ...ephemeralIds]);
  });
});
