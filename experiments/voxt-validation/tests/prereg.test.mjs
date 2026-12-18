import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = new URL('../../..', import.meta.url).pathname;
const script = join(root, 'experiments/voxt-validation/check-prereg.mjs');
const prereg = join(root, 'experiments/voxt-validation/PREREG.md');

test('PREREG validator accepts the frozen design and an empty revision output', () => {
  const out = mkdtempSync(join(tmpdir(), 'voxt-prereg-'));
  const stdout = execFileSync(process.execPath, [script, '--prereg', prereg, '--out-dir', out], { encoding: 'utf8' });
  assert.match(stdout, /check-prereg: PASS/);
  assert.match(stdout, /"matrix": 36/);
});

test('PREREG validator fails closed when a frozen section is removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'voxt-prereg-bad-'));
  const bad = join(dir, 'PREREG.md');
  writeFileSync(bad, readFileSync(prereg, 'utf8').replace('## 8. Go/no-go thresholds', '## 8. removed'));
  const out = mkdtempSync(join(tmpdir(), 'voxt-prereg-out-'));
  assert.throws(
    () => execFileSync(process.execPath, [script, '--prereg', bad, '--out-dir', out], { encoding: 'utf8', stdio: 'pipe' }),
    (error) => /missing section: ## 8/.test(String(error.stderr)),
  );
});
