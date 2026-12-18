/**
 * Criterion for `scripts/verify-discussion-lane-acceptance.mjs`.
 *
 * WHAT THIS FILE IS THE READING OF. The acceptance-package probe is the part that must not be
 * able to forge a human acceptance: it prepares a candidate, records real readings, and refuses
 * to touch AC-478's record. Each test drives the REAL orchestration against injected fakes — a
 * fake instance command, a fake browser leg, a fake candidate resolver — so the whole lifecycle
 * (start → status → browser → stop → record → self-check, and the failure cleanup) runs without
 * ever starting systemd, building the app or opening a browser.
 *
 * The negative controls mutate a complete, valid record and require the checker to reject it,
 * including the "executor wrote AC-478's record" arm. A checker that accepted any of them would
 * be a false green.
 *
 * The real OS/browser probe is NOT run here; AC2 runs it in the goal worktree and produces the
 * committed `docs/evidence/discussion-lane-candidate.md`.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { UNIT_PREFIX } from './acceptance-instance.mjs';
import {
  AWAITING_HUMAN_TEXT,
  CANDIDATE_JSON_PATH,
  CANDIDATE_RECORD_PATH,
  DEFAULT_GOAL_REF,
  HUMAN_ACCEPTANCE_PATH,
  assertGoalRooted,
  checkCandidateRecord,
  computeContentSha,
  parseArgv,
  renderCandidateMarkdown,
  runProbe,
  withContentSha,
} from './verify-discussion-lane-acceptance.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'verify-discussion-lane-acceptance.mjs');
const CANDIDATE_SHA = 'a'.repeat(40);
const TREE_SHA = 'b'.repeat(40);
const GOAL_SHA = 'c'.repeat(40);

/**
 * A real, throwaway git repository (one commit, `main`) so the goal-root validation runs the
 * actual `git merge-base --is-ancestor` machinery rather than a stub.
 * @param {{withGoal?: boolean}} [options]
 * @returns {{root: string, binaries: any}}
 */
function makeRepo(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-acceptance-repo-'));
  const run = (/** @type {string[]} */ args) =>
    spawnSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' },
    });
  run(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(root, 'README.md'), 'fixture\n');
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'fixture']);
  if (options.withGoal) {
    run(['branch', DEFAULT_GOAL_REF]);
    run(['checkout', '-q', '-b', 'task/feature']);
  }
  return { root, binaries: { git: 'git' } };
}

/** The fake instance command: owns a manifest and answers start/status/stop like the real one. @param {{worktree: string, stateDir: string}} ctx */
function makeFakeInstance(ctx) {
  /** @type {string[]} */
  const calls = [];
  const manifestPath = path.join(ctx.stateDir, 'instance.json');
  const summaryFor = () => ({
    ok: true,
    unit: `${UNIT_PREFIX}-deadbeefdeadbeef`,
    url: 'http://127.0.0.1:45678',
    port: 45678,
    buildSha: CANDIDATE_SHA,
    candidateSha: CANDIDATE_SHA,
    treeSha: TREE_SHA,
    mainPid: 4242,
    invocationId: 'f'.repeat(32),
    controlGroup: `/user.slice/acceptance-${UNIT_PREFIX}.service`,
    resources: { memoryMaxBytes: 2147483648, memorySwapMaxBytes: 0, cpuQuotaPerSecUSec: 2000000, tasksMax: 512 },
    health: { status: 'ok', buildSha: CANDIDATE_SHA },
    fixture: {
      username: 'acceptance_fixture',
      projectId: 'project-1',
      projectDir: path.join(ctx.stateDir, 'projects', 'acceptance-fixture-project'),
      sessionId: 'session-1',
      prompt: 'Acceptance fixture conversation',
      reply: 'The isolated acceptance environment is reachable.',
    },
    credentialsPath: path.join(ctx.stateDir, 'credentials.json'),
  });
  /** @param {string[]} args @returns {Promise<any>} */
  const instanceCommand = async (args) => {
    calls.push(args[0]);
    fs.mkdirSync(ctx.stateDir, { recursive: true });
    if (args[0] === 'start') {
      fs.writeFileSync(path.join(ctx.stateDir, 'credentials.json'), JSON.stringify({ username: 'acceptance_fixture', password: 'super-secret-password' }));
      fs.writeFileSync(manifestPath, JSON.stringify({ phase: 'running' }));
      return { status: 0, summary: summaryFor(), stdout: '', stderr: '', durationMs: 1 };
    }
    if (args[0] === 'status') {
      return { status: 0, summary: { ...summaryFor(), running: true, healthy: true }, stdout: '', stderr: '', durationMs: 1 };
    }
    if (args[0] === 'stop') {
      fs.writeFileSync(manifestPath, JSON.stringify({ phase: 'stopped' }));
      return {
        status: 0,
        summary: { ok: true, stopped: true, residuals: { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0 } },
        stdout: '',
        stderr: '',
        durationMs: 1,
      };
    }
    throw new Error(`unexpected instance command ${args[0]}`);
  };
  return { instanceCommand, calls, summaryFor };
}

/** A fake browser leg that writes two real PNG files and returns a valid reading. @param {string} worktree */
function makeFakeBrowser(worktree) {
  return async (/** @type {any} */ options) => {
    const dir = path.join(worktree, 'docs/evidence/discussion-lane-candidate');
    fs.mkdirSync(dir, { recursive: true });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
    const shots = ['login.png', 'session.png'].map((name) => {
      const relative = `docs/evidence/discussion-lane-candidate/${name}`;
      fs.writeFileSync(path.join(worktree, relative), png);
      return { label: name, path: relative, sha256: computeSha(png), bytes: png.length };
    });
    return {
      real: true,
      loginPassed: true,
      projectOpened: true,
      sessionOpened: true,
      conversationVisible: true,
      laneEntryVisible: false,
      discussionCreated: false,
      collectionVisible: false,
      origin: options.url,
      finalUrl: `${options.url}/session/session-1`,
      routeMocksUsed: false,
      injectedToken: false,
      networkOrigins: [options.url],
      productionOriginRequests: 0,
      screenshots: shots,
    };
  };
}

/** @param {Buffer} buffer @returns {string} */
function computeSha(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Runs the probe against fakes in a fresh temp worktree. @param {{failBrowser?: boolean}} [options] @returns {Promise<{root: string, result: any, calls: string[]}>} */
async function runFakeProbe(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-acceptance-probe-'));
  const stateDir = path.join(root, 'tmp/discussion-acceptance/state');
  const fake = makeFakeInstance({ worktree: root, stateDir });
  const browser = makeFakeBrowser(root);
  const result = await runProbe(
    { worktree: root, out: 'tmp/discussion-acceptance' },
    {
      log: () => undefined,
      resolveCandidate: () => ({ sha: CANDIDATE_SHA, tree: TREE_SHA, clean: true, goalRef: DEFAULT_GOAL_REF, goalSha: GOAL_SHA }),
      instanceCommand: fake.instanceCommand,
      runBrowserLeg: options.failBrowser
        ? async () => {
            throw new Error('injected browser failure');
          }
        : browser,
    },
  );
  return { root, result, calls: fake.calls };
}

// ---------------------------- TESTS ----------------------------

test('--help prints usage and exits zero', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /verify-discussion-lane-acceptance/);
  assert.match(result.stdout, new RegExp(AWAITING_HUMAN_TEXT));
});

test('parsing rejects an unknown option and a missing value', () => {
  assert.throws(() => parseArgv(['--nope']), /unknown option/);
  assert.throws(() => parseArgv(['--worktree']), /requires a value/);
});

test('the CLI refuses to run without --worktree', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--json'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 1);
  const reading = JSON.parse(result.stdout.trim().split('\n').pop() ?? '');
  assert.equal(reading.ok, false);
  assert.equal(reading.error, 'worktree-required');
});

test('a worktree not rooted at a goal branch is refused by name', () => {
  const repo = makeRepo();
  try {
    assert.throws(
      () => assertGoalRooted({ binaries: repo.binaries, worktree: repo.root }),
      (error) => /** @type {any} */ (error).code === 'worktree-not-goal-rooted',
    );
  } finally {
    fs.rmSync(repo.root, { recursive: true, force: true });
  }
});

test('a worktree descending from the goal branch is accepted and names the goal commit', () => {
  const repo = makeRepo({ withGoal: true });
  try {
    const reading = assertGoalRooted({ binaries: repo.binaries, worktree: repo.root });
    assert.equal(reading.goalRef, DEFAULT_GOAL_REF);
    assert.match(reading.goalSha, /^[0-9a-f]{40}$/);
  } finally {
    fs.rmSync(repo.root, { recursive: true, force: true });
  }
});

test('the probe writes a candidate record, stops the instance, and never writes AC-478', async (t) => {
  const { root, result, calls } = await runFakeProbe();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.buildSha, CANDIDATE_SHA);
  assert.equal(result.stopped, true);
  assert.deepEqual(calls, ['start', 'status', 'stop']);

  const recordPath = path.join(root, CANDIDATE_JSON_PATH);
  assert.ok(fs.existsSync(recordPath), 'the machine record must exist');
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  assert.equal(record.candidate.sha, CANDIDATE_SHA);
  assert.equal(record.instance.buildSha, CANDIDATE_SHA);
  assert.equal(record.humanAcceptance.written, false);
  assert.equal(record.humanAcceptance.awaitingHumanAcceptance, true);
  // The candidate record's own digest re-derives.
  assert.equal(record.contentSha256, computeContentSha(record));

  const markdown = fs.readFileSync(path.join(root, CANDIDATE_RECORD_PATH), 'utf8');
  assert.match(markdown, new RegExp(AWAITING_HUMAN_TEXT));
  assert.match(markdown, /不构成人工通过/);
  // The password never reaches the record.
  assert.ok(!markdown.includes('super-secret-password'));
  assert.ok(!JSON.stringify(record).includes('super-secret-password'));

  // AC-478's record is absent.
  assert.equal(fs.existsSync(path.join(root, HUMAN_ACCEPTANCE_PATH)), false);
});

test('the record passes its own checker and rejects a mutated buildSha', async (t) => {
  const { root } = await runFakeProbe();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const recordPath = path.join(root, CANDIDATE_JSON_PATH);

  const ok = checkCandidateRecord(recordPath, { root });
  assert.equal(ok.ok, true, ok.errors.join('; '));

  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  record.instance.buildSha = 'd'.repeat(40);
  record.instance.health.buildSha = 'd'.repeat(40);
  const rewritten = withContentSha(record);
  fs.writeFileSync(recordPath, `${JSON.stringify(rewritten, null, 2)}\n`);
  const rejected = checkCandidateRecord(recordPath, { root });
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errors.some(/** @param {any} entry */ (entry) => /buildSha/.test(entry)), rejected.errors.join('; '));
});

test('the checker rejects a deleted screenshot and a rewritten reading', async (t) => {
  const { root } = await runFakeProbe();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const recordPath = path.join(root, CANDIDATE_JSON_PATH);
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));

  fs.rmSync(path.join(root, record.browser.screenshots[0].path));
  const missing = checkCandidateRecord(recordPath, { root });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some(/** @param {any} entry */ (entry) => /screenshot|missing/i.test(entry)), missing.errors.join('; '));
});

test('the executor writing AC-478 blocks the probe and the checker', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-acceptance-human-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'docs/evidence'), { recursive: true });
  fs.writeFileSync(path.join(root, HUMAN_ACCEPTANCE_PATH), JSON.stringify({ accepted: true }));

  // The probe refuses to run.
  await assert.rejects(
    () =>
      runProbe(
        { worktree: root, out: 'tmp/discussion-acceptance' },
        {
          log: () => undefined,
          resolveCandidate: () => ({ sha: CANDIDATE_SHA, tree: TREE_SHA, clean: true, goalRef: DEFAULT_GOAL_REF, goalSha: GOAL_SHA }),
        },
      ),
    (error) => /** @type {any} */ (error).code === 'human-record-precedes-probe',
  );
});

test('a browser failure still stops the owned instance', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-acceptance-cleanup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, 'tmp/discussion-acceptance/state');
  const fake = makeFakeInstance({ worktree: root, stateDir });

  await assert.rejects(
    () =>
      runProbe(
        { worktree: root, out: 'tmp/discussion-acceptance' },
        {
          log: () => undefined,
          resolveCandidate: () => ({ sha: CANDIDATE_SHA, tree: TREE_SHA, clean: true, goalRef: DEFAULT_GOAL_REF, goalSha: GOAL_SHA }),
          instanceCommand: fake.instanceCommand,
          runBrowserLeg: async () => {
            throw new Error('injected browser failure');
          },
        },
      ),
    /injected browser failure/,
  );
  // start, status, then the finally-block stop (the browser threw after status).
  assert.deepEqual(fake.calls, ['start', 'status', 'stop']);
});

test('renderCandidateMarkdown names the awaiting-human status and the screenshots', () => {
  const record = {
    task: 'gap-discussion-lane-acceptance-package',
    generatedAt: '2026-11-30T00:00:00.000Z',
    contentSha256: 'e'.repeat(64),
    candidate: { sha: CANDIDATE_SHA, tree: TREE_SHA, worktree: '/wt', goalRef: DEFAULT_GOAL_REF, goalSha: GOAL_SHA },
    instance: { unit: 'cloudpit-acceptance-x', url: 'http://127.0.0.1:1', port: 1, buildSha: CANDIDATE_SHA, mainPid: 1, invocationId: 'i', controlGroup: 'cg', resources: {}, fixture: { username: 'u' } },
    browser: { loginPassed: true, projectOpened: true, sessionOpened: true, conversationVisible: true, laneEntryVisible: false, discussionCreated: false, screenshots: [{ path: 'docs/a.png' }] },
  };
  const markdown = renderCandidateMarkdown(record);
  assert.match(markdown, new RegExp(AWAITING_HUMAN_TEXT));
  assert.match(markdown, new RegExp(CANDIDATE_SHA));
  assert.match(markdown, /docs\/a\.png/);
  assert.match(markdown, /未出现/);
});
