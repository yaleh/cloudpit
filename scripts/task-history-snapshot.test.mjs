/**
 * Criterion tests for `scripts/task-history-snapshot.mjs` (THSR-001).
 *
 * Run: node --test scripts/task-history-snapshot.test.mjs
 *
 * The arms map to the task's AC:
 *   1. discovery from a window (never an id list) + explicit transitive dependency closure;
 *   2. repeated reads of unchanged content produce the same snapshot hash, and replay from the
 *      frozen manifest produces the same baseline without rereading mutable tasks;
 *   3. the baseline carries status/label counts, explicit dependencies, the timestamp source and
 *      incomplete-input/read-error metadata;
 *   4. the task source stays byte-for-byte unchanged, and missing history timestamps, truncation
 *      and malformed/read-failed input are all covered.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildBaseline,
  buildSnapshot,
  canonicalJson,
  parseTaskFrontmatter,
  readConfig,
} from './task-history-snapshot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'task-history-snapshot.mjs');
const FIXTURE = path.join(HERE, '__fixtures__', 'task-history', 'frozen-10');

/**
 * Per-test temp root, removed afterwards.
 * @param {import('node:test').TestContext} t
 * @returns {string}
 */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-history-snapshot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Writes one valid native-store task file.
 * @param {string} tasksDir
 * @param {string} id
 * @param {{ status?: string, labels?: string[], dependsOn?: string[], title?: string, raw?: string }} [options]
 * @returns {string}
 */
function writeTask(tasksDir, id, options = {}) {
  fs.mkdirSync(tasksDir, { recursive: true });
  const filePath = path.join(tasksDir, `${id}.md`);
  if (options.raw !== undefined) {
    fs.writeFileSync(filePath, options.raw);
    return filePath;
  }
  const labels = options.labels ?? ['gap'];
  const dependsOn = options.dependsOn ?? [];
  const lines = [
    '---',
    `id: ${id}`,
    `title: ${options.title ?? id}`,
    `status: ${options.status ?? 'done'}`,
    'labels:',
    ...labels.map((label) => `  - ${label}`),
  ];
  if (dependsOn.length === 0) {
    lines.push('depends_on: []');
  } else {
    lines.push('depends_on:', ...dependsOn.map((dependency) => `  - ${dependency}`));
  }
  lines.push('---', '', '## Proposal', '', 'fixture task', '');
  fs.writeFileSync(filePath, lines.join('\n'));
  return filePath;
}

/**
 * Writes the transition log. Each entry is either an object (serialised) or a raw line.
 * @param {string} eventsFile
 * @param {(Record<string, unknown> | string)[]} entries
 */
function writeEvents(eventsFile, entries) {
  fs.writeFileSync(
    eventsFile,
    `${entries.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n')}\n`,
  );
}

/**
 * Snapshot of every file under `dir`: path → {sha256, size, mtimeMs}.
 * @param {string} dir
 * @returns {Record<string, string>}
 */
function hashTree(dir) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (!stat.isFile()) continue;
    const sha = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    out[name] = `${sha}:${stat.size}:${stat.mtimeMs}`;
  }
  return out;
}

/**
 * Runs the real CLI and returns {status, stdout, stderr}.
 * @param {string[]} args
 * @returns {{ status: number|null, stdout: string, stderr: string }}
 */
function runCli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('frozen 10-task set: window discovery, Agent Teams closure, 9/1 baseline, stable hash, offline replay', (t) => {
  const outDir = tempDir(t);
  // The replay leg below must be able to move the task store away. That move is done on a
  // PER-TEST COPY: `npm run test:scripts` runs files concurrently, and renaming the shared
  // `__fixtures__` directory out from under `task-history-report.test.mjs` turned a sibling
  // read into ENOENT (measured 2026-12-19). The copy keeps the same bytes and config shape.
  const fixture = tempDir(t);
  fs.cpSync(FIXTURE, fixture, { recursive: true });
  const fixtureConfig = path.join(fixture, 'config.json');
  const tasksDir = path.join(fixture, 'tasks');
  const before = hashTree(tasksDir);

  const first = runCli([
    'run', '--config', fixtureConfig, '--now', '2026-12-14T00:00:00Z', '--out-dir', outDir,
  ]);
  assert.equal(first.status, 0, first.stderr);
  const summary = JSON.parse(first.stdout);
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
  const baseline = buildBaseline(manifest);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'baseline.json'), 'utf8')), baseline);

  // AC1: roots came from the window, not an id list; closure added the transitive prerequisite.
  assert.equal(manifest.dependencyClosure.roots.length, 10);
  assert.deepEqual(manifest.dependencyClosure.addedByClosure, ['codebuddy-agent-teams-default-off']);
  assert.equal(manifest.tasks.length, 11);

  // AC3 + DoD: the frozen comparison set's mechanical baseline.
  assert.equal(baseline.countScope, 'root-tasks');
  assert.equal(baseline.rootTaskCount, 10);
  assert.deepEqual(baseline.statusCounts, { done: 9, 'needs-human': 1 });
  assert.ok(
    baseline.dependencyEdges.some(
      (edge) => edge.from === 'codebuddy-agent-teams-observation-unattended'
        && edge.to === 'codebuddy-agent-teams-process-wake-unattended',
    ),
    'the Agent Teams explicit dependency edge (process-wake depends_on observation) must be present',
  );
  assert.equal(manifest.snapshotHash, baseline.snapshotHash);
  assert.equal(summary.snapshotHash, manifest.snapshotHash);

  // AC2: a second read at a different query time hashes identically.
  const secondDir = tempDir(t);
  const second = runCli([
    'run', '--config', fixtureConfig, '--now', '2026-12-15T12:34:56Z', '--out-dir', secondDir,
  ]);
  assert.equal(second.status, 0, second.stderr);
  const secondManifest = JSON.parse(fs.readFileSync(path.join(secondDir, 'manifest.json'), 'utf8'));
  assert.equal(secondManifest.snapshotHash, manifest.snapshotHash);
  assert.deepEqual(secondManifest.tasks, manifest.tasks);
  assert.notEqual(secondManifest.query.generatedAt, manifest.query.generatedAt);

  // AC2: replay from the frozen manifest alone. Remove the store to prove it is not reread.
  const gone = `${tasksDir}.moved`;
  fs.renameSync(tasksDir, gone);
  t.after(() => { if (fs.existsSync(gone)) fs.renameSync(gone, tasksDir); });
  const replay = runCli(['baseline', '--manifest', path.join(outDir, 'manifest.json')]);
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(JSON.parse(replay.stdout), baseline);
  fs.renameSync(gone, tasksDir);

  // AC4: the task source stayed byte-for-byte unchanged (content, size and mtime).
  assert.deepEqual(hashTree(tasksDir), before);
});

test('discovery uses the window, adds the transitive depends_on closure, and replay never rereads the store', (t) => {
  const root = tempDir(t);
  const tasksDir = path.join(root, 'tasks');
  const eventsFile = path.join(root, 'events.jsonl');
  writeTask(tasksDir, 'A', { dependsOn: ['B'] });
  writeTask(tasksDir, 'B', { dependsOn: ['C'] });
  writeTask(tasksDir, 'C');
  writeTask(tasksDir, 'Z');
  writeEvents(eventsFile, [
    { taskId: 'A', at: '2026-12-12T10:00:00Z' },
    { taskId: 'Z', at: '2026-12-12T11:00:00Z' },
    // Out-of-window history: it marks B/C as having a timestamp, but must NOT make them roots.
    { taskId: 'B', at: '2026-12-01T00:00:00Z' },
    { taskId: 'C', at: '2026-12-01T00:00:00Z' },
  ]);

  const manifest = buildSnapshot({
    tasksDir,
    eventsFile,
    window: { from: '2026-12-12T00:00:00Z', to: '2026-12-13T00:00:00Z' },
    maxTasks: 100,
    includeTasksWithoutHistoryByMtime: false,
    generatedAt: '2026-12-14T00:00:00Z',
  });

  assert.deepEqual(manifest.dependencyClosure.roots, ['A', 'Z']);
  assert.deepEqual(manifest.dependencyClosure.addedByClosure, ['B', 'C']);
  assert.deepEqual(manifest.tasks.map((task) => task.id), ['A', 'B', 'C', 'Z']);
  assert.deepEqual(
    manifest.tasks.map((task) => task.selection),
    ['status-event', 'dependency-closure', 'dependency-closure', 'status-event'],
  );
  assert.deepEqual(manifest.dependencyClosure.edges, [
    { task: 'A', dependsOn: 'B' },
    { task: 'B', dependsOn: 'C' },
  ]);

  const baseline = buildBaseline(manifest);
  assert.deepEqual(baseline.dependencyEdges, [
    { from: 'B', to: 'A' },
    { from: 'C', to: 'B' },
  ]);

  // Offline replay: the store can be gone and the baseline is unchanged.
  const manifestPath = path.join(root, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.rmSync(tasksDir, { recursive: true, force: true });
  fs.rmSync(eventsFile, { force: true });
  const replay = runCli(['baseline', '--manifest', manifestPath]);
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(JSON.parse(replay.stdout), baseline);
});

test('missing history timestamps fall back to file mtime (or none) and are recorded as incomplete input', (t) => {
  const root = tempDir(t);
  const tasksDir = path.join(root, 'tasks');
  const eventsFile = path.join(root, 'events.jsonl');
  writeTask(tasksDir, 'A', { dependsOn: ['D'] });
  writeTask(tasksDir, 'M');
  writeTask(tasksDir, 'D');
  writeEvents(eventsFile, [{ taskId: 'A', at: '2026-12-12T10:00:00Z' }]);

  const inWindow = new Date('2026-12-12T12:00:00Z');
  const outside = new Date('2026-11-01T00:00:00Z');
  fs.utimesSync(path.join(tasksDir, 'M.md'), inWindow, inWindow);
  fs.utimesSync(path.join(tasksDir, 'D.md'), outside, outside);

  const manifest = buildSnapshot({
    tasksDir,
    eventsFile,
    window: { from: '2026-12-12T00:00:00Z', to: '2026-12-13T00:00:00Z' },
    maxTasks: 100,
    includeTasksWithoutHistoryByMtime: true,
    generatedAt: '2026-12-14T00:00:00Z',
  });

  assert.deepEqual(manifest.dependencyClosure.roots, ['A', 'M']);
  assert.equal(manifest.timeSource.perTask.A, 'status-event');
  assert.equal(manifest.timeSource.perTask.M, 'file-mtime');
  assert.equal(manifest.timeSource.perTask.D, 'none');
  assert.deepEqual(manifest.timeSource.missingHistoryTimestamps, ['D', 'M']);

  const baseline = buildBaseline(manifest);
  assert.deepEqual(baseline.timestampSource.counts, { 'file-mtime': 1, none: 1, 'status-event': 1 });
  assert.deepEqual(baseline.incompleteInput.missingHistoryTimestamps, ['D', 'M']);
  assert.equal(baseline.incompleteInput.hasReadErrors, false);
});

test('truncation keeps the most recent roots deterministically and is explicit in the baseline', (t) => {
  const root = tempDir(t);
  const tasksDir = path.join(root, 'tasks');
  const eventsFile = path.join(root, 'events.jsonl');
  for (const id of ['R1', 'R2', 'R3']) writeTask(tasksDir, id);
  writeEvents(eventsFile, [
    { taskId: 'R1', at: '2026-12-12T09:00:00Z' },
    { taskId: 'R2', at: '2026-12-12T10:00:00Z' },
    { taskId: 'R3', at: '2026-12-12T11:00:00Z' },
  ]);

  const manifest = buildSnapshot({
    tasksDir,
    eventsFile,
    window: { from: '2026-12-12T00:00:00Z', to: '2026-12-13T00:00:00Z' },
    maxTasks: 2,
    includeTasksWithoutHistoryByMtime: false,
    generatedAt: '2026-12-14T00:00:00Z',
  });

  assert.deepEqual(manifest.truncation, {
    truncated: true,
    limit: 2,
    rootCandidates: 3,
    rootsKept: 2,
    rootsOmitted: ['R1'],
  });
  assert.deepEqual(manifest.dependencyClosure.roots, ['R2', 'R3']);
  assert.deepEqual(manifest.tasks.map((task) => task.id), ['R2', 'R3']);

  const baseline = buildBaseline(manifest);
  assert.equal(baseline.incompleteInput.truncated, true);
  assert.equal(baseline.incompleteInput.rootsOmitted, 1);
});

test('malformed and read-failed input is recorded, never fatal', (t) => {
  const root = tempDir(t);
  const tasksDir = path.join(root, 'tasks');
  const eventsFile = path.join(root, 'events.jsonl');
  writeTask(tasksDir, 'Good', { status: 'needs-human' });
  writeTask(tasksDir, 'Bad', { raw: 'no frontmatter at all\n' });
  fs.mkdirSync(path.join(tasksDir, 'Dir.md'));
  writeEvents(eventsFile, [
    { taskId: 'Good', at: '2026-12-12T10:00:00Z' },
    { taskId: 'Bad', at: '2026-12-12T10:01:00Z' },
    { taskId: 'Dir', at: '2026-12-12T10:02:00Z' },
    { taskId: 'Missing', at: '2026-12-12T10:03:00Z' },
    { taskId: 'NoTimestamp' },
    '{ this is not json',
  ]);

  const manifest = buildSnapshot({
    tasksDir,
    eventsFile,
    window: { from: '2026-12-12T00:00:00Z', to: '2026-12-13T00:00:00Z' },
    maxTasks: 100,
    includeTasksWithoutHistoryByMtime: false,
    generatedAt: '2026-12-14T00:00:00Z',
  });

  assert.deepEqual(manifest.tasks.map((task) => task.id), ['Good']);
  const kinds = manifest.readErrors.map((error) => error.kind).sort();
  assert.deepEqual(kinds, [
    'invalid-event-timestamp',
    'malformed-event',
    'malformed-frontmatter',
    'read-failed',
    'read-failed',
  ]);

  const baseline = buildBaseline(manifest);
  assert.equal(baseline.incompleteInput.hasReadErrors, true);
  assert.equal(baseline.incompleteInput.readErrorCount, 5);
  assert.deepEqual(baseline.statusCounts, { 'needs-human': 1 });
});

test('a missing transition log is recorded as incomplete input, not a crash', (t) => {
  const root = tempDir(t);
  const tasksDir = path.join(root, 'tasks');
  writeTask(tasksDir, 'Lonely');

  const manifest = buildSnapshot({
    tasksDir,
    eventsFile: path.join(root, 'does-not-exist.jsonl'),
    window: { from: '2026-12-12T00:00:00Z', to: '2026-12-13T00:00:00Z' },
    maxTasks: 100,
    includeTasksWithoutHistoryByMtime: false,
    generatedAt: '2026-12-14T00:00:00Z',
  });

  assert.deepEqual(manifest.readErrors.map((error) => error.kind), ['missing-events-file']);
  assert.deepEqual(manifest.tasks, []);
  assert.equal(buildBaseline(manifest).incompleteInput.hasReadErrors, true);
});

test('frontmatter subset parser, canonical JSON and config resolution', (t) => {
  const parsed = parseTaskFrontmatter([
    '---',
    'id: sample',
    'title: a folded',
    '  title line',
    'status: done',
    'labels:',
    '  - gap',
    '  - "quoted"',
    'depends_on: []',
    '---',
    'body',
  ].join('\n'));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.data.id, 'sample');
    assert.equal(parsed.data.title, 'a folded title line');
    assert.deepEqual(parsed.data.labels, ['gap', 'quoted']);
    // The raw subset parser keeps an inline `[]` as its token; list normalization to `[]` is
    // exercised end-to-end by the frozen fixture (a task with `depends_on: []` yields no edge).
    assert.equal(parsed.data.depends_on, '[]');
  }
  assert.deepEqual(parseTaskFrontmatter('body only').ok, false);

  assert.equal(
    canonicalJson({ b: 1, a: [{ d: 4, c: 3 }] }),
    '{"a":[{"c":3,"d":4}],"b":1}',
  );

  const configDir = tempDir(t);
  const configPath = path.join(configDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    schema: 'task-history-report-config/v1',
    window: { from: '2026-12-12T00:00:00Z', to: '2026-12-13T00:00:00Z' },
    tasksDir: 'store/tasks',
    eventsFile: 'store/events.jsonl',
    maxTasks: 7,
    includeTasksWithoutHistoryByMtime: true,
  }));
  const config = readConfig(configPath);
  assert.equal(config.tasksDir, path.join(configDir, 'store', 'tasks'));
  assert.equal(config.eventsFile, path.join(configDir, 'store', 'events.jsonl'));
  assert.equal(config.maxTasks, 7);
  assert.equal(config.includeTasksWithoutHistoryByMtime, true);
});
