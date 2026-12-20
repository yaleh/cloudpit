// Entry-audit checker criteria.
//
// The audit's value is that an entry cannot be added without a row. These tests
// prove the checker actually reads the source instead of trusting the JSON:
// the negative control declares one mount the inventory does not list, and the
// checker must name it.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts/shared-instance/entry-audit.mjs');
const INVENTORY = join(ROOT, 'docs/security/shared-instance-entry-inventory.json');

/** @param {string[]} args @returns {import('node:child_process').SpawnSyncReturns<string>} */
function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

/** @param {{ after: (callback: () => void) => void }} t @returns {string} */
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'entry-audit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the committed inventory and the source agree', () => {
  const result = run(['--check']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /rest=51/);
  assert.match(result.stdout, /types:18/);
  assert.match(result.stdout, /mcp=38/);
});

test('--json is stable and exposes the required counts', () => {
  const first = run(['--json']);
  const second = run(['--json']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(first.stdout, second.stdout, 'two runs must print identical bytes');

  const printed = JSON.parse(first.stdout);
  const committed = JSON.parse(readFileSync(INVENTORY, 'utf8'));
  assert.equal(printed.counts.restMounts, 51);
  assert.equal(printed.counts.wsTypes, 18);
  assert.equal(printed.counts.mcpTools, 38);
  assert.deepEqual(printed.counts, committed.counts);
  assert.equal(printed.entries.length, committed.entries.length);
  assert.deepEqual(
    printed.entries.map((/** @type {{ id: string }} */ entry) => entry.id),
    printed.entries.map((/** @type {{ id: string }} */ entry) => entry.id).sort((/** @type {string} */ a, /** @type {string} */ b) => a.localeCompare(b)),
    'entries are sorted by id',
  );
});

test('negative control: an unregistered fixture mount is named and fails the check', (t) => {
  const dir = tempDir(t);
  const fixture = join(dir, 'fixture-wiring.ts');
  writeFileSync(
    fixture,
    [
      "import express from 'express';",
      'const app = express();',
      "app.use('/api/fixture-unregistered', (_req, _res, next) => next());",
      '',
    ].join('\n'),
  );

  const red = run(['--check', '--scan-extra', fixture]);
  assert.equal(red.status, 1, 'an unregistered mount must fail closed');
  assert.match(red.stderr, /unregistered rest mount/);
  assert.match(red.stderr, /\/api\/fixture-unregistered/);

  // Removing the fixture restores green: the red was the entry, not the harness.
  rmSync(fixture);
  const green = run(['--check', '--scan-extra', fixture]);
  assert.equal(green.status, 0, green.stderr);
});

test('an empty inventory is refused', (t) => {
  const dir = tempDir(t);
  const empty = join(dir, 'empty.json');
  writeFileSync(empty, `${JSON.stringify({ schemaVersion: 1, entries: [] }, null, 2)}\n`);
  const result = run(['--check', '--inventory', empty]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /inventory is empty/);
});

test('a duplicate id is refused', (t) => {
  const dir = tempDir(t);
  const inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'));
  inventory.entries.push({ ...inventory.entries[0] });
  const duplicate = join(dir, 'duplicate.json');
  writeFileSync(duplicate, `${JSON.stringify(inventory, null, 2)}\n`);
  const result = run(['--check', '--inventory', duplicate]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`duplicate id: ${inventory.entries[0].id}`));
});

test('--strict-lines catches a stale line pin', (t) => {
  const dir = tempDir(t);
  const inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'));
  const entry = inventory.entries.find((/** @type {{ kind: string }} */ candidate) => candidate.kind === 'mount');
  entry.line += 500;
  const stale = join(dir, 'stale.json');
  writeFileSync(stale, `${JSON.stringify(inventory, null, 2)}\n`);
  const result = run(['--check', '--strict-lines', '--inventory', stale]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no longer holds the anchor/);
});
