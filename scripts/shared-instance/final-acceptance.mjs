#!/usr/bin/env node
/**
 * Shared-instance final acceptance (GOAL-067 / MU-12 / AC-540).
 *
 * This is the ONE command Goal criterion AC-540 runs. It executes, in order:
 *
 *   1. `npm run typecheck`                          — client + server + scripts tsc
 *   2. `npm test`                                   — the repository's full suite
 *                                                     (server node:test + scripts)
 *   3. the real three-browser browser criterion     — `e2e/shared-instance-multi-browser.spec.ts`,
 *                                                     through the local Playwright CLI; it covers
 *                                                     role refusals, account management AND the
 *                                                     password self-change / Owner-reset paths
 *
 * It runs the suites FAIL-FAST, in that order, and reports each step's exit code
 * and wall clock on stdout. A step that reds stops the run: a later suite cannot
 * make an earlier red true, and a broken typecheck is cheaper to read than the
 * full suite that follows it.
 *
 * FAST-FAIL BEFORE THE LONG SUITES. Before the first child starts, every input
 * this script depends on is checked (the browser criterion, the Playwright CLI,
 * the repo's typecheck/suite entrypoints). While MU-12 is not yet delivered — the
 * criterion exists and this script does not — `node scripts/shared-instance/
 * final-acceptance.mjs` fails immediately at module load. Once this script
 * exists, a deleted/renamed browser criterion still reds here in milliseconds,
 * naming the missing path, rather than after a ten-minute suite.
 *
 * NO PRODUCTION CODE IS TOUCHED. Every command runs in this checkout; the browser
 * criterion spawns its own isolated server database under a throwaway data dir.
 *
 * Usage: node scripts/shared-instance/final-acceptance.mjs
 * Exit codes: 0 = all three steps passed; 1 = a missing input or a red step.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BROWSER_SPEC = path.join(ROOT, 'e2e', 'shared-instance-multi-browser.spec.ts');
const PLAYWRIGHT_CLI = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');

/** Every input the three steps need; a missing one is a fast red naming the path. */
/** @type {Array<[string, string]>} */
const REQUIRED_INPUTS = [
  [path.join(ROOT, 'package.json'), 'the repository manifest'],
  [path.join(ROOT, 'server', 'tsconfig.json'), 'the server typecheck project'],
  [path.join(ROOT, 'scripts', 'test.sh'), 'the repository suite entrypoint'],
  [PLAYWRIGHT_CLI, 'the local Playwright CLI'],
  [BROWSER_SPEC, 'the MU-12 three-browser criterion'],
];

/** @param {string} message */
function fail(message) {
  process.stderr.write(`final-acceptance: ${message}\n`);
  process.exit(1);
}

for (const [file, description] of REQUIRED_INPUTS) {
  if (!existsSync(file)) {
    fail(`missing ${description}: ${path.relative(ROOT, file)} (nothing was run). ` +
      'This criterion reds here rather than starting the long suites.');
  }
}

/**
 * Runs one step, inheriting stdio so the suite's own output is the record.
 *
 * @param {string} label
 * @param {string} command
 * @param {string[]} args
 * @returns {number}
 */
function run(label, command, args) {
  process.stdout.write(`[final-acceptance] ${label}: ${command} ${args.join(' ')}\n`);
  const startedAt = Date.now();
  const result = spawnSync(command, args, { cwd: ROOT, env: process.env, stdio: 'inherit' });
  const elapsedMs = Date.now() - startedAt;
  const code = result.status === null ? 1 : result.status;
  process.stdout.write(`__ACCEPTANCE_STEP__ ${label} exit=${code} elapsed_ms=${elapsedMs}\n`);
  if (result.error) fail(`${label} could not start: ${result.error.message}`);
  if (code !== 0) fail(`${label} exited ${code} after ${elapsedMs}ms; later steps were not run.`);
  return code;
}

run('typecheck', 'npm', ['run', 'typecheck']);
run('suite', 'npm', ['test']);
run('browser-acceptance', process.execPath, [
  PLAYWRIGHT_CLI,
  'test',
  path.relative(ROOT, BROWSER_SPEC),
]);

process.stdout.write('__ACCEPTANCE_OK__ typecheck;suite;browser-acceptance\n');
