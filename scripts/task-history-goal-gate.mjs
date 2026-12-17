#!/usr/bin/env node
/**
 * task-history-goal-gate.mjs — the executable goal gate for GOAL-061 (task-history semantic
 * report), carrying AC-500 and AC-501.
 *
 * AC-500 criterion: `node scripts/task-history-goal-gate.mjs`
 *   Verifies the task-history report end-to-end criteria against generated report runs and test
 *   evidence; exits 0 only when every active AC is supported, otherwise emits a specific failing
 *   or not-evaluated reason.
 *
 * AC-501 criterion: `node scripts/task-history-goal-gate.mjs --ac AC-501`
 *   Verifies structured semantic generation against the frozen experiment manifest and produces
 *   evidence for this AC, failing closed when implementation or evidence is absent.
 *
 * AC-502 criterion: `node scripts/task-history-goal-gate.mjs --ac AC-502`
 *   Verifies deterministic claim/evidence validation and the open-judgment records (THSR-003):
 *   schema, task/evidence locators, excerpt hashes, mechanical conflicts, incomplete inputs,
 *   stable judgment ids, scope/expiry filtering and read-only persistence. It fails closed while
 *   the validator, its focused tests or the committed evidence are absent.
 *
 * AC-503 criterion: `node scripts/task-history-goal-gate.mjs --ac AC-503`
 *   Verifies the Cockpit presentation (THSR-004): the UI sources, the real-browser criterion,
 *   the UI scenario runner's three-board report (fresh → failed refresh → stale), the DOM
 *   readings the same browser run asserted, and the focused report-store tests. Fails closed
 *   while any source or committed evidence is absent.
 *
 * The gate is READ-ONLY with respect to the repository: it writes only an optional caller-named
 * `--out` file and temporary directories beneath the OS temp root.
 *
 * Usage:
 *   node scripts/task-history-goal-gate.mjs [--ac AC-500|AC-501|AC-502|AC-503] [--json] [--out <file>]
 *
 * Exit codes: 0 = requested AC supported; 1 = failing or not-evaluated; 2 = usage error.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  generateReport,
  readFrozenInput,
  readSettings,
  replayReport,
  validateReport,
} from './task-history-report.mjs';
import {
  createJudgment,
  mergeJudgmentStores,
  selectPriorJudgments,
} from './task-history-judgments.mjs';
import { canonicalJson } from './task-history-snapshot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.dirname(HERE);
const SNAPSHOT_CLI = path.join(HERE, 'task-history-snapshot.mjs');
const SNAPSHOT_TEST = path.join(HERE, 'task-history-snapshot.test.mjs');
const REPORT_CLI = path.join(HERE, 'task-history-report.mjs');
const REPORT_TEST = path.join(HERE, 'task-history-report.test.mjs');
const REPORT_SCHEMA = path.join(HERE, 'task-history-report.schema.json');
const PROVIDER = path.join(HERE, '__fixtures__', 'task-history', 'recorded-model', 'provider.mjs');
const SEMANTICS = path.join(HERE, '__fixtures__', 'task-history', 'recorded-model', 'semantics.json');
const SETTINGS_EXAMPLE = path.join(REPO_ROOT, 'config', 'task-history-report.settings.example.json');
const THSR001 = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-001');
const THSR002 = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-002');
const THSR003 = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-003');
const THSR004 = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-004');
export const PRESENTATION_SPEC = path.join(REPO_ROOT, 'e2e', 'cockpit-task-history-report.spec.ts');
// The presentation sources moved twice after THSR-004 landed: `a31f8cfc4` renamed the frontend
// contract (`taskHistoryReport.ts` → `taskHistoryReportModel.ts`) and `a1b2490ee` extracted the
// server task-history family into `server/modules/quay-history/`. These constants are the gate's
// only bindings to the real files, so they must be repointed whenever those files move —
// `scripts/task-history-goal-gate.test.mjs` pins that every one of them resolves to a real file.
export const PRESENTATION_SERVICE = path.join(REPO_ROOT, 'server', 'modules', 'quay-history', 'task-history-report.service.ts');
export const PRESENTATION_ROUTE = path.join(REPO_ROOT, 'server', 'modules', 'quay-history', 'task-history-report.routes.ts');
export const PRESENTATION_VIEW = path.join(REPO_ROOT, 'src', 'modules', 'quay', 'TaskHistoryReport.tsx');
export const PRESENTATION_CONTRACT = path.join(REPO_ROOT, 'src', 'modules', 'quay', 'taskHistoryReportModel.ts');
export const PRESENTATION_SERVER_TEST = path.join(REPO_ROOT, 'server', 'modules', 'quay-history', 'tests', 'task-history-report.test.ts');
const VALIDATION_CLI = path.join(HERE, 'task-history-validation.mjs');
const VALIDATION_TEST = path.join(HERE, 'task-history-validation.test.mjs');
const JUDGMENTS_MODULE = path.join(HERE, 'task-history-judgments.mjs');
const VALIDATION_CASES = path.join(HERE, '__fixtures__', 'task-history', 'validation', 'cases.json');
/** The frozen `--now` used for every reproducible THSR-003 evidence artifact. */
export const THSR003_NOW = '2026-12-14T00:00:00.000Z';

/**
 * @typedef {Object} Verdict
 * @property {string} ac
 * @property {"supported"|"failing"|"not-evaluated"} status
 * @property {boolean} supported
 * @property {string} reason
 * @property {string[]} reasons
 * @property {Record<string, unknown>} evidence
 */

/**
 * @param {string} text
 * @returns {string}
 */
function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function fileExists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * @param {number|null} status
 * @param {string[]} reasons
 * @returns {Verdict['status']}
 */
function statusFrom(status, reasons) {
  if (status === 0) return 'supported';
  return reasons.length > 0 ? 'failing' : 'not-evaluated';
}

/**
 * @param {string[]} reasons
 * @returns {string}
 */
function summarize(reasons) {
  return reasons.length === 0 ? 'all checks passed' : reasons.join('; ');
}

/**
 * @param {string} file
 * @param {Record<string, string>} [extraEnv]
 * @returns {{ status: number|null, stdout: string, stderr: string }}
 */
function runNodeTest(file, extraEnv = {}) {
  const result = spawnSync(process.execPath, ['--test', file], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: { ...process.env, THSR002_GOAL_GATE_ACTIVE: '1', ...extraEnv },
    timeout: 600000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * AC-500: the frozen snapshot + deterministic baseline + offline replay stage.
 * @returns {Verdict}
 */
function evaluateSnapshotStage() {
  /** @type {string[]} */
  const reasons = [];
  /** @type {Record<string, unknown>} */
  const evidence = {};
  for (const file of [
    path.join(THSR001, 'manifest.json'),
    path.join(THSR001, 'baseline.json'),
    path.join(THSR001, 'README.md'),
    SNAPSHOT_CLI,
    SNAPSHOT_TEST,
  ]) {
    if (!fileExists(file)) reasons.push(`missing ${path.relative(REPO_ROOT, file)}`);
  }
  if (reasons.length > 0) {
    return { ac: 'AC-500', status: 'not-evaluated', supported: false, reason: summarize(reasons), reasons, evidence };
  }

  const test = runNodeTest(SNAPSHOT_TEST);
  evidence.snapshotTests = { exit: test.status, tail: test.stdout.trim().split('\n').slice(-3) };
  if (test.status !== 0) reasons.push(`snapshot focused tests exited ${String(test.status)}`);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-goal-gate-'));
  try {
    const manifestPath = path.join(THSR001, 'manifest.json');
    const baselinePath = path.join(THSR001, 'baseline.json');
    const replayPath = path.join(temp, 'baseline.json');
    const replay = spawnSync(process.execPath, [SNAPSHOT_CLI, 'baseline', '--manifest', manifestPath, '--out', replayPath], {
      encoding: 'utf8',
      cwd: REPO_ROOT,
    });
    if (replay.status !== 0) {
      reasons.push(`offline baseline replay exited ${String(replay.status)}`);
    } else if (!fs.readFileSync(replayPath).equals(fs.readFileSync(baselinePath))) {
      reasons.push('offline baseline replay is not byte-identical to the frozen baseline');
    }
    evidence.replayByteIdentical = replay.status === 0
      && fs.readFileSync(replayPath).equals(fs.readFileSync(baselinePath));

    /** @param {string} now @returns {Record<string, unknown>} */
    const snapshot = (now) => {
      const outPath = path.join(temp, `snapshot-${now.replace(/[^0-9]/g, '')}.json`);
      const run = spawnSync(process.execPath, [
        SNAPSHOT_CLI,
        'snapshot',
        '--config', path.join(HERE, '__fixtures__', 'task-history', 'frozen-10', 'config.json'),
        '--now', now,
        '--out', outPath,
      ], { encoding: 'utf8', cwd: REPO_ROOT });
      if (run.status !== 0) throw new Error(`snapshot exited ${String(run.status)}: ${run.stderr}`);
      return JSON.parse(fs.readFileSync(outPath, 'utf8'));
    };
    try {
      const first = snapshot('2026-12-14T00:00:00Z');
      const second = snapshot('2026-12-15T12:34:56Z');
      const hashEqual = first.snapshotHash === second.snapshotHash;
      evidence.stableSnapshotHash = hashEqual;
      if (!hashEqual) reasons.push('repeated reads of unchanged tasks produced different snapshot hashes');
    } catch (error) {
      reasons.push(error instanceof Error ? error.message : String(error));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }

  return {
    ac: 'AC-500',
    status: statusFrom(reasons.length === 0 ? 0 : 1, reasons),
    supported: reasons.length === 0,
    reason: summarize(reasons),
    reasons,
    evidence,
  };
}

/**
 * AC-501: structured semantic generation against the frozen experiment manifest.
 * @returns {Verdict}
 */
function evaluateSemanticStage() {
  /** @type {string[]} */
  const reasons = [];
  /** @type {Record<string, unknown>} */
  const evidence = {};
  for (const file of [
    REPORT_CLI,
    REPORT_TEST,
    REPORT_SCHEMA,
    PROVIDER,
    SEMANTICS,
    SETTINGS_EXAMPLE,
    path.join(THSR002, 'report.json'),
    path.join(THSR002, 'run-record.json'),
    path.join(THSR002, 'frozen-input.json'),
    path.join(THSR002, 'config.json'),
    path.join(THSR002, 'README.md'),
    path.join(THSR001, 'manifest.json'),
    path.join(THSR001, 'baseline.json'),
  ]) {
    if (!fileExists(file)) reasons.push(`missing ${path.relative(REPO_ROOT, file)}`);
  }
  if (reasons.length > 0) {
    return { ac: 'AC-501', status: 'not-evaluated', supported: false, reason: summarize(reasons), reasons, evidence };
  }

  /** @type {Record<string, unknown>} */
  let report;
  /** @type {Record<string, unknown>} */
  let runRecord;
  /** @type {Record<string, unknown>} */
  let snapshot;
  /** @type {Record<string, unknown>} */
  let baseline;
  try {
    report = JSON.parse(fs.readFileSync(path.join(THSR002, 'report.json'), 'utf8'));
    runRecord = JSON.parse(fs.readFileSync(path.join(THSR002, 'run-record.json'), 'utf8'));
    snapshot = JSON.parse(fs.readFileSync(path.join(THSR001, 'manifest.json'), 'utf8'));
    baseline = JSON.parse(fs.readFileSync(path.join(THSR001, 'baseline.json'), 'utf8'));
  } catch (error) {
    reasons.push(`could not read evidence: ${error instanceof Error ? error.message : String(error)}`);
    return { ac: 'AC-501', status: 'failing', supported: false, reason: summarize(reasons), reasons, evidence };
  }

  // 1. strict schema
  const validation = validateReport(report);
  evidence.schemaValid = validation.ok;
  if (!validation.ok) reasons.push(`report is not schema-valid: ${validation.errors.slice(0, 5).join(' | ')}`);

  // 2. provenance
  evidence.snapshotHash = report.snapshotHash;
  evidence.provider = report.provider;
  if (report.snapshotHash !== snapshot.snapshotHash) reasons.push('report.snapshotHash does not match the THSR-001 snapshot');
  const provider = /** @type {Record<string, unknown>} */ (report.provider);
  for (const key of ['id', 'model']) {
    if (typeof provider[key] !== 'string' || provider[key] === '') reasons.push(`report.provider.${key} is missing`);
  }
  for (const key of ['promptVersion', 'schemaVersion', 'inputHash']) {
    if (typeof report[key] !== 'string' || report[key] === '') reasons.push(`report.${key} is missing`);
  }
  if (runRecord.reportHash !== report.reportHash) reasons.push('run-record reportHash does not match the report');

  // 3. themes / developments / open items / comparison
  const themes = Array.isArray(report.themes) ? report.themes : [];
  const developments = Array.isArray(report.developments) ? report.developments : [];
  const openItems = Array.isArray(report.openItems) ? report.openItems : [];
  const comparison = report.semanticVsMechanical;
  evidence.counts = {
    themes: themes.length,
    developments: developments.length,
    openItems: openItems.length,
    conflicts: isRecord(comparison) && Array.isArray(comparison.conflicts) ? comparison.conflicts.length : null,
  };
  if (themes.length === 0) reasons.push('report has no themes');
  if (developments.length === 0) reasons.push('report has no developments');
  if (openItems.length === 0) reasons.push('report has no open items');
  if (!isRecord(comparison)
    || !Array.isArray(comparison.agreements)
    || !Array.isArray(comparison.additions)
    || !Array.isArray(comparison.conflicts)) {
    reasons.push('report has no semantic-vs-mechanical comparison');
  }

  // 4. AC4 fixed experiment cases
  const quota = openItems.find((item) => isRecord(item)
    && item.category === 'unknown-verification'
    && item.status === 'pending-verification'
    && Array.isArray(item.taskIds)
    && item.taskIds.includes('codebuddy-agent-teams-process-wake-unattended')
    && item.reason === 'quota-429');
  evidence.quotaProbe = quota === undefined ? null : { id: quota.id, status: quota.status };
  if (quota === undefined) reasons.push('the 429 probe is not kept unknown/pending-verification');

  const teamTheme = themes.find((theme) => isRecord(theme) && theme.key === 'codebuddy-agent-teams');
  const taskSemantics = Array.isArray(report.taskSemantics) ? report.taskSemantics : [];
  const observation = taskSemantics.find((task) => isRecord(task) && task.taskId === 'codebuddy-agent-teams-observation-unattended');
  const processWake = taskSemantics.find((task) => isRecord(task) && task.taskId === 'codebuddy-agent-teams-process-wake-unattended');
  evidence.domainCompletion = isRecord(teamTheme) ? teamTheme.domainCompletion : null;
  if (!isRecord(teamTheme) || teamTheme.domainCompletion !== 'incomplete') {
    reasons.push('the Agent Teams domain is not reported incomplete');
  }
  if (!isRecord(observation) || observation.status !== 'done') {
    reasons.push('the observation task is not a done task inside the incomplete domain');
  }
  if (!isRecord(processWake) || processWake.status === 'done') {
    reasons.push('the 429-blocked task is presented as done');
  }

  // 5. mechanical facts untouched
  evidence.mechanicalFactsUntouched = canonicalJson(report.mechanicalBaseline) === canonicalJson(baseline);
  if (!evidence.mechanicalFactsUntouched) reasons.push('report.mechanicalBaseline is not the frozen baseline');
  const expectedFactsHash = sha256Text(canonicalJson(baseline));
  if (report.mechanicalFactsHash !== expectedFactsHash) reasons.push('report.mechanicalFactsHash does not match the frozen baseline');
  for (const task of taskSemantics) {
    if (!isRecord(task)) continue;
    const frozen = /** @type {Array<Record<string, unknown>>} */ (snapshot.tasks).find((candidate) => candidate.id === task.taskId);
    if (frozen === undefined) continue;
    if (task.status !== frozen.status) reasons.push(`mechanical status changed for ${String(task.taskId)}`);
    if (canonicalJson(task.dependsOn) !== canonicalJson(frozen.dependsOn)) {
      reasons.push(`mechanical dependsOn changed for ${String(task.taskId)}`);
    }
  }

  // 6. reproducibility from the frozen experiment manifest alone (no live task read)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-goal-gate-semantic-'));
  try {
    const input = readFrozenInput(path.join(THSR002, 'frozen-input.json'));
    const settings = readSettings(path.join(THSR002, 'config.json'));
    const generated = generateReport(input, settings, String(runRecord.generatedAt));
    evidence.reproducedReportHash = generated.report.reportHash;
    evidence.committedReportHash = report.reportHash;
    if (generated.report.reportHash !== report.reportHash) {
      reasons.push('a fresh generation from the frozen input does not reproduce the committed report hash');
    }
    const replayed = replayReport(input, /** @type {import('./task-history-report.mjs').RunRecord} */ (runRecord));
    evidence.replayByteIdentical = canonicalJson(replayed) === canonicalJson(report);
    if (!evidence.replayByteIdentical) reasons.push('replay from the recorded raw responses is not byte-identical');
  } catch (error) {
    reasons.push(`reproducibility check failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }

  // 7. focused tests (the gate arms themselves are skipped in this nested run)
  const test = runNodeTest(REPORT_TEST);
  evidence.focusedTests = { exit: test.status, tail: test.stdout.trim().split('\n').slice(-3) };
  if (test.status !== 0) reasons.push(`focused report tests exited ${String(test.status)}`);

  return {
    ac: 'AC-501',
    status: statusFrom(reasons.length === 0 ? 0 : 1, reasons),
    supported: reasons.length === 0,
    reason: summarize(reasons),
    reasons,
    evidence,
  };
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
 * AC-502: deterministic claim/evidence validation and open-judgment records.
 *
 * Read-only with respect to Quay: the real `tasks/` tree is hashed before and after the validation
 * CLI runs, and any byte change is a failing reason.
 * @returns {Verdict}
 */
function evaluateClaimStage() {
  /** @type {string[]} */
  const reasons = [];
  /** @type {Record<string, unknown>} */
  const evidence = {};
  for (const file of [
    VALIDATION_CLI,
    VALIDATION_TEST,
    JUDGMENTS_MODULE,
    VALIDATION_CASES,
    REPORT_CLI,
    REPORT_SCHEMA,
    path.join(THSR002, 'report.json'),
    path.join(THSR002, 'frozen-input.json'),
    path.join(THSR003, 'validation-result.json'),
    path.join(THSR003, 'judgments.json'),
    path.join(THSR003, 'adversarial-results.json'),
    path.join(THSR003, 'replay-result.json'),
    path.join(THSR003, 'README.md'),
  ]) {
    if (!fileExists(file)) reasons.push(`missing ${path.relative(REPO_ROOT, file)}`);
  }
  if (reasons.length > 0) {
    return { ac: 'AC-502', status: 'not-evaluated', supported: false, reason: summarize(reasons), reasons, evidence };
  }

  /** @type {Record<string, unknown>} */
  let committed;
  /** @type {Record<string, unknown>} */
  let judgedStore;
  /** @type {Record<string, unknown>} */
  let adversarial;
  /** @type {Record<string, unknown>} */
  let committedReplay;
  try {
    committed = JSON.parse(fs.readFileSync(path.join(THSR003, 'validation-result.json'), 'utf8'));
    judgedStore = JSON.parse(fs.readFileSync(path.join(THSR003, 'judgments.json'), 'utf8'));
    adversarial = JSON.parse(fs.readFileSync(path.join(THSR003, 'adversarial-results.json'), 'utf8'));
    committedReplay = JSON.parse(fs.readFileSync(path.join(THSR003, 'replay-result.json'), 'utf8'));
  } catch (error) {
    reasons.push(`could not read evidence: ${error instanceof Error ? error.message : String(error)}`);
    return { ac: 'AC-502', status: 'failing', supported: false, reason: summarize(reasons), reasons, evidence };
  }

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-goal-gate-claims-'));
  try {
    const tasksDir = path.join(REPO_ROOT, 'tasks');
    const before = hashTree(tasksDir);
    const outPath = path.join(temp, 'validation-result.json');
    const storePath = path.join(temp, 'judgments.json');
    const run = spawnSync(process.execPath, [
      VALIDATION_CLI,
      'validate',
      '--input', path.join(THSR002, 'frozen-input.json'),
      '--report', path.join(THSR002, 'report.json'),
      '--store', storePath,
      '--out', outPath,
      '--now', THSR003_NOW,
      '--json',
    ], { encoding: 'utf8', cwd: REPO_ROOT, timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
    const after = hashTree(tasksDir);
    evidence.taskStoreUnchanged = canonicalJson(before) === canonicalJson(after);
    if (!evidence.taskStoreUnchanged) reasons.push('report validation/judgment persistence changed the Quay task store');
    if (run.status !== 0) reasons.push(`validation CLI exited ${String(run.status)}: ${run.stderr.trim().slice(0, 400)}`);

    if (run.status === 0) {
      const fresh = /** @type {Record<string, unknown>} */ (JSON.parse(fs.readFileSync(outPath, 'utf8')));
      evidence.mechanicalOk = fresh.mechanicalOk;
      evidence.inputComplete = fresh.inputComplete;
      if (fresh.mechanicalOk !== true) reasons.push('the positive fixture does not validate mechanically');
      const checks = /** @type {Record<string, { ok: boolean }>} */ (fresh.checks);
      for (const name of ['schema', 'taskIdentity', 'locator', 'excerptHash', 'mechanicalAgreement', 'snapshotCompleteness']) {
        if (!isRecord(checks[name]) || checks[name].ok !== true) reasons.push(`mechanical check ${name} did not pass on the positive fixture`);
      }
      const freshJudgments = /** @type {Array<Record<string, unknown>>} */ (fresh.judgments);
      evidence.judgmentCount = freshJudgments.length;
      if (freshJudgments.length === 0) reasons.push('the positive fixture produced no open judgments');
      if (freshJudgments.some((judgment) => !Array.isArray(judgment.candidateInterpretations) || judgment.candidateInterpretations.length < 2)) {
        reasons.push('an open judgment has fewer than two candidate interpretations');
      }
      const freshIds = freshJudgments.map((judgment) => String(judgment.judgmentId)).sort();
      const committedJudgments = /** @type {Array<Record<string, unknown>>} */ (committed.judgments);
      const committedIds = committedJudgments.map((judgment) => String(judgment.judgmentId)).sort();
      evidence.stableJudgmentIds = canonicalJson(freshIds) === canonicalJson(committedIds);
      if (!evidence.stableJudgmentIds) reasons.push('recomputed judgment ids differ from the committed evidence');
      const storedJudgments = /** @type {Array<Record<string, unknown>>} */ (judgedStore.judgments ?? []);
      const storedIds = storedJudgments.map((judgment) => String(judgment.judgmentId)).sort();
      evidence.storeMatchesValidation = canonicalJson(storedIds) === canonicalJson(freshIds);
      if (!evidence.storeMatchesValidation) reasons.push('the committed judgment store does not match the validator output');
      evidence.reportHashMatches = committed.reportHash === fresh.reportHash;
      if (!evidence.reportHashMatches) reasons.push('the committed validation document was produced from a different report hash');
    }

    // Adversarial suite: every rule must have a passing machine-readable case.
    const caseResults = /** @type {Array<{ id: string, ok: boolean }>} */ (adversarial.cases);
    evidence.caseCount = caseResults.length;
    evidence.allCasesOk = adversarial.allOk === true;
    if (evidence.allCasesOk !== true) reasons.push('the positive/adversarial case suite did not pass');
    for (const required of ['schema-invalid', 'unknown-task-id', 'missing-locator', 'modified-excerpt', 'status-conflict', 'dependency-conflict', 'incomplete-truncation', 'ambiguous-theme', 'ownership', 'completion-scope', 'insufficient-evidence', 'evidence-conflict', 'unorderable-time']) {
      if (!caseResults.some((entry) => entry.id === required && entry.ok === true)) {
        reasons.push(`adversarial case ${required} is missing or did not pass`);
      }
    }

    // Replay: stable ids, and scope/expiry filtering excludes what must not be consumed.
    evidence.replayStable = committedReplay.stableJudgmentIds === true;
    if (evidence.replayStable !== true) reasons.push('replay did not reproduce stable judgment ids');
    const frozen = readFrozenInput(path.join(THSR002, 'frozen-input.json'));
    const priorScope = {
      snapshotHash: frozen.snapshot.snapshotHash,
      taskIds: frozen.snapshot.tasks.map((task) => task.id),
    };
    const inScope = createJudgment({
      createdAt: THSR003_NOW,
      trigger: { kind: 'unorderable-time', key: 'gate-in-scope', detail: 'in-scope fixture' },
      question: 'Is the in-scope fixture decision still applicable?',
      candidates: [
        { interpretation: 'It applies.', evidenceFor: [], evidenceAgainst: [] },
        { interpretation: 'It does not apply.', evidenceFor: [], evidenceAgainst: [] },
      ],
      scope: { snapshotHash: priorScope.snapshotHash, inputHash: frozen.inputHash, taskIds: priorScope.taskIds, themeIds: [] },
      expiry: { kind: 'snapshot', at: null, note: 'in-scope fixture' },
    });
    const expired = createJudgment({
      createdAt: THSR003_NOW,
      trigger: { kind: 'unorderable-time', key: 'gate-expired', detail: 'expired fixture' },
      question: 'Is the expired fixture decision still applicable?',
      candidates: [
        { interpretation: 'It applied once.', evidenceFor: [], evidenceAgainst: [] },
        { interpretation: 'It still applies.', evidenceFor: [], evidenceAgainst: [] },
      ],
      scope: { snapshotHash: priorScope.snapshotHash, inputHash: frozen.inputHash, taskIds: priorScope.taskIds, themeIds: [] },
      expiry: { kind: 'time', at: '2020-01-01T00:00:00Z', note: 'expired fixture' },
    });
    const outOfScope = createJudgment({
      createdAt: THSR003_NOW,
      trigger: { kind: 'ownership', key: 'gate-out-of-scope', detail: 'out-of-scope fixture' },
      question: 'Does the out-of-scope fixture decision apply here?',
      candidates: [
        { interpretation: 'It applies elsewhere.', evidenceFor: [], evidenceAgainst: [] },
        { interpretation: 'It applies here.', evidenceFor: [], evidenceAgainst: [] },
      ],
      scope: { snapshotHash: `sha256:${'2'.repeat(64)}`, inputHash: frozen.inputHash, taskIds: ['task-not-in-this-scope'], themeIds: [] },
      expiry: { kind: 'snapshot', at: null, note: 'out-of-scope fixture' },
    });
    const fixtureStore = mergeJudgmentStores(null, [inScope, expired, outOfScope], THSR003_NOW);
    const prior = selectPriorJudgments(fixtureStore, priorScope, THSR003_NOW);
    const selectedIds = prior.selected.map((judgment) => judgment.judgmentId);
    const excludedReasons = prior.excluded.map((entry) => entry.reason);
    evidence.scopeExpiry = {
      selected: selectedIds,
      excluded: prior.excluded,
    };
    if (!selectedIds.includes(inScope.judgmentId)) reasons.push('an in-scope, non-expired decision was not selected');
    if (selectedIds.includes(expired.judgmentId)) reasons.push('an expired decision was consumed on replay');
    if (selectedIds.includes(outOfScope.judgmentId)) reasons.push('an out-of-scope decision was consumed on replay');
    if (!excludedReasons.includes('expired')) reasons.push('the expired decision was not reported as excluded');
    if (!excludedReasons.includes('out-of-scope')) reasons.push('the out-of-scope decision was not reported as excluded');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }

  const test = runNodeTest(VALIDATION_TEST, { THSR003_GOAL_GATE_ACTIVE: '1' });
  evidence.focusedTests = { exit: test.status, tail: test.stdout.trim().split('\n').slice(-3) };
  if (test.status !== 0) reasons.push(`focused validation tests exited ${String(test.status)}`);

  return {
    ac: 'AC-502',
    status: statusFrom(reasons.length === 0 ? 0 : 1, reasons),
    supported: reasons.length === 0,
    reason: summarize(reasons),
    reasons,
    evidence,
  };
}

/**
 * AC-503: the Cockpit project view presents the latest successful report (THSR-004).
 *
 * Fails closed until the UI sources, the real-browser criterion, its two committed evidence
 * documents and the focused server test are all present and green. The scenario report is the
 * runner's own JSON (fresh → failed-refresh → stale across three project boards); the
 * presentation evidence records the DOM readings the same browser run asserted (mechanical vs
 * semantic sections, provenance, evidence task ids, judgment candidates, failed/stale banners).
 * @returns {Verdict}
 */
function evaluatePresentationStage() {
  /** @type {string[]} */
  const reasons = [];
  /** @type {Record<string, unknown>} */
  const evidence = {};
  for (const file of [
    PRESENTATION_SPEC,
    PRESENTATION_SERVICE,
    PRESENTATION_ROUTE,
    PRESENTATION_VIEW,
    PRESENTATION_CONTRACT,
    PRESENTATION_SERVER_TEST,
    path.join(THSR004, 'README.md'),
    path.join(THSR004, 'presentation-evidence.json'),
    path.join(THSR004, 'ui-scenario-report.json'),
  ]) {
    if (!fileExists(file)) reasons.push(`missing ${path.relative(REPO_ROOT, file)}`);
  }
  if (reasons.length > 0) {
    return { ac: 'AC-503', status: 'not-evaluated', supported: false, reason: summarize(reasons), reasons, evidence };
  }

  /** @type {Record<string, unknown>} */
  let scenario;
  /** @type {Record<string, unknown>} */
  let presentation;
  try {
    scenario = JSON.parse(fs.readFileSync(path.join(THSR004, 'ui-scenario-report.json'), 'utf8'));
    presentation = JSON.parse(fs.readFileSync(path.join(THSR004, 'presentation-evidence.json'), 'utf8'));
  } catch (error) {
    reasons.push(`could not read presentation evidence: ${error instanceof Error ? error.message : String(error)}`);
    return { ac: 'AC-503', status: 'failing', supported: false, reason: summarize(reasons), reasons, evidence };
  }

  // 1. the UI scenario runner's own report: one green run, three checkpoints.
  evidence.scenarioOk = scenario.ok === true;
  evidence.failedStep = scenario.failedStep ?? null;
  const checkpoints = Array.isArray(scenario.checkpoints) ? scenario.checkpoints : [];
  evidence.checkpointCount = checkpoints.length;
  if (scenario.ok !== true || scenario.failedStep != null) reasons.push('the UI scenario runner did not finish green');
  if (checkpoints.length < 3) reasons.push('the UI scenario runner produced fewer than three checkpoint screenshots');
  const steps = Array.isArray(scenario.steps) ? scenario.steps : [];
  const states = steps.map((/** @type {any} */ step) => step?.reading?.cockpit?.taskHistoryReport?.state ?? null);
  evidence.reportStates = states;
  for (const [index, wanted] of ['fresh', 'failed', 'stale'].entries()) {
    if (states[index] !== wanted) reasons.push(`scenario step ${index + 1} read report state ${String(states[index])}, expected ${wanted}`);
  }

  // 2. the real-browser DOM readings: the promises the task's ACs make.
  for (const key of ['mechanicalSeparated', 'semanticSeparated', 'provenanceVisible', 'failedPreserved', 'staleVisible', 'judgmentVisible', 'noSessionAssociation']) {
    if (presentation[key] !== true) reasons.push(`presentation evidence ${key} is not true`);
  }
  evidence.mechanicalSeparated = presentation.mechanicalSeparated === true;
  evidence.judgmentCandidateCount = presentation.judgmentCandidateCount ?? null;
  const evidenceTaskIds = Array.isArray(presentation.evidenceTaskIds) ? presentation.evidenceTaskIds : [];
  evidence.evidenceTaskIds = evidenceTaskIds;
  if (canonicalJson(evidenceTaskIds) !== canonicalJson(['task-alpha', 'task-beta'])) {
    reasons.push('the evidence task ids are not the explicit pair the fixture named');
  }
  if (presentation.judgmentCandidateCount !== 2) reasons.push('the open judgment did not draw two candidate readings');

  // 3. focused server tests (the store reader's selection/failure/freshness arms).
  const tsx = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
  const run = spawnSync(tsx, ['--tsconfig', 'server/tsconfig.json', '--test', PRESENTATION_SERVER_TEST], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    timeout: 300000,
    maxBuffer: 64 * 1024 * 1024,
  });
  evidence.focusedTests = { exit: run.status, tail: run.stdout.trim().split('\n').slice(-3) };
  if (run.status !== 0) reasons.push(`focused presentation tests exited ${String(run.status)}`);

  return {
    ac: 'AC-503',
    status: statusFrom(reasons.length === 0 ? 0 : 1, reasons),
    supported: reasons.length === 0,
    reason: summarize(reasons),
    reasons,
    evidence,
  };
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {string[]} argv
 * @returns {{ ac: string|null, json: boolean, out: string|null }}
 */
function parseArgs(argv) {
  /** @type {string|null} */
  let ac = null;
  let json = false;
  /** @type {string|null} */
  let out = null;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--json') {
      json = true;
    } else if (token === '--ac') {
      ac = argv[index + 1] ?? null;
      index += 1;
      if (ac === null || !/^AC-\d+$/.test(ac)) throw new Error('--ac needs an AC id like AC-501');
    } else if (token === '--out') {
      out = argv[index + 1] ?? null;
      index += 1;
      if (out === null) throw new Error('--out needs a path');
    } else if (token === '--help' || token === '-h') {
      process.stdout.write(`${usage()}\n`);
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${token}`);
    }
  }
  return { ac, json, out };
}

/** @returns {string} */
function usage() {
  return [
    'usage: node scripts/task-history-goal-gate.mjs [--ac AC-500|AC-501|AC-502|AC-503] [--json] [--out <file>]',    '',
    'No --ac evaluates every active AC; exits 0 only when all are supported.',
  ].join('\n');
}

function main() {
  /** @type {ReturnType<typeof parseArgs>} */
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${usage()}\n`);
    return 2;
  }

  /** @type {Verdict[]} */
  let verdicts;
  if (parsed.ac === null || parsed.ac === 'AC-500') {
    const snapshotStage = evaluateSnapshotStage();
    const semantic = evaluateSemanticStage();
    const claims = evaluateClaimStage();
    const cockpit = evaluatePresentationStage();
    const allSupported = snapshotStage.supported && semantic.supported && claims.supported && cockpit.supported;
    const reasons = [
      ...snapshotStage.reasons.map((reason) => `AC-500: ${reason}`),
      ...semantic.reasons.map((reason) => `AC-501: ${reason}`),
      ...claims.reasons,
      ...cockpit.reasons,
    ];
    const stages = [snapshotStage, semantic, claims, cockpit];
    const aggregateStatus = /** @type {Verdict['status']} */ (allSupported
      ? 'supported'
      : (stages.some((stage) => stage.status === 'failing') ? 'failing' : 'not-evaluated'));
    const aggregate = {
      ac: 'AC-500',
      status: aggregateStatus,
      supported: allSupported,
      reason: summarize(reasons),
      reasons,
      evidence: {
        'AC-500': snapshotStage,
        'AC-501': semantic,
        'AC-502': claims,
        'AC-503': cockpit,
      },
    };
    verdicts = parsed.ac === 'AC-500' ? [aggregate] : [aggregate, snapshotStage, semantic, claims, cockpit];
  } else if (parsed.ac === 'AC-501') {
    verdicts = [evaluateSemanticStage()];
  } else if (parsed.ac === 'AC-502') {
    verdicts = [evaluateClaimStage()];
  } else if (parsed.ac === 'AC-503') {
    verdicts = [evaluatePresentationStage()];
  } else {
    process.stderr.write(`unknown AC ${parsed.ac}\n${usage()}\n`);
    return 2;
  }

  const requested = verdicts[0];
  const payload = verdicts.length === 1 ? requested : { ...requested, verdicts };
  if (parsed.out !== null) {
    fs.mkdirSync(path.dirname(path.resolve(parsed.out)), { recursive: true });
    fs.writeFileSync(parsed.out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  return requested.supported ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
