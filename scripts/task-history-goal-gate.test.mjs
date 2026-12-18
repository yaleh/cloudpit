/**
 * Regression tests for the presentation path table in `scripts/task-history-goal-gate.mjs`.
 *
 * Run: node --test scripts/task-history-goal-gate.test.mjs
 *
 * Why this exists: the AC-503 stage is path-literal. Two refactors moved its targets without
 * repointing the constants — `a31f8cfc4` renamed the frontend contract to
 * `taskHistoryReportModel.ts`, and `a1b2490ee` extracted the server task-history family into
 * `server/modules/quay-history/` — so the unchanged gate silently reported `not-evaluated` for
 * files that exist. These arms pin both directions:
 *
 *   1. every presentation constant resolves to a real file at its post-split location, and no
 *      stale pre-split path literal remains in the gate source;
 *   2. `--ac AC-503` exits 0 with `status: "supported"` on those real paths;
 *   3. a scratch copy with one constant pointed at a nonexistent path still exits 1 with
 *      `status: "not-evaluated"` naming the missing file (fail-closed preserved).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PRESENTATION_CONTRACT,
  PRESENTATION_ROUTE,
  PRESENTATION_SERVER_TEST,
  PRESENTATION_SERVICE,
} from './task-history-goal-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.dirname(HERE);
const GATE = path.join(HERE, 'task-history-goal-gate.mjs');

/** @param {string} args @returns {string} */
function relative(args) {
  return path.relative(REPO_ROOT, args);
}

/**
 * @param {string} file
 * @param {string[]} argv
 * @returns {{ status: number|null, stdout: string, stderr: string }}
 */
function runNode(file, argv) {
  const result = spawnSync(process.execPath, [file, ...argv], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    timeout: 300000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('presentation constants resolve to the post-split files', () => {
  const expected = new Map([
    [PRESENTATION_SERVICE, 'server/modules/quay-history/task-history-report.service.ts'],
    [PRESENTATION_ROUTE, 'server/modules/quay-history/task-history-report.routes.ts'],
    [PRESENTATION_CONTRACT, 'src/modules/quay/taskHistoryReportModel.ts'],
    [PRESENTATION_SERVER_TEST, 'server/modules/quay-history/tests/task-history-report.test.ts'],
  ]);
  for (const [actual, wanted] of expected) {
    assert.equal(relative(actual), wanted);
    assert.ok(fs.statSync(actual).isFile(), `missing ${wanted}`);
  }

  // The gate must not carry a pre-split literal again: `server/modules/quay/task-history-report.*`
  // or `src/modules/quay/taskHistoryReport.ts`.
  const source = fs.readFileSync(GATE, 'utf8');
  assert.equal(source.includes("'quay', 'task-history-report"), false, 'stale quay/ path literal in the gate');
  assert.equal(source.includes("'taskHistoryReport.ts'"), false, 'stale taskHistoryReport.ts literal in the gate');
});

test('goal gate AC-503 is supported on the real paths', { timeout: 300000 }, () => {
  const result = runNode(GATE, ['--ac', 'AC-503', '--json']);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const verdict = JSON.parse(result.stdout);
  assert.equal(verdict.status, 'supported');
  assert.equal(verdict.supported, true);
  assert.deepEqual(verdict.reasons, []);
  assert.equal(verdict.evidence.focusedTests.exit, 0);
});

test('a missing presentation file still fails closed', { timeout: 120000 }, () => {
  const needle = "path.join(REPO_ROOT, 'server', 'modules', 'quay-history', 'task-history-report.service.ts')";
  const replacement = "path.join(REPO_ROOT, 'server', 'modules', 'quay-history', 'task-history-report.service.missing.ts')";
  const source = fs.readFileSync(GATE, 'utf8');
  assert.equal(source.split(needle).length - 1, 1, 'gate must contain exactly one service constant');

  // The copy must sit beside the shipping gate so its `./sibling.mjs` imports and its
  // `REPO_ROOT = dirname(HERE)` resolution stay correct. The dot prefix keeps it out of
  // `scripts/*.test.mjs` globs, and it is removed in the finally block.
  const scratch = path.join(HERE, `.task-history-goal-gate.negative-${process.pid}-${Date.now()}.mjs`);
  try {
    fs.writeFileSync(scratch, source.replace(needle, replacement), 'utf8');
    const result = runNode(scratch, ['--ac', 'AC-503', '--json']);
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.status, 'not-evaluated');
    assert.equal(verdict.supported, false);
    assert.ok(
      verdict.reasons.includes('missing server/modules/quay-history/task-history-report.service.missing.ts'),
      `reasons did not name the missing file: ${JSON.stringify(verdict.reasons)}`,
    );
  } finally {
    fs.rmSync(scratch, { force: true });
  }
});
