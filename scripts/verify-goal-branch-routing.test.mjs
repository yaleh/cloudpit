#!/usr/bin/env node
/**
 * Pins the goal-branch routing probe in both directions: a `goal/<goal>` observation passes, and
 * every way of laundering a `develop` routing into a pass is rejected.
 *
 * The cases cover the three observations the probe promises to read — the driver's worker-round
 * log, the evidence file, and (with `--require-landed`) git ownership of the evidence commit —
 * plus the "most recent round wins" rule, so an older `goal/...` round cannot mask a later
 * `develop` one.
 *
 * Run explicitly: `node --test scripts/verify-goal-branch-routing.test.mjs` (the scripts suite
 * does not auto-dispatch `.test.mjs` files outside its category globs).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CHECKER = path.join(SCRIPT_DIR, 'verify-goal-branch-routing.mjs');
const TASK = 'gap-goal-branch-routing-probe';
const GOAL = 'GOAL-057';
const EVIDENCE_REL = path.join('docs', 'evidence', 'goal-branch-routing-probe.md');

/**
 * A throwaway main-root-shaped tree: `.quay/` for the driver log, `docs/evidence/` for the probe
 * evidence.
 *
 * @param {import('node:test').TestContext} t
 * @returns {string}
 */
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'goal-branch-routing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.quay'), { recursive: true });
  mkdirSync(path.join(root, 'docs', 'evidence'), { recursive: true });
  return root;
}

/**
 * Writes synthetic worker rounds in file order (oldest first).
 *
 * @param {string} root
 * @param {Array<Record<string, unknown>>} records
 * @returns {void}
 */
function writeWorkerRounds(root, records) {
  const lines = records.map((record) => JSON.stringify(record));
  writeFileSync(path.join(root, '.quay', 'worker-round.jsonl'), `${lines.join('\n')}\n`, 'utf8');
}

/**
 * @param {string} root
 * @param {string} line
 * @returns {string} absolute evidence path
 */
function writeEvidence(root, line) {
  const file = path.join(root, EVIDENCE_REL);
  writeFileSync(
    file,
    ['# Goal branch routing probe — evidence', '', `- task: \`${TASK}\``, `- ${line}`, ''].join('\n'),
    'utf8',
  );
  return file;
}

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, json: Record<string, unknown> }} ProbeResult
 */

/**
 * @param {string} root
 * @param {string[]} [extra]
 * @returns {ProbeResult}
 */
function runProbe(root, extra = []) {
  const evidence = path.join(root, EVIDENCE_REL);
  const args = [
    CHECKER,
    '--goal',
    GOAL,
    '--task',
    TASK,
    '--main-root',
    root,
    '--evidence',
    evidence,
    '--json',
    ...extra,
  ];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json: parseJson(result.stdout),
  };
}

/**
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
function parseJson(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return /** @type {Record<string, unknown>} */ (parsed);
    }
  } catch {
    // fall through to {}
  }
  return {};
}

/**
 * @param {Record<string, unknown>} json
 * @returns {string[]}
 */
function reasonsOf(json) {
  const reasons = json.reasons;
  if (!Array.isArray(reasons)) return [];
  return reasons.map((reason) => String(reason));
}

/**
 * @param {string} root
 * @param {string[]} args
 * @returns {{ status: number | null, stdout: string, stderr: string }}
 */
function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Probe Test',
      GIT_AUTHOR_EMAIL: 'probe@example.com',
      GIT_COMMITTER_NAME: 'Probe Test',
      GIT_COMMITTER_EMAIL: 'probe@example.com',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Initialises a git repo whose goal branch carries the evidence commit while develop sits on the
 * empty base commit before it.
 *
 * @param {string} root
 * @returns {void}
 */
function initLandingRepo(root) {
  const init = spawnSync('git', ['init', '-q', '-b', `goal/${GOAL}`, root], { encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const base = git(root, ['commit', '--allow-empty', '-m', 'base']);
  assert.equal(base.status, 0, base.stderr);
  const develop = git(root, ['branch', 'develop']);
  assert.equal(develop.status, 0, develop.stderr);
  const add = git(root, ['add', '-A']);
  assert.equal(add.status, 0, add.stderr);
  const commit = git(root, ['commit', '-m', 'probe evidence']);
  assert.equal(commit.status, 0, commit.stderr);
}

/**
 * Builds the real topology the probe has to survive: a main checkout (holding the driver's
 * `.quay/worker-round.jsonl`) plus a *linked* worktree checked out on `goal/<goal>` that carries
 * the evidence commit. `develop` stays on the empty base commit, so the evidence commit is on the
 * goal branch alone until a negative control moves it.
 *
 * @param {import('node:test').TestContext} t
 * @returns {{ mainRoot: string, goalWorktree: string, evidence: string, evidenceCommit: string }}
 */
function linkedWorktreeFixture(t) {
  const mainRoot = fixture(t);
  const goalWorktree = path.join(mainRoot, 'goal-worktree');
  const init = spawnSync('git', ['init', '-q', '-b', 'main', mainRoot], { encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const base = git(mainRoot, ['commit', '--allow-empty', '-m', 'base']);
  assert.equal(base.status, 0, base.stderr);
  const develop = git(mainRoot, ['branch', 'develop']);
  assert.equal(develop.status, 0, develop.stderr);
  const goalBranch = git(mainRoot, ['branch', `goal/${GOAL}`]);
  assert.equal(goalBranch.status, 0, goalBranch.stderr);
  // The driver's round record lives in the main checkout, not the linked worktree.
  writeWorkerRounds(mainRoot, [
    { ts: '2026-11-29T00:00:00.000Z', round: 7, merge_targets: { [TASK]: `goal/${GOAL}` } },
  ]);
  const addWorktree = git(mainRoot, ['worktree', 'add', goalWorktree, `goal/${GOAL}`]);
  assert.equal(addWorktree.status, 0, addWorktree.stderr);
  mkdirSync(path.join(goalWorktree, 'docs', 'evidence'), { recursive: true });
  const evidence = writeEvidence(goalWorktree, `mergeTarget=goal/${GOAL}`);
  const add = git(goalWorktree, ['add', '-A']);
  assert.equal(add.status, 0, add.stderr);
  const commit = git(goalWorktree, ['commit', '-m', 'probe evidence in linked worktree']);
  assert.equal(commit.status, 0, commit.stderr);
  const head = git(goalWorktree, ['rev-parse', 'HEAD']);
  assert.equal(head.status, 0, head.stderr);
  return { mainRoot, goalWorktree, evidence, evidenceCommit: head.stdout.trim() };
}

/**
 * Runs the probe from the main checkout with the *default* main-root resolution — no `--main-root`
 * override — passing only `--evidence` pointing into the linked worktree. This is the documented
 * invocation the AC requires.
 *
 * @param {string} mainRoot
 * @param {string} evidenceFile
 * @param {string[]} [extra]
 * @returns {ProbeResult}
 */
function runProbeDefault(mainRoot, evidenceFile, extra = []) {
  const args = [
    CHECKER,
    '--goal',
    GOAL,
    '--task',
    TASK,
    '--evidence',
    evidenceFile,
    '--json',
    ...extra,
  ];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: mainRoot });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json: parseJson(result.stdout),
  };
}

describe('verify-goal-branch-routing', () => {
  it('passes when worker-round and evidence both name the goal branch', (t) => {
    const root = fixture(t);
    writeWorkerRounds(root, [
      { ts: '2026-11-29T00:00:00.000Z', round: 1, merge_targets: { [TASK]: `goal/${GOAL}` } },
    ]);
    writeEvidence(root, `mergeTarget=goal/${GOAL}`);

    const result = runProbe(root);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.json.ok, true);
    assert.equal(result.json.mergeTarget, `goal/${GOAL}`);
    assert.deepEqual(reasonsOf(result.json), []);
  });

  it('fails when the driver routed the task to develop', (t) => {
    const root = fixture(t);
    writeWorkerRounds(root, [
      { ts: '2026-11-29T00:00:00.000Z', round: 1, merge_targets: { [TASK]: 'develop' } },
    ]);
    writeEvidence(root, `mergeTarget=goal/${GOAL}`);

    const result = runProbe(root);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.json.ok, false);
    assert.equal(result.json.mergeTarget, 'develop');
    assert.ok(
      reasonsOf(result.json).some((reason) => reason.includes('expected') && reason.includes(`goal/${GOAL}`)),
      result.stdout,
    );
  });

  it('uses the most recent round, so a later develop routing overrides an earlier goal one', (t) => {
    const root = fixture(t);
    writeWorkerRounds(root, [
      { ts: '2026-11-29T00:00:00.000Z', round: 1, merge_targets: { [TASK]: `goal/${GOAL}` } },
      { ts: '2026-11-29T01:00:00.000Z', round: 2, merge_targets: { [TASK]: 'develop' } },
    ]);
    writeEvidence(root, `mergeTarget=goal/${GOAL}`);

    const result = runProbe(root);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.json.mergeTarget, 'develop');
  });

  it('fails when the evidence file names a different target than the goal branch', (t) => {
    const root = fixture(t);
    writeWorkerRounds(root, [
      { ts: '2026-11-29T00:00:00.000Z', round: 1, merge_targets: { [TASK]: `goal/${GOAL}` } },
    ]);
    writeEvidence(root, 'mergeTarget=develop');

    const result = runProbe(root);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.json.ok, false);
    assert.ok(
      reasonsOf(result.json).some((reason) => reason.startsWith('evidence:') && reason.includes('develop')),
      result.stdout,
    );
  });

  it('fails when the evidence file is missing', (t) => {
    const root = fixture(t);
    writeWorkerRounds(root, [
      { ts: '2026-11-29T00:00:00.000Z', round: 1, merge_targets: { [TASK]: `goal/${GOAL}` } },
    ]);

    const result = runProbe(root);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(
      reasonsOf(result.json).some((reason) => reason.startsWith('evidence:') && reason.includes('unreadable')),
      result.stdout,
    );
  });

  it('fails when the driver log never recorded a target for the task', (t) => {
    const root = fixture(t);
    writeWorkerRounds(root, [
      { ts: '2026-11-29T00:00:00.000Z', round: 1, merge_targets: { 'some-other-task': 'develop' } },
    ]);
    writeEvidence(root, `mergeTarget=goal/${GOAL}`);

    const result = runProbe(root);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(
      reasonsOf(result.json).some(
        (reason) => reason.startsWith('worker-round:') && reason.includes('no dispatch record'),
      ),
      result.stdout,
    );
  });

  it('with --require-landed passes only when the evidence commit is on the goal branch alone', (t) => {
    const root = fixture(t);
    writeWorkerRounds(root, [
      { ts: '2026-11-29T00:00:00.000Z', round: 1, merge_targets: { [TASK]: `goal/${GOAL}` } },
    ]);
    writeEvidence(root, `mergeTarget=goal/${GOAL}`);
    initLandingRepo(root);

    const result = runProbe(root, ['--require-landed']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.json.ok, true);
    const landing = /** @type {Record<string, unknown>} */ (result.json.landing);
    assert.equal(landing.onGoal, true);
    assert.equal(landing.onDevelop, false);
  });

  it('with --require-landed rejects an evidence commit that is also reachable from develop', (t) => {
    const root = fixture(t);
    writeWorkerRounds(root, [
      { ts: '2026-11-29T00:00:00.000Z', round: 1, merge_targets: { [TASK]: `goal/${GOAL}` } },
    ]);
    writeEvidence(root, `mergeTarget=goal/${GOAL}`);
    initLandingRepo(root);
    const moveDevelop = git(root, ['branch', '-f', 'develop', 'HEAD']);
    assert.equal(moveDevelop.status, 0, moveDevelop.stderr);

    const result = runProbe(root, ['--require-landed']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(
      reasonsOf(result.json).some(
        (reason) => reason.startsWith('landing:') && reason.includes('ancestor of develop'),
      ),
      result.stdout,
    );
  });

  it('resolves the evidence repo root from the linked worktree under the default invocation', (t) => {
    const { mainRoot, evidence } = linkedWorktreeFixture(t);

    // No --main-root / --evidence overrides beyond the linked-worktree evidence path: the probe
    // must derive the main checkout from the invocation dir and the evidence repo from the file.
    const result = runProbeDefault(mainRoot, evidence, ['--require-landed']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.json.ok, true, result.stdout);
    const landing = /** @type {Record<string, unknown>} */ (result.json.landing);
    assert.equal(landing.onGoal, true);
    assert.equal(landing.onDevelop, false);
    assert.ok(
      typeof landing.commit === 'string' && landing.commit.length > 0,
      'landing.commit must be non-empty',
    );
    // The evidence path is repo-relative to the linked worktree, never `..`-prefixed.
    assert.equal(landing.evidencePath, EVIDENCE_REL);
    assert.deepEqual(reasonsOf(result.json), []);
  });

  it('with --require-landed rejects a linked-worktree evidence commit that develop can reach', (t) => {
    const { mainRoot, evidence, evidenceCommit } = linkedWorktreeFixture(t);
    const moveDevelop = git(mainRoot, ['branch', '-f', 'develop', evidenceCommit]);
    assert.equal(moveDevelop.status, 0, moveDevelop.stderr);

    const result = runProbeDefault(mainRoot, evidence, ['--require-landed']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.json.ok, false);
    assert.ok(
      reasonsOf(result.json).some(
        (reason) => reason.startsWith('landing:') && reason.includes('ancestor of develop'),
      ),
      result.stdout,
    );
  });
});
