// Security-audit checker criteria (MU-11).
//
// The audit's value is that its conclusions are read off real source and real
// test executions, and that an UNMAPPED entry is a RED rather than a silent
// "not covered". These tests prove both halves: the committed inventory is fully
// mapped, the required controls are all declared, and a fixture entry the audit
// cannot classify fails the check. They also prove the filed-finding gate: a
// bypass without a real task file is red.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts/shared-instance/security-audit.mjs');
const INVENTORY = join(ROOT, 'docs/security/shared-instance-entry-inventory.json');
const FINDING_TASK = 'gap-shared-instance-ws-gate-production-wiring';

/**
 * @param {string[]} args
 * @returns {import('node:child_process').SpawnSyncReturns<string>}
 */
function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 300000 });
}

/**
 * @param {{ after: (callback: () => void) => void }} t
 * @returns {string}
 */
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'security-audit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A task store with the one filed finding, so the structural tests do not depend
 * on the live workspace's store.
 * @param {string} dir
 */
function writeFiledTask(dir) {
  writeFileSync(join(dir, `${FINDING_TASK}.md`), '---\nstatus: todo\n---\n\n# filed finding\n');
}

test('the committed inventory is fully mapped and the controls are declared', () => {
  const tasks = mkdtempSync(join(tmpdir(), 'security-audit-tasks-'));
  try {
    writeFiledTask(tasks);
    const result = run(['--no-dynamic', '--json', '--tasks-dir', tasks]);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);

    assert.equal(report.ok, true);
    assert.equal(report.inventory.total, 117);
    assert.deepEqual(report.inventory.byTransport, { rest: 51, ws: 23, mcp: 38, process: 5 });
    assert.equal(report.entries.length, 117);
    for (const entry of report.entries) {
      assert.equal(typeof entry.gate, 'string', `${entry.id}: a gate reading is required`);
      assert.ok(entry.gate.length > 0, `${entry.id}: the gate reading must not be empty`);
      assert.ok(
        ['enforced', 'default-deny', 'public', 'middleware', 'own-auth', 'service', 'bypass-filed'].includes(entry.conclusion),
        `${entry.id}: conclusion ${entry.conclusion} is outside the closed set`,
      );
    }
    // The bypass readings are anchored on the WS transport, not silently green.
    assert.equal(report.entries.filter((/** @type {{ conclusion: string }} */ entry) => entry.conclusion === 'bypass-filed').length, 26);
    assert.equal(
      report.entries
        .filter((/** @type {{ transport: string }} */ entry) => entry.transport === 'ws')
        .every((/** @type {{ conclusion: string }} */ entry) => entry.conclusion === 'bypass-filed'),
      true,
    );

    // The required control surface is complete.
    const ids = new Set(report.controls.map((/** @type {{ id: string }} */ control) => control.id));
    for (const id of ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C12', 'C13', 'C14', 'C15', 'C16', 'C17', 'C18', 'C19', 'C20', 'C21', 'C22', 'C23', 'C24', 'C25', 'C26']) {
      assert.ok(ids.has(id), `control ${id} must be declared`);
    }
    // Without dynamic execution the controls are honestly marked not-run, except the
    // static non-goal control which is always read from source.
    assert.equal(
      report.controls.every((/** @type {{ id: string, status: string }} */ control) => (control.id === 'C24' ? control.status === 'pass' : control.status === 'not-run')),
      true,
    );
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].taskId, FINDING_TASK);
    assert.equal(report.findings[0].ok, true);
  } finally {
    rmSync(tasks, { recursive: true, force: true });
  }
});

test('an entry the audit cannot classify fails closed', (t) => {
  const dir = tempDir(t);
  const inventory = join(dir, 'inventory.json');
  writeFileSync(
    inventory,
    JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          id: 'rest:/api/unmapped-fixture',
          kind: 'mount',
          transport: 'rest',
          surface: '/api/unmapped-fixture',
          operationClass: 'write',
          readerDecision: 'deny',
          file: 'server/http-routes-wiring.ts',
          line: 1,
        },
      ],
    }),
  );
  const result = run(['--no-dynamic', '--json', '--inventory', inventory, '--tasks-dir', dir]);
  assert.equal(result.status, 1, 'an unmapped entry must fail the audit');
  assert.match(result.stderr, /no rest-inventory row/);
});

test('an unknown transport or process entry fails closed', (t) => {
  const dir = tempDir(t);
  const inventory = join(dir, 'inventory.json');
  writeFileSync(
    inventory,
    JSON.stringify({
      schemaVersion: 1,
      entries: [{ id: 'quantum:fixture', kind: 'mount', transport: 'quantum', operationClass: 'read', readerDecision: 'deny', file: 'x.ts', line: 1 }],
    }),
  );
  const result = run(['--no-dynamic', '--json', '--inventory', inventory, '--tasks-dir', dir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unmapped transport quantum/);
});

test('a bypass without a filed task is RED', (t) => {
  const emptyTasks = tempDir(t);
  const result = run(['--no-dynamic', '--check', '--tasks-dir', emptyTasks]);
  assert.equal(result.status, 1, 'a finding without a task file must fail the check');
  assert.match(result.stderr, /finding F1: finding task not filed/);
});

test('--write-doc emits a complete, secret-free report from the readings', (t) => {
  const dir = tempDir(t);
  writeFiledTask(dir);
  const doc = join(dir, 'audit.md');
  const result = run(['--no-dynamic', '--write-doc', doc, '--tasks-dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(doc, 'utf8');

  assert.match(text, /# Shared-instance independent security audit \(MU-11\)/);
  assert.match(text, /Inventory coverage: \*\*117\/117\*\*/);
  assert.match(text, /## Findings \(filed\)/);
  assert.match(text, new RegExp(FINDING_TASK));
  assert.match(text, /## Negative controls \(executed\)/);
  assert.match(text, /## Non-goals: no project ACL \/ Workspace \/ multi-tenant \/ Pitlane/);
  assert.match(text, /## Single-user regression/);
  assert.match(text, /## Secret handling/);
  assert.match(text, /## Reproduce/);

  // Every inventory id appears in the coverage table.
  const inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'));
  for (const entry of inventory.entries) {
    assert.ok(text.includes(`\`${entry.id}\``), `${entry.id} must appear in the report`);
  }

  // The report itself carries no secret-shaped value.
  assert.doesNotMatch(text, /BEGIN (?:RSA|OPENSSH|EC|PGP) PRIVATE KEY/);
  assert.doesNotMatch(text, /\bghp_[A-Za-z0-9]{20,}\b/);
  assert.doesNotMatch(text, /\bAKIA[0-9A-Z]{16}\b/);
  assert.doesNotMatch(text, /\bsk-[A-Za-z0-9]{20,}\b/);
  assert.doesNotMatch(text, /\bccp_[0-9a-f]{64}\b/);
  assert.doesNotMatch(text, /\bBearer [A-Za-z0-9._-]{24,}\b/);
});

test('the static gate ordering check is load-bearing', () => {
  const tasks = mkdtempSync(join(tmpdir(), 'security-audit-tasks-'));
  try {
    writeFiledTask(tasks);
    const result = run(['--no-dynamic', '--json', '--tasks-dir', tasks]);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    const ids = report.static.map((/** @type {{ id: string }} */ check) => check.id);
    for (const id of ['entry-audit', 'permission-ratchet', 'rest-gate-ordering', 'mcp-gate-wiring', 'surface-gate-wiring', 'ws-gate-wiring', 'no-acl', 'secret-scan']) {
      assert.ok(ids.includes(id), `static check ${id} must run`);
    }
    const ordering = report.static.find((/** @type {{ id: string }} */ check) => check.id === 'rest-gate-ordering');
    assert.equal(ordering.ok, true);
    assert.match(ordering.reading, /gate mounted at line \d+; every other \/api router is mounted after it/);
  } finally {
    rmSync(tasks, { recursive: true, force: true });
  }
});
