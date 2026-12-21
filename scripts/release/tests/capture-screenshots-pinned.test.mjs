#!/usr/bin/env node
/**
 * Tests for `scripts/release/capture-screenshots-pinned.mjs`.
 *
 * Every fixture is a throwaway git repository under `os.tmpdir()` — the real checkout is never
 * read or written. The suite proves the four claims the task's AC name:
 *
 *   1. the detached worktree is created at the fixed SHA (HEAD == the requested commit);
 *   2. a candidate that differs from the worktree HEAD fails closed and prints BOTH SHAs;
 *   3. the create → symlink `node_modules` → capture stub → copy-back → cleanup chain exits 0,
 *      and the worktree is gone afterwards;
 *   4. the failure path (the SHA mismatch) still removes the worktree it created.
 *
 * Run directly: `node --test scripts/release/tests/capture-screenshots-pinned.test.mjs`.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PinnedCaptureError,
  assertCandidateMatchesHead,
  createPinnedWorktree,
  linkNodeModules,
  removePinnedWorktree,
} from '../capture-screenshots-pinned.mjs';

const SCRIPT = fileURLToPath(new URL('../capture-screenshots-pinned.mjs', import.meta.url));

/** @param {string} dir @param {...string} args @returns {string} */
function git(dir, ...args) {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Pinned Capture Test',
      GIT_AUTHOR_EMAIL: 'pinned-capture@example.invalid',
      GIT_COMMITTER_NAME: 'Pinned Capture Test',
      GIT_COMMITTER_EMAIL: 'pinned-capture@example.invalid',
    },
  });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return (result.stdout ?? '').trim();
}

/** Builds a two-commit repository plus a node_modules tree; returns both commit SHAs. */
/** @returns {{ dir: string, first: string, second: string }} */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'pinned-capture-repo-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'pinned-capture@example.invalid');
  git(dir, 'config', 'user.name', 'Pinned Capture Test');
  mkdirSync(join(dir, 'docs', 'screenshots'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'screenshots', 'old.png'), 'old');
  writeFileSync(join(dir, 'README.md'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  const first = git(dir, 'rev-parse', 'HEAD');
  writeFileSync(join(dir, 'README.md'), 'two\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'second');
  const second = git(dir, 'rev-parse', 'HEAD');
  mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  return { dir, first, second };
}

/** @param {import('node:test').TestContext} t @returns {string} */
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pinned-capture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('creates a detached worktree at the fixed SHA, symlinks node_modules, and is removed cleanly', (t) => {
  const { dir, first } = makeRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cleanPath = join(tempDir(t), 'wt');

  const created = createPinnedWorktree({ repo: dir, sha: first, cleanPath });
  assert.equal(created.head, first, 'worktree HEAD must be the pinned SHA');
  assert.doesNotThrow(() => assertCandidateMatchesHead(first, created.head));

  const link = linkNodeModules({ repo: dir, worktreePath: cleanPath });
  assert.equal(link, join(cleanPath, 'node_modules'));
  assert.ok(link && lstatSync(link).isSymbolicLink(), 'node_modules must be a symlink');
  assert.ok(existsSync(join(cleanPath, 'node_modules', 'dep', 'index.js')), 'symlinked module must resolve');

  removePinnedWorktree({ repo: dir, worktreePath: cleanPath });
  assert.equal(existsSync(cleanPath), false, 'worktree directory must be gone');
  const list = git(dir, 'worktree', 'list', '--porcelain');
  assert.ok(!list.includes(cleanPath), 'worktree must be unregistered');
});

test('a candidate differing from the worktree HEAD fails closed and names both SHAs', (t) => {
  const { dir, first, second } = makeRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.throws(
    () => assertCandidateMatchesHead(first, second),
    (error) =>
      error instanceof PinnedCaptureError &&
      error.code === 'candidate-mismatch' &&
      error.message.includes(first) &&
      error.message.includes(second),
    'mismatch must report the candidate and the HEAD',
  );
});

test('the CLI dry-run chain (create -> symlink -> stub capture -> copy-back -> cleanup) exits 0', (t) => {
  const { dir, first } = makeRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dest = tempDir(t);
  const cleanPath = join(tempDir(t), 'wt');

  const result = spawnSync(
    process.execPath,
    [SCRIPT, '--sha', first, '--repo', dir, '--clean-path', cleanPath, '--dest', dest, '--dry-run', '--json'],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, `dry-run must exit 0: ${result.stderr}`);

  const reading = JSON.parse(result.stdout ?? '{}');
  assert.equal(reading.ok, true);
  assert.equal(reading.head, first);
  assert.deepEqual(reading.copiedArtifacts, ['docs/screenshots']);

  const manifestPath = join(dest, 'docs', 'screenshots', 'manifest.json');
  assert.ok(existsSync(manifestPath), 'manifest.json must be copied back');
  assert.ok(existsSync(join(dest, 'docs', 'screenshots', 'pinned-stub.png')), 'stub PNG must be copied back');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.sourceSha, first, 'manifest must pin the source SHA');
  assert.equal(manifest.mode, 'stub');

  assert.equal(existsSync(cleanPath), false, 'worktree must be cleaned up');
});

test('the CLI SHA-mismatch negative control exits non-zero, prints both SHAs, and still cleans up', (t) => {
  const { dir, first, second } = makeRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dest = tempDir(t);
  const cleanPath = join(tempDir(t), 'wt');

  const result = spawnSync(
    process.execPath,
    [SCRIPT, '--sha', first, '--candidate', second, '--repo', dir, '--clean-path', cleanPath, '--dest', dest, '--dry-run'],
    { encoding: 'utf8' },
  );
  assert.notEqual(result.status, 0, 'mismatch must be non-zero');
  assert.match(result.stderr ?? '', /candidate-mismatch/);
  assert.ok((result.stderr ?? '').includes(first), 'stderr must print the worktree HEAD SHA');
  assert.ok((result.stderr ?? '').includes(second), 'stderr must print the candidate SHA');
  assert.equal(existsSync(cleanPath), false, 'the failure path must still remove the worktree');
});
