#!/usr/bin/env node
/**
 * Tests for `scripts/release/update-local-instance.mjs`.
 *
 * The production control flow runs unchanged: the test injects the command runner and the health
 * fetcher, so every arm asserts the same sequence the script executes against a real checkout
 * (git → npm ci when the lockfile moved → build → systemctl restart → health poll). The expected
 * `version`/`buildSha` are read from real files in a throwaway root, not from a second
 * implementation.
 *
 * Arms:
 *   dirty-refused    — a dirty tree exits non-zero and every path is printed
 *   dirty-allowed    — `--allow-dirty` continues to a matching health reading
 *   lockfile-skip    — an unchanged lockfile skips `npm ci`
 *   lockfile-runs    — a moved lockfile runs `npm ci` between the diff and the build
 *   health-match     — version + buildSha match → exit 0
 *   health-mismatch  — version matches but buildSha does not → non-zero, last reading printed
 *   health-timeout   — no match inside the budget → non-zero, last reading printed
 *   inventory        — package.json exposes the entry and the admin doc records the command
 *   usage            — unknown/malformed arguments are usage errors
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXIT_FAILED,
  EXIT_OK,
  parseArgs,
  runUpdate,
} from '../update-local-instance.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');

/** @typedef {{ status: number | null, stdout: string, stderr: string }} CommandResult */

/** @param {string} [stdout] @returns {CommandResult} */
function ok(stdout = '') {
  return { status: 0, stdout, stderr: '' };
}

/**
 * Builds a throwaway checkout that carries the two files the script reads after the build.
 *
 * @param {import('node:test').TestContext} t
 * @param {{ version?: string, gitSha?: string }} [readings]
 * @returns {string}
 */
function makeRoot(t, readings = {}) {
  const root = mkdtempSync(join(tmpdir(), 'update-local-instance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const version = readings.version ?? '9.9.9';
  const gitSha = readings.gitSha ?? 'new-sha';
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({ name: 'stub', version }, null, 2)}\n`);
  mkdirSync(join(root, 'dist-server'), { recursive: true });
  writeFileSync(
    join(root, 'dist-server', 'build-info.json'),
    `${JSON.stringify({ gitSha, builtAt: '2026-12-21T00:00:00.000Z' }, null, 2)}\n`,
  );
  return root;
}

/**
 * A command runner keyed by the exact argv the script builds. Any unscripted command throws, so a
 * control-flow change fails loudly instead of silently taking an unstubbed path.
 *
 * @param {Record<string, CommandResult>} responses
 * @param {string[]} calls
 * @returns {import('../update-local-instance.mjs').CommandRunner}
 */
function stubRun(responses, calls) {
  return (command, args) => {
    const key = [command, ...args].join(' ');
    calls.push(key);
    const response = responses[key];
    if (response === undefined) {
      throw new Error(`unexpected command: ${key}`);
    }
    return response;
  };
}

/**
 * @param {{ dirty?: string, lockfileChanged?: boolean }} [options]
 * @returns {Record<string, CommandResult>}
 */
function successResponses(options = {}) {
  const dirty = options.dirty ?? '';
  const lockfileChanged = options.lockfileChanged === true;
  return {
    'git status --porcelain': ok(dirty),
    'git rev-parse HEAD': ok('before-sha\n'),
    'git pull --ff-only': ok('Already up to date.\n'),
    'git diff --name-only before-sha HEAD -- package-lock.json': ok(lockfileChanged ? 'package-lock.json\n' : ''),
    'npm ci': ok(''),
    'npm run build': ok(''),
    'systemctl --user restart cloudpit-server.service': ok(''),
  };
}

test('AC1 a dirty tree is refused and every path is printed', async () => {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const log = [];
  const result = await runUpdate({
    root: '/repo',
    run: stubRun(
      { 'git status --porcelain': ok(' M server/index.ts\n?? scripts/release/scratch.mjs\n') },
      calls,
    ),
    log: (line) => log.push(line),
  });

  assert.equal(result.exitCode, EXIT_FAILED);
  assert.equal(result.step, 'dirty-check');
  assert.deepEqual(result.dirtyFiles, ['M server/index.ts', '?? scripts/release/scratch.mjs']);
  assert.ok(log.some((line) => line.includes('server/index.ts')), 'the first dirty path is printed');
  assert.ok(log.some((line) => line.includes('scratch.mjs')), 'every dirty path is printed');
  assert.ok(log.some((line) => line.includes('--allow-dirty')), 'the override is named');
  assert.deepEqual(calls, ['git status --porcelain'], 'nothing after the refusal runs');
});

test('AC1 --allow-dirty continues through pull/build/restart and health', async (t) => {
  const root = makeRoot(t);
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const log = [];
  const result = await runUpdate({
    root,
    allowDirty: true,
    run: stubRun(successResponses({ dirty: ' M package.json\n' }), calls),
    fetchHealth: async () => ({ version: '9.9.9', buildSha: 'new-sha' }),
    log: (line) => log.push(line),
  });

  assert.equal(result.exitCode, EXIT_OK);
  assert.deepEqual(result.dirtyFiles, ['M package.json']);
  assert.ok(log.some((line) => line.includes('continuing because --allow-dirty')));
  assert.deepEqual(calls, [
    'git status --porcelain',
    'git rev-parse HEAD',
    'git pull --ff-only',
    'git diff --name-only before-sha HEAD -- package-lock.json',
    'npm run build',
    'systemctl --user restart cloudpit-server.service',
  ]);
});

test('AC2 an unchanged lockfile skips npm ci', async (t) => {
  const root = makeRoot(t);
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const log = [];
  const result = await runUpdate({
    root,
    run: stubRun(successResponses(), calls),
    fetchHealth: async () => ({ version: '9.9.9', buildSha: 'new-sha' }),
    log: (line) => log.push(line),
  });

  assert.equal(result.exitCode, EXIT_OK);
  assert.ok(!calls.includes('npm ci'), `npm ci must not run: ${calls.join(' -> ')}`);
  assert.ok(log.some((line) => line.includes('package-lock.json unchanged; skipping npm ci')));
});

test('AC2 a moved lockfile runs npm ci between the diff and the build', async (t) => {
  const root = makeRoot(t);
  /** @type {string[]} */
  const calls = [];
  const result = await runUpdate({
    root,
    run: stubRun(successResponses({ lockfileChanged: true }), calls),
    fetchHealth: async () => ({ version: '9.9.9', buildSha: 'new-sha' }),
    log: () => {},
  });

  assert.equal(result.exitCode, EXIT_OK);
  const diffIndex = calls.indexOf('git diff --name-only before-sha HEAD -- package-lock.json');
  const ciIndex = calls.indexOf('npm ci');
  const buildIndex = calls.indexOf('npm run build');
  assert.ok(diffIndex >= 0, 'the lockfile diff runs');
  assert.ok(ciIndex > diffIndex, `npm ci runs after the lockfile diff: ${calls.join(' -> ')}`);
  assert.ok(buildIndex > ciIndex, `the build runs after npm ci: ${calls.join(' -> ')}`);
});

test('AC3 health poll exits 0 only when version and buildSha match', async (t) => {
  const root = makeRoot(t);
  const result = await runUpdate({
    root,
    run: stubRun(successResponses(), []),
    fetchHealth: async () => ({ version: '9.9.9', buildSha: 'new-sha', builtAt: 'later' }),
    log: () => {},
  });

  assert.equal(result.exitCode, EXIT_OK);
  assert.equal(result.step, 'health-poll');
  assert.deepEqual(result.lastReading, { version: '9.9.9', buildSha: 'new-sha', builtAt: 'later' });
  assert.equal(result.expectedVersion, '9.9.9');
  assert.equal(result.expectedBuildSha, 'new-sha');
});

test('AC3 a matching version alone is not enough', async (t) => {
  const root = makeRoot(t);
  /** @type {string[]} */
  const log = [];
  const result = await runUpdate({
    root,
    timeoutMs: 0,
    run: stubRun(successResponses(), []),
    fetchHealth: async () => ({ version: '9.9.9', buildSha: 'old-sha' }),
    log: (line) => log.push(line),
  });

  assert.equal(result.exitCode, EXIT_FAILED);
  assert.equal(result.step, 'health-poll');
  assert.ok(log.some((line) => line.includes('old-sha')), 'the mismatching buildSha is printed');
});

test('AC3 a timeout exits non-zero and prints the last reading', async (t) => {
  const root = makeRoot(t);
  /** @type {string[]} */
  const log = [];
  let sleeps = 0;
  const reading = { version: '3.3.2', buildSha: 'stale-sha', builtAt: 'earlier' };
  const result = await runUpdate({
    root,
    timeoutMs: 0,
    run: stubRun(successResponses(), []),
    fetchHealth: async () => reading,
    sleep: async () => {
      sleeps += 1;
    },
    log: (line) => log.push(line),
  });

  assert.equal(result.exitCode, EXIT_FAILED);
  assert.equal(result.step, 'health-poll');
  assert.deepEqual(result.lastReading, reading);
  assert.ok(
    log.some((line) => line.includes('last reading:') && line.includes('stale-sha')),
    `the last reading is printed: ${log.join(' | ')}`,
  );
  assert.equal(sleeps, 0, 'an expired budget does not sleep');
});

test('AC4 package.json exposes the entry and docs/admin/upgrading.md records it', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['release:update-local'], 'node scripts/release/update-local-instance.mjs');
  const doc = readFileSync(join(REPO_ROOT, 'docs', 'admin', 'upgrading.md'), 'utf8');
  assert.match(doc, /npm run release:update-local/);
  assert.match(doc, /--allow-dirty/);
});

test('parseArgs rejects unknown and malformed arguments', () => {
  assert.deepEqual(parseArgs(['--nope']), { ok: false, reason: 'unknown argument: --nope' });
  assert.deepEqual(parseArgs(['--root']), { ok: false, reason: '--root needs a value' });
  assert.deepEqual(parseArgs(['--timeout-ms', '-1']), {
    ok: false,
    reason: '--timeout-ms needs a non-negative number, got -1',
  });
  assert.deepEqual(parseArgs(['--allow-dirty', '--service', 'unit.service']), {
    ok: true,
    options: { allowDirty: true, service: 'unit.service' },
  });
  assert.deepEqual(parseArgs(['--help']), { ok: false, reason: 'help' });
});
