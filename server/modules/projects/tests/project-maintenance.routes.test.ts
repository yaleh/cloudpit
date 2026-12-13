import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import projectMaintenanceRoutes from '@/modules/projects/project-maintenance.routes.js';
import { installChatRunRegistryPort } from '@/shared/ports/chat-run-registry.port.js';

const TEMP_PROJECT = '/tmp/project-maintenance-route-temp';
const STARRED_PROJECT = '/tmp/project-maintenance-route-starred';
const RUNNING_PROJECT = '/var/tmp/project-maintenance-route-running';

async function withServer(run: (baseUrl: string, fixtureDirectory: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const previousIgnore = process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
  process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = 'false';
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'project-maintenance-routes-'));
  const fixtureDirectory = await mkdtemp(path.join(tmpdir(), 'project-maintenance-route-files-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use('/api/maintenance/projects', projectMaintenanceRoutes);
  app.use((error: { statusCode?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({ error: { message: error.message } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`, fixtureDirectory);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    if (previousIgnore === undefined) delete process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
    else process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = previousIgnore;
    await rm(tempDirectory, { recursive: true, force: true });
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
}

async function waitForJob(baseUrl: string, jobId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const response = await fetch(`${baseUrl}/api/maintenance/projects/jobs/${jobId}`);
    const body = (await response.json()) as { data?: { job?: Record<string, unknown> }; job?: Record<string, unknown> };
    const job = body.data?.job ?? body.job;
    if (job && (job.status === 'completed' || job.status === 'cancelled')) return job;
    if (Date.now() > deadline) throw new Error(`job ${jobId} did not settle: ${JSON.stringify(job)}`);
    await delay(10);
  }
}

test('AC4: preview -> hide keeps transcripts, delete removes rows + transcripts, starred/running skipped', async () => {
  await withServer(async (baseUrl, fixtureDirectory) => {
    installChatRunRegistryPort({
      getRun: () => undefined,
      isProcessing: (sessionId: string) => sessionId === 'route-running-session',
      listRunningRuns: () => [],
      getRunById: () => ({ status: 'unknown', reason: 'unknown' }),
      getRunBootId: () => null,
    });

    const transcript = path.join(fixtureDirectory, 'route-session.jsonl');
    await writeFile(transcript, 'transcript');
    const superseded = path.join(fixtureDirectory, 'route-session-old.jsonl');
    await writeFile(superseded, 'old');

    projectsDb.createProjectPath(TEMP_PROJECT);
    projectsDb.createProjectPath(STARRED_PROJECT);
    projectsDb.updateProjectIsStarred(STARRED_PROJECT, true);
    projectsDb.createProjectPath(RUNNING_PROJECT);
    const tempProject = projectsDb.getProjectPath(TEMP_PROJECT)!;
    const starredProject = projectsDb.getProjectPath(STARRED_PROJECT)!;
    const runningProject = projectsDb.getProjectPath(RUNNING_PROJECT)!;

    const sessionId = sessionsDb.createSession(
      'route-session', 'claude', TEMP_PROJECT, 'named', '2024-01-01 00:00:00', '2024-01-01 00:00:00', transcript,
    );
    sessionsDb.markProviderSessionSuperseded({
      providerSessionId: 'route-session-superseded',
      provider: 'claude',
      sessionId,
      jsonlPath: superseded,
    });
    sessionsDb.createSession(
      'route-running-session', 'claude', RUNNING_PROJECT, 'running', '2024-01-01 00:00:00', '2024-01-01 00:00:00',
    );

    const previewResponse = await fetch(`${baseUrl}/api/maintenance/projects/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rules: ['ephemeral-path'] }),
    });
    assert.equal(previewResponse.status, 200);
    const previewBody = (await previewResponse.json()) as {
      data?: { preview?: Record<string, any> };
      preview?: Record<string, any>;
    };
    const preview = previewBody.data?.preview ?? previewBody.preview;
    assert.ok(preview, 'preview payload present');
    assert.deepEqual(
      preview.projects.map((project: { path: string }) => project.path).sort(),
      [RUNNING_PROJECT, TEMP_PROJECT].sort(),
      'the starred project is skipped, the rest are selected once',
    );
    assert.deepEqual(preview.skipped, [{ kind: 'project', id: starredProject.project_id, reason: 'starred' }]);
    assert.equal(preview.totals.transcripts >= 2, true);

    const hideResponse = await fetch(`${baseUrl}/api/maintenance/projects/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ selectionToken: preview.selectionToken, mode: 'hide' }),
    });
    assert.equal(hideResponse.status, 202);
    const hideBody = (await hideResponse.json()) as { data?: { jobId?: string }; jobId?: string };
    const hideJob = await waitForJob(baseUrl, String(hideBody.data?.jobId ?? hideBody.jobId));
    assert.equal(hideJob.status, 'completed');
    assert.equal(projectsDb.getProjectPath(TEMP_PROJECT)?.hidden_by_user, 1);
    assert.equal(projectsDb.getProjectPath(RUNNING_PROJECT)?.hidden_by_user, 0, 'running project is skipped');
    const { access } = await import('node:fs/promises');
    await access(transcript);
    await access(superseded);

    // Delete is the second arm: explicit ids, so the starred and running rows are offered too.
    const ids = [tempProject.project_id, starredProject.project_id, runningProject.project_id];
    const deleteResponse = await fetch(`${baseUrl}/api/maintenance/projects/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectIds: ids, mode: 'delete' }),
    });
    const deleteBody = (await deleteResponse.json()) as { data?: { jobId?: string }; jobId?: string };
    const deleteJob = await waitForJob(baseUrl, String(deleteBody.data?.jobId ?? deleteBody.jobId));

    assert.equal(deleteJob.status, 'completed');
    assert.equal(projectsDb.getProjectPath(TEMP_PROJECT), null);
    assert.equal(sessionsDb.getSessionById(sessionId), null);
    assert.equal(projectsDb.getProjectPath(STARRED_PROJECT)?.isStarred, 1, 'starred stays');
    assert.equal(projectsDb.getProjectPath(RUNNING_PROJECT)?.hidden_by_user, 0, 'running stays untouched');
    await assert.rejects(access(transcript));
    await assert.rejects(access(superseded));
  });
});
