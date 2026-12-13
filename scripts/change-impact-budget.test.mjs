import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  classifyFile,
  compileGlob,
  computeBudget,
  extractTouchesSection,
  isBookkeeping,
  matchesOwner,
  matchesTouch,
  normalizeTouchEntry,
  parseTouchEntries,
} from './change-impact-budget.mjs';

/**
 * These tests drive `scripts/change-impact-budget.mjs` over a throwaway git repo.
 * Nothing here reads the real task store or this repo's history: the fixture task
 * `T-1` carries its own `## Touches`, which is exactly the "a new fixture task can
 * reuse the tool" property the task's AC3 asks for.
 *
 * The fixture history deliberately includes:
 *   - files inside and outside the declared Touches (outside must not count),
 *   - a file changed only inside a merge commit (merge commits are excluded),
 *   - a side branch merged into the tip (its non-merge commit still counts),
 *   - test / i18n / registry / constants paths for the category rules.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'change-impact-budget.mjs');

const TASK_FILE = `# T-1

## Touches

- src/owned/ (new)
- src/other/two.ts
- tests/x.test.ts
- src/modules/i18n/locales/en/common.json
- src/shared/constants.ts
- src/providers/provider.registry.ts
- tasks/T-1.md

## AC

- [ ] not relevant
`;

function makeRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'change-impact-budget-'));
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
  commit('seed');

  write('tasks/T-1.md', TASK_FILE);
  const taskCreated = commit('task: create T-1');

  write('src/owned/one.ts', 'export const one = 1;\n');
  write('src/owned/two.ts', 'export const two = 2;\n');
  write('src/other/two.ts', 'export const otherTwo = 2;\n');
  write('src/unrelated/skipped.ts', 'export const skipped = true;\n');
  write('tests/x.test.ts', 'test("x", () => {});\n');
  commit('impl: owned files + one file outside Touches');

  write('src/modules/i18n/locales/en/common.json', '{}\n');
  write('src/shared/constants.ts', 'export const C = 1;\n');
  write('src/providers/provider.registry.ts', 'export const registry = {};\n');
  commit('impl: i18n + constants + registry');

  git('checkout', '-q', '-b', 'side');
  write('src/owned/side.ts', 'export const side = true;\n');
  commit('side: owned file on a merged branch');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '--no-commit', 'side');
  // A change that exists only in the merge commit itself: `--no-merges` must skip it.
  write('src/unrelated/merge-only.ts', 'export const mergeOnly = true;\n');
  const merge = commit('merge side (with a merge-only change)');

  return { dir, git, write, commit, taskCreated, merge, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** @param {string[]} args */
function runCli(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('normalizes and parses Touches bullets', () => {
  assert.equal(normalizeTouchEntry('- src/a.ts (new)'), 'src/a.ts');
  assert.equal(normalizeTouchEntry('* `src/b/` (only if a row is required; keep one)'), 'src/b/');
  assert.equal(normalizeTouchEntry('- scripts/x.mjs (new) (recorded-change)'), 'scripts/x.mjs');

  const section = extractTouchesSection('## AC\n\n- not me\n\n## Touches\n\n- src/a.ts (new)\n- src/b/\n\n## DoD\n');
  assert.deepEqual(parseTouchEntries(section), ['src/a.ts', 'src/b/']);
  assert.equal(extractTouchesSection('## AC only\n'), null);
});

test('classifies test pins, i18n, descriptor and closed-set paths', () => {
  assert.deepEqual(classifyFile('server/modules/providers/tests/fake-provider.contract.test.ts'), {
    testPin: true,
    i18n: false,
    descriptor: false,
    closedSet: false,
  });
  assert.equal(classifyFile('server/modules/providers/tests/fixtures/fake/index.ts').testPin, true);
  assert.equal(classifyFile('src/modules/i18n/locales/en/common.json').i18n, true);
  assert.equal(classifyFile('src/providers/provider.registry.ts').descriptor, true);
  assert.equal(classifyFile('src/shared/constants.ts').closedSet, true);
  assert.equal(classifyFile('src/owned/one.ts').testPin, false);
});

test('matches directory, exact and glob Touches entries', () => {
  assert.equal(matchesTouch('server/modules/pack/a/index.ts', 'server/modules/pack/a/'), true);
  assert.equal(matchesTouch('src/shared/constants.ts', 'src/shared/constants.ts'), true);
  assert.equal(matchesTouch('src/shared/constants.ts.bak', 'src/shared/constants.ts'), false);
  assert.equal(matchesTouch('scripts/x.mjs', 'scripts/*.mjs'), true);
  assert.equal(matchesTouch('scripts/nested/x.mjs', 'scripts/*.mjs'), false);
  assert.equal(compileGlob('a/**/b').test('a/x/y/b'), true);
});

test('owner prefixes and owner globs match their surface', () => {
  assert.equal(matchesOwner('server/modules/pack/a/index.ts', ['server/modules/pack/a/']), true);
  assert.equal(matchesOwner('server/modules/pack/registry.ts', ['server/modules/pack/a/']), false);
  assert.equal(matchesOwner('src/modules/surface/render/Panel.tsx', ['surface/**']), true);
  assert.equal(matchesOwner('src/modules/surface/render/Panel.tsx', ['src/modules/surface/']), true);
  assert.equal(matchesOwner('src/modules/i18n/common.json', ['surface/**']), false);
});

test('isBookkeeping keeps task/docs/goals/.quay out of Work', () => {
  for (const file of ['tasks/T-1.md', 'docs/x.md', 'goals/g.md', '.quay/config.yml']) {
    assert.equal(isBookkeeping(file), true, file);
  }
  assert.equal(isBookkeeping('scripts/x.mjs'), false);
});

test('computes Work as Actual∩Touches minus bookkeeping, and classifies it', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);

  const result = computeBudget({ task: 'T-1', root: repo.dir, owners: ['src/owned/'] });

  assert.equal(result.base, repo.git('rev-parse', `${repo.taskCreated}^`));
  assert.deepEqual(result.work, [
    'src/modules/i18n/locales/en/common.json',
    'src/other/two.ts',
    'src/owned/one.ts',
    'src/owned/side.ts',
    'src/owned/two.ts',
    'src/providers/provider.registry.ts',
    'src/shared/constants.ts',
    'tests/x.test.ts',
  ]);
  // Touches-external and merge-only changes never enter Work.
  assert.equal(result.work.includes('src/unrelated/skipped.ts'), false);
  assert.equal(result.work.includes('src/unrelated/merge-only.ts'), false);
  // The task file is bookkeeping: in Actual∩Touches, out of Work.
  assert.equal(result.actualTouches.includes('tasks/T-1.md'), true);
  assert.equal(result.work.includes('tasks/T-1.md'), false);

  assert.deepEqual(result.ownerIn, ['src/owned/one.ts', 'src/owned/side.ts', 'src/owned/two.ts']);
  assert.equal(result.counts.ownerOut, 5);
  assert.deepEqual(result.testPins, ['tests/x.test.ts']);
  assert.deepEqual(result.i18n, ['src/modules/i18n/locales/en/common.json']);
  assert.deepEqual(result.descriptors, ['src/providers/provider.registry.ts']);
  assert.deepEqual(result.closedSet, ['src/shared/constants.ts']);
  assert.deepEqual(result.counts, {
    touches: 7,
    actualTouches: 9,
    work: 8,
    ownerIn: 3,
    ownerOut: 5,
    testPins: 1,
    i18n: 1,
    descriptors: 1,
    closedSet: 1,
  });
});

test('a glob owner matches at any depth', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const result = computeBudget({ task: 'T-1', root: repo.dir, owners: ['owned/**'] });
  assert.deepEqual(result.ownerIn, ['src/owned/one.ts', 'src/owned/side.ts', 'src/owned/two.ts']);
});

test('empty Touches is a readable error (exit 2)', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  repo.write('tasks/EMPTY.md', '# EMPTY\n\n## Touches\n\n## AC\n');
  repo.commit('task: empty Touches');

  const result = runCli(['--task', 'EMPTY', '--root', repo.dir]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /empty '## Touches' section/);
  assert.equal(result.stdout, '');
});

test('an empty commit range is a readable error (exit 2)', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);

  const result = runCli(['--task', 'T-1', '--root', repo.dir, '--base', 'HEAD', '--tip', 'HEAD']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /no non-merge commits in range/);
});

test('an unknown revision is a readable error (exit 2)', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);

  const result = runCli(['--task', 'T-1', '--root', repo.dir, '--tip', 'does-not-exist']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown revision: does-not-exist/);
});

test('output is byte-identical across runs for the same input', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const args = ['--task', 'T-1', '--root', repo.dir, '--base', `${repo.taskCreated}^`, '--tip', 'HEAD', '--owner', 'src/owned/'];

  const firstTable = runCli(args);
  const secondTable = runCli(args);
  assert.equal(firstTable.status, 0);
  assert.equal(firstTable.stdout, secondTable.stdout);

  const firstJson = runCli([...args, '--json']);
  const secondJson = runCli([...args, '--json']);
  assert.equal(firstJson.status, 0);
  assert.equal(firstJson.stdout, secondJson.stdout);

  // The JSON ledger and the table carry the same counts.
  const ledger = JSON.parse(firstJson.stdout);
  assert.match(firstTable.stdout, new RegExp(`^work: ${ledger.counts.work}$`, 'm'));
  assert.match(firstTable.stdout, new RegExp(`^owner-out: ${ledger.counts.ownerOut}$`, 'm'));
  assert.match(firstTable.stdout, new RegExp(`^test-pins: ${ledger.counts.testPins}$`, 'm'));
});

test('threshold flags judge the budget', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const base = ['--task', 'T-1', '--root', repo.dir, '--owner', 'src/owned/', '--json'];

  const under = runCli([...base, '--max-owner-out', '5']);
  assert.equal(under.status, 0);
  assert.equal(JSON.parse(under.stdout).budget.ok, true);

  const over = runCli([...base, '--max-owner-out', '4']);
  assert.equal(over.status, 1);
  assert.equal(JSON.parse(over.stdout).budget.ok, false);

  const overWork = runCli([...base, '--max-work', '7']);
  assert.equal(overWork.status, 1);
  assert.equal(JSON.parse(overWork.stdout).budget.ok, false);
});
