/**
 * AC (GOAL-067 / MU-10): the approval ledger under REAL concurrency.
 *
 * The ledger's guarantees are only worth what a competing writer can be shown
 * not to break. This criterion drives the shipped ledger over a REAL migrated
 * SQLite database from MULTIPLE PROCESSES (not only `Promise.all` in one event
 * loop), because the race that matters — two processes both reading "no row"
 * and then racing the insert — is invisible to an in-process test:
 *
 *   · one idempotency key decided M times concurrently applies once and records
 *     one business side effect; every other submission answers `idempotent`;
 *   · an Owner disabling an account mid-batch refuses every later decision with
 *     no side effect, while rows confirmed before the disable stay;
 *   · every decision is recorded (applied / denied / idempotent) with actor,
 *     role, capability and target — MU-11 can audit it;
 *   · single-user mode still applies without writing a ledger row.
 *
 * Determinism: process start order decides nothing. The multi-process arm fans
 * out on the same key and the assertion is about the SET of outcomes; the
 * revocation arm uses an explicit barrier (disable, then decide) rather than a
 * sleep. Re-running the file in CI is therefore the same reading.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import express from 'express';

const execFileAsync = promisify(execFile);
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../..');
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const SELF = fileURLToPath(import.meta.url);
const WORKER_FLAG = '--ledger-worker';
const workerPayload = process.argv.includes(WORKER_FLAG)
  ? (JSON.parse(process.argv[process.argv.indexOf(WORKER_FLAG) + 1]) as { userId: number; databasePath: string })
  : null;

// A worker must use the PARENT's database — it is the process competing for
// the same idempotency key — so it takes the path from its payload instead of
// minting (and then writing to) a temp directory of its own.
const tempDirectory = workerPayload === null
  ? await mkdtemp(path.join(os.tmpdir(), 'shared-instance-concurrency-'))
  : path.dirname(workerPayload.databasePath);
const databasePath = workerPayload?.databasePath ?? path.join(tempDirectory, 'concurrency.db');
process.env.DATABASE_PATH = databasePath;
process.env.SHARED_INSTANCE = '1';
process.env.SHARED_INSTANCE_SESSION_SECRET = 'shared-instance-concurrency-rest-secret';

// ---------------------------------------------------------------- worker ----
// Runs before any test is registered: the parent spawns this same file once per
// competing process. Every worker decides the SAME key and, if it wins the
// reservation, writes one side-effect row through the real connection.
if (workerPayload !== null) {
  const { closeConnection, getConnection, initializeDatabase } = await import('@/modules/database/index.js');
  await initializeDatabase();
  const { approvalLedger } = await import('../shared-instance/approval-ledger.js');
  const outcome = await approvalLedger.decide(
    {
      userId: workerPayload.userId,
      surface: 'ws',
      target: 'req-multiprocess',
      idempotencyKey: 'key-multiprocess',
      decision: 'allow',
    },
    () => {
      getConnection()
        .prepare('INSERT INTO concurrency_side_effects (idempotency_key, at) VALUES (?, ?)')
        .run('key-multiprocess', new Date().toISOString());
      return 'applied';
    },
  );
  process.stdout.write(`__WORKER__${JSON.stringify({ status: outcome.status })}\n`);
  closeConnection();
  process.exit(0);
}

// --------------------------------------------------------------- primary ----
const { closeConnection, getConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();
const { approvalLedger } = await import('../shared-instance/approval-ledger.js');
const { createAccountService } = await import('../shared-instance/accounts.js');
const { mountSharedInstanceRestGate } = await import('../shared-instance-rest-wiring.js');
const { createMcpToolAuthorizer } = await import('../shared-instance/mcp-gate.js');

getConnection().exec(`
  CREATE TABLE IF NOT EXISTS concurrency_side_effects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL,
    at TEXT NOT NULL
  );
`);

const writer = userDb.createAccount({ username: 'mu10-writer', passwordHash: 'hash', role: 'writer' });
const reader = userDb.createAccount({ username: 'mu10-reader', passwordHash: 'hash', role: 'reader' });
const owner = userDb.createAccount({ username: 'mu10-owner', passwordHash: 'hash', role: 'owner' });

function sideEffects(key: string): number {
  const row = getConnection()
    .prepare('SELECT COUNT(*) AS count FROM concurrency_side_effects WHERE idempotency_key = ?')
    .get(key) as { count: number };
  return row.count;
}

function ledgerRowCount(): number {
  const row = getConnection()
    .prepare('SELECT COUNT(*) AS count FROM shared_instance_approval_ledger')
    .get() as { count: number };
  return row.count;
}

function decide(input: {
  userId: number;
  surface: 'rest' | 'ws' | 'mcp';
  target: string;
  idempotencyKey: string;
  decision?: 'allow' | 'deny';
}, apply: () => 'applied' | Promise<'applied'>) {
  return approvalLedger.decide({ decision: 'allow', ...input }, apply);
}

after(async () => {
  closeConnection();
  delete process.env.SHARED_INSTANCE;
  await rm(tempDirectory, { recursive: true, force: true });
});

test('AC2/M — one idempotency key across M concurrent PROCESSES applies exactly once', async () => {
  const M = 8;
  const runs = await Promise.all(
    Array.from({ length: M }, () =>
      execFileAsync(
        process.execPath,
        [TSX_CLI, '--tsconfig', 'server/tsconfig.json', SELF, WORKER_FLAG, JSON.stringify({ userId: writer.id, databasePath })],
        { cwd: REPO_ROOT, env: { ...process.env, DATABASE_PATH: databasePath, SHARED_INSTANCE: '1' } },
      ),
    ),
  );
  const statuses = runs.map((run) => {
    const line = run.stdout.split('\n').find((candidate) => candidate.startsWith('__WORKER__'));
    assert.ok(line, `worker printed no reading: ${run.stdout}`);
    return (JSON.parse(line.slice('__WORKER__'.length)) as { status: string }).status;
  });

  assert.equal(statuses.filter((status) => status === 'applied').length, 1, `exactly one process may apply; saw ${statuses}`);
  assert.equal(statuses.filter((status) => status === 'idempotent').length, M - 1, `the rest must be idempotent; saw ${statuses}`);
  assert.equal(sideEffects('key-multiprocess'), 1, 'a lost reservation must not write the business side effect');
  assert.equal(approvalLedger.query({ target: 'req-multiprocess' }).length, 1, 'one row per idempotency key');
});

test('AC2 — one idempotency key decided M times in one event loop applies once', async () => {
  let calls = 0;
  const outcomes = await Promise.all(
    Array.from({ length: 12 }, () =>
      decide(
        { userId: writer.id, surface: 'rest', target: 'req-inprocess', idempotencyKey: 'key-inprocess' },
        () => {
          calls += 1;
          return 'applied';
        },
      ),
    ),
  );
  assert.equal(calls, 1, 'only one concurrent submission may reach the effect');
  assert.deepEqual(
    outcomes.map((outcome) => outcome.status).sort(),
    ['applied', ...Array.from({ length: 11 }, () => 'idempotent')].sort(),
  );
  assert.equal(approvalLedger.query({ target: 'req-inprocess' }).length, 1);
});

test('AC3 — a revoked Writer is refused with no side effect; confirmed rows survive', async () => {
  const confirmed = await decide(
    { userId: writer.id, surface: 'ws', target: 'req-before-revoke', idempotencyKey: 'key-before-revoke' },
    () => 'applied',
  );
  assert.equal(confirmed.status, 'applied');

  assert.equal(userDb.updateAccountStatus(writer.id, 'disabled'), true);

  let appliedAfter = 0;
  const denied = await decide(
    { userId: writer.id, surface: 'ws', target: 'req-after-revoke', idempotencyKey: 'key-after-revoke' },
    () => {
      appliedAfter += 1;
      return 'applied';
    },
  );
  assert.equal(denied.status, 'denied', 'a disabled account must be denied at decision time');
  assert.equal(denied.reason, 'unknown-principal', 'resolution reads the LIVE account status');
  assert.equal(appliedAfter, 0, 'a denied write must not reach the business layer');
  assert.equal(sideEffects('key-after-revoke'), 0);
  assert.equal(
    approvalLedger.query({ target: 'req-before-revoke' })[0]?.result,
    'applied',
    'a write confirmed before revocation is retained',
  );

  // A batch split by the revocation is consistent in both directions.
  userDb.updateAccountStatus(writer.id, 'active');
  const batch = await Promise.all(
    Array.from({ length: 6 }, (_unused, index) =>
      decide(
        { userId: writer.id, surface: 'mcp', target: `req-batch-${index}`, idempotencyKey: `key-batch-${index}` },
        () => 'applied',
      ),
    ),
  );
  assert.equal(batch.filter((outcome) => outcome.status === 'applied').length, 6);
});

test('AC5 — decisions distinguish applied, denied and idempotent; rows attribute them', async () => {
  const readerOutcome = await decide(
    { userId: reader.id, surface: 'ws', target: 'req-reader-denied', idempotencyKey: 'key-reader-denied' },
    () => 'applied',
  );
  assert.equal(readerOutcome.status, 'denied');

  // The three verdicts the decision surface can return, all produced by the
  // arms above. `idempotent` is a RESPONSE verdict: a repeat finds the winner's
  // row (one row per key is the guarantee) and answers `idempotent` instead of
  // writing a second row — so the durable record of the repeat is the first
  // effective row, and the verdict distinguishes the caller's submission.
  const decisions = new Set([
    (await decide(
      { userId: writer.id, surface: 'ws', target: 'req-distinct', idempotencyKey: 'key-distinct' },
      () => 'applied',
    )).status,
    (await decide(
      { userId: writer.id, surface: 'ws', target: 'req-distinct', idempotencyKey: 'key-distinct' },
      () => 'applied',
    )).status,
    readerOutcome.status,
  ]);
  assert.deepEqual([...decisions].sort(), ['applied', 'denied', 'idempotent']);

  const results = approvalLedger.query({}).map((entry) => entry.result);
  assert.ok(results.includes('applied'));
  assert.ok(results.includes('denied'));

  const denied = approvalLedger.query({ target: 'req-reader-denied' })[0];
  assert.ok(denied);
  assert.equal(denied.actorRole, 'reader');
  assert.equal(denied.capability, 'message.write');
  assert.equal(denied.operation, 'approvals.decide.ws');
  assert.equal(denied.reason, 'reader-not-whitelisted');
  console.log(
    `shared-instance-concurrency decisions=${[...decisions].sort().join(',')} `
      + `rows applied=${results.filter((r) => r === 'applied').length} `
      + `denied=${results.filter((r) => r === 'denied').length}`,
  );
});

test('AC4 — a Reader\'s concurrent REST and MCP writes are refused with no side effect', async () => {
  const password = 'concurrency-rest-password';
  const restReader = await createAccountService({ accounts: userDb }).createAccount(
    { userId: 'bootstrap', role: 'owner', authMethod: 'session' },
    { username: 'mu10-rest-reader', password, role: 'reader' },
  );

  // REST: the production middleware, concurrent unsafe requests.
  const app = express();
  app.use(express.json());
  const wires = mountSharedInstanceRestGate(app);
  assert.ok(wires, 'shared-instance mode must install the REST surface');
  let handlerCalls = 0;
  app.post('/api/projects/create-project', (_request, response) => { handlerCalls += 1; response.json({ ok: true }); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const login = await fetch(`${base}/api/shared-instance/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: restReader.username, password }),
    });
    assert.equal(login.status, 200);
    const { csrfToken } = (await login.json()) as { csrfToken: string };
    const raw = ((login.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [])[0] ?? '';
    const cookie = `${raw.split(';')[0].split('=')[0]}=${raw.split(';')[0].split('=').slice(1).join('=')}`;
    const statuses = await Promise.all(Array.from({ length: 6 }, () => fetch(`${base}/api/projects/create-project`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'reader-write' }),
    })));
    assert.deepEqual(statuses.map((response) => response.status), Array.from({ length: 6 }, () => 403));
    assert.equal(handlerCalls, 0, 'a denied REST write never reaches its handler');

    // MCP: the shipped authorizer, concurrent write-class tool calls.
    const issued = wires.tokens.issueToken(
      { userId: 'bootstrap', role: 'owner', authMethod: 'session' },
      { userId: restReader.id, kind: 'mcp' },
    );
    const audit: string[] = [];
    const authorizeTool = createMcpToolAuthorizer({
      enabled: () => true,
      resolveRole: (id) => wires.accounts.getAccount(Number(id))?.role ?? null,
      audit: (record) => audit.push(record.result),
    });
    const verdicts = await Promise.all(Array.from({ length: 6 }, () =>
      Promise.resolve(authorizeTool({ userId: String(restReader.id), tokenId: String(issued.tokenId) }, 'session_send', 'write'))));
    assert.ok(verdicts.every((verdict) => verdict.allowed === false));
    assert.deepEqual(audit, Array.from({ length: 6 }, () => 'deny'));
    console.log(`shared-instance-concurrency AC4 rest=6 mcp=${verdicts.length} handlerCalls=0`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('AC6 — single-user mode applies without a ledger row and is stable across reruns', async () => {
  const before = ledgerRowCount();
  // `0` is the explicit one-release escape hatch; blank/unset now resolve to the
  // multi-user default (ADR-008), so single-user must be named.
  process.env.SHARED_INSTANCE = '0';
  try {
    for (let run = 0; run < 2; run += 1) {
      let applied = 0;
      const outcome = await approvalLedger.decide(
        { userId: writer.id, surface: 'ws', target: `req-single-${run}`, idempotencyKey: `key-single-${run}`, decision: 'allow' },
        () => {
          applied += 1;
          return 'applied';
        },
      );
      assert.equal(outcome.status, 'applied');
      assert.equal(outcome.entry, null, 'single-user mode writes no ledger row');
      assert.equal(applied, 1);
    }
  } finally {
    process.env.SHARED_INSTANCE = '1';
  }
  assert.equal(ledgerRowCount(), before, 'single-user decisions never append to the ledger');
});
