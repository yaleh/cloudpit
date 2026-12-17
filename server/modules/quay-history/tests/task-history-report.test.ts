import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createTaskHistoryReportService, REPORT_SCHEMA } from '../task-history-report.service.js';
import type { TaskHistoryReportReading } from '../task-history-report.types.js';

/**
 * The task-history report store reader (THSR-004).
 *
 * These cases drive the REAL reader over temp run directories: latest-success selection, the
 * preserved-success-beside-a-failed-refresh rule, stale/freshness, shared-root project filtering,
 * schema drift, judgment-store degradation and read-only behaviour. Nothing is mocked — the
 * transport's whole job is deciding which files to read.
 */

const PROJECT_ID = 'cloudpit-project-uuid';
const PROJECT_PATH = '/workspace/project';
const NOW = Date.parse('2026-12-14T12:00:00.000Z');

function report(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: REPORT_SCHEMA,
    reportHash: 'sha256:report',
    generatedAt: '2026-12-14T00:00:00.000Z',
    provider: { id: 'recorded-fixture', kind: 'command', model: 'fixture:model' },
    promptVersion: 'task-history-semantic-prompt/v1',
    schemaVersion: '1.0.0',
    snapshotHash: 'sha256:snapshot',
    inputHash: 'sha256:input',
    mechanicalBaseline: { taskCount: 3, statusCounts: { done: 2, 'needs-human': 1 } },
    taskSemantics: [
      { taskId: 'task-b', status: 'done', labels: ['gap'], dependsOn: [] },
      { taskId: 'task-a', status: 'needs-human', labels: ['gap'], dependsOn: [] },
    ],
    themes: [{ id: 'theme-1', title: 'Theme One' }],
    developments: [
      {
        id: 'dev-old',
        themeId: 'theme-1',
        taskId: 'task-a',
        at: '2026-12-10T00:00:00.000Z',
        expectation: 'old',
        interpretation: 'old reading',
        currentBoundary: 'old boundary',
        evidence: [{ taskId: 'task-a', section: 'proposal', startLine: 1, endLine: 2, excerptHash: 'sha256:e1' }],
      },
      {
        id: 'dev-new',
        themeId: 'theme-1',
        taskId: 'task-b',
        at: '2026-12-12T00:00:00.000Z',
        expectation: 'new',
        interpretation: 'new reading',
        currentBoundary: 'new boundary',
        evidence: [{ taskId: 'task-b', section: 'evidence', startLine: 5, endLine: 6, excerptHash: 'sha256:e2' }],
      },
    ],
    openItems: [
      {
        id: 'open-1',
        category: 'needs-human-verification',
        status: 'pending-verification',
        source: 'mechanical',
        question: 'Is task-a verified?',
        reason: 'pending',
        taskIds: ['task-a'],
        evidenceRefs: [],
      },
    ],
    ...overrides,
  };
}

const STORE = {
  schema: 'task-history-judgment-store/v1',
  schemaVersion: '1.0.0',
  createdAt: '2026-12-14T00:00:00.000Z',
  updatedAt: '2026-12-14T00:00:00.000Z',
  judgments: [
    {
      judgmentId: 'judgment-open',
      status: 'open',
      question: 'Which reading is right?',
      createdAt: '2026-12-14T00:00:00.000Z',
      creationTrigger: { kind: 'uncertain-input', key: 'k', detail: 'd' },
      candidateInterpretations: [
        {
          id: 'candidate-1',
          interpretation: 'It is unknown.',
          evidenceFor: [{ kind: 'model', taskId: 'task-a', section: null, excerptHash: null, detail: 'x' }],
          evidenceAgainst: [{ kind: 'mechanical', taskId: 'task-b', section: null, excerptHash: null, detail: 'y' }],
        },
        { id: 'candidate-2', interpretation: 'It is done.', evidenceFor: [], evidenceAgainst: [] },
      ],
      positiveEvidence: [],
      negativeEvidence: [{ kind: 'mechanical', taskId: 'task-a', section: null, excerptHash: null, detail: 'needs-human' }],
    },
    { judgmentId: 'judgment-resolved', status: 'resolved', question: 'Settled?', candidateInterpretations: [] },
  ],
};

function writeRun(root: string, runId: string, options: {
  report?: Record<string, unknown> | null;
  manifest?: Record<string, unknown> | null;
  judgments?: Record<string, unknown> | null;
} = {}): string {
  const dir = path.join(root, runId);
  fs.mkdirSync(dir, { recursive: true });
  if (options.report !== null) {
    fs.writeFileSync(path.join(dir, 'report.json'), `${JSON.stringify(options.report ?? report(), null, 2)}\n`);
  }
  if (options.manifest != null) {
    fs.writeFileSync(path.join(dir, 'run.json'), `${JSON.stringify(options.manifest, null, 2)}\n`);
  }
  if (options.judgments !== null) {
    fs.writeFileSync(path.join(dir, 'judgments.json'), `${JSON.stringify(options.judgments ?? STORE, null, 2)}\n`);
  }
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

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-report-store-'));
}

test('selects the latest successful run and projects mechanical facts apart from semantics', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeRun(root, 'run-old', { report: report({ generatedAt: '2026-12-01T00:00:00.000Z', reportHash: 'sha256:old' }) });
  writeRun(root, 'run-new', {
    report: report({ generatedAt: '2026-12-13T00:00:00.000Z', reportHash: 'sha256:new' }),
  });
  const service = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => root });
  const reading = await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });

  assert.equal(reading.ok, true);
  if (!reading.ok) return;
  assert.equal(reading.state, 'fresh');
  assert.equal(reading.runId, 'run-new');
  assert.equal(reading.run.reportHash, 'sha256:new');
  assert.equal(reading.run.providerId, 'recorded-fixture');
  assert.equal(reading.run.promptVersion, 'task-history-semantic-prompt/v1');
  assert.equal(reading.failure, null);
  // Mechanical facts come from the baseline/semantics, not from the model prose.
  assert.deepEqual(reading.mechanical.statusCounts, { done: 2, 'needs-human': 1 });
  assert.deepEqual(reading.mechanical.tasks.map((task) => task.taskId), ['task-a', 'task-b']);
  // Developments are newest-first and carry their explicit evidence refs.
  assert.deepEqual(reading.developments.map((development) => development.id), ['dev-new', 'dev-old']);
  assert.equal(reading.developments[0]?.themeTitle, 'Theme One');
  assert.deepEqual(reading.developments[0]?.evidence.map((ref) => ref.taskId), ['task-b']);
  // Open items and open judgments are projected; resolved judgments are not re-presented.
  assert.deepEqual(reading.openItems.map((item) => item.id), ['open-1']);
  assert.deepEqual(reading.judgments.map((judgment) => judgment.judgmentId), ['judgment-open']);
  assert.equal(reading.judgments[0]?.candidateInterpretations.length, 2);
  assert.deepEqual(reading.authority, { surface: 'quay-board', projectId: PROJECT_ID });
});

test('a newer failed run is reported beside the preserved success, never instead of it', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeRun(root, 'run-success', { report: report({ generatedAt: '2026-12-10T00:00:00.000Z' }) });
  writeRun(root, 'run-failed', {
    report: null,
    manifest: {
      schema: 'task-history-report-run-store/v1',
      runId: 'run-failed',
      status: 'failed',
      finishedAt: '2026-12-13T00:00:00.000Z',
      error: { code: 'provider-429', message: 'rate limited' },
    },
  });
  const service = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => root });
  const reading = await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });

  assert.equal(reading.ok, true);
  if (!reading.ok) return;
  assert.equal(reading.runId, 'run-success');
  assert.equal(reading.generatedAt, '2026-12-10T00:00:00.000Z');
  assert.deepEqual(reading.failure, {
    runId: 'run-failed',
    at: '2026-12-13T00:00:00.000Z',
    code: 'provider-429',
    message: 'rate limited',
  });
});

test('a newer invalid report is a failed refresh, and the previous success is still served', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeRun(root, 'run-good', { report: report({ generatedAt: '2026-12-10T00:00:00.000Z' }) });
  writeRun(root, 'run-broken', { report: report({ schema: 'not-the-report-schema', generatedAt: '2026-12-13T00:00:00.000Z' }) });
  const service = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => root });
  const reading = await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });

  assert.equal(reading.ok, true);
  if (!reading.ok) return;
  assert.equal(reading.runId, 'run-good');
  assert.equal(reading.failure?.code, 'report-invalid');
});

test('stale is measured against the injected clock and the freshness ceiling', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeRun(root, 'run-success', { report: report({ generatedAt: '2026-11-01T00:00:00.000Z' }) });
  const service = createTaskHistoryReportService({
    now: () => NOW,
    runsRoot: () => root,
    maxAgeMs: () => 24 * 60 * 60 * 1000,
  });
  const reading = await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });

  assert.equal(reading.ok, true);
  if (!reading.ok) return;
  assert.equal(reading.state, 'stale');
  assert.equal(reading.freshness.stale, true);
  assert.ok(reading.freshness.ageMs > reading.freshness.maxAgeMs);
});

test('an empty store answers none, never an empty success', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => root });
  const reading = await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });

  assert.deepEqual(reading, { ok: false, state: 'none', projectId: PROJECT_ID, reason: 'no-report-run', readErrors: [] });
});

test('a store root that does not exist answers none; an unreadable one answers error', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const missing = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => path.join(root, 'absent') });
  assert.equal((await missing.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH })).state, 'none');

  const blocked = path.join(root, 'not-a-directory');
  fs.writeFileSync(blocked, 'x');
  const unreadable = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => blocked });
  const reading = await unreadable.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });
  assert.equal(reading.ok, false);
  assert.equal(reading.state, 'error');
});

test('a shared root skips runs that declare another project, and reads the matching one', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeRun(root, 'run-other', {
    report: report({ generatedAt: '2026-12-13T00:00:00.000Z' }),
    manifest: { runId: 'run-other', projectId: 'other-project', projectPath: '/workspace/other', status: 'success' },
  });
  writeRun(root, 'run-mine', {
    report: report({ generatedAt: '2026-12-11T00:00:00.000Z' }),
    manifest: { runId: 'run-mine', projectPath: PROJECT_PATH, status: 'success' },
  });
  const service = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => root });
  const reading = await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });

  assert.equal(reading.ok, true);
  if (!reading.ok) return;
  assert.equal(reading.runId, 'run-mine');
});

test('an unreadable judgment store degrades to no judgments and reports the read error', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = writeRun(root, 'run-success', { report: report(), judgments: null });
  fs.writeFileSync(path.join(dir, 'judgments.json'), '{not json');
  const service = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => root });
  const reading = await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });

  assert.equal(reading.ok, true);
  if (!reading.ok) return;
  assert.deepEqual(reading.judgments, []);
  assert.deepEqual(reading.readErrors, ['judgments-malformed']);
});

test('reading is read-only: the store tree is byte-identical before and after', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeRun(root, 'run-success', { report: report() });
  const before = hashTree(root);
  const service = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => root });
  await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH });
  assert.equal(hashTree(root), before);
});

test('no task/session association is guessed: the document carries explicit task ids only', async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeRun(root, 'run-success', { report: report() });
  const service = createTaskHistoryReportService({ now: () => NOW, runsRoot: () => root });
  const reading = (await service.read({ projectId: PROJECT_ID, projectPath: PROJECT_PATH })) as TaskHistoryReportReading;

  const serialized = JSON.stringify(reading);
  assert.equal(serialized.includes('sessionId'), false);
  assert.equal(serialized.includes('/session/'), false);
  const taskIds = new Set(reading.mechanical.tasks.map((task) => task.taskId));
  for (const development of reading.developments) {
    for (const ref of development.evidence) assert.ok(taskIds.has(ref.taskId), `${ref.taskId} was invented`);
  }
});
