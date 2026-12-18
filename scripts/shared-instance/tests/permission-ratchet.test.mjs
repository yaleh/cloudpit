// Permission-ratchet criteria.
//
// The ratchet's value is that "unclassified means deny" is a RED, not a comment. These
// tests prove each arm is load-bearing: a fixture REST route / WS type / MCP tool is
// named, an inventory row with an unknown or missing class is named (one negative control
// per surface the goal names: ws, mcp, proxy, file, terminal, port-forward, implicit
// launch), a Reader allow outside the explicit whitelist is named, and removing the
// fixture restores green. A ratchet that cannot go red is not a measurement.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts/shared-instance/permission-ratchet.mjs');
const INVENTORY = join(ROOT, 'docs/security/shared-instance-entry-inventory.json');

/**
 * @param {string[]} args
 * @returns {import('node:child_process').SpawnSyncReturns<string>}
 */
function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

/**
 * @param {{ after: (callback: () => void) => void }} t
 * @returns {string}
 */
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'permission-ratchet-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * @param {string} dir
 * @param {Record<string, unknown>} entry
 * @param {string} name
 * @returns {string}
 */
function inventoryWith(dir, entry, name) {
  const inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'));
  inventory.entries.push(entry);
  const file = join(dir, name);
  writeFileSync(file, `${JSON.stringify(inventory, null, 2)}\n`);
  return file;
}

test('the committed contract, inventory and source agree', () => {
  const result = run(['--check']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /115 entries/);
  assert.match(result.stdout, /classes=middleware,mixed,read,static,write/);
  assert.match(result.stdout, /unclassified=0/);
});

test('--json is stable and reports the contract the inventory is checked against', () => {
  const first = run(['--check', '--json']);
  const second = run(['--check', '--json']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(first.stdout, second.stdout, 'two runs must print identical bytes');

  const printed = JSON.parse(first.stdout);
  assert.equal(printed.ok, true);
  assert.equal(printed.entries, 115);
  assert.deepEqual(printed.contract.operationClasses, ['read', 'write', 'middleware', 'mixed', 'static']);
  assert.deepEqual(printed.contract.readerEntryAllowlist, ['ws-message:ui.hello', 'ws-message:cockpit.hello']);
  assert.deepEqual(printed.errors, []);
});

test('negative control (REST route): an added unclassified mount is named, then green once removed', (t) => {
  const dir = tempDir(t);
  const fixture = join(dir, 'fixture-wiring.ts');
  writeFileSync(
    fixture,
    [
      "import express from 'express';",
      'const app = express();',
      "app.use('/api/fixture-unclassified', (_req, _res, next) => next());",
      '',
    ].join('\n'),
  );

  const red = run(['--check', '--scan-extra', fixture]);
  assert.equal(red.status, 1, 'an unclassified route must fail closed');
  assert.match(red.stderr, /unclassified rest route/);
  assert.match(red.stderr, /\/api\/fixture-unclassified/);

  rmSync(fixture);
  const green = run(['--check', '--scan-extra', fixture]);
  assert.equal(green.status, 0, green.stderr);
});

test('negative control (WS type): an added unclassified socket frame is named', (t) => {
  const dir = tempDir(t);
  const fixture = join(dir, 'fixture-ws.ts');
  writeFileSync(fixture, ["case 'fixture.ws.unclassified':", '  break;', ''].join('\n'));

  const red = run(['--check', '--scan-extra', fixture]);
  assert.equal(red.status, 1);
  assert.match(red.stderr, /unclassified ws type/);
  assert.match(red.stderr, /fixture\.ws\.unclassified/);
});

test('negative control (MCP tool): an added unclassified tool is named', (t) => {
  const dir = tempDir(t);
  const fixture = join(dir, 'fixture-mcp.ts');
  writeFileSync(fixture, ['const definition = {', "  name: 'fixture_mcp_tool',", '};', ''].join('\n'));

  const red = run(['--check', '--scan-extra', fixture]);
  assert.equal(red.status, 1);
  assert.match(red.stderr, /unclassified mcp tool/);
  assert.match(red.stderr, /fixture_mcp_tool/);
});

test('negative controls (proxy/file/terminal/port-forward/implicit launch): each surface is named', (t) => {
  const dir = tempDir(t);
  const surfaces = ['proxy', 'file', 'terminal', 'port-forward', 'implicit-launch'];
  const fixtureInventory = join(dir, 'fixture-inventory.json');
  const inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'));
  for (const surface of surfaces) {
    inventory.entries.push({
      id: `fixture:${surface}`,
      kind: 'fixture',
      transport: surface,
      categories: [surface],
      operationClass: 'unlisted-class',
      readerDecision: 'deny',
      writerOwner: 'writer',
      file: 'fixture',
      line: 1,
      anchor: 'fixture',
      surface,
      authToday: 'none',
      sideEffects: 'none',
    });
  }
  writeFileSync(fixtureInventory, `${JSON.stringify(inventory, null, 2)}\n`);

  const red = run(['--check', '--inventory', fixtureInventory]);
  assert.equal(red.status, 1);
  for (const surface of surfaces) {
    assert.match(red.stderr, new RegExp(`unclassified entry fixture:${surface}`), `${surface} must be named`);
  }
  assert.match(red.stderr, /operationClass="unlisted-class" is not declared/);
});

test('negative control: a row without an operation class is unclassified, not grandfathered', (t) => {
  const dir = tempDir(t);
  const fixtureInventory = inventoryWith(
    dir,
    {
      id: 'fixture:no-class',
      kind: 'fixture',
      transport: 'terminal',
      categories: ['terminal'],
      readerDecision: 'deny',
      writerOwner: 'writer',
      file: 'fixture',
      line: 1,
      anchor: 'fixture',
      surface: 'terminal',
      authToday: 'none',
      sideEffects: 'none',
    },
    'no-class.json',
  );

  const red = run(['--check', '--inventory', fixtureInventory]);
  assert.equal(red.status, 1);
  assert.match(red.stderr, /unclassified entry fixture:no-class: operationClass is missing/);
});

test('negative control: a Reader allow on a write-class row needs an explicit allowlist id', (t) => {
  const dir = tempDir(t);
  const fixtureInventory = inventoryWith(
    dir,
    {
      id: 'fixture:reader-write',
      kind: 'fixture',
      transport: 'terminal',
      categories: ['terminal', 'write'],
      operationClass: 'write',
      readerDecision: 'allow',
      writerOwner: 'writer',
      file: 'fixture',
      line: 1,
      anchor: 'fixture',
      surface: 'terminal',
      authToday: 'none',
      sideEffects: 'none',
    },
    'reader-write.json',
  );

  const red = run(['--check', '--inventory', fixtureInventory]);
  assert.equal(red.status, 1);
  assert.match(red.stderr, /entry fixture:reader-write: Reader is allowed on operationClass="write"/);
});

test('negative control: an undrifted contract class must be in use', (t) => {
  const dir = tempDir(t);
  const inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'));
  inventory.entries = inventory.entries.filter((/** @type {{ operationClass: string }} */ entry) => entry.operationClass !== 'static');
  const fixtureInventory = join(dir, 'no-static.json');
  writeFileSync(fixtureInventory, `${JSON.stringify(inventory, null, 2)}\n`);

  const red = run(['--check', '--inventory', fixtureInventory]);
  assert.equal(red.status, 1);
  assert.match(red.stderr, /contract declares operationClass "static" but no inventory entry uses it/);
});

test('an empty inventory is refused and a missing checker is fail-closed', (t) => {
  const dir = tempDir(t);
  const empty = join(dir, 'empty.json');
  writeFileSync(empty, `${JSON.stringify({ schemaVersion: 1, entries: [] }, null, 2)}\n`);
  const emptyRun = run(['--check', '--inventory', empty]);
  assert.equal(emptyRun.status, 1);
  assert.match(emptyRun.stderr, /inventory is empty/);

  const missingContract = join(dir, 'missing-contract.ts');
  const missingRun = run(['--check', '--contract', missingContract]);
  assert.equal(missingRun.status, 1);
  assert.match(missingRun.stderr, /contract missing/);
});

test('--check is required: without it the checker refuses to pretend to measure', () => {
  const result = run([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage: node scripts\/shared-instance\/permission-ratchet\.mjs --check/);
  const unknown = run(['--check', '--unknown-flag']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown argument --unknown-flag/);
});
