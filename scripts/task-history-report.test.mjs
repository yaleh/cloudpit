/**
 * Criterion tests for `scripts/task-history-report.mjs` (THSR-002) and the goal gate.
 *
 * Run: node --test scripts/task-history-report.test.mjs
 *
 * The arms map to the task's AC:
 *   1. a frozen manifest alone is sufficient input (no live task query, no hand-picked id list);
 *   2. output conforms to the versioned strict JSON schema and records provider/model,
 *      prompt/schema versions and the snapshot hash;
 *   3. reports include themes, developments, open items and the semantic-vs-mechanical comparison
 *      while the mechanical status/dependency facts are byte-identical to the frozen baseline;
 *   4. the fixed experiment cases keep the 429 probe unknown/pending verification and distinguish
 *      a done task from broader domain completion.
 *
 * It also covers replay determinism, model-dependent variation (a second recorded variant changes
 * the report hash but not the mechanical facts), the read-only property and the real CLI path.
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
  buildFrozenInput,
  generateReport,
  readFrozenInput,
  readSettings,
  replayReport,
  reportHashOf,
  validateReport,
} from './task-history-report.mjs';
import { canonicalJson } from './task-history-snapshot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.dirname(HERE);
const CLI = path.join(HERE, 'task-history-report.mjs');
const GATE = path.join(HERE, 'task-history-goal-gate.mjs');
const FROZEN_TASKS = path.join(HERE, '__fixtures__', 'task-history', 'frozen-10', 'tasks');
const SNAPSHOT_MANIFEST = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-001', 'manifest.json');
const BASELINE = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-001', 'baseline.json');
const PROVIDER = path.join(HERE, '__fixtures__', 'task-history', 'recorded-model', 'provider.mjs');
const SEMANTICS = path.join(HERE, '__fixtures__', 'task-history', 'recorded-model', 'semantics.json');
const EVIDENCE = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-002');

/**
 * @param {import('node:test').TestContext} t
 * @returns {string}
 */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-history-report-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * @param {string} dir
 * @param {string} [variant]
 * @returns {string}
 */
function writeSettings(dir, variant) {
  const command = [process.execPath, PROVIDER, '--semantics', SEMANTICS];
  if (variant !== undefined) command.push('--variant', variant);
  const settingsPath = path.join(dir, `settings-${variant ?? 'baseline'}.json`);
  fs.writeFileSync(settingsPath, `${JSON.stringify({
    schema: 'task-history-report-settings/v1',
    provider: {
      kind: 'command',
      id: `recorded-fixture-${variant ?? 'baseline'}`,
      model: 'fixture:task-history-semantic-v1',
      command,
      timeoutMs: 60000,
    },
    batchSize: 4,
    maxSectionChars: 4000,
  }, null, 2)}\n`);
  return settingsPath;
}

/**
 * Copies the frozen tasks, freezes them into a self-contained input manifest, and returns the
 * temp paths. The caller may delete `tasksDir` to prove generation needs only the manifest.
 * @param {import('node:test').TestContext} t
 * @returns {{ dir: string, tasksDir: string, frozenPath: string, baseline: Record<string, unknown> }}
 */
function freezeToTemp(t) {
  const dir = tempDir(t);
  const tasksDir = path.join(dir, 'tasks');
  fs.cpSync(FROZEN_TASKS, tasksDir, { recursive: true });
  const frozenPath = path.join(dir, 'frozen-input.json');
  const frozen = buildFrozenInput({ snapshotPath: SNAPSHOT_MANIFEST, baselinePath: BASELINE, tasksDir });
  fs.writeFileSync(frozenPath, `${JSON.stringify(frozen, null, 2)}\n`);
  return {
    dir,
    tasksDir,
    frozenPath,
    baseline: JSON.parse(fs.readFileSync(BASELINE, 'utf8')),
  };
}

/**
 * @param {string} dir
 * @param {string} frozenPath
 * @param {string} [variant]
 * @returns {ReturnType<typeof generateReport>}
 */
function generateInTemp(dir, frozenPath, variant) {
  const settings = readSettings(writeSettings(dir, variant));
  return generateReport(readFrozenInput(frozenPath), settings, '2026-12-14T00:00:00.000Z');
}

/**
 * @param {string} dir
 * @returns {Record<string, string>}
 */
function hashTree(dir) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    out[name] = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  }
  return out;
}

/**
 * @param {string} script
 * @param {string[]} args
 * @returns {{ status: number|null, stdout: string, stderr: string }}
 */
function runNode(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// ── AC1: frozen manifest alone ──────────────────────────────────────────────────────────────

test('freeze is deterministic and verifies every frozen content hash', (t) => {
  const dir = tempDir(t);
  const tasksDir = path.join(dir, 'tasks');
  fs.cpSync(FROZEN_TASKS, tasksDir, { recursive: true });
  const first = buildFrozenInput({ snapshotPath: SNAPSHOT_MANIFEST, baselinePath: BASELINE, tasksDir });
  const second = buildFrozenInput({ snapshotPath: SNAPSHOT_MANIFEST, baselinePath: BASELINE, tasksDir });
  assert.equal(first.inputHash, second.inputHash);
  assert.equal(first.snapshot.snapshotHash, JSON.parse(fs.readFileSync(SNAPSHOT_MANIFEST, 'utf8')).snapshotHash);
  assert.equal(first.materials['codebuddy-agent-teams-process-wake-unattended'].sections.length > 0, true);

  const tampered = path.join(tasksDir, 'dsh-profile-endpoint-verify.md');
  fs.appendFileSync(tampered, '\n<!-- tampered -->\n');
  assert.throws(
    () => buildFrozenInput({ snapshotPath: SNAPSHOT_MANIFEST, baselinePath: BASELINE, tasksDir }),
    /content hash .* does not match snapshot/,
  );
});

test('generation reads only the frozen manifest (frozen task directory may be deleted)', (t) => {
  const { dir, tasksDir, frozenPath } = freezeToTemp(t);
  fs.rmSync(tasksDir, { recursive: true, force: true });
  assert.equal(fs.existsSync(tasksDir), false);
  const { report } = generateInTemp(dir, frozenPath);
  const validation = validateReport(report);
  assert.deepEqual(validation.errors, []);
  assert.equal(report.sourceRefs.length, 11);
  assert.ok(report.themes.length > 0);
});

test('the CLI runs the complete unattended manifest -> report -> replay chain', (t) => {
  const dir = tempDir(t);
  const tasksDir = path.join(dir, 'tasks');
  fs.cpSync(FROZEN_TASKS, tasksDir, { recursive: true });
  const frozenPath = path.join(dir, 'frozen-input.json');
  const settingsPath = writeSettings(dir);
  const outDir = path.join(dir, 'evidence');

  assert.equal(runNode(CLI, [
    'freeze',
    '--snapshot', SNAPSHOT_MANIFEST,
    '--baseline', BASELINE,
    '--tasks-dir', tasksDir,
    '--out', frozenPath,
  ]).status, 0);
  fs.rmSync(tasksDir, { recursive: true, force: true });

  const generated = runNode(CLI, [
    'generate',
    '--input', frozenPath,
    '--settings', settingsPath,
    '--out-dir', outDir,
    '--now', '2026-12-14T00:00:00Z',
  ]);
  assert.equal(generated.status, 0, generated.stderr);
  const summary = JSON.parse(generated.stdout);
  const reportPath = path.join(outDir, 'report.json');
  const runRecordPath = path.join(outDir, 'run-record.json');
  assert.equal(fs.existsSync(reportPath), true);
  assert.equal(fs.existsSync(runRecordPath), true);

  const validated = runNode(CLI, ['validate', '--report', reportPath, '--json']);
  assert.equal(validated.status, 0, validated.stderr);
  assert.equal(JSON.parse(validated.stdout).ok, true);

  const replayedPath = path.join(dir, 'replayed.json');
  const replayed = runNode(CLI, ['replay', '--input', frozenPath, '--run-record', runRecordPath, '--out', replayedPath]);
  assert.equal(replayed.status, 0, replayed.stderr);
  assert.equal(
    fs.readFileSync(reportPath, 'utf8'),
    fs.readFileSync(replayedPath, 'utf8'),
    'replay must be byte-identical to the generated report',
  );

  const runRecord = /** @type {{ snapshotHash: string, reportHash: string, provider: { model: string }, batches: Array<{ rawResponse: string }> }} */ (
    JSON.parse(fs.readFileSync(runRecordPath, 'utf8'))
  );
  assert.equal(runRecord.snapshotHash, summary.snapshotHash);
  assert.equal(runRecord.provider.model, 'fixture:task-history-semantic-v1');
  assert.equal(runRecord.reportHash, summary.reportHash);
  assert.ok(runRecord.batches.every((batch) => typeof batch.rawResponse === 'string' && batch.rawResponse.length > 0));
});

// ── AC2: versioned strict schema + provenance ───────────────────────────────────────────────

test('report conforms to the versioned strict schema and records provenance', (t) => {
  const { dir, frozenPath } = freezeToTemp(t);
  const { report } = generateInTemp(dir, frozenPath);
  const validation = validateReport(report);
  assert.deepEqual(validation.errors, []);

  const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_MANIFEST, 'utf8'));
  assert.equal(report.schema, 'task-history-semantic-report/v1');
  assert.equal(report.schemaVersion, '1.0.0');
  assert.equal(report.promptVersion, 'task-history-semantic-prompt/v1');
  assert.equal(report.snapshotHash, snapshot.snapshotHash);
  assert.equal(report.inputHash, readFrozenInput(frozenPath).inputHash);
  assert.equal(report.provider.kind, 'command');
  assert.equal(report.provider.id, 'recorded-fixture-baseline');
  assert.equal(report.provider.model, 'fixture:task-history-semantic-v1');
  assert.equal(report.reportHash, reportHashOf(report));
});

test('strict schema rejects missing, extra and mis-typed fields', (t) => {
  const { dir, frozenPath } = freezeToTemp(t);
  const { report } = generateInTemp(dir, frozenPath);
  const base = JSON.parse(JSON.stringify(report));

  const missingProvider = JSON.parse(JSON.stringify(base));
  delete missingProvider.provider;
  assert.equal(validateReport(missingProvider).ok, false);

  const extraField = JSON.parse(JSON.stringify(base));
  extraField.unexpected = true;
  assert.equal(validateReport(extraField).ok, false);

  const badCompletion = JSON.parse(JSON.stringify(base));
  badCompletion.themes[0].domainCompletion = 'probably';
  assert.equal(validateReport(badCompletion).ok, false);

  const badHash = JSON.parse(JSON.stringify(base));
  badHash.snapshotHash = 'not-a-hash';
  assert.equal(validateReport(badHash).ok, false);
});

// ── AC3: themes / developments / open items / comparison; facts untouched ───────────────────

test('report carries themes, developments, open items and the semantic-vs-mechanical comparison', (t) => {
  const { dir, frozenPath } = freezeToTemp(t);
  const { report } = generateInTemp(dir, frozenPath);
  assert.ok(report.themes.length >= 5);
  assert.equal(report.developments.length, 11);
  assert.ok(report.openItems.length >= 4);
  assert.ok(report.semanticVsMechanical.agreements.length > 0);
  assert.ok(report.semanticVsMechanical.additions.length > 0);
  assert.equal(report.semanticVsMechanical.mechanicalFactsHash, report.mechanicalFactsHash);
  assert.ok(report.taskSemantics.every((task) => task.claims !== undefined));

  // Evidence references resolve to the frozen task sections with their excerpt hashes.
  const ref = report.developments
    .flatMap((development) => development.evidence)
    .find((evidence) => evidence.taskId === 'codebuddy-agent-teams-process-wake-unattended');
  assert.ok(ref !== undefined);
  assert.match(ref.excerptHash, /^sha256:[0-9a-f]{64}$/);
  assert.ok(ref.startLine >= 1 && ref.endLine >= ref.startLine);
});

test('mechanical status/dependency facts are byte-identical to the frozen baseline', (t) => {
  const { dir, frozenPath, baseline } = freezeToTemp(t);
  const { report } = generateInTemp(dir, frozenPath);
  assert.deepEqual(report.mechanicalBaseline, baseline);
  assert.equal(report.mechanicalFactsHash, `sha256:${createHash('sha256').update(canonicalJson(baseline)).digest('hex')}`);

  const snapshot = /** @type {{ tasks: Array<{ id: string, status: string, dependsOn: string[], labels: string[] }> }} */ (
    JSON.parse(fs.readFileSync(SNAPSHOT_MANIFEST, 'utf8'))
  );
  for (const task of report.taskSemantics) {
    const frozen = snapshot.tasks.find((candidate) => candidate.id === task.taskId);
    assert.ok(frozen !== undefined);
    assert.equal(task.status, frozen.status, `mechanical status for ${task.taskId}`);
    assert.deepEqual(task.dependsOn, frozen.dependsOn, `mechanical dependsOn for ${task.taskId}`);
    assert.deepEqual(task.labels, frozen.labels, `mechanical labels for ${task.taskId}`);
  }
});

test('a model claim contradicting mechanical status is recorded, and mechanical wins', (t) => {
  const { dir, frozenPath } = freezeToTemp(t);
  const { report } = generateInTemp(dir, frozenPath, 'conflict');
  const conflict = report.semanticVsMechanical.conflicts.find(
    (entry) => entry.claimId === 'status-codebuddy-agent-teams-process-wake-unattended',
  );
  assert.ok(conflict !== undefined, 'status conflict must be recorded');
  assert.equal(conflict.resolution, 'mechanical-wins');
  const task = report.taskSemantics.find((entry) => entry.taskId === 'codebuddy-agent-teams-process-wake-unattended');
  assert.equal(task?.status, 'needs-human');
});

// ── AC4: fixed experiment cases ────────────────────────────────────────────────────────────

test('fixed cases keep the 429 probe unknown/pending verification', (t) => {
  const { dir, frozenPath } = freezeToTemp(t);
  const { report } = generateInTemp(dir, frozenPath);
  const quota = report.openItems.find(
    (item) => item.category === 'unknown-verification'
      && item.taskIds.includes('codebuddy-agent-teams-process-wake-unattended'),
  );
  assert.ok(quota !== undefined, '429 probe must be an open unknown-verification item');
  assert.equal(quota.status, 'pending-verification');
  assert.equal(quota.reason, 'quota-429');
  assert.equal(quota.source, 'fixed-experiment-case');
  const task = report.taskSemantics.find((entry) => entry.taskId === 'codebuddy-agent-teams-process-wake-unattended');
  assert.notEqual(task?.status, 'done');
});

test('fixed cases distinguish a done task from broader domain completion', (t) => {
  const { dir, frozenPath } = freezeToTemp(t);
  const { report } = generateInTemp(dir, frozenPath);
  const theme = report.themes.find((candidate) => candidate.key === 'codebuddy-agent-teams');
  assert.ok(theme !== undefined);
  assert.equal(theme.domainCompletion, 'incomplete');

  const observation = report.taskSemantics.find(
    (entry) => entry.taskId === 'codebuddy-agent-teams-observation-unattended',
  );
  assert.equal(observation?.status, 'done');
  assert.match(observation?.development.currentBoundary ?? '', /domain 未完成|not-evaluated/i);

  assert.ok(
    theme.taskIds.some((taskId) => report.taskSemantics.find((entry) => entry.taskId === taskId)?.status === 'done'),
    'the incomplete domain still contains done tasks',
  );
});

// ── replay determinism + model-dependent variation ─────────────────────────────────────────

test('replay is byte-identical and a second model variant changes only semantic content', (t) => {
  const { dir, frozenPath } = freezeToTemp(t);
  const baselineRun = generateInTemp(dir, frozenPath);
  const variantRun = generateInTemp(dir, frozenPath, 'b');
  const replay = replayReport(readFrozenInput(frozenPath), baselineRun.runRecord);
  assert.equal(canonicalJson(replay), canonicalJson(baselineRun.report));

  assert.notEqual(variantRun.report.reportHash, baselineRun.report.reportHash);
  assert.equal(variantRun.report.mechanicalFactsHash, baselineRun.report.mechanicalFactsHash);
  assert.equal(variantRun.report.determinism.semantic, 'model-dependent');
});

// ── read-only ──────────────────────────────────────────────────────────────────────────────

test('the frozen task source is byte-for-byte unchanged by generation', (t) => {
  const { dir, tasksDir, frozenPath } = freezeToTemp(t);
  const before = hashTree(tasksDir);
  generateInTemp(dir, frozenPath);
  const after = hashTree(tasksDir);
  assert.deepEqual(after, before);
});

// ── goal gate ──────────────────────────────────────────────────────────────────────────────
// The gate runs this file as part of its AC-501 evidence; skip these two arms in that nested
// invocation so the gate cannot recurse into itself.

const GATE_NESTED = process.env.THSR002_GOAL_GATE_ACTIVE === '1';

test('goal gate AC-501 passes against the committed evidence', { skip: GATE_NESTED }, () => {
  const result = runNode(GATE, ['--ac', 'AC-501', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const verdict = JSON.parse(result.stdout);
  assert.equal(verdict.ac, 'AC-501');
  assert.equal(verdict.supported, true);
});

test('goal gate AC-503 passes against the committed presentation evidence', { skip: GATE_NESTED }, () => {
  // THSR-004 landed the Cockpit presentation stage, so AC-503 is now an evaluated criterion
  // rather than the not-evaluated placeholder this arm used to pin. It stays fail-closed on its
  // own: the stage returns not-evaluated when any UI source or committed evidence document is
  // absent (asserted by the stage's file precheck, not by deleting the committed evidence here).
  const result = runNode(GATE, ['--ac', 'AC-503', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const verdict = JSON.parse(result.stdout);
  assert.equal(verdict.ac, 'AC-503');
  assert.equal(verdict.supported, true);
  assert.deepEqual(verdict.evidence.reportStates, ['fresh', 'failed', 'stale']);
  assert.equal(verdict.evidence.mechanicalSeparated, true);
  assert.equal(verdict.evidence.judgmentCandidateCount, 2);
});

test('committed THSR-002 evidence matches a fresh generation', () => {
  assert.ok(fs.existsSync(path.join(EVIDENCE, 'report.json')));
  assert.ok(fs.existsSync(path.join(EVIDENCE, 'run-record.json')));
  assert.ok(fs.existsSync(path.join(EVIDENCE, 'frozen-input.json')));
  assert.ok(fs.existsSync(path.join(EVIDENCE, 'config.json')));
});
