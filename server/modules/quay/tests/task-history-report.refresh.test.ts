import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import type { Express } from 'express';

import {
  createTaskHistoryRefreshService,
  type GenerationOutcome,
  type GenerationPlan,
} from '../task-history-report.refresh.service.js';
import { registerTaskHistoryReportRoute } from '../task-history-report.routes.js';
import { createTaskHistoryReportService, REPORT_SCHEMA } from '../task-history-report.service.js';

/**
 * The manual generation job and its HTTP surface (THSR-005, in-process since THSR-006).
 *
 * Real express routes over real loopback HTTP for the 202/409 contract; an injected in-process
 * runner stands in for the generation service so timing is deterministic and no model is called.
 * The run directories the runner would write are written by the case itself, so the refresh state
 * machine and the store reader are exercised against the same bytes production reads.
 */

const PROJECT_ID = 'cloudpit-project-uuid';
const NOW = Date.parse('2026-12-14T12:00:00.000Z');

function reportFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: REPORT_SCHEMA,
    reportHash: 'sha256:report',
    generatedAt: '2026-12-14T00:00:00.000Z',
    provider: { id: 'task-history', kind: 'inference-profile', model: 'fixture:model', profile: 'task-history', protocol: 'openai' },
    promptVersion: 'task-history-semantic-prompt/v1',
    schemaVersion: '1.0.0',
    snapshotHash: 'sha256:snapshot',
    inputHash: 'sha256:input',
    mechanicalBaseline: { taskCount: 2, statusCounts: { done: 1, 'needs-human': 1 } },
    taskSemantics: [
      { taskId: 'task-a', status: 'done', labels: ['gap'], dependsOn: [] },
      { taskId: 'task-b', status: 'needs-human', labels: ['gap'], dependsOn: [] },
    ],
    themes: [{ id: 'theme-1', title: 'Theme One' }],
    developments: [],
    openItems: [],
    ...overrides,
  };
}

function writeRun(root: string, runId: string, manifest: Record<string, unknown>, report?: Record<string, unknown>): string {
  const dir = path.join(root, runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (report !== undefined) fs.writeFileSync(path.join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  return dir;
}

function hashTree(root: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) {
        hash.update(`d:${path.relative(root, full)}\n`);
        walk(full);
      } else {
        hash.update(`f:${path.relative(root, full)}:${fs.readFileSync(full, 'utf8')}\n`);
      }
    }
  };
  walk(root);
  return hash.digest('hex');
}

function tempProject(t: { after: (fn: () => void) => void }): { project: string; tasks: string; store: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-refresh-service-'));
  const project = path.join(root, 'project');
  const tasks = path.join(project, 'tasks');
  const store = path.join(project, '.quay', 'task-history-reports');
  fs.mkdirSync(tasks, { recursive: true });
  fs.writeFileSync(path.join(tasks, 'THSR-README.md'), '# fixture task store\n');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { project, tasks, store };
}

function request(port: number, method: string, urlPath: string): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: { 'content-type': 'application/json' } }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { raw += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) as Record<string, unknown> });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function withServer(app: Express, run: (port: number) => Promise<void>): Promise<void> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  try {
    await run(port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Let the launched in-process run reach its terminal state. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
}

test('POST starts one job (202), a second trigger is refused (409) without a second run, and polling reaches success', async (t) => {
  const { project, tasks, store } = tempProject(t);
  const tasksBefore = hashTree(tasks);
  const plans: GenerationPlan[] = [];
  let finish: ((outcome: GenerationOutcome) => void) | null = null;
  const refresh = createTaskHistoryRefreshService({
    now: () => NOW,
    runsRoot: () => store,
    settingsPath: () => null,
    makeRunId: () => 'run-2026-12-14',
    generate: (plan) => {
      plans.push(plan);
      return new Promise<GenerationOutcome>((resolve) => { finish = resolve; });
    },
  });
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerTaskHistoryReportRoute(router, {
    resolveProjectPath: (id) => (id === PROJECT_ID ? project : null),
    service: createTaskHistoryReportService({ now: () => NOW, runsRoot: () => store }),
    cockpitOnly: (_req, _res, next) => next(),
    refreshService: refresh,
  });
  app.use('/api/quay', router);

  await withServer(app, async (port) => {
    const first = await request(port, 'POST', `/api/quay/${PROJECT_ID}/task-history-report/refresh`);
    assert.equal(first.status, 202);
    assert.equal(first.body.ok, true);
    assert.equal(first.body.runId, 'run-2026-12-14');
    assert.equal(first.body.status, 'running');

    const second = await request(port, 'POST', `/api/quay/${PROJECT_ID}/task-history-report/refresh`);
    assert.equal(second.status, 409);
    assert.deepEqual(second.body, { ok: false, reason: 'generation-in-flight', projectId: PROJECT_ID });
    assert.equal(plans.length, 1, 'the refusal must not launch a second run');
    assert.equal(plans[0]?.settingsPath, null, 'the in-process plan carries the feature settings path');

    // The run publishes a succeeded directory and reports its outcome.
    writeRun(store, 'run-2026-12-14', {
      schema: 'task-history-report-run-store/v1',
      runId: 'run-2026-12-14',
      projectPath: project,
      status: 'succeeded',
      finishedAt: new Date(NOW).toISOString(),
    }, reportFixture());
    finish?.({ ok: true, code: null, message: null, finishedAt: new Date(NOW).toISOString() });
    await settle();

    const polled = await request(port, 'GET', `/api/quay/${PROJECT_ID}/task-history-report/generation`);
    assert.equal(polled.status, 200);
    const generation = polled.body.generation as Record<string, unknown>;
    assert.equal(generation.status, 'succeeded');
    assert.equal(generation.runId, 'run-2026-12-14');
    assert.equal(generation.code, null);

    const reading = await request(port, 'GET', `/api/quay/${PROJECT_ID}/task-history-report`);
    assert.equal(reading.body.ok, true);
    assert.equal(reading.body.runId, 'run-2026-12-14');
  });

  assert.equal(hashTree(tasks), tasksBefore, 'the generation path never writes the task store');
});

test('a failed run is reported beside the preserved success and names its code/message', async (t) => {
  const { project, store } = tempProject(t);
  writeRun(store, 'run-good', {
    schema: 'task-history-report-run-store/v1',
    runId: 'run-good',
    projectPath: project,
    status: 'succeeded',
    finishedAt: '2026-12-10T00:00:00.000Z',
  }, reportFixture({ generatedAt: '2026-12-10T00:00:00.000Z' }));

  const refresh = createTaskHistoryRefreshService({
    now: () => NOW,
    runsRoot: () => store,
    settingsPath: () => '/tmp/configured.json',
    makeRunId: () => 'run-bad',
    generate: async () => ({ ok: false, code: 'profile-unconfigured', message: 'no shared inference profile is configured for this feature', finishedAt: '2026-12-13T00:00:00.000Z' }),
  });
  const started = await refresh.start({ projectId: PROJECT_ID, projectPath: project });
  assert.equal(started.ok, true);
  await settle();

  writeRun(store, 'run-bad', {
    schema: 'task-history-report-run-store/v1',
    runId: 'run-bad',
    projectPath: project,
    status: 'failed',
    finishedAt: '2026-12-13T00:00:00.000Z',
    errorCode: 'profile-unconfigured',
    errorMessage: 'no shared inference profile is configured for this feature',
    error: { code: 'profile-unconfigured', message: 'no shared inference profile is configured for this feature' },
  });

  const state = await refresh.status({ projectId: PROJECT_ID, projectPath: project });
  assert.equal(state.status, 'failed');
  assert.equal(state.code, 'profile-unconfigured');
  assert.equal(state.finishedAt, '2026-12-13T00:00:00.000Z');

  const reading = await createTaskHistoryReportService({ now: () => NOW, runsRoot: () => store })
    .read({ projectId: PROJECT_ID, projectPath: project });
  assert.equal(reading.ok, true);
  if (!reading.ok) return;
  assert.equal(reading.runId, 'run-good', 'the old success is still served');
  assert.deepEqual(reading.failure, {
    runId: 'run-bad',
    at: '2026-12-13T00:00:00.000Z',
    code: 'profile-unconfigured',
    message: 'no shared inference profile is configured for this feature',
  });
});

test('a stale lock is superseded and a fresh foreign lock is not', async (t) => {
  const { project, store } = tempProject(t);
  fs.mkdirSync(store, { recursive: true });
  const lockPath = path.join(store, '.refresh.lock');
  const success = async (): Promise<GenerationOutcome> => ({ ok: true, code: null, message: null, finishedAt: new Date(NOW).toISOString() });

  // A dead server's lock (pid not alive) is recoverable.
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: 999_999, runId: 'run-dead', startedAt: new Date(NOW - 60_000).toISOString(), childPid: null, projectId: PROJECT_ID,
  }));
  const refresh = createTaskHistoryRefreshService({
    now: () => NOW,
    runsRoot: () => store,
    settingsPath: () => null,
    isProcessAlive: () => false,
    generate: success,
  });
  const recovered = await refresh.start({ projectId: PROJECT_ID, projectPath: project });
  assert.equal(recovered.ok, true, 'a crashed owner must not wedge the button');

  // A live foreign owner inside the stale ceiling is respected.
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: 123_456, runId: 'run-live', startedAt: new Date(NOW - 1_000).toISOString(), childPid: null, projectId: PROJECT_ID,
  }));
  const second = createTaskHistoryRefreshService({
    now: () => NOW,
    runsRoot: () => store,
    settingsPath: () => null,
    isProcessAlive: () => true,
    generate: success,
  });
  const refused = await second.start({ projectId: PROJECT_ID, projectPath: project });
  assert.deepEqual(refused, { ok: false, reason: 'generation-in-flight' });

  // A live owner older than the ceiling is stale and is superseded.
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: 123_456, runId: 'run-old', startedAt: new Date(NOW - 3_600_000).toISOString(), childPid: null, projectId: PROJECT_ID,
  }));
  const stale = createTaskHistoryRefreshService({
    now: () => NOW,
    runsRoot: () => store,
    settingsPath: () => null,
    isProcessAlive: () => true,
    generate: success,
  });
  const superseded = await stale.start({ projectId: PROJECT_ID, projectPath: project });
  assert.equal(superseded.ok, true, 'an owner past the stale ceiling is superseded');
});

test('a run reads the feature block by the shared precedence: env > project > server-level > defaults', async (t) => {
  const { project, store } = tempProject(t);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-feature-home-'));
  const serverFile = path.join(home, '.config', 'cloudpit', 'task-history-report.settings.json');
  const localFile = path.join(project, '.quay', 'task-history-report.settings.json');
  const envFile = path.join(home, 'named.settings.json');
  fs.mkdirSync(path.dirname(serverFile), { recursive: true });
  for (const file of [serverFile, localFile, envFile]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ schema: 'task-history-report-settings/v2', profile: 'task-history', batchSize: 4 })}\n`);
  }
  const previousHome = process.env.HOME;
  const previousEnv = process.env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousEnv === undefined) delete process.env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS;
    else process.env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS = previousEnv;
    fs.rmSync(home, { recursive: true, force: true });
  });
  process.env.HOME = home;
  delete process.env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS;

  const plans: GenerationPlan[] = [];
  const refresh = createTaskHistoryRefreshService({
    now: () => NOW,
    runsRoot: () => store,
    // A leftover lock from the previous start is superseded, so each leg exercises only the
    // settings-path resolution this case is about.
    isProcessAlive: () => false,
    generate: (plan) => {
      plans.push(plan);
      return Promise.resolve({ ok: true, code: null, message: null, finishedAt: new Date(NOW).toISOString() });
    },
  });
  const start = async (): Promise<string | null> => {
    plans.length = 0;
    await refresh.start({ projectId: PROJECT_ID, projectPath: project });
    await settle();
    return plans[0]?.settingsPath ?? null;
  };

  assert.equal(await start(), localFile, 'the project override wins over the server-level file');
  fs.rmSync(localFile);
  assert.equal(await start(), serverFile, 'with no project override the server-level Settings file is read');
  process.env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS = envFile;
  assert.equal(await start(), envFile, 'the explicitly named path wins over both');
  fs.rmSync(serverFile);
  delete process.env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS;
  assert.equal(await start(), null, 'no file at all is the shipped-default state');
});

