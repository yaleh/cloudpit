// Security-audit checker criteria (MU-11).
//
// The audit's value is that its conclusions are read off real source and real
// test executions, and that an UNMAPPED entry is a RED rather than a silent
// "not covered". These tests prove both halves: the committed inventory is fully
// mapped, the required controls are all declared, and a fixture entry the audit
// cannot classify fails the check.
//
// They also pin the finding state machine added for F1: the status is DERIVED
// from the live source reading — wired ⇒ fixed (task must be done), absent ⇒
// filed (task must still be open) — and BOTH directions of drift are red: a
// reopened task under a wired tree, and a still-wired-looking tree whose gate
// was removed.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts/shared-instance/security-audit.mjs');
const INVENTORY = join(ROOT, 'docs/security/shared-instance-entry-inventory.json');
const FINDING_TASK = 'gap-shared-instance-ws-gate-production-wiring';
const DEPENDENT_PROCESS = ['implicit:chat-send', 'implicit:unattended-run', 'port-forward:plugin-ws'];

// The exported readings so the state machine can be exercised without a fixture
// repository (the source read is `readFileSync` over the two named files).
const auditModule = await import(pathToFileURL(SCRIPT).href);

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
 * @param {string} dir
 * @param {'done' | 'todo' | 'ready'} status
 */
function writeFindingTask(dir, status) {
  writeFileSync(join(dir, `${FINDING_TASK}.md`), `---\nstatus: ${status}\n---\n\n# remediation task\n`);
}

test('the committed inventory is fully mapped and the controls are declared', () => {
  const tasks = mkdtempSync(join(tmpdir(), 'security-audit-tasks-'));
  try {
    // Post-fix the source is wired, so the finding is `fixed` and its task must
    // be `done` for the audit to be green.
    writeFindingTask(tasks, 'done');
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
    // The fix has landed: no entry is left as a bypass, and the WS transport plus
    // the three WS-dependent process launches read `enforced` from source.
    assert.equal(report.entries.filter((/** @type {{ conclusion: string }} */ entry) => entry.conclusion === 'bypass-filed').length, 0);
    assert.equal(
      report.entries
        .filter((/** @type {{ transport: string }} */ entry) => entry.transport === 'ws')
        .every((/** @type {{ conclusion: string }} */ entry) => entry.conclusion === 'enforced'),
      true,
    );
    assert.equal(
      report.entries
        .filter((/** @type {{ id: string }} */ entry) => DEPENDENT_PROCESS.includes(entry.id))
        .every((/** @type {{ conclusion: string }} */ entry) => entry.conclusion === 'enforced'),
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
    assert.equal(report.findings[0].status, 'fixed');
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

test('fixed arm: a missing or still-open finding task is RED', (t) => {
  // Missing task file.
  const emptyTasks = tempDir(t);
  const missing = run(['--no-dynamic', '--check', '--tasks-dir', emptyTasks]);
  assert.equal(missing.status, 1, 'a fixed finding without a task file must fail the check');
  assert.match(missing.stderr, /finding F1: fixed finding task not filed/);

  // Task present but not done while the source says the fix landed — drift.
  const openTasks = tempDir(t);
  writeFindingTask(openTasks, 'todo');
  const reopened = run(['--no-dynamic', '--check', '--tasks-dir', openTasks]);
  assert.equal(reopened.status, 1, 'a fixed finding whose task is not done must fail the check');
  assert.match(reopened.stderr, /finding F1: fixed finding task is not done/);
});

test('ws-gate-wiring reads red when the source carries no wiring reference', (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, 'server'), { recursive: true });
  writeFileSync(join(dir, 'server/websocket-wiring.ts'), 'export const legacy = true;\n');
  writeFileSync(join(dir, 'server/index.ts'), 'export const server = true;\n');

  const absent = auditModule.readWsWiring(dir);
  assert.equal(absent.present, false);
  assert.equal(absent.count, 0);
  assert.equal(auditModule.wsWiringStaticCheck(absent).ok, false, 'no source hits must be RED');
  assert.match(auditModule.wsWiringStaticCheck(absent).reading, /no production reference/);

  // The same reading flips to green once the gate reference is present.
  writeFileSync(join(dir, 'server/websocket-wiring.ts'), 'import { createWsGate } from "./gate.js";\n');
  const present = auditModule.readWsWiring(dir);
  assert.equal(present.present, true);
  assert.equal(auditModule.wsWiringStaticCheck(present).ok, true);
});

test('finding task validation is fail-closed in both directions', (t) => {
  const dir = tempDir(t);
  const file = join(dir, `${FINDING_TASK}.md`);

  // A filed finding whose remediation task is already done is drift (red).
  writeFindingTask(dir, 'done');
  assert.equal(auditModule.verifyFindingTask(dir, dir, FINDING_TASK, 'filed').ok, false);

  // A filed finding with an open task is the consistent pre-fix state (green).
  writeFindingTask(dir, 'ready');
  assert.equal(auditModule.verifyFindingTask(dir, dir, FINDING_TASK, 'filed').ok, true);

  // A fixed finding with an open task is drift (red).
  assert.equal(auditModule.verifyFindingTask(dir, dir, FINDING_TASK, 'fixed').ok, false);

  // A fixed finding with a done task is the consistent post-fix state (green).
  writeFindingTask(dir, 'done');
  assert.equal(auditModule.verifyFindingTask(dir, dir, FINDING_TASK, 'fixed').ok, true);

  // A missing task is red for both expected statuses.
  rmSync(file);
  assert.equal(existsSync(file), false);
  assert.equal(auditModule.verifyFindingTask(dir, dir, FINDING_TASK, 'fixed').ok, false);
  assert.equal(auditModule.verifyFindingTask(dir, dir, FINDING_TASK, 'filed').ok, false);
});

test('--write-doc emits a complete, secret-free report from the readings', (t) => {
  const dir = tempDir(t);
  writeFindingTask(dir, 'done');
  const doc = join(dir, 'audit.md');
  const result = run(['--no-dynamic', '--write-doc', doc, '--tasks-dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(doc, 'utf8');

  assert.match(text, /# Shared-instance independent security audit \(MU-11\)/);
  assert.match(text, /Inventory coverage: \*\*117\/117\*\*/);
  assert.match(text, /bypass-filed=0/);
  assert.match(text, /## Findings/);
  assert.match(text, /### F1 — high/);
  assert.match(text, /- Status: \*\*fixed\*\*/);
  assert.match(text, /fixed=1/);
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

test('the audit reads the composed row modules; dropping one loses its rows', (t) => {
  const root = tempDir(t);
  const dir = join(root, 'server/modules/auth/shared-instance');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'rest-inventory.ts'),
    "export const REST_ROUTE_RULES = compile([\n  ['/api/oauth', '*', '*', 'write', null],\n]);\n",
  );
  writeFileSync(
    join(dir, 'rest-inventory.groups.ts'),
    "import { OAUTH_CONSENT_ROWS } from './rest-inventory-oauth.js';\n"
      + 'export const REST_ROUTE_ROW_GROUPS = [...OAUTH_CONSENT_ROWS];\n',
  );
  writeFileSync(
    join(dir, 'rest-inventory-oauth.ts'),
    'export const OAUTH_CONSENT_ROWS = [\n'
      + "  ['/api/oauth/authorize', 'GET', '/context', 'read', 'mcp.consent.read'],\n"
      + '];\n',
  );

  // The composed reading follows the groups file's own import list.
  assert.ok(auditModule.restInventorySources(root).includes('server/modules/auth/shared-instance/rest-inventory-oauth.ts'));
  const composed = auditModule.readRestRows(root);
  assert.ok(
    composed.some((/** @type {{ mount: string, operation: string | null }} */ row) => row.mount === '/api/oauth/authorize' && row.operation === 'mcp.consent.read'),
    'the audit must see the row module the groups file imports',
  );

  // Drop the module import: its rows disappear from the audit's reading instead of
  // being assumed present, which is what makes a dropped module a missing-row failure.
  writeFileSync(join(dir, 'rest-inventory.groups.ts'), 'export const REST_ROUTE_ROW_GROUPS = [];\n');
  const dropped = auditModule.readRestRows(root);
  assert.equal(
    dropped.some((/** @type {{ mount: string }} */ row) => row.mount === '/api/oauth/authorize'),
    false,
    'a dropped module must remove its rows from the audit reading',
  );
  assert.ok(dropped.some((/** @type {{ mount: string }} */ row) => row.mount === '/api/oauth'));
});

test('the static gate ordering check is load-bearing', () => {
  const tasks = mkdtempSync(join(tmpdir(), 'security-audit-tasks-'));
  try {
    writeFindingTask(tasks, 'done');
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
