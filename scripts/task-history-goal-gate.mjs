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
 * AC-502 (claim validation / judgments, THSR-003) and AC-503 (Cockpit presentation, THSR-004)
 * are not implemented in this stage and are reported as `not-evaluated` — never as passing.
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
 * @returns {{ status: number|null, stdout: string, stderr: string }}
 */
function runNodeTest(file) {
  const result = spawnSync(process.execPath, ['--test', file], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: { ...process.env, THSR002_GOAL_GATE_ACTIVE: '1' },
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
 * @param {string} ac
 * @param {string} stage
 * @returns {Verdict}
 */
function notEvaluated(ac, stage) {
  const reason = `${ac} has no implementation/evidence in this stage (${stage} pending)`;
  return { ac, status: 'not-evaluated', supported: false, reason, reasons: [reason], evidence: {} };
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
    'usage: node scripts/task-history-goal-gate.mjs [--ac AC-500|AC-501|AC-502|AC-503] [--json] [--out <file>]',
    '',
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
    const claims = notEvaluated('AC-502', 'THSR-003 claim validation + judgment records');
    const cockpit = notEvaluated('AC-503', 'THSR-004 Cockpit presentation');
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
    verdicts = [notEvaluated('AC-502', 'THSR-003 claim validation + judgment records')];
  } else if (parsed.ac === 'AC-503') {
    verdicts = [notEvaluated('AC-503', 'THSR-004 Cockpit presentation')];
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
