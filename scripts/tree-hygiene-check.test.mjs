import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

const script = path.join(import.meta.dirname, 'tree-hygiene-check.mjs');

test('the check arms themselves behave (fixture repo)', () => {
  const out = execFileSync(process.execPath, [script, '--self-test'], { encoding: 'utf8' });
  assert.match(out, /self-test passed/);
});

test('this checkout follows the path-ownership rules', () => {
  try {
    execFileSync(process.execPath, [script], { encoding: 'utf8' });
  } catch (/** @type {any} */ error) {
    assert.fail(`tree hygiene findings:\n${error.stderr || error.message}`);
  }
});
