import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';

const PROJECT_PATH = '/workspace/ignore-flag-project';

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'projects-ignore-flag-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('AC2: hidden_by_user survives a session upsert and keeps the project out of active lists', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createSession('ignore-1', 'claude', PROJECT_PATH, 'first', '2024-01-01 00:00:00', '2024-01-01 00:00:00');
    const project = projectsDb.getProjectPath(PROJECT_PATH);
    assert.ok(project);

    projectsDb.updateProjectHiddenById(project.project_id, true);
    assert.equal(projectsDb.getProjectPath(PROJECT_PATH)?.hidden_by_user, 1);
    assert.equal(projectsDb.getProjectPath(PROJECT_PATH)?.hidden_at !== null, true);

    // The synchronizer re-discovers the same path: the UPSERT must not reset the flag.
    sessionsDb.createSession('ignore-2', 'claude', PROJECT_PATH, 'second', '2024-01-02 00:00:00', '2024-01-02 00:00:00');
    assert.equal(projectsDb.getProjectPath(PROJECT_PATH)?.hidden_by_user, 1);

    assert.deepEqual(projectsDb.getProjectPaths().map((row) => row.project_path).includes(PROJECT_PATH), false);
    const recent = sessionsDb.getRecentSessionsPage(50, 0);
    assert.equal(recent.sessions.length, 0, 'a hidden project contributes no conversations');

    // Archiving is a different flag and still reactivates independently of hidden.
    projectsDb.updateProjectIsArchivedById(project.project_id, true);
    const reactivated = projectsDb.createProjectPath(PROJECT_PATH);
    assert.equal(reactivated.outcome, 'reactivated_archived');
    assert.equal(projectsDb.getProjectPath(PROJECT_PATH)?.hidden_by_user, 1);

    // Unhide brings the project (and its conversations) back to the active lists.
    projectsDb.updateProjectHiddenById(project.project_id, false);
    assert.equal(projectsDb.getProjectPaths().some((row) => row.project_path === PROJECT_PATH), true);
    assert.equal(sessionsDb.getRecentSessionsPage(50, 0).sessions.length, 2);
  });
});
