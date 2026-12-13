import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ARCHITECTURE_OWNERS,
  evaluateBudget,
  ownerOutNonI18n,
  parseArgs,
  verifyI18nGenerated,
} from './check-change-impact-budget.mjs';
import { InputError } from './change-impact-budget.mjs';
import { renderArchitecture, serializeBundle } from './generate-architecture-locales.mjs';

/**
 * These tests drive `scripts/check-change-impact-budget.mjs` over a throwaway git repo.
 * Nothing here reads this repo's history: the fixture tasks carry their own `## Touches`,
 * and the fixture catalog/bundles make the generated-i18n reading self-contained.
 *
 * The fixture history is shaped so the two arms are deterministic:
 *   - `BAD-1` touches three owner-out non-i18n files  → the budget must fail (exit 1),
 *   - `GOOD-1` touches two                            → the budget must pass (exit 0),
 *   - a modified locale bundle                        → the tree reading must fail,
 *   - a missing catalog                               → an undecidable input (exit 2).
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-change-impact-budget.mjs');

const CATALOG = {
  orderFor: { en: 'shared' },
  orders: { shared: ['title'] },
  messages: { title: { en: 'Architecture' } },
};
const BUNDLE = serializeBundle({}, renderArchitecture(CATALOG, 'en'));

/**
 * @param {{ withCatalog?: boolean }} [options]
 * @returns {{
 *   dir: string,
 *   git: (...args: string[]) => string,
 *   write: (file: string, contents: string) => void,
 *   commit: (message: string) => string,
 *   taskCreated: string,
 *   cleanup: () => void,
 * }}
 */
function makeRepo(options = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'check-change-impact-budget-'));
  /** @param {...string} args @returns {string} */
  const git = (...args) => {
    const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  /** @param {string} file @param {string} contents */
  const write = (file, contents) => {
    const full = path.join(dir, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, contents);
  };
  /** @param {string} message @returns {string} */
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };

  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');

  write('README.md', 'seed\n');
  if (options.withCatalog !== false) {
    write('src/modules/i18n/architectureMessages.json', `${JSON.stringify(CATALOG, null, 2)}\n`);
    write('src/modules/i18n/locales/en/common.json', BUNDLE);
  }
  commit('seed');

  write(
    'tasks/BAD-1.md',
    '# BAD-1\n\n## Touches\n\n- src/owned-bad/\n- src/stack/a.ts\n- src/stack/b.ts\n- src/stack/c.ts\n- tasks/BAD-1.md\n\n## AC\n\n- [ ] x\n',
  );
  write(
    'tasks/GOOD-1.md',
    '# GOOD-1\n\n## Touches\n\n- src/owned-good/\n- src/stack/g1.ts\n- src/stack/g2.ts\n- tasks/GOOD-1.md\n\n## AC\n\n- [ ] x\n',
  );
  write('tasks/EMPTY.md', '# EMPTY\n\n## Touches\n\n## AC\n');
  const taskCreated = commit('task: create fixtures');

  write('src/owned-bad/one.ts', 'export const bad = 1;\n');
  write('src/stack/a.ts', 'export const a = 1;\n');
  write('src/stack/b.ts', 'export const b = 1;\n');
  write('src/stack/c.ts', 'export const c = 1;\n');
  write('src/owned-good/one.ts', 'export const good = 1;\n');
  write('src/stack/g1.ts', 'export const g1 = 1;\n');
  write('src/stack/g2.ts', 'export const g2 = 1;\n');
  commit('impl: two fixture increments');

  return { dir, git, write, commit, taskCreated, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** @param {string} root @param {string[]} args */
function runCli(root, args) {
  return spawnSync(process.execPath, [SCRIPT, ...args, '--root', root], { encoding: 'utf8' });
}

test('parseArgs defaults the owner surface to the architecture budget', () => {
  const options = parseArgs([]);
  assert.deepEqual(options.owners, [...ARCHITECTURE_OWNERS]);
  assert.equal(options.root, REPO_ROOT);
  assert.equal(options.baseline, false);
  assert.equal(options.task, null);

  const overridden = parseArgs(['--task', 'X', '--owner', 'other/**', '--root', '/tmp/x']);
  assert.deepEqual(overridden.owners, [...ARCHITECTURE_OWNERS, 'other/**']);
  assert.equal(overridden.root, '/tmp/x');
  assert.equal(overridden.task, 'X');
});

test('ownerOutNonI18n excludes generated locale bundles only', () => {
  const result = {
    ownerOut: [
      'src/stack/a.ts',
      'src/modules/i18n/locales/en/common.json',
      'src/modules/i18n/config.ts',
      'tests/x.spec.ts',
    ],
  };
  // `common.json` and `config.ts` both carry an i18n segment under the shared path rule;
  // test pins are not i18n and therefore count as owner-out work.
  assert.deepEqual(ownerOutNonI18n(result), ['src/stack/a.ts', 'tests/x.spec.ts']);
});

test('evaluateBudget enforces both arms and keeps the thresholds test-only', () => {
  const i18nOk = { ok: true, locales: 1, drifted: [], message: 'ok' };
  const i18nDrifted = { ok: false, locales: 1, drifted: ['de/common.json'], message: 'stale' };

  const twoOut = {
    ownerOut: ['src/stack/a.ts', 'src/stack/b.ts', 'src/modules/i18n/locales/en/common.json'],
  };
  const pass = evaluateBudget(twoOut, i18nOk);
  assert.equal(pass.ownerOutNonI18n.length, 2);
  assert.equal(pass.i18nManual, 0);
  assert.equal(pass.ok, true);

  const threeOut = { ownerOut: ['src/stack/a.ts', 'src/stack/b.ts', 'src/stack/c.ts'] };
  const fail = evaluateBudget(threeOut, i18nOk);
  assert.equal(fail.ok, false);
  assert.deepEqual(fail.failures, ['owner-out non-i18n 3 > 2']);

  const handEdited = evaluateBudget(twoOut, i18nDrifted);
  assert.equal(handEdited.ok, false);
  assert.deepEqual(handEdited.failures, ['i18n manual 1 > 0']);

  // A fixture may pass a different number, but the shipped CLI exposes no such flag.
  assert.equal(evaluateBudget(threeOut, i18nOk, { maxOwnerOutNonI18n: 3 }).ok, true);
  assert.throws(() => parseArgs(['--max-owner-out-non-i18n', '9']), InputError);
});

test('verifyI18nGenerated reads the checked tree and names a hand-edited bundle', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);

  assert.equal(verifyI18nGenerated(repo.dir).ok, true);

  repo.write('src/modules/i18n/locales/en/common.json', '{"architecture":{"title":"Hand edited"}}\n');
  const drifted = verifyI18nGenerated(repo.dir);
  assert.equal(drifted.ok, false);
  assert.deepEqual(drifted.drifted, ['en/common.json']);
  assert.match(drifted.message, /en\/common\.json/);

  repo.write('src/modules/i18n/locales/en/common.json', BUNDLE);
  assert.equal(verifyI18nGenerated(repo.dir).ok, true);
});

test('verifyI18nGenerated fails closed when the catalog is missing', (t) => {
  const repo = makeRepo({ withCatalog: false });
  t.after(repo.cleanup);
  assert.throws(() => verifyI18nGenerated(repo.dir), (error) => {
    assert.ok(error instanceof InputError);
    assert.match(String(error.message), /i18n source undecidable: catalog not found/);
    return true;
  });
});

test('three owner-out non-i18n files fail the budget (exit 1)', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const result = runCli(repo.dir, ['--task', 'BAD-1', '--owner', 'src/owned-bad/']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^owner-out: 3 \(i18n 0, non-i18n 3\)$/m);
  assert.match(result.stdout, /^budget: FAIL \(owner-out non-i18n 3 > 2\)$/m);
  assert.match(result.stdout, /^RESULT: FAIL/m);
});

test('two owner-out non-i18n files pass the budget (exit 0)', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const result = runCli(repo.dir, ['--task', 'GOOD-1', '--owner', 'src/owned-good/']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^owner-out: 2 \(i18n 0, non-i18n 2\)$/m);
  assert.match(result.stdout, /^budget: PASS$/m);
  assert.match(result.stdout, /^RESULT: PASS/m);
  assert.match(result.stdout, /^i18n: architecture locales match the catalog \(1 locales\)$/m);
});

test('a hand-edited locale bundle reds the check; restoring it greens it again', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const args = ['--task', 'GOOD-1', '--owner', 'src/owned-good/'];

  assert.equal(runCli(repo.dir, args).status, 0);

  const bundlePath = path.join(repo.dir, 'src/modules/i18n/locales/en/common.json');
  const original = readFileSync(bundlePath, 'utf8');
  writeFileSync(bundlePath, `${original.replace('Architecture', 'Hand edited')}`);

  const drifted = runCli(repo.dir, args);
  assert.equal(drifted.status, 1, drifted.stderr);
  assert.match(drifted.stdout, /^i18n manual: 1$/m);
  assert.match(drifted.stdout, /^budget: FAIL \(i18n manual 1 > 0\)$/m);
  assert.match(drifted.stdout, /architecture locales are stale: en\/common\.json/);

  writeFileSync(bundlePath, original);
  assert.equal(runCli(repo.dir, args).status, 0);
});

test('input errors exit 2 instead of passing silently', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);

  const unknown = runCli(repo.dir, ['--task', 'MISSING']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /task file not found/);

  const empty = runCli(repo.dir, ['--task', 'EMPTY']);
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /empty '## Touches' section/);

  const noCommits = runCli(repo.dir, ['--task', 'GOOD-1', '--base', 'HEAD', '--tip', 'HEAD']);
  assert.equal(noCommits.status, 2);
  assert.match(noCommits.stderr, /no non-merge commits in range/);

  const undecidableRepo = makeRepo({ withCatalog: false });
  t.after(undecidableRepo.cleanup);
  const undecidable = runCli(undecidableRepo.dir, ['--task', 'GOOD-1', '--owner', 'src/owned-good/']);
  assert.equal(undecidable.status, 2);
  assert.match(undecidable.stderr, /i18n source undecidable/);
});

test('--merge-target derives the base from the fork point', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const result = runCli(repo.dir, [
    '--task',
    'GOOD-1',
    '--owner',
    'src/owned-good/',
    '--merge-target',
    repo.taskCreated,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`^base: ${repo.taskCreated} \\(task: create fixtures\\)$`, 'm'));
  assert.match(result.stdout, /^owner-out: 2 \(i18n 0, non-i18n 2\)$/m);
});

test('--json and the table carry the same budget row', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const args = ['--task', 'BAD-1', '--owner', 'src/owned-bad/'];

  const table = runCli(repo.dir, args);
  const json = runCli(repo.dir, [...args, '--json']);
  assert.equal(table.status, 1);
  assert.equal(json.status, 1);
  const report = JSON.parse(json.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.i18n.ok, true);
  assert.equal(report.tasks[0].work, 4);
  assert.equal(report.tasks[0].ownerIn, 1);
  assert.equal(report.tasks[0].ownerOutNonI18n, 3);
  assert.deepEqual(report.tasks[0].ownerOutNonI18nFiles, ['src/stack/a.ts', 'src/stack/b.ts', 'src/stack/c.ts']);
  assert.equal(report.tasks[0].i18nManual, 0);
  assert.match(table.stdout, new RegExp(`^work: ${report.tasks[0].work}$`, 'm'));
  assert.match(table.stdout, new RegExp(`^owner-in: ${report.tasks[0].ownerIn}$`, 'm'));
});
