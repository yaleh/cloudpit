#!/usr/bin/env node
// @ts-nocheck -- the probe drives the SHIPPED server composition through tsx, so its
// module graph is the server's TypeScript, not this file's; typing it here would
// re-derive those signatures in JSDoc without adding a reading. Runtime behaviour is
// pinned by the four groups in the sibling criterion
// (server/modules/auth/tests/shared-instance-writer.test.ts).
/**
 * writer-role-probe.mjs — AC (GOAL-067 / AC-534) executable Writer/Owner matrix.
 *
 * Runs the SHIPPED shared-instance composition over an isolated, real database and
 * port: the production REST wiring (`mountSharedInstanceRestGate`), the shipped
 * WebSocket upgrade check + chat dispatcher, and the shipped MCP tool authorizer.
 * It reads what a Writer may still do, what four Owner-only account-management
 * actions refuse to a Writer (with no side effect), what the same four actions do
 * for an Owner (positive control), and that single-user mode has no role gate.
 *
 * Usage:
 *   node scripts/shared-instance/writer-role-probe.mjs [--json] [--fixture-allow=<op>]
 *
 *   --json              print the reading object as one JSON line on stdout
 *   --fixture-allow=op  NEGATIVE CONTROL: swap the WS decision seam for a fixture
 *                       that temporarily ALLOWS Writer `op` (e.g. role.elevate).
 *                       The probe must then exit 1 and name that op; the shipped
 *                       matrix (no flag) must exit 0.
 *
 * Exit codes: 0 = every reading held; 1 = at least one violation (named on stderr
 * and in `violations`); 2 = environment/usage error.
 */

import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { register } from 'tsx/esm/api';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), '../..');
/** Loads a SHIPPED module by absolute file URL, so tsc never folds it into this file's program. */
const load = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href);
const ARGS = process.argv.slice(2);
const JSON_MODE = ARGS.includes('--json');
const FIXTURE_ALLOW = (ARGS.find((arg) => arg.startsWith('--fixture-allow=')) ?? '').split('=')[1] || null;

// The modules log their boot on stdout; --json must stay parseable, so the probe
// silences it before the first import and writes its own reading at the end.
const emit = (text) => process.stdout.write(text);
console.log = () => {};
console.info = () => {};

process.env.NODE_ENV = 'test';
process.env.SHARED_INSTANCE = '1';
process.env.SHARED_INSTANCE_SESSION_SECRET = 'writer-role-probe-session-secret';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'writer-role-probe-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'probe.db');

register({ tsconfig: path.join(ROOT, 'server/tsconfig.json') });

const { closeConnection, initializeDatabase } = await load('server/modules/database/index.js');
await initializeDatabase();
const { mountSharedInstanceRestGate } = await load('server/modules/auth/shared-instance-rest-wiring.js');
const { authorize } = await load('server/modules/auth/shared-instance/gate.js');
const { createMcpToolAuthorizer } = await load('server/modules/auth/shared-instance/mcp-gate.js');
const { createWebSocketAuthorizer, createWsGate, SHARED_SESSION_COOKIE } = await load('server/modules/auth/index.js');
const { handleChatConnection } = await load('server/modules/websocket/index.js');
const express = (await import('express')).default;
const { WebSocket, WebSocketServer } = await import('ws');

const BOOTSTRAP = { userId: 'bootstrap', role: 'owner', authMethod: 'session' };
const PASSWORD = 'writer-role-probe-password';
const violations = [];
const transports = new Set();

function violation(op, message) {
  violations.push({ op, message });
  process.stderr.write(`FAIL ${op}: ${message}\n`);
}

function buildSha() {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/** One isolated server: a real REST app over the shipped wiring + a real WS server. */
async function createHarness({ sharedInstance, authorizeOverride } = {}) {
  const control = { send: 0 };
  const handlers = {};
  const app = express();
  app.use(express.json());
  const wires = sharedInstance ? mountSharedInstanceRestGate(app) : null;
  if (sharedInstance) {
    for (const [route, name] of [
      ['/api/projects', 'project.list'],
      ['/api/projects/p1/taskmaster', 'project.detail'],
      ['/api/projects/p1/sessions', 'session.list'],
      ['/api/providers/sessions/s1/messages', 'history.read'],
    ]) {
      app.get(route, (_request, response) => {
        handlers[name] = (handlers[name] ?? 0) + 1;
        response.json({ success: true, handler: name });
      });
    }
  }
  app.use((error, _request, response, _next) => {
    response.status(error?.statusCode ?? 500).json({ success: false, error: { code: error?.code ?? 'INTERNAL_ERROR', message: error?.message ?? 'error' } });
  });

  const restServer = app.listen(0, '127.0.0.1');
  await once(restServer, 'listening');
  const base = `http://127.0.0.1:${restServer.address().port}`;

  const upgradeAuthorizer = sharedInstance
    ? createWebSocketAuthorizer({ sessions: wires.sessions, tokens: wires.tokens })
    : null;
  const gate = sharedInstance
    ? createWsGate({
        resolvePrincipal: upgradeAuthorizer,
        authorize: authorizeOverride ?? authorize,
        registerConnection: (userId, close) => wires.accounts.registerConnection(Number(userId), close),
      })
    : null;
  const dependencies = {
    ...(sharedInstance ? { sharedInstance: gate } : {}),
    runtime: { hasRuntime: () => true, run: async () => {}, abort: async () => false, cancelQueuedInput: async () => 'unknown', resolveToolApproval: () => {}, getPendingApprovalsForSession: () => [] },
    control: {
      send: async () => {
        control.send += 1;
        return { ok: true, runId: 'probe-run', queued: false, queuedMessageUuid: null, completion: Promise.resolve({ started: true, error: null }) };
      },
      abort: async () => ({ ok: true, aborted: true }),
      cancelQueued: async () => 'withdrawn',
    },
  };
  const wsHttp = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  wsHttp.on('upgrade', (request, socket, head) => {
    try {
      wss.handleUpgrade(request, socket, head, (ws) => handleChatConnection(ws, request, dependencies));
    } catch (error) {
      process.stderr.write(`upgrade handler failed: ${error?.stack ?? error}\n`);
      socket.destroy();
    }
  });
  wsHttp.listen(0, '127.0.0.1');
  await once(wsHttp, 'listening');

  return {
    base,
    port: wsHttp.address().port,
    restPort: restServer.address().port,
    wires,
    gate,
    control,
    handlers,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      await Promise.all([
        new Promise((resolve) => restServer.close(() => resolve())),
        new Promise((resolve) => wsHttp.close(() => resolve())),
      ]);
    },
  };
}

function connect(port, cookie) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, cookie ? { headers: { cookie } } : {});
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextFrame(ws, timeoutMs = 4_000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      resolve(null);
    }, timeoutMs);
    const onMessage = (raw) => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(JSON.parse(String(raw)));
    };
    ws.on('message', onMessage);
  });
}

async function login(base, username) {
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  const body = await response.json();
  const raw = response.headers.getSetCookie?.()[0] ?? '';
  const cookie = `${SHARED_SESSION_COOKIE}=${raw.split(';')[0].split('=').slice(1).join('=')}`;
  return { status: response.status, cookie, csrf: body.csrfToken, body };
}

function csrfHeaders(session, withCsrf) {
  return withCsrf ? { cookie: session.cookie, 'x-csrf-token': session.csrf } : { cookie: session.cookie };
}

/** The four Owner-only operations, with the contract operation each consumes. */
const ADMIN_OPS = [
  { op: 'account.create', contract: 'accounts.create', method: 'POST', path: () => '/api/shared-instance/accounts', body: () => JSON.stringify({ username: 'writer-made', password: 'writer-made-password', role: 'owner' }), ws: 'accounts.create' },
  { op: 'role.elevate', contract: 'accounts.update-role', method: 'PATCH', path: (target) => `/api/shared-instance/accounts/${target}/role`, body: () => JSON.stringify({ role: 'owner' }), ws: 'accounts.update-role' },
  { op: 'account.disable', contract: 'accounts.disable', method: 'POST', path: (target) => `/api/shared-instance/accounts/${target}/status`, body: () => JSON.stringify({ status: 'disabled' }), ws: 'accounts.disable' },
  { op: 'token.revoke', contract: 'accounts.revoke', method: 'DELETE', path: (_target, tokenId) => `/api/shared-instance/tokens/${tokenId}`, body: () => '{}', ws: 'accounts.revoke' },
];

async function main() {
  const build = buildSha();
  const harness = await createHarness({
    sharedInstance: true,
    ...(FIXTURE_ALLOW ? {
      // NEGATIVE CONTROL: a fixture matrix that grants the Writer one Owner capability.
      authorizeOverride: (principal, request) => {
        const decision = authorize(principal, request);
        if (request?.operation === 'accounts.update-role' && principal?.role === 'writer') {
          return { ...decision, allowed: true, reason: 'allowed' };
        }
        return decision;
      },
    } : {}),
  });
  const wires = harness.wires;

  for (const role of ['owner', 'writer', 'reader']) {
    await wires.accounts.createAccount(BOOTSTRAP, { username: role, password: PASSWORD, role });
  }
  const accounts = Object.fromEntries(wires.accounts.listAccounts(BOOTSTRAP).map((account) => [account.username, account]));
  const target = accounts.reader;
  const writer = await login(harness.base, 'writer');
  const owner = await login(harness.base, 'owner');

  // ---- Writer retains the existing project/session/message surface ----------
  const writerOps = [];
  for (const [route, name] of [
    ['/api/projects', 'project.list'],
    ['/api/projects/p1/taskmaster', 'project.detail'],
    ['/api/projects/p1/sessions', 'session.list'],
    ['/api/providers/sessions/s1/messages', 'history.read'],
  ]) {
    const before = harness.handlers[name] ?? 0;
    const response = await fetch(`${harness.base}${route}`, { headers: { cookie: writer.cookie } });
    const ok = response.status === 200 && (harness.handlers[name] ?? 0) === before + 1;
    if (!ok) violation(name, `Writer ${route} answered ${response.status}`);
    transports.add('rest');
    writerOps.push({ op: name, transport: 'rest', method: 'GET', path: route, httpStatus: response.status, handlerReached: (harness.handlers[name] ?? 0) === before + 1, decision: ok ? 'allow' : 'deny', status: ok ? 'ok' : 'denied' });
  }

  const writerSocket = await connect(harness.port, writer.cookie);
  const ack = nextFrame(writerSocket);
  writerSocket.send(JSON.stringify({ type: 'chat.send', sessionId: 's1', content: 'hello', deliveryId: 'probe-delivery' }));
  const accepted = await ack;
  const wsSendOk = accepted?.kind === 'chat.send.accepted' && harness.control.send === 1;
  if (!wsSendOk) violation('message.send', 'Writer chat.send did not reach the control service');
  transports.add('ws');
  writerOps.push({ op: 'message.send', transport: 'ws', method: 'chat.send', ack: accepted?.kind ?? null, decision: wsSendOk ? 'allow' : 'deny', status: wsSendOk ? 'ok' : 'denied' });
  writerSocket.close();
  await once(writerSocket, 'close');

  const issuedForWriter = wires.tokens.issueToken(BOOTSTRAP, { userId: accounts.writer.id, kind: 'mcp' });
  const mcpAuthorizer = createMcpToolAuthorizer({
    enabled: () => true,
    resolveRole: (userId) => wires.accounts.getAccount(Number(userId))?.role ?? null,
  });
  const mcpVerdict = mcpAuthorizer({ userId: String(accounts.writer.id), tokenId: String(issuedForWriter.tokenId) }, 'session_read', 'read');
  if (!mcpVerdict.allowed) violation('mcp.read', `Writer MCP read tool denied (${mcpVerdict.reason})`);
  transports.add('mcp');
  writerOps.push({ op: 'mcp.read', transport: 'mcp', method: 'mcp.tool.read', tool: 'session_read', decision: mcpVerdict.allowed ? 'allow' : 'deny', reason: mcpVerdict.reason, status: mcpVerdict.allowed ? 'ok' : 'denied' });

  // ---- Writer is refused every Owner account action, with no side effect ----
  const minted = wires.tokens.issueToken(BOOTSTRAP, { userId: target.id, kind: 'cli' });
  const adminOps = [];
  const adminSocket = await connect(harness.port, writer.cookie);
  for (const entry of ADMIN_OPS) {
    const snapshot = () => ({
      accountCount: wires.accounts.listAccounts(BOOTSTRAP).length,
      role: wires.accounts.getAccount(target.id)?.role ?? null,
      status: wires.accounts.getAccount(target.id)?.status ?? null,
      tokenValid: wires.tokens.resolve(minted.token) !== null,
    });
    const beforeState = snapshot();
    const response = await fetch(`${harness.base}${entry.path(target.id, minted.tokenId)}`, {
      method: entry.method,
      headers: { ...csrfHeaders(writer, true), 'content-type': 'application/json' },
      body: entry.body(),
    });
    const code = (await response.json())?.error?.code ?? null;

    const ws = nextFrame(adminSocket);
    adminSocket.send(JSON.stringify({ type: entry.ws, userId: String(target.id) }));
    await ws;
    const record = harness.gate.records().filter((row) => row.entryId === `ws-message:${entry.ws}`).at(-1);
    const gateReason = authorize({ userId: String(accounts.writer.id), role: 'writer', authMethod: 'session' }, { operation: entry.contract }).reason;

    const afterState = snapshot();
    const sideEffect = JSON.stringify(beforeState) !== JSON.stringify(afterState);
    const restDenied = response.status === 403 && code === 'SHARED_INSTANCE_FORBIDDEN';
    const wsDenied = record?.allowed === false;
    const status = restDenied && wsDenied && !sideEffect ? 'denied' : 'allowed';
    if (status !== 'denied') violation(entry.op, `Writer ${entry.op} was not fully refused (rest=${response.status}, wsAllowed=${record?.allowed}, sideEffect=${sideEffect})`);
    transports.add('rest');
    transports.add('ws');
    adminOps.push({
      op: entry.op,
      contract: entry.contract,
      status,
      sideEffect,
      readings: [
        { transport: 'rest', method: entry.method, path: entry.path(target.id, minted.tokenId), httpStatus: response.status, code, decision: restDenied ? 'deny' : 'allow', reason: gateReason },
        { transport: 'ws', method: entry.ws, decision: record?.allowed ? 'allow' : 'deny', reason: record?.reason ?? null },
      ],
    });
  }
  adminSocket.close();
  await once(adminSocket, 'close');

  const afterAdmin = {
    accountCount: wires.accounts.listAccounts(BOOTSTRAP).length,
    role: wires.accounts.getAccount(target.id)?.role ?? null,
    status: wires.accounts.getAccount(target.id)?.status ?? null,
    tokenValid: wires.tokens.resolve(minted.token) !== null,
  };
  if (afterAdmin.accountCount !== 3 || afterAdmin.role !== 'reader' || afterAdmin.status !== 'active' || afterAdmin.tokenValid !== true) {
    violation('writer-admin-side-effect', `state drifted: ${JSON.stringify(afterAdmin)}`);
  }

  // ---- Owner positive control: the same four actions succeed and change state ----
  const created = await fetch(`${harness.base}/api/shared-instance/accounts`, {
    method: 'POST',
    headers: { ...csrfHeaders(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'owner-made', password: 'owner-made-password', role: 'reader' }),
  });
  const createdAccount = (await created.json())?.account;
  const ownerOps = [{ op: 'account.create', httpStatus: created.status, decision: created.status === 201 ? 'allow' : 'deny', observed: createdAccount?.role ?? null }];

  const elevated = await fetch(`${harness.base}/api/shared-instance/accounts/${createdAccount.id}/role`, {
    method: 'PATCH',
    headers: { ...csrfHeaders(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'writer' }),
  });
  ownerOps.push({ op: 'role.elevate', httpStatus: elevated.status, decision: elevated.status === 200 ? 'allow' : 'deny', observed: wires.accounts.getAccount(createdAccount.id)?.role ?? null });

  const disabled = await fetch(`${harness.base}/api/shared-instance/accounts/${createdAccount.id}/status`, {
    method: 'POST',
    headers: { ...csrfHeaders(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'disabled' }),
  });
  ownerOps.push({ op: 'account.disable', httpStatus: disabled.status, decision: disabled.status === 200 ? 'allow' : 'deny', observed: wires.accounts.getAccount(createdAccount.id)?.status ?? null });

  await fetch(`${harness.base}/api/shared-instance/accounts/${createdAccount.id}/status`, {
    method: 'POST',
    headers: { ...csrfHeaders(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'active' }),
  });
  const ownerToken = wires.tokens.issueToken(BOOTSTRAP, { userId: createdAccount.id, kind: 'cli' });
  const revoked = await fetch(`${harness.base}/api/shared-instance/tokens/${ownerToken.tokenId}`, { method: 'DELETE', headers: csrfHeaders(owner, true) });
  ownerOps.push({ op: 'token.revoke', httpStatus: revoked.status, decision: revoked.status === 200 ? 'allow' : 'deny', observed: wires.tokens.resolve(ownerToken.token) === null ? 'revoked' : 'valid' });

  for (const reading of ownerOps) {
    const expected = { 'account.create': 'reader', 'role.elevate': 'writer', 'account.disable': 'disabled', 'token.revoke': 'revoked' }[reading.op];
    if (reading.httpStatus >= 300 || reading.observed !== expected) {
      violation(reading.op, `Owner positive control failed (http=${reading.httpStatus}, observed=${reading.observed})`);
    }
  }

  await harness.close();

  // ---- Single-user mode: the same existing operations, no role gate ----------
  const previousMode = process.env.SHARED_INSTANCE;
  process.env.SHARED_INSTANCE = '0';
  const singleUserOps = [];
  try {
    const legacy = await createHarness({ sharedInstance: false });
    const plain = express();
    let reached = 0;
    plain.get('/api/projects', (_request, response) => {
      reached += 1;
      response.json({ success: true });
    });
    const listener = plain.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const response = await fetch(`http://127.0.0.1:${listener.address().port}/api/projects`);
    if (response.status !== 200 || reached !== 1) violation('single-user.project.list', `single-user GET answered ${response.status}`);
    singleUserOps.push({ op: 'project.list', transport: 'rest', httpStatus: response.status, decision: response.status === 200 ? 'allow' : 'deny', status: response.status === 200 ? 'ok' : 'denied' });
    await new Promise((resolve) => listener.close(() => resolve()));

    const legacySocket = await connect(legacy.port);
    const legacyAck = nextFrame(legacySocket);
    legacySocket.send(JSON.stringify({ type: 'chat.send', sessionId: 'legacy-session', content: 'hi', deliveryId: 'legacy-delivery' }));
    const legacyAccepted = await legacyAck;
    const singleSendOk = legacyAccepted?.kind === 'chat.send.accepted';
    if (!singleSendOk) violation('single-user.message.send', 'single-user chat.send did not reach the control service');
    singleUserOps.push({ op: 'message.send', transport: 'ws', ack: legacyAccepted?.kind ?? null, decision: singleSendOk ? 'allow' : 'deny', status: singleSendOk ? 'ok' : 'denied' });
    legacySocket.close();
    await once(legacySocket, 'close');

    const singleUserAuthorizer = createMcpToolAuthorizer({
      enabled: () => false,
      resolveRole: () => {
        throw new Error('single-user mode must not consult the account directory');
      },
    });
    const singleVerdict = singleUserAuthorizer({ userId: '7', tokenId: '70' }, 'session_read', 'read');
    if (!singleVerdict.allowed) violation('single-user.mcp.read', 'single-user MCP read was denied');
    singleUserOps.push({ op: 'mcp.read', transport: 'mcp', decision: singleVerdict.allowed ? 'allow' : 'deny', status: singleVerdict.allowed ? 'ok' : 'denied' });
    await legacy.close();
  } finally {
    if (previousMode === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = previousMode;
  }

  const reading = {
    probe: 'shared-instance-writer-probe',
    goalAc: 'AC-534',
    buildSha: build,
    server: {
      startCommand: 'node scripts/shared-instance/writer-role-probe.mjs --json',
      runner: 'tsx register (server/tsconfig.json)',
      mode: 'shared-instance',
      restUrl: harness.base,
      restPort: harness.restPort,
      wsUrl: `ws://127.0.0.1:${harness.port}/ws`,
      wsPort: harness.port,
      databasePath: process.env.DATABASE_PATH,
    },
    accounts: Object.fromEntries(Object.entries(accounts).map(([name, account]) => [name, { id: account.id, role: account.role }])),
    transports: [...transports].sort(),
    writerOps,
    adminOps,
    ownerPositiveControl: ownerOps,
    singleUser: singleUserOps,
    fixture: FIXTURE_ALLOW ? { allow: FIXTURE_ALLOW } : null,
    violations,
    ok: violations.length === 0,
  };

  if (JSON_MODE) emit(`${JSON.stringify(reading)}\n`);
  else emit(`${JSON.stringify(reading, null, 2)}\n`);
  return violations.length === 0 ? 0 : 1;
}

let exitCode = 2;
try {
  exitCode = await main();
} catch (error) {
  process.stderr.write(`writer-role-probe: ${error instanceof Error ? error.stack : String(error)}\n`);
} finally {
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
}
process.exit(exitCode);
