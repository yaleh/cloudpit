import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { generateTaskHistoryReport, main } from './task-history-refresh.mjs';
import { extractJson } from './task-history-provider.mjs';

/**
 * The THSR-005 orchestrator and its provider adapter.
 *
 * Real stage scripts, a real recorded-model provider handle and a real temp project: the
 * sequence the Cockpit button spawns is exercised end to end. Nothing is mocked, no model is
 * called, and the task store is hashed before/after to prove generation never writes it.
 */

const REPO_ROOT = path.dirname(import.meta.dirname);
const FIXTURE = path.join(REPO_ROOT, 'scripts', '__fixtures__', 'task-history');
const RECORDED = path.join(FIXTURE, 'recorded-model', 'provider.mjs');
const SEMANTICS = path.join(FIXTURE, 'recorded-model', 'semantics.json');
const SINCE = '2026-12-12T04:00:00Z';
const UNTIL = '2026-12-12T14:00:00Z';
const NOW = Date.parse('2026-12-14T12:00:00Z');

/**
 * @param {string} root
 * @returns {string}
 */
function hashTree(root) {
  const hash = createHash('sha256');
  /** @param {string} dir */
  const walk = (dir) => {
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

/**
 * @returns {string}
 */
function tempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-refresh-'));
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.quay'), { recursive: true });
  fs.cpSync(path.join(FIXTURE, 'frozen-10', 'tasks'), path.join(project, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(FIXTURE, 'frozen-10', 'events.jsonl'), path.join(project, '.quay', 'task-status-events.jsonl'));
  return project;
}

/**
 * @param {string} project
 * @param {string[]} command
 * @param {string} [id]
 * @param {string} [model]
 * @returns {string}
 */
function writeSettings(project, command, id = 'recorded-fixture', model = 'fixture:task-history-semantic-v1') {
  const file = path.join(project, '.quay', 'task-history-report.settings.json');
  fs.writeFileSync(file, `${JSON.stringify({
    schema: 'task-history-report-settings/v1',
    provider: { kind: 'command', id, model, command, timeoutMs: 60_000 },
    batchSize: 4,
    maxSectionChars: 4000,
  }, null, 2)}\n`);
  return file;
}

/**
 * @param {string} project
 * @param {string | null} settings
 * @param {string} runId
 * @param {number} [nowMs]
 * @returns {ReturnType<typeof generateTaskHistoryReport>}
 */
function runGeneration(project, settings, runId, nowMs = NOW) {
  return generateTaskHistoryReport({
    project,
    settings,
    since: SINCE,
    until: UNTIL,
    runsRoot: path.join(project, '.quay', 'task-history-reports'),
    runId,
    projectId: 'e2e-project',
    nowMs,
    maxTasks: null,
  });
}

test('a successful run installs report, judgments, run record and a succeeded manifest atomically', (t) => {
  const project = tempProject();
  t.after(() => fs.rmSync(path.dirname(project), { recursive: true, force: true }));
  const settings = writeSettings(project, ['node', RECORDED, '--semantics', SEMANTICS]);
  const tasksBefore = hashTree(path.join(project, 'tasks'));

  const code = main([
    '--project', project, '--settings', settings, '--since', SINCE, '--until', UNTIL,
    '--run-id', 'run-success', '--now', new Date(NOW).toISOString(),
  ]);
  assert.equal(code, 0);

  const runDir = path.join(project, '.quay', 'task-history-reports', 'run-success');
  const manifest = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
  assert.equal(manifest.status, 'succeeded');
  assert.equal(manifest.runId, 'run-success');
  assert.equal(manifest.projectPath, project);
  assert.equal(manifest.provider.id, 'recorded-fixture');
  assert.equal(manifest.provider.model, 'fixture:task-history-semantic-v1');
  assert.match(manifest.reportHash, /^sha256:/);
  assert.equal(manifest.rawResponseCount > 0, true, 'the run record carries the raw provider responses');
  for (const file of ['report.json', 'judgments.json', 'run-record.json']) {
    assert.ok(fs.statSync(path.join(runDir, file)).size > 0, `${file} must be installed`);
  }
  const report = JSON.parse(fs.readFileSync(path.join(runDir, 'report.json'), 'utf8'));
  assert.equal(report.schema, 'task-history-semantic-report/v1');
  assert.equal(report.reportHash, manifest.reportHash);
  // The whole store is the ONLY output; the task store is byte-identical.
  assert.equal(hashTree(path.join(project, 'tasks')), tasksBefore);
  const storeEntries = fs.readdirSync(path.join(project, '.quay', 'task-history-reports'));
  assert.deepEqual(storeEntries, ['run-success'], 'no staging directory is left behind');
});

test('a provider failure installs a failed run manifest and publishes no report', (t) => {
  const project = tempProject();
  t.after(() => fs.rmSync(path.dirname(project), { recursive: true, force: true }));
  const settings = writeSettings(project, [process.execPath, '-e', 'process.exit(7)'], 'failing', 'fixture:failing');
  const tasksBefore = hashTree(path.join(project, 'tasks'));

  const result = runGeneration(project, settings, 'run-failed');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'provider-failed');

  const runDir = path.join(project, '.quay', 'task-history-reports', 'run-failed');
  const manifest = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
  assert.equal(manifest.status, 'failed');
  assert.equal(manifest.errorCode, 'provider-failed');
  assert.equal(typeof manifest.errorMessage, 'string');
  assert.equal(manifest.error.code, 'provider-failed', 'the store reader reads the nested error shape');
  assert.equal(manifest.error.message, manifest.errorMessage);
  assert.equal(fs.existsSync(path.join(runDir, 'report.json')), false, 'no partial success is published');
  assert.equal(hashTree(path.join(project, 'tasks')), tasksBefore);
});

test('no configured settings fails closed with generation-not-configured', (t) => {
  const project = tempProject();
  t.after(() => fs.rmSync(path.dirname(project), { recursive: true, force: true }));
  const result = runGeneration(project, null, 'run-unconfigured');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'generation-not-configured');
  const manifest = JSON.parse(fs.readFileSync(
    path.join(project, '.quay', 'task-history-reports', 'run-unconfigured', 'run.json'), 'utf8',
  ));
  assert.equal(manifest.status, 'failed');
  assert.equal(manifest.errorCode, 'generation-not-configured');
});

test('the adapter extracts one JSON object from noisy model output', () => {
  assert.equal(extractJson('{"a":1}'), '{"a":1}');
  assert.equal(extractJson('Here you go:\n```json\n{"a":2}\n```\nDone.'), '{"a":2}');
  assert.equal(extractJson('prefix {"a":{"b":3}} suffix'), '{"a":{"b":3}}');
  assert.equal(extractJson('not json at all'), null);
});

test('the adapter drives a fake CLI over stdin and prints only its JSON response', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-provider-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = path.join(root, 'fake-cli.mjs');
  fs.writeFileSync(fake, [
    'let input = "";',
    'process.stdin.on("data", (chunk) => { input += chunk; });',
    'process.stdin.on("end", () => {',
    '  const requestLine = input.trim().split("\\n").pop();',
    '  const prompt = JSON.parse(requestLine);',
    '  process.stdout.write(`thinking...\\n\\`\\`\\`json\\n${JSON.stringify({ receivedPass: prompt.pass })}\\n\\`\\`\\`\\n`);',
    '});',
  ].join('\n'));
  const result = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'task-history-provider.mjs')], {
    input: `${JSON.stringify({ pass: 'task-extraction', batchId: 'b1', tasks: [] })}\n`,
    encoding: 'utf8',
    env: { ...process.env, TASK_HISTORY_PROVIDER_COMMAND: JSON.stringify([process.execPath, fake]) },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { receivedPass: 'task-extraction' });
});
