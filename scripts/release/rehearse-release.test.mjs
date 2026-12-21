#!/usr/bin/env node
/**
 * Release rehearsal: run release-it in a throwaway clone of the real repository and assert that
 * the two mechanisms the v3.3.1 release broke actually fire (task gap-release-rehearsal-test).
 *
 * WHY IT EXISTS. The v3.3.1 release was checked by hand. Two silent failure modes escaped:
 *
 *   1. `git checkout -- package.json` reverted the new `version` lifecycle script, so the release
 *      commit no longer bumped the `/health` example in `docs/admin/diagnostics.md`. `npm version`
 *      ran, the release "succeeded", and only the post-merge Docs Check went red.
 *   2. `.release-it.json` named the docs gate `before:npm:publish` instead of
 *      `before:npm:release`. release-it silently ignores hook names it does not know, so the gate
 *      never ran and CI stayed green — a missing hook is indistinguishable from a passing one.
 *
 * The rehearsal closes both holes mechanically:
 *
 *   - it copies the REAL `.release-it.json`, `package.json`, `docs/` and `scripts/` out of HEAD
 *     into a one-off git repository (nothing here is a re-implementation of the release path);
 *   - it disables the outward effects only (`github.release`, `git.push`, and npm publish becomes
 *     `--dry-run --ignore-scripts`) so the run can never publish, tag on a real remote or push;
 *   - the positive arm must produce a release commit that contains the bumped
 *     `docs/admin/diagnostics.md` AND a log line proving `npm run docs:check` ran;
 *   - two negative controls must make the rehearsal verdict FAIL: removing the `version` script
 *     (the docs stay stale and the docs gate rejects the release) and renaming the gate hook to
 *     `before:npm:publish` (the release completes but the gate never runs — which the verdict
 *     catches even though release-it exits 0).
 *
 * DELIBERATE DEVIATIONS, each narrow:
 *   - `before:init` (`npm run build`) is replaced by a no-op. The build is expensive and is
 *     exercised by CI/typecheck separately; it is not one of the mechanisms under test.
 *   - `npm.publishArgs` gains `--dry-run --ignore-scripts`; the real value stays in the copied
 *     config, only the network/write side effect is removed.
 *   - dangling Markdown image references (a doc referring to a PNG that is not committed) are
 *     pruned from the fixture copy. That is unrelated documentation drift; without the pruning
 *     the images scope would fail before the release mechanics are reached. The docs gate still
 *     runs in full over the rest of the tree.
 *
 * Run it directly (`node --test scripts/release/rehearse-release.test.mjs`) or through the script
 * suite (`npm run test:scripts -- --test-name-pattern=rehearse`). Every fixture lives under
 * `os.tmpdir()` and is removed afterwards; the real checkout is never written.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const DIAGNOSTICS_DOC = 'docs/admin/diagnostics.md';
const RELEASE_TIMEOUT_MS = 180_000;

/** @param {string} cwd @param {string[]} args @returns {string} */
function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/**
 * Copies the tracked HEAD tree into `dir`. Using `git archive` (rather than `cp`) keeps the
 * fixture to committed content and preserves nothing from a dirty working tree.
 *
 * @param {string} dir
 */
function copyHeadTree(dir) {
  const result = spawnSync(
    'bash',
    ['-c', 'set -euo pipefail; git -C "$1" archive --format=tar HEAD | tar -x -C "$2"', 'bash', ROOT, dir],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, `git archive failed: ${result.stderr}`);
}

/**
 * Removes Markdown image lines whose target does not exist in the fixture. See the "deliberate
 * deviations" note above: this is unrelated docs drift, not part of the release mechanism.
 *
 * @param {string} dir
 * @returns {string[]} dropped "file -> target" pairs
 */
function pruneDanglingImages(dir) {
  /** @type {string[]} */
  const dropped = [];
  /** @param {string} directory */
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.md')) {
        pruneFile(full);
      }
    }
  };
  /** @param {string} file */
  const pruneFile = (file) => {
    const text = readFileSync(file, 'utf8');
    const kept = [];
    let changed = false;
    for (const line of text.split('\n')) {
      const match = /!\[[^\]]*\]\(([^)\s]+)\)/.exec(line);
      const target = match?.[1];
      const external = !target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#');
      if (target && !external && !existsSync(resolve(dirname(file), target))) {
        dropped.push(`${file.slice(dir.length + 1)} -> ${target}`);
        changed = true;
        continue;
      }
      kept.push(line);
    }
    if (changed) writeFileSync(file, kept.join('\n'));
  };
  walk(join(dir, 'docs'));
  return dropped;
}

/**
 * Applies the rehearsal overrides to the copied real `.release-it.json` and returns both parsed
 * documents so a negative control can mutate them before the fixture is committed.
 *
 * @param {string} dir
 * @returns {{ config: any, pkg: any }}
 */
function loadRehearsalConfig(dir) {
  const config = JSON.parse(readFileSync(join(dir, '.release-it.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));

  config.github = { ...config.github, release: false };
  config.git = { ...config.git, push: false };
  config.npm = { ...config.npm, publish: true, publishArgs: ['--dry-run', '--ignore-scripts'] };
  config.hooks = { ...config.hooks, 'before:init': ['node -e "process.exit(0)"'] };

  return { config, pkg };
}

/** @param {string} dir @param {{ config: any, pkg: any }} documents */
function saveRehearsalConfig(dir, documents) {
  writeFileSync(join(dir, '.release-it.json'), `${JSON.stringify(documents.config, null, 2)}\n`);
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(documents.pkg, null, 2)}\n`);
}

/**
 * Builds the throwaway repository and returns its path plus the next patch version.
 *
 * @param {import('node:test').TestContext} t
 * @param {(documents: { config: any, pkg: any }) => void} [mutate]
 * @returns {{ dir: string, baseVersion: string, nextVersion: string, droppedImages: string[] }}
 */
function makeFixture(t, mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'release-rehearsal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  copyHeadTree(dir);

  const modules = join(ROOT, 'node_modules');
  assert.ok(
    existsSync(modules),
    `node_modules is missing at ${modules}; the rehearsal needs the real release-it/@release-it plugins`,
  );
  symlinkSync(modules, join(dir, 'node_modules'), 'dir');

  const droppedImages = pruneDanglingImages(dir);
  const documents = loadRehearsalConfig(dir);
  mutate?.(documents);
  saveRehearsalConfig(dir, documents);

  git(dir, ['init', '-q', '-b', 'develop']);
  git(dir, ['config', 'user.email', 'rehearsal@example.invalid']);
  git(dir, ['config', 'user.name', 'Release Rehearsal']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'fixture: rehearsal baseline']);

  const baseVersion = documents.pkg.version;
  assert.match(baseVersion, /^\d+\.\d+\.\d+$/, 'package.json version is not semver');
  const [major, minor, patch] = baseVersion.split('.').map(Number);
  return { dir, baseVersion, nextVersion: `${major}.${minor}.${patch + 1}`, droppedImages };
}

/**
 * @typedef {{
 *   status: number | null,
 *   signal: NodeJS.Signals | null,
 *   log: string,
 *   lastSubject: string,
 *   lastFiles: string[],
 *   docsVersion: string | null,
 *   gateInvoked: boolean,
 * }} RehearsalResult
 */

/** @param {string} dir @returns {string | null} */
function readHealthVersion(dir) {
  const match = /"version"\s*:\s*"([^"]+)"/.exec(readFileSync(join(dir, DIAGNOSTICS_DOC), 'utf8'));
  return match?.[1] ?? null;
}

/**
 * Runs the real release-it in the fixture and reads back what it produced.
 *
 * @param {string} dir
 * @returns {RehearsalResult}
 */
function runRehearsal(dir) {
  const bin = join(dir, 'node_modules', '.bin', 'release-it');
  const run = spawnSync(bin, ['--ci', '--increment=patch'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: RELEASE_TIMEOUT_MS,
    env: {
      ...process.env,
      CI: 'true',
      NPM_CONFIG_UPDATE_NOTIFIER: 'false',
      NPM_CONFIG_FUND: 'false',
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  const log = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  const lastSubject = git(dir, ['log', '-1', '--format=%s']);
  const lastFiles = git(dir, ['show', '--name-only', '--format=', '-1']).split('\n').filter(Boolean);
  return {
    status: run.status,
    signal: run.signal,
    log,
    lastSubject,
    lastFiles,
    docsVersion: readHealthVersion(dir),
    gateInvoked: log.includes('npm run docs:check'),
  };
}

/**
 * The rehearsal verdict — the single predicate the positive arm must satisfy and both negative
 * controls must fail. Exit 0 alone is not enough: a silently skipped gate also exits 0.
 *
 * @param {RehearsalResult} result
 * @param {string} nextVersion
 * @returns {{ ok: boolean, reasons: string[] }}
 */
function verdict(result, nextVersion) {
  /** @type {string[]} */
  const reasons = [];
  if (result.status !== 0) reasons.push(`release-it exit=${result.status}${result.signal ? ` signal=${result.signal}` : ''}`);
  if (!result.gateInvoked) reasons.push('docs gate "npm run docs:check" never ran');
  if (!result.lastFiles.includes(DIAGNOSTICS_DOC)) reasons.push(`${DIAGNOSTICS_DOC} is not in the release commit`);
  if (result.docsVersion !== nextVersion) {
    reasons.push(`${DIAGNOSTICS_DOC} version=${result.docsVersion ?? 'missing'} expected=${nextVersion}`);
  }
  return { ok: reasons.length === 0, reasons };
}

test('rehearse release: positive arm bumps docs and runs the docs gate', (t) => {
  const fixture = makeFixture(t);
  const result = runRehearsal(fixture.dir);
  const outcome = verdict(result, fixture.nextVersion);

  assert.deepEqual(outcome.reasons, [], `rehearsal failed\n${result.log}`);
  assert.equal(result.status, 0, result.log);
  assert.match(result.lastSubject, new RegExp(`^chore\\(release\\): v${fixture.nextVersion.replaceAll('.', '\\.')}$`));
  assert.ok(
    result.log.includes('✔ npm run docs:check'),
    `the docs hook must be reported as passing\n${result.log}`,
  );
  assert.equal(result.docsVersion, fixture.nextVersion);
});

test('rehearse release negative control: missing version script fails the rehearsal', (t) => {
  const fixture = makeFixture(t, ({ pkg }) => {
    assert.equal(
      pkg.scripts?.version,
      'node scripts/docs/sync-version.mjs',
      'this control assumes package.json keeps its version lifecycle script',
    );
    delete pkg.scripts.version;
  });
  const result = runRehearsal(fixture.dir);

  assert.notEqual(result.status, 0, `removing the version script must abort the release\n${result.log}`);
  assert.equal(result.gateInvoked, true, 'the docs gate still runs and is what rejects the stale docs');
  assert.match(result.log, /version-mismatch-package-/);
  assert.equal(verdict(result, fixture.nextVersion).ok, false);
  assert.equal(git(fixture.dir, ['log', '-1', '--format=%s']), 'fixture: rehearsal baseline');
});

test('rehearse release negative control: misnamed before:npm:publish hook skips the gate', (t) => {
  const fixture = makeFixture(t, ({ config }) => {
    assert.deepEqual(
      config.hooks?.['before:npm:release'],
      ['npm run docs:check'],
      'this control assumes the real config gates on before:npm:release',
    );
    config.hooks['before:npm:publish'] = config.hooks['before:npm:release'];
    delete config.hooks['before:npm:release'];
  });
  const result = runRehearsal(fixture.dir);

  // release-it silently ignores unknown hook names, so this run can succeed. The rehearsal must
  // still fail it: the gate evidence is missing.
  assert.equal(result.gateInvoked, false, `the misnamed hook must not run\n${result.log}`);
  assert.equal(verdict(result, fixture.nextVersion).ok, false);
  if (result.status === 0) {
    assert.match(result.lastSubject, /^chore\(release\): v/);
  }
});
