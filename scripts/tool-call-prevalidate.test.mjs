#!/usr/bin/env node
/**
 * Falsification controls for scripts/tool-call-prevalidate.mjs
 * (`gap-agent-tool-call-prevalidation`, AC: 10 reject arms + 3 accept arms + 1 missing-file arm).
 *
 * Each arm spawns the validator exactly the way the criterion command does, with `--root` at this
 * repository and the committed fixture as the call file, then asserts the observable contract:
 *   · reject arms exit 1 and their stderr equals the recorded harness text verbatim
 *     (only the target path and the nested-Target line number are machine-substituted slots);
 *   · accept arms exit 0 and write nothing to stderr;
 *   · the missing-file arm exits 1 because the edit target does not exist under `--root`.
 *
 * Run with: node --test scripts/tool-call-prevalidate.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./tool-call-prevalidate.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CASES_REL = 'scripts/fixtures/tool-call-prevalidate.cases.json';
const CASES_ABS = fileURLToPath(new URL('./fixtures/tool-call-prevalidate.cases.json', import.meta.url));

const fixture = JSON.parse(readFileSync(CASES_ABS, 'utf8'));
const cases = Array.isArray(fixture.cases) ? fixture.cases : [];

// Fail closed on a fixture that silently lost an arm: a green run over 13 arms would otherwise
// look identical to a green run over the 14 the criterion names.
if (cases.length !== 14) {
  throw new Error(`expected 14 fixture cases, found ${cases.length}`);
}

for (const testCase of cases) {
  test(`${testCase.id} (${testCase.expect})`, () => {
    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--root', ROOT, '--call-file', CASES_REL, '--case', testCase.id],
      { cwd: ROOT, encoding: 'utf8' },
    );
    assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);

    if (testCase.expect === 'accept') {
      assert.equal(
        result.status,
        0,
        `expected exit 0 for ${testCase.id}\nstderr:\n${result.stderr}\nstdout:\n${result.stdout}`,
      );
      assert.equal(result.stderr, '', `accept arm wrote to stderr:\n${result.stderr}`);
      return;
    }

    assert.equal(
      result.status,
      1,
      `expected exit 1 for ${testCase.id}\nstderr:\n${result.stderr}\nstdout:\n${result.stdout}`,
    );
    assert.equal(
      result.stderr.trimEnd(),
      testCase.harnessError,
      `stderr must equal the harness text verbatim for ${testCase.id}\nstdout:\n${result.stdout}`,
    );
    assert.match(result.stdout, /harness original:/);
    assert.match(result.stdout, /console output:/);
    assert.match(result.stdout, /verdict: equal/);
  });
}
