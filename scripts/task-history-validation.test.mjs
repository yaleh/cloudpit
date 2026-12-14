/**
 * Criterion tests for `scripts/task-history-validation.mjs`, `scripts/task-history-judgments.mjs`
 * and the AC-502 goal-gate stage (THSR-003).
 *
 * Run: node --test scripts/task-history-validation.test.mjs
 *
 * The arms map to the task's AC:
 *   1. valid citations resolve to the frozen task text and match the excerpt hash; unknown task ids,
 *      missing locators and modified excerpts are rejected or downgraded;
 *   2. mechanical status/dependency conflicts and incomplete/uncertain input cannot be presented as
 *      unqualified facts;
 *   3. ambiguous theme/relationship, completion scope, ownership, evidence conflict and insufficient
 *      evidence produce stable open judgment records with candidate explanations and opposing
 *      evidence;
 *   4. judgment persistence and replay never write or alter Quay task records; later generation
 *      consumes only in-scope, non-expired prior decisions.
 *
 * The DoD arms cover the positive + adversarial suite (machine-readable results per trigger),
 * stable judgment ids across identical inputs, a changed excerpt invalidating its citation, a
 * scope-expired decision being excluded on replay, and the byte-for-byte read-only property.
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
  CASES_SCHEMA,
  VALIDATION_SCHEMA,
  applyPatch,
  replayValidation,
  runCases,
  validateClaims,
} from './task-history-validation.mjs';
import {
  JUDGMENT_STORE_SCHEMA,
  createJudgment,
  mergeJudgmentStores,
  readJudgmentStore,
  selectPriorJudgments,
  summarizePriorJudgments,
  writeJudgmentStore,
} from './task-history-judgments.mjs';
import {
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
const CLI = path.join(HERE, 'task-history-validation.mjs');
const GATE = path.join(HERE, 'task-history-goal-gate.mjs');
const INPUT = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-002', 'frozen-input.json');
const REPORT = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-002', 'report.json');
const CASES = path.join(HERE, '__fixtures__', 'task-history', 'validation', 'cases.json');
const PROVIDER = path.join(HERE, '__fixtures__', 'task-history', 'recorded-model', 'provider.mjs');
const SEMANTICS = path.join(HERE, '__fixtures__', 'task-history', 'recorded-model', 'semantics.json');
const EVIDENCE = path.join(REPO_ROOT, 'docs', 'evidence', 'THSR-003');
const NOW = '2026-12-14T00:00:00.000Z';

/**
 * @param {import('node:test').TestContext} t
 * @returns {string}
 */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-history-validation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * @returns {{ input: Record<string, unknown>, report: Record<string, unknown> }}
 */
function loadBase() {
  return {
    input: JSON.parse(fs.readFileSync(INPUT, 'utf8')),
    report: JSON.parse(fs.readFileSync(REPORT, 'utf8')),
  };
}

/**
 * Deep-clones the base materials and applies report/input patches.
 * @param {Array<{ op?: string, path: Array<string|number|Record<string, [string, string]>>, value?: unknown }>} [reportPatch]
 * @param {Array<{ op?: string, path: Array<string|number|Record<string, [string, string]>>, value?: unknown }>} [inputPatch]
 * @param {boolean} [recomputeHashes]
 * @returns {{ input: Record<string, unknown>, report: Record<string, unknown> }}
 */
function mutated(reportPatch = [], inputPatch = [], recomputeHashes = true) {
  const base = loadBase();
  for (const patch of inputPatch) applyPatch(base.input, patch);
  for (const patch of reportPatch) applyPatch(base.report, patch);
  if (recomputeHashes) {
    if (typeof base.report.mechanicalBaseline === 'object' && base.report.mechanicalBaseline !== null) {
      const factsHash = `sha256:${createHash('sha256').update(canonicalJson(base.report.mechanicalBaseline)).digest('hex')}`;
      base.report.mechanicalFactsHash = factsHash;
      const comparison = /** @type {Record<string, unknown>} */ (base.report.semanticVsMechanical);
      comparison.mechanicalFactsHash = factsHash;
    }
    base.report.reportHash = reportHashOf(base.report);
  }
  return base;
}

/**
 * @param {Record<string, unknown>} report
 * @param {string} taskId
 * @returns {number}
 */
function taskIndex(report, taskId) {
  const tasks = /** @type {Array<Record<string, unknown>>} */ (report.taskSemantics);
  return tasks.findIndex((task) => task.taskId === taskId);
}

/**
 * @param {string} claimId
 * @param {string} claim
 * @param {{ taskId: string, section: string, startLine: number, endLine: number, excerptHash: string }|null} ref
 * @returns {Record<string, unknown>}
 */
function claimValue(claimId, claim, ref) {
  return { claimId, claim, evidenceRefs: ref === null ? [] : [ref] };
}

/**
 * @param {string} dir
 * @returns {string}
 */
function writeSettings(dir) {
  const settingsPath = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsPath, `${JSON.stringify({
    schema: 'task-history-report-settings/v1',
    provider: {
      kind: 'command',
      id: 'recorded-fixture-thsr003',
      model: 'fixture:task-history-semantic-v1',
      command: [process.execPath, PROVIDER, '--semantics', SEMANTICS],
      timeoutMs: 60000,
    },
    batchSize: 4,
    maxSectionChars: 4000,
  }, null, 2)}\n`);
  return settingsPath;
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
 * @param {string[]} args
 * @returns {{ status: number|null, stdout: string, stderr: string }}
 */
function runNode(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// ── positive fixture ───────────────────────────────────────────────────────────────────────

test('the committed report validates mechanically and retains open judgments', () => {
  const { input, report } = loadBase();
  const validation = validateClaims(input, report, { now: NOW });
  assert.equal(validation.schema, VALIDATION_SCHEMA);
  assert.equal(validation.mechanicalOk, true);
  assert.equal(validation.inputComplete, true);
  assert.equal(validation.citations.length > 0, true);
  assert.deepEqual([...new Set(validation.citations.map((citation) => citation.status))], ['supported']);
  assert.equal(validation.judgments.length >= 4, true);
  for (const judgment of validation.judgments) {
    assert.match(judgment.judgmentId, /^judgment-[0-9a-f]{16}$/);
    assert.equal(judgment.status, 'open');
    assert.equal(judgment.resolution, null);
    assert.equal(judgment.candidateInterpretations.length >= 2, true);
    for (const candidate of judgment.candidateInterpretations) {
      assert.equal(typeof candidate.interpretation, 'string');
      assert.ok(Array.isArray(candidate.evidenceFor) && Array.isArray(candidate.evidenceAgainst));
    }
    assert.equal(judgment.negativeEvidence.length >= 1, true);
  }
  const detected = Object.entries(validation.triggers)
    .filter(([, trigger]) => trigger.detected)
    .map(([kind]) => kind);
  for (const kind of ['completion-scope', 'uncertain-input', 'unorderable-time']) {
    assert.ok(detected.includes(kind), `expected trigger ${kind}`);
  }
});

// ── AC1: citations ────────────────────────────────────────────────────────────────────────

test('a changed report excerpt hash rejects the citation', () => {
  const { input, report } = mutated([{
    op: 'set',
    path: ['themes', { where: ['key', 'agy-permission-model'] }, 'evidenceRefs', 0, 'excerptHash'],
    value: `sha256:${'0'.repeat(64)}`,
  }]);
  const validation = validateClaims(input, report, { now: NOW });
  const rejected = validation.citations.filter((citation) => citation.status === 'rejected');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].checks.excerptHashMatches, false);
  assert.equal(validation.mechanicalOk, false);
  assert.equal(validation.triggers['excerpt-hash'].detected, true);
});

test('a changed frozen excerpt invalidates the matching citation', () => {
  const base = loadBase();
  const material = /** @type {Record<string, { sections: Array<{ name: string, text: string }> }>} */ (base.input.materials)['agy-permission-bypass-session-grant'];
  const proposal = material.sections.find((section) => section.name === 'proposal');
  assert.ok(proposal !== undefined);
  proposal.text = `${proposal.text}\n\nA later edit that the report never saw.`;
  const validation = validateClaims(base.input, base.report, { now: NOW });
  const rejected = validation.citations.filter((citation) => citation.taskId === 'agy-permission-bypass-session-grant' && citation.status === 'rejected');
  assert.ok(rejected.length >= 1);
  assert.ok(rejected.some((citation) => citation.checks.excerptRecomputes === false || citation.checks.excerptHashMatches === false));
});

test('unknown task ids and missing locators are rejected', () => {
  const ghost = mutated([{
    op: 'set',
    path: ['themes', { where: ['key', 'codebuddy-agent-teams'] }, 'evidenceRefs', 0, 'taskId'],
    value: 'ghost-task-404',
  }]);
  const ghostValidation = validateClaims(ghost.input, ghost.report, { now: NOW });
  assert.equal(ghostValidation.citations.some((citation) => citation.status === 'rejected' && citation.checks.taskKnown === false), true);

  const missing = mutated([{
    op: 'set',
    path: ['themes', { where: ['key', 'agy-permission-model'] }, 'evidenceRefs', 0, 'section'],
    value: 'no-such-section',
  }]);
  const missingValidation = validateClaims(missing.input, missing.report, { now: NOW });
  assert.equal(missingValidation.citations.some((citation) => citation.status === 'rejected' && citation.checks.sectionFound === false), true);
});

test('a moved line locator is downgraded rather than accepted as fact', () => {
  const { input, report } = mutated([{
    op: 'set',
    path: ['themes', { where: ['key', 'agy-permission-model'] }, 'evidenceRefs', 0, 'startLine'],
    value: 999,
  }]);
  const validation = validateClaims(input, report, { now: NOW });
  assert.equal(validation.citations.some((citation) => citation.status === 'downgraded'), true);
  assert.equal(validation.mechanicalOk, true);
});

// ── AC2: no unqualified facts from conflicts / incomplete / uncertain input ───────────────

test('a status conflict makes the claim unqualified and mechanical disagreement explicit', () => {
  const base = loadBase();
  const index = taskIndex(base.report, 'codebuddy-agent-teams-process-wake-unattended');
  const task = /** @type {Record<string, unknown>} */ (/** @type {Array<Record<string, unknown>>} */ (base.report.taskSemantics)[index]);
  task.status = 'done';
  /** @type {Array<Record<string, unknown>>} */ (task.claims).push(claimValue(
    'claim-status-claimed-done',
    'The process-wake task is done.',
    {
      taskId: 'codebuddy-agent-teams-process-wake-unattended',
      section: 'proposal',
      startLine: 17,
      endLine: 23,
      excerptHash: 'sha256:2a4ca646918fa39f31eec8a4119b4c2d6580b4487b13dec31099a9fbaf36e8dc',
    },
  ));
  base.report.reportHash = reportHashOf(base.report);
  const validation = validateClaims(base.input, base.report, { now: NOW });
  assert.equal(validation.mechanicalOk, false);
  assert.equal(validation.checks.mechanicalAgreement.ok, false);
  const claim = validation.claims.find((entry) => entry.claimId === 'claim-status-claimed-done');
  assert.ok(claim !== undefined);
  assert.equal(claim.qualified, false);
  assert.ok(claim.qualifications.some((entry) => entry.kind === 'mechanical-conflict'));
});

test('a truncated window and missing timestamps prevent unqualified facts', () => {
  const base = loadBase();
  const incomplete = /** @type {Record<string, unknown>} */ (/** @type {Record<string, unknown>} */ (base.input.baseline).incompleteInput);
  incomplete.truncated = true;
  incomplete.rootsOmitted = 2;
  const reportIncomplete = /** @type {Record<string, unknown>} */ (
    /** @type {Record<string, unknown>} */ (base.report.mechanicalBaseline).incompleteInput
  );
  reportIncomplete.truncated = true;
  reportIncomplete.rootsOmitted = 2;
  const dshIndex = taskIndex(base.report, 'dsh-profile-endpoint-verify');
  const dsh = /** @type {Record<string, unknown>} */ (/** @type {Array<Record<string, unknown>>} */ (base.report.taskSemantics)[dshIndex]);
  /** @type {Array<Record<string, unknown>>} */ (dsh.claims).push(claimValue(
    'claim-truncated',
    'The DSH profile endpoint was verified.',
    {
      taskId: 'dsh-profile-endpoint-verify',
      section: 'proposal',
      startLine: 13,
      endLine: 15,
      excerptHash: 'sha256:1f1da7ef69eb4f280743814b624a5683aeda92a5e5d78883438d8d056754ff86',
    },
  ));
  const factsHash = `sha256:${createHash('sha256').update(canonicalJson(base.report.mechanicalBaseline)).digest('hex')}`;
  base.report.mechanicalFactsHash = factsHash;
  /** @type {Record<string, unknown>} */ (base.report.semanticVsMechanical).mechanicalFactsHash = factsHash;
  base.report.reportHash = reportHashOf(base.report);

  const validation = validateClaims(base.input, base.report, { now: NOW });
  assert.equal(validation.inputComplete, false);
  assert.equal(validation.triggers.truncation.detected, true);
  const claim = validation.claims.find((entry) => entry.claimId === 'claim-truncated');
  assert.ok(claim !== undefined);
  assert.equal(claim.qualified, false);
  assert.ok(claim.qualifications.some((entry) => entry.kind === 'incomplete-input'));
});

test('an uncertain (pending-verification) task keeps its claims qualified', () => {
  const base = loadBase();
  const index = taskIndex(base.report, 'codebuddy-agent-teams-process-wake-unattended');
  const task = /** @type {Record<string, unknown>} */ (/** @type {Array<Record<string, unknown>>} */ (base.report.taskSemantics)[index]);
  /** @type {Array<Record<string, unknown>>} */ (task.claims).push(claimValue(
    'claim-uncertain-task',
    'The process-wake task is resolved.',
    {
      taskId: 'codebuddy-agent-teams-process-wake-unattended',
      section: 'proposal',
      startLine: 17,
      endLine: 23,
      excerptHash: 'sha256:2a4ca646918fa39f31eec8a4119b4c2d6580b4487b13dec31099a9fbaf36e8dc',
    },
  ));
  base.report.reportHash = reportHashOf(base.report);
  const validation = validateClaims(base.input, base.report, { now: NOW });
  const claim = validation.claims.find((entry) => entry.claimId === 'claim-uncertain-task');
  assert.ok(claim !== undefined);
  assert.equal(claim.qualified, false);
  assert.ok(claim.qualifications.some((entry) => entry.kind === 'uncertain-status'));
});

// ── AC3: open judgment records per trigger ───────────────────────────────────────────────

test('ambiguous theme membership produces an open judgment with candidates', () => {
  const { input, report } = mutated([{
    op: 'append',
    path: ['themes', { where: ['key', 'codebuddy-agent-teams'] }, 'taskIds'],
    value: 'dsh-profile-endpoint-verify',
  }]);
  const validation = validateClaims(input, report, { now: NOW });
  assert.equal(validation.triggers['ambiguous-theme'].detected, true);
  const judgment = validation.judgments.find((entry) => entry.creationTrigger.kind === 'ambiguous-theme');
  assert.ok(judgment !== undefined);
  assert.equal(judgment.candidateInterpretations.length >= 2, true);
  assert.ok(judgment.candidateInterpretations.every((candidate) => candidate.evidenceFor.length > 0 || candidate.evidenceAgainst.length > 0));
  assert.equal(judgment.impactedThemes.length >= 2, true);
});

test('completion-scope, ownership, evidence-conflict and insufficient-evidence each yield a judgment', () => {
  const base = loadBase();
  const observationIndex = taskIndex(base.report, 'codebuddy-agent-teams-observation-unattended');
  const observation = /** @type {Record<string, unknown>} */ (/** @type {Array<Record<string, unknown>>} */ (base.report.taskSemantics)[observationIndex]);
  /** @type {Record<string, unknown>} */ (observation.development).currentBoundary = 'domain 未完成，运行时仍未验证。';
  observation.themeKeys = ['ghost-theme'];
  /** @type {Array<Record<string, unknown>>} */ (observation.claims).push(claimValue('claim-no-evidence', 'Everything is complete.', null));
  /** @type {Array<Record<string, unknown>>} */ (/** @type {Record<string, unknown>} */ (base.report.semanticVsMechanical).conflicts).push({
    claimId: 'status-dsh-profile-endpoint-verify',
    semantic: 'model claimed status "done" while the probe is unverified',
    mechanical: 'frozen snapshot status is "done" but verification is pending',
    resolution: 'mechanical-wins',
  });
  base.report.reportHash = reportHashOf(base.report);

  const validation = validateClaims(base.input, base.report, { now: NOW });
  const kinds = new Set(validation.judgments.map((judgment) => judgment.creationTrigger.kind));
  for (const kind of ['completion-scope', 'ownership', 'evidence-conflict', 'insufficient-evidence']) {
    assert.ok(kinds.has(kind), `expected a ${kind} judgment`);
  }
  const insufficient = validation.judgments.find((judgment) => judgment.creationTrigger.kind === 'insufficient-evidence');
  assert.ok(insufficient !== undefined);
  assert.deepEqual(insufficient.impactedClaims, ['claim-no-evidence']);
});

// ── AC4: persistence / replay / read-only / prior scope ───────────────────────────────────

test('judgment persistence is idempotent and stable across identical inputs', (t) => {
  const dir = tempDir(t);
  const storePath = path.join(dir, 'judgments.json');
  const first = runNode(['validate', '--input', INPUT, '--report', REPORT, '--store', storePath, '--out', path.join(dir, 'v1.json'), '--now', NOW]);
  assert.equal(first.status, 0, first.stderr);
  const firstBytes = fs.readFileSync(storePath);
  const second = runNode(['validate', '--input', INPUT, '--report', REPORT, '--store', storePath, '--out', path.join(dir, 'v2.json'), '--now', NOW]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(storePath).equals(firstBytes), true, 'identical inputs must produce identical store bytes');

  const store = readJudgmentStore(storePath);
  assert.equal(store.schema, JUDGMENT_STORE_SCHEMA);
  const directA = validateClaims(loadBase().input, loadBase().report, { now: NOW });
  const directB = validateClaims(loadBase().input, loadBase().report, { now: NOW });
  assert.deepEqual(directA.judgments.map((judgment) => judgment.judgmentId), directB.judgments.map((judgment) => judgment.judgmentId));
  assert.deepEqual(store.judgments.map((judgment) => judgment.judgmentId), directA.judgments.map((judgment) => judgment.judgmentId));
});

test('replay is stable and persistence never writes the Quay task store', (t) => {
  const dir = tempDir(t);
  const storePath = path.join(dir, 'judgments.json');
  const tasksDir = path.join(REPO_ROOT, 'tasks');
  const before = hashTree(tasksDir);
  const result = runNode(['validate', '--input', INPUT, '--report', REPORT, '--store', storePath, '--out', path.join(dir, 'v.json'), '--now', NOW]);
  assert.equal(result.status, 0, result.stderr);
  const after = hashTree(tasksDir);
  assert.deepEqual(after, before, 'the Quay task store must be byte-for-byte unchanged');

  const replay = replayValidation(loadBase().input, loadBase().report, readJudgmentStore(storePath), NOW);
  assert.equal(replay.stableJudgmentIds, true);
  assert.equal(replay.mechanicalOk, true);
  const replayCli = runNode(['replay', '--input', INPUT, '--report', REPORT, '--store', storePath, '--out', path.join(dir, 'replay.json'), '--now', NOW]);
  assert.equal(replayCli.status, 0, replayCli.stderr);
});

test('later generation consumes only in-scope, non-expired prior decisions', (t) => {
  const dir = tempDir(t);
  const { input, report } = loadBase();
  const validation = validateClaims(input, report, { now: NOW });
  const scope = {
    snapshotHash: /** @type {string} */ (/** @type {Record<string, unknown>} */ (input.snapshot).snapshotHash),
    inputHash: /** @type {string} */ (input.inputHash),
    taskIds: /** @type {Array<Record<string, unknown>>} */ (/** @type {Record<string, unknown>} */ (input.snapshot).tasks).map((task) => String(task.id)),
    themeIds: /** @type {Array<Record<string, unknown>>} */ (report.themes).map((theme) => String(theme.id)),
  };
  const expired = createJudgment({
    createdAt: NOW,
    trigger: { kind: 'unorderable-time', key: 'synthetic-expired', detail: 'fixture expired decision' },
    question: 'Does the expired synthetic judgment still apply?',
    candidates: [
      { interpretation: 'It applied once and no longer does.', evidenceFor: [], evidenceAgainst: [] },
      { interpretation: 'It still applies.', evidenceFor: [], evidenceAgainst: [] },
    ],
    scope: { ...scope, themeIds: [] },
    expiry: { kind: 'time', at: '2020-01-01T00:00:00Z', note: 'expired fixture' },
  });
  const outOfScope = createJudgment({
    createdAt: NOW,
    trigger: { kind: 'ownership', key: 'synthetic-out-of-scope', detail: 'fixture out-of-scope decision' },
    question: 'Does the out-of-scope synthetic judgment apply?',
    candidates: [
      { interpretation: 'It applies to another task set.', evidenceFor: [], evidenceAgainst: [] },
      { interpretation: 'It applies here.', evidenceFor: [], evidenceAgainst: [] },
    ],
    scope: {
      snapshotHash: `sha256:${'1'.repeat(64)}`,
      inputHash: scope.inputHash,
      taskIds: ['task-not-in-this-scope'],
      themeIds: [],
    },
    expiry: { kind: 'snapshot', at: null, note: 'different scope fixture' },
  });
  const store = mergeJudgmentStores(null, [...validation.judgments, expired, outOfScope], NOW);
  const storePath = path.join(dir, 'judgments.json');
  writeJudgmentStore(storePath, store);

  const prior = selectPriorJudgments(store, scope, NOW);
  assert.equal(prior.selected.some((judgment) => judgment.judgmentId === expired.judgmentId), false);
  assert.equal(prior.selected.some((judgment) => judgment.judgmentId === outOfScope.judgmentId), false);
  assert.deepEqual(
    prior.excluded.find((entry) => entry.judgmentId === expired.judgmentId)?.reason,
    'expired',
  );
  assert.deepEqual(
    prior.excluded.find((entry) => entry.judgmentId === outOfScope.judgmentId)?.reason,
    'out-of-scope',
  );

  const settings = readSettings(writeSettings(dir));
  const generated = generateReport(readFrozenInput(INPUT), settings, NOW, summarizePriorJudgments(prior));
  const embedded = /** @type {{ selected: Array<{ judgmentId: string }>, excluded: Array<{ judgmentId: string, reason: string }> } } */ (
    generated.report.priorAdjudications
  );
  assert.equal(embedded.selected.some((entry) => entry.judgmentId === expired.judgmentId), false);
  assert.equal(embedded.selected.length, validation.judgments.length);
  assert.deepEqual(
    embedded.excluded.find((entry) => entry.judgmentId === expired.judgmentId)?.reason,
    'expired',
  );
  assert.equal(validateReport(generated.report).ok, true, validateReport(generated.report).errors.join('; '));

  const replayed = replayReport(readFrozenInput(INPUT), generated.runRecord);
  assert.equal(canonicalJson(replayed), canonicalJson(generated.report));
});

// ── DoD: positive + adversarial suite, machine-readable per trigger ─────────────────────────

test('the positive and adversarial case fixture reports one machine-readable result per rule', () => {
  const casesDoc = /** @type {{ schema: string, cases: unknown[], positive?: { expect?: { triggersDetected?: string[], mechanicalOk?: boolean, minJudgments?: number } } }} */ (
    JSON.parse(fs.readFileSync(CASES, 'utf8'))
  );
  assert.equal(casesDoc.schema, CASES_SCHEMA);
  const { input, report } = loadBase();
  const result = runCases(input, report, /** @type {any} */ (casesDoc), { now: NOW, positive: casesDoc.positive ?? {} });
  assert.equal(result.allOk, true, JSON.stringify(result.cases, null, 2));
  const ids = /** @type {Array<{ id: string, ok: boolean, detectedTrigger?: boolean }>} */ (result.cases).map((entry) => entry.id);
  for (const required of ['schema-invalid', 'unknown-task-id', 'missing-locator', 'modified-excerpt', 'status-conflict', 'dependency-conflict', 'incomplete-truncation', 'ambiguous-theme', 'ownership', 'completion-scope', 'insufficient-evidence', 'evidence-conflict', 'unorderable-time']) {
    assert.ok(ids.includes(required), `missing case ${required}`);
  }
});

// ── committed evidence ────────────────────────────────────────────────────────────────────

test('committed THSR-003 evidence reproduces the current validator', () => {
  const resultPath = path.join(EVIDENCE, 'validation-result.json');
  const storePath = path.join(EVIDENCE, 'judgments.json');
  const adversarialPath = path.join(EVIDENCE, 'adversarial-results.json');
  const replayPath = path.join(EVIDENCE, 'replay-result.json');
  for (const file of [resultPath, storePath, adversarialPath, replayPath, path.join(EVIDENCE, 'README.md')]) {
    assert.equal(fs.existsSync(file), true, `missing ${path.relative(REPO_ROOT, file)}`);
  }
  const committed = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  const { input, report } = loadBase();
  const fresh = validateClaims(input, report, { now: NOW });
  assert.equal(committed.schema, VALIDATION_SCHEMA);
  assert.equal(committed.reportHash, fresh.reportHash);
  assert.equal(committed.mechanicalOk, fresh.mechanicalOk);
  assert.deepEqual(
    committed.judgments.map((/** @type {{ judgmentId: string }} */ judgment) => judgment.judgmentId),
    fresh.judgments.map((judgment) => judgment.judgmentId),
  );
  const store = readJudgmentStore(storePath);
  assert.deepEqual(store.judgments.map((judgment) => judgment.judgmentId), fresh.judgments.map((judgment) => judgment.judgmentId));
  const adversarial = JSON.parse(fs.readFileSync(adversarialPath, 'utf8'));
  assert.equal(adversarial.allOk, true);
});

// ── goal gate ─────────────────────────────────────────────────────────────────────────────
// The gate runs this file as part of its AC-502 evidence; skip this arm in that nested
// invocation so the gate cannot recurse into itself.

const GATE_NESTED = process.env.THSR003_GOAL_GATE_ACTIVE === '1';

test('goal gate AC-502 passes against the committed evidence', { skip: GATE_NESTED }, () => {
  const result = spawnSync(process.execPath, [GATE, '--ac', 'AC-502', '--json'], { encoding: 'utf8', cwd: REPO_ROOT });
  assert.equal(result.status, 0, result.stderr);
  const verdict = JSON.parse(result.stdout);
  assert.equal(verdict.ac, 'AC-502');
  assert.equal(verdict.supported, true);
});
