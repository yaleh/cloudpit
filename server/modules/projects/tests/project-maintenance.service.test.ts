import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { getProjectsWithSessions } from '@/modules/projects/services/projects-with-sessions-fetch.service.js';
import { previewProjectMaintenance } from '@/modules/projects/services/project-maintenance.service.js';
import { classifyEphemeralProjectPath } from '@/shared/utils.js';

// The suite may run from a /tmp goal-merge worktree; a 'real' project fixture must
// live under a stable home, not under process.cwd(), or the ephemeral classifier
// correctly labels it 'tmp' and the AC1 expectation becomes a false red.
const STABLE_FIXTURE_ROOT = process.env.CLOUDPIT_TEST_NONEPHEMERAL_ROOT
  ?? path.join(homedir(), '.cache', 'cloudpit-test-fixtures');

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'project-maintenance-'));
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

test('project classification covers tmp, var-tmp, baseline worktrees and leaves real worktrees alone', () => {
  assert.equal(classifyEphemeralProjectPath('/tmp/project-maintenance-a'), 'tmp');
  assert.equal(classifyEphemeralProjectPath('/var/tmp/project-maintenance-b'), 'var-tmp');
  assert.equal(
    classifyEphemeralProjectPath('/data/home/yale/work/claudecodeui-worktrees/.baseline-red-gap/src'),
    'baseline-worktree',
  );
  // A real task worktree is a working copy of a real project: no name-based rule.
  assert.equal(
    classifyEphemeralProjectPath('/data/home/yale/work/claudecodeui-worktrees/some-real-task'),
    null,
  );
  assert.equal(classifyEphemeralProjectPath('/data/home/yale/work/claudecodeui'), null);
  assert.equal(classifyEphemeralProjectPath(null), null);
});

test('AC1: /api/projects rows carry ephemeralKind and dirMissing', async () => {
  await withIsolatedDatabase(async () => {
    assert.equal(classifyEphemeralProjectPath(STABLE_FIXTURE_ROOT), null, 'the test fixture root must be non-ephemeral');
    await mkdir(STABLE_FIXTURE_ROOT, { recursive: true });
    const realDirectory = await mkdtemp(path.join(STABLE_FIXTURE_ROOT, 'maint-real-'));
    try {
      const realProject = path.join(realDirectory, 'project');
      await mkdir(realProject);
      const paths = [
        '/tmp/project-maintenance-tmp',
        '/var/tmp/project-maintenance-var',
        path.join(realDirectory, '.baseline-maint'),
        path.join(realDirectory, 'some-worktrees', 'real-task'),
        realProject,
      ];
      for (const projectPath of paths) projectsDb.createProjectPath(projectPath);

      const projects = await getProjectsWithSessions({ skipSynchronization: true });
      const byPath = new Map(projects.map((project) => [project.path, project]));

      assert.equal(byPath.get('/tmp/project-maintenance-tmp')?.ephemeralKind, 'tmp');
      assert.equal(byPath.get('/var/tmp/project-maintenance-var')?.ephemeralKind, 'var-tmp');
      assert.equal(byPath.get(path.join(realDirectory, '.baseline-maint'))?.ephemeralKind, 'baseline-worktree');
      assert.equal(byPath.get(path.join(realDirectory, 'some-worktrees', 'real-task'))?.ephemeralKind, null);
      assert.equal(byPath.get(realProject)?.ephemeralKind, null);

      assert.equal(byPath.get('/tmp/project-maintenance-tmp')?.dirMissing, true);
      assert.equal(byPath.get(realProject)?.dirMissing, false);
    } finally {
      await rm(realDirectory, { recursive: true, force: true });
    }
  });
});

test('AC3: preview dedupes by project_path and reports counts, bytes and skipped', async () => {
  await withIsolatedDatabase(async () => {
    const transcriptDirectory = await mkdtemp(path.join(tmpdir(), 'project-maintenance-files-'));
    const previousIgnore = process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
    // Seeding historical ephemeral rows is exactly the state cleanup exists for;
    // the default indexer would (correctly) refuse to create them today.
    process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = 'false';
    try {
      const tmpProject = '/tmp/project-maintenance-preview';
      const starredProject = '/tmp/project-maintenance-starred';
      projectsDb.createProjectPath(tmpProject);
      projectsDb.createProjectPath(starredProject);
      projectsDb.updateProjectIsStarred(starredProject, true);

      const transcript = path.join(transcriptDirectory, 'session.jsonl');
      await writeFile(transcript, 'x'.repeat(120));
      const sessionId = sessionsDb.createSession(
        'preview-session',
        'claude',
        tmpProject,
        '',
        '2024-01-01 00:00:00',
        '2024-01-01 00:00:00',
        transcript,
      );
      const superseded = path.join(transcriptDirectory, 'superseded.jsonl');
      await writeFile(superseded, 'y'.repeat(30));
      sessionsDb.markProviderSessionSuperseded({
        providerSessionId: 'preview-session-old',
        provider: 'claude',
        sessionId,
        jsonlPath: superseded,
      });

      const preview = await previewProjectMaintenance({ rules: ['ephemeral-path', 'missing-dir'] });

      const selectedPaths = preview.projects.map((project) => project.path);
      assert.deepEqual(selectedPaths, [tmpProject], 'same path is listed once, and the starred project is skipped');
      assert.equal(preview.totals.projects, 1);
      assert.equal(preview.totals.sessions, 0);
      assert.equal(preview.totals.transcripts, 2);
      assert.equal(preview.totals.bytes, 150);
      assert.deepEqual(preview.skipped, [{ kind: 'project', id: projectsDb.getProjectPath(starredProject)!.project_id, reason: 'starred' }]);
      assert.ok(preview.selectionToken.length > 0);
    } finally {
      if (previousIgnore === undefined) delete process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
      else process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = previousIgnore;
      await rm(transcriptDirectory, { recursive: true, force: true });
    }
  });
});
