/**
 * AC (GOAL-067 / AC-534): the Writer role's capability matrix.
 *
 * The three roles share ONE gate (`shared-instance/gate.ts`) over ONE contract
 * table (`shared-instance/contract.ts`). This criterion pins the AC-534 face of
 * that matrix on the shipped adapters: a Writer keeps every project / session /
 * message operation the single-user product already had, and is refused all four
 * Owner-only account-management actions with no side effect; the same four
 * actions succeed for an Owner (positive control); and with the mode off no role
 * gate exists at all.
 *
 * The surface is the real composition, not a fake: an Express app over a real
 * temp SQLite database mounts the production wiring
 * (`mountSharedInstanceRestGate`), a real `ws` server runs the shipped upgrade
 * check and chat dispatcher, and the MCP decision comes from the shipped
 * authorizer over a real token.
 *
 * Groups (the AC names them):
 *   · writer-retains-existing-ops
 *   · writer-denied-account-admin
 *   · owner-positive-control
 *   · single-user-no-role-gate
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

process.env.NODE_ENV = 'test';
process.env.SHARED_INSTANCE = '1';
process.env.SHARED_INSTANCE_SESSION_SECRET = 'shared-instance-writer-criterion-secret';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-writer-matrix-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'writer-matrix.db');

const { closeConnection, initializeDatabase } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { mountSharedInstanceRestGate } = await import('../shared-instance-rest-wiring.js');
const { authorize } = await import('../shared-instance/gate.js');
const { createWebSocketAuthorizer, createWsGate, SHARED_SESSION_COOKIE } = await import('@/modules/auth/index.js');
const { createMcpToolAuthorizer } = await import('../shared-instance/mcp-gate.js');
const { handleChatConnection } = await import('@/modules/websocket/index.js');

const BOOTSTRAP = { userId: 'bootstrap', role: 'owner' as const, authMethod: 'session' as const };
const PASSWORD = 'writer-role-matrix-password';

// --------------------------------------------------------------- REST app ----
const handlers: Record<string, number> = {};
const app = express();
app.use(express.json());
const wires = mountSharedInstanceRestGate(app);
assert.ok(wires !== null, 'shared-instance mode must install the REST surface');

function mount(method: 'get' | 'post' | 'put' | 'patch' | 'delete', route: string, name: string): void {
  const register = app[method] as unknown as (
    path: string,
    handler: (request: ExpressRequest, response: ExpressResponse) => void,
  ) => void;
  register.call(app, route, (_request, response) => {
    handlers[name] = (handlers[name] ?? 0) + 1;
    response.json({ success: true, handler: name });
  });
}

mount('get', '/api/projects', 'project.list');
mount('get', '/api/projects/p1/taskmaster', 'project.detail');
mount('get', '/api/projects/p1/sessions', 'session.list');
mount('get', '/api/providers/sessions/s1/messages', 'history.read');
mount('get', '/api/session-hosts', 'session-hosts.list');
mount('get', '/api/session-hosts/probe', 'session-hosts.show');
mount('post', '/api/session-hosts/probe/start', 'session-hosts.start');
mount('post', '/api/session-hosts/probe/close', 'session-hosts.close');
// The active shared-instance UI surface from gap-shared-instance-ui-rest-access: reads
// are browse metadata; the draft save and view-event batch are the Writer's narrow writes.
mount('get', '/api/plugins', 'plugins.list');
mount('get', '/api/taskmaster/installation-status', 'taskmaster.installation');
mount('get', '/api/browser-use/settings', 'browser-use.settings');
mount('get', '/api/voice/config', 'voice.config');
mount('get', '/api/voice/runtime-config', 'voice.runtime-config');
mount('get', '/api/voice/health', 'voice.health');
mount('get', '/api/scheduled-messages', 'scheduled-messages.list');
mount('get', '/api/user/drafts', 'drafts.list');
mount('put', '/api/user/drafts', 'drafts.save');
mount('post', '/api/observation/view-events', 'observation.view-events');
// The residual routes gap-shared-instance-ui-rest-routes-observed-denials classifies:
// two browse reads and the caller's own notification-preference save / draft delete.
mount('get', '/api/taskmaster/mcp-status', 'taskmaster.mcp-status');
mount('get', '/api/taskmaster/tasks/probe', 'taskmaster.tasks');
mount('get', '/api/settings/notification-preferences', 'notification-preferences.read');
mount('put', '/api/settings/notification-preferences', 'notification-preferences.write');
mount('delete', '/api/user/drafts', 'drafts.delete');
app.use((error: unknown, _request: ExpressRequest, response: ExpressResponse, _next: NextFunction) => {
  if (error instanceof AppError) {
    response.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  response.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
});
const restServer = app.listen(0, '127.0.0.1');
await once(restServer, 'listening');
const base = `http://127.0.0.1:${(restServer.address() as AddressInfo).port}`;

// --------------------------------------------------------------- accounts ----
for (const role of ['owner', 'writer', 'reader'] as const) {
  await wires.accounts.createAccount(BOOTSTRAP, { username: role, password: PASSWORD, role });
}

// ----------------------------------------------------------------- WS app ----
const calls = { controlSend: 0 };
const upgradeAuthorizer = createWebSocketAuthorizer({ sessions: wires.sessions, tokens: wires.tokens });
const gate = createWsGate({
  resolvePrincipal: upgradeAuthorizer,
  registerConnection: (userId, close) => wires.accounts.registerConnection(Number(userId), close),
});
const wsDependencies = {
  sharedInstance: gate,
  runtime: {
    hasRuntime: () => true,
    run: async () => {},
    abort: async () => false,
    cancelQueuedInput: async () => 'unknown',
    resolveToolApproval: () => {},
    getPendingApprovalsForSession: () => [],
  },
  control: {
    send: async () => {
      calls.controlSend += 1;
      return { ok: true, runId: 'writer-run', queued: false, queuedMessageUuid: null, completion: Promise.resolve({ started: true, error: null }) };
    },
    abort: async () => ({ ok: true, aborted: true }),
    cancelQueued: async () => 'withdrawn',
  },
};
const wsHttpServer = http.createServer();
const wss = new WebSocketServer({ noServer: true });
wsHttpServer.on('upgrade', (request, socket, head) => {
  wss.handleUpgrade(request, socket, head, (ws) => {
    handleChatConnection(ws, request as never, wsDependencies as never);
  });
});
wsHttpServer.listen(0, '127.0.0.1');
await once(wsHttpServer, 'listening');
const wsPort = (wsHttpServer.address() as AddressInfo).port;

after(async () => {
  for (const client of wss.clients) client.terminate();
  wss.close();
  await Promise.all([
    new Promise<void>((resolve) => restServer.close(() => resolve())),
    new Promise<void>((resolve) => wsHttpServer.close(() => resolve())),
  ]);
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

type Session = { id: number; cookie: string; csrf: string };

async function login(username: string): Promise<Session> {
  const account = wires!.accounts.listAccounts(BOOTSTRAP).find((entry) => entry.username === username);
  assert.ok(account !== undefined, `${username} must exist`);
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  assert.equal(response.status, 200, `${username} must be able to log in`);
  const body = (await response.json()) as { csrfToken: string };
  const raw = ((response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [])[0] ?? '';
  const cookie = `${SHARED_SESSION_COOKIE}=${raw.split(';')[0].split('=').slice(1).join('=')}`;
  return { id: account.id, cookie, csrf: body.csrfToken };
}

function headersOf(session: Session, withCsrf: boolean): Record<string, string> {
  return withCsrf ? { cookie: session.cookie, 'x-csrf-token': session.csrf } : { cookie: session.cookie };
}

function connect(cookie?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws`, cookie ? { headers: { cookie } } : {});
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextFrame(ws: WebSocket, predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('timed out waiting for a websocket frame'));
    }, 4_000);
    const onMessage = (raw: unknown): void => {
      const frame = JSON.parse(String(raw)) as Record<string, unknown>;
      if (predicate(frame)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(frame);
      }
    };
    ws.on('message', onMessage);
  });
}

test('writer-retains-existing-ops: REST browse, WS send ack, MCP read tool', async () => {
  const writer = await login('writer');
  for (const [route, name] of [
    ['/api/projects', 'project.list'],
    ['/api/projects/p1/taskmaster', 'project.detail'],
    ['/api/projects/p1/sessions', 'session.list'],
    ['/api/providers/sessions/s1/messages', 'history.read'],
  ] as const) {
    const before = handlers[name] ?? 0;
    const response = await fetch(`${base}${route}`, { headers: headersOf(writer, false) });
    assert.equal(response.status, 200, `Writer GET ${route} must be allowed`);
    assert.equal(((await response.json()) as { handler: string }).handler, name);
    assert.equal(handlers[name], before + 1, `${route} must reach its handler`);
  }

  const ws = await connect(writer.cookie);
  const accepted = nextFrame(ws, (frame) => frame.kind === 'chat.send.accepted' && frame.deliveryId === 'writer-delivery');
  ws.send(JSON.stringify({ type: 'chat.send', sessionId: 's1', content: 'hello', deliveryId: 'writer-delivery' }));
  assert.equal((await accepted).runId, 'writer-run');
  assert.equal(calls.controlSend, 1, 'a Writer chat.send must reach the control service');
  ws.close();
  await once(ws, 'close');

  const issued = wires.tokens.issueToken(BOOTSTRAP, { userId: writer.id, kind: 'mcp' });
  const authorizeTool = createMcpToolAuthorizer({
    enabled: () => true,
    resolveRole: (userId) => wires.accounts.getAccount(Number(userId))?.role ?? null,
  });
  const verdict = authorizeTool({ userId: String(writer.id), tokenId: String(issued.tokenId) }, 'session_read', 'read');
  assert.equal(verdict.allowed, true, 'a Writer must keep the MCP read tool');
  assert.equal(verdict.role, 'writer');
  assert.equal(verdict.capability, 'metadata.read');
});

test('writer-retains-existing-ops: session-hosts start/close for Writer/Owner, refused for Reader', async () => {
  const writer = await login('writer');
  const owner = await login('owner');
  const reader = await login('reader');

  for (const [route, name] of [
    ['/api/session-hosts/probe/start', 'session-hosts.start'],
    ['/api/session-hosts/probe/close', 'session-hosts.close'],
  ] as const) {
    for (const [label, session] of [['Writer', writer], ['Owner', owner]] as const) {
      const before = handlers[name] ?? 0;
      const response = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { ...headersOf(session, true), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200, `${label} POST ${route} must not be refused by the role gate`);
      assert.equal(handlers[name], before + 1, `${label} POST ${route} must reach its handler`);
    }

    const refused = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { ...headersOf(reader, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(refused.status, 403, `Reader POST ${route} must be refused`);
    assert.equal(
      ((await refused.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_FORBIDDEN',
      `Reader POST ${route} must be a role denial, not an unclassified route`,
    );
  }
});

test('writer-retains-existing-ops: active UI reads are browsable by every role and the narrow writes stay Writer/Owner', async () => {
  const writer = await login('writer');
  const owner = await login('owner');
  const reader = await login('reader');

  for (const [route, name] of [
    ['/api/plugins', 'plugins.list'],
    ['/api/taskmaster/installation-status', 'taskmaster.installation'],
    ['/api/voice/config', 'voice.config'],
    ['/api/voice/runtime-config', 'voice.runtime-config'],
    ['/api/voice/health', 'voice.health'],
    ['/api/scheduled-messages', 'scheduled-messages.list'],
    ['/api/user/drafts', 'drafts.list'],
  ] as const) {
    for (const [label, session] of [['Writer', writer], ['Owner', owner], ['Reader', reader]] as const) {
      const before = handlers[name] ?? 0;
      const response = await fetch(`${base}${route}`, { headers: headersOf(session, false) });
      assert.equal(response.status, 200, `${label} GET ${route} must be allowed`);
      assert.equal(((await response.json()) as { handler: string }).handler, name);
      assert.equal(handlers[name], before + 1, `${route} must reach its handler for a ${label}`);
    }
  }

  // The browser runtime settings read was re-decided as server metadata
  // (gap-shared-instance-app-ui-rest-parity): every role browses it; only the writes
  // stay Owner-only.
  for (const [label, session] of [['Writer', writer], ['Reader', reader]] as const) {
    const before = handlers['browser-use.settings'] ?? 0;
    const allowed = await fetch(`${base}/api/browser-use/settings`, { headers: headersOf(session, false) });
    assert.equal(allowed.status, 200, `${label} GET browser-use settings must be browsable`);
    assert.equal(handlers['browser-use.settings'], before + 1);
  }
  const ownerBrowser = await fetch(`${base}/api/browser-use/settings`, { headers: headersOf(owner, false) });
  assert.equal(ownerBrowser.status, 200, 'Owner GET browser-use settings must be allowed');

  // The draft save stays Writer+; the caller's own view-event batch is personal
  // telemetry, so every role reaches it (gap-shared-instance-app-ui-rest-parity).
  for (const [label, session] of [['Writer', writer], ['Owner', owner]] as const) {
    for (const [method, route, name] of [['PUT', '/api/user/drafts', 'drafts.save']] as const) {
      const before = handlers[name] ?? 0;
      const response = await fetch(`${base}${route}`, {
        method,
        headers: { ...headersOf(session, true), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200, `${label} ${method} ${route} must not be refused by the role gate`);
      assert.equal(handlers[name], before + 1, `${label} ${method} ${route} must reach its handler`);
    }
  }
  const draftsBefore = handlers['drafts.save'] ?? 0;
  const readerDraft = await fetch(`${base}/api/user/drafts`, {
    method: 'PUT',
    headers: { ...headersOf(reader, true), 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(readerDraft.status, 403, 'Reader PUT drafts must be refused');
  assert.equal(
    ((await readerDraft.json()) as { error: { code: string } }).error.code,
    'SHARED_INSTANCE_FORBIDDEN',
    'Reader PUT drafts must be a role denial, not an unclassified route',
  );
  assert.equal(handlers['drafts.save'], draftsBefore, 'Reader PUT drafts must not reach its handler');

  for (const [label, session] of [['Writer', writer], ['Owner', owner], ['Reader', reader]] as const) {
    const before = handlers['observation.view-events'] ?? 0;
    const response = await fetch(`${base}/api/observation/view-events`, {
      method: 'POST',
      headers: { ...headersOf(session, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 200, `${label} POST view-events must be self-service`);
    assert.equal(handlers['observation.view-events'], before + 1, `${label} POST view-events must reach its handler`);
  }
});

test('writer-retains-existing-ops: residual UI reads are browsable and the per-user writes stay Writer/Owner', async () => {
  const writer = await login('writer');
  const owner = await login('owner');
  const reader = await login('reader');

  for (const [route, name] of [
    ['/api/taskmaster/mcp-status', 'taskmaster.mcp-status'],
    ['/api/taskmaster/tasks/probe', 'taskmaster.tasks'],
    ['/api/settings/notification-preferences', 'notification-preferences.read'],
  ] as const) {
    for (const [label, session] of [['Writer', writer], ['Owner', owner], ['Reader', reader]] as const) {
      const before = handlers[name] ?? 0;
      const response = await fetch(`${base}${route}`, { headers: headersOf(session, false) });
      assert.equal(response.status, 200, `${label} GET ${route} must be allowed`);
      assert.equal(((await response.json()) as { handler: string }).handler, name);
      assert.equal(handlers[name], before + 1, `${route} must reach its handler for a ${label}`);
    }
  }

  // The caller's own notification switches are personal self-service for every role
  // (gap-shared-instance-settings-rest-parity); a composer draft delete stays Writer+.
  for (const [label, session] of [['Writer', writer], ['Owner', owner], ['Reader', reader]] as const) {
    const before = handlers['notification-preferences.write'] ?? 0;
    const response = await fetch(`${base}/api/settings/notification-preferences`, {
      method: 'PUT',
      headers: { ...headersOf(session, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 200, `${label} PUT notification preferences must be self-service`);
    assert.equal(handlers['notification-preferences.write'], before + 1, `the ${label} save must reach its handler`);
  }

  for (const [method, route, name] of [
    ['DELETE', '/api/user/drafts', 'drafts.delete'],
  ] as const) {
    for (const [label, session] of [['Writer', writer], ['Owner', owner]] as const) {
      const before = handlers[name] ?? 0;
      const response = await fetch(`${base}${route}`, {
        method,
        headers: { ...headersOf(session, true), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200, `${label} ${method} ${route} must not be refused by the role gate`);
      assert.equal(handlers[name], before + 1, `${label} ${method} ${route} must reach its handler`);
    }

    const before = handlers[name] ?? 0;
    const refused = await fetch(`${base}${route}`, {
      method,
      headers: { ...headersOf(reader, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(refused.status, 403, `Reader ${method} ${route} must be refused`);
    assert.equal(
      ((await refused.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_FORBIDDEN',
      `Reader ${method} ${route} must be a role denial, not an unclassified route`,
    );
    assert.equal(handlers[name], before, `Reader ${method} ${route} must not reach its handler`);
  }
});

test('writer-denied-account-admin: four Owner actions refused over REST and WS, no side effect', async () => {
  const writer = await login('writer');
  const target = await login('reader');
  const minted = wires.tokens.issueToken(BOOTSTRAP, { userId: target.id, kind: 'cli' });
  const accountCount = wires.accounts.listAccounts(BOOTSTRAP).length;
  const before = {
    role: wires.accounts.getAccount(target.id)!.role,
    status: wires.accounts.getAccount(target.id)!.status,
    tokenValid: wires.tokens.resolve(minted.token) !== null,
  };

  const attempts: [('post' | 'patch' | 'delete'), string, string, string][] = [
    ['post', '/api/shared-instance/accounts', 'account.create', JSON.stringify({ username: 'writer-made', password: 'writer-made-password', role: 'owner' })],
    ['patch', `/api/shared-instance/accounts/${target.id}/role`, 'role.elevate', JSON.stringify({ role: 'owner' })],
    ['post', `/api/shared-instance/accounts/${target.id}/status`, 'account.disable', JSON.stringify({ status: 'disabled' })],
    ['delete', `/api/shared-instance/tokens/${minted.tokenId}`, 'token.revoke', '{}'],
  ];
  const operations: Record<string, string> = {
    'account.create': 'accounts.create',
    'role.elevate': 'accounts.update-role',
    'account.disable': 'accounts.disable',
    'token.revoke': 'accounts.revoke',
  };
  for (const [method, route, name, body] of attempts) {
    const response = await fetch(`${base}${route}`, {
      method: method.toUpperCase(),
      headers: { ...headersOf(writer, true), 'content-type': 'application/json' },
      body,
    });
    assert.equal(response.status, 403, `Writer ${name} must be refused`);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');
    const decision = authorize(
      { userId: String(writer.id), role: 'writer', authMethod: 'session' },
      { operation: operations[name] },
    );
    assert.equal(decision.reason, 'capability-not-granted', `${name} must be refused by the capability matrix`);
  }

  const ws = await connect(writer.cookie);
  for (const type of ['accounts.create', 'accounts.update-role', 'accounts.disable', 'accounts.revoke']) {
    const denial = nextFrame(ws, (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED' && String(frame.error).includes(type));
    ws.send(JSON.stringify({ type, userId: String(target.id) }));
    await denial;
  }
  ws.close();
  await once(ws, 'close');

  const after = wires.accounts.getAccount(target.id)!;
  assert.equal(wires.accounts.listAccounts(BOOTSTRAP).length, accountCount, 'no account may be created');
  assert.deepEqual({ role: after.role, status: after.status, tokenValid: wires.tokens.resolve(minted.token) !== null }, before);
});

test('owner-positive-control: Owner performs all four account actions and the target changes', async () => {
  const owner = await login('owner');
  const created = await fetch(`${base}/api/shared-instance/accounts`, {
    method: 'POST',
    headers: { ...headersOf(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'owner-made', password: 'owner-made-password', role: 'reader' }),
  });
  assert.equal(created.status, 201, 'Owner may create accounts');
  const account = ((await created.json()) as { account: { id: number; role: string } }).account;
  assert.equal(account.role, 'reader');

  const elevated = await fetch(`${base}/api/shared-instance/accounts/${account.id}/role`, {
    method: 'PATCH',
    headers: { ...headersOf(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'writer' }),
  });
  assert.equal(elevated.status, 200);
  assert.equal(((await elevated.json()) as { success: boolean }).success, true);
  assert.equal(wires.accounts.getAccount(account.id)!.role, 'writer', 'the role must actually change');

  const disabled = await fetch(`${base}/api/shared-instance/accounts/${account.id}/status`, {
    method: 'POST',
    headers: { ...headersOf(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'disabled' }),
  });
  assert.equal(disabled.status, 200);
  assert.equal(wires.accounts.getAccount(account.id)!.status, 'disabled', 'the status must actually change');

  const enabled = await fetch(`${base}/api/shared-instance/accounts/${account.id}/status`, {
    method: 'POST',
    headers: { ...headersOf(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'active' }),
  });
  assert.equal(enabled.status, 200);
  const minted = wires.tokens.issueToken(BOOTSTRAP, { userId: account.id, kind: 'cli' });
  assert.notEqual(wires.tokens.resolve(minted.token), null);
  const revoked = await fetch(`${base}/api/shared-instance/tokens/${minted.tokenId}`, {
    method: 'DELETE',
    headers: headersOf(owner, true),
  });
  assert.equal(revoked.status, 200);
  assert.equal(((await revoked.json()) as { success: boolean }).success, true);
  assert.equal(wires.tokens.resolve(minted.token), null, 'the token must actually be revoked');
});

test('single-user-no-role-gate: with the mode off the same operations pass without a role header', async () => {
  const previous = process.env.SHARED_INSTANCE;
  process.env.SHARED_INSTANCE = '0';
  try {
    const plain = express();
    plain.use(express.json());
    assert.equal(mountSharedInstanceRestGate(plain), null, 'single-user mode must not build the shared surface');
    let reached = 0;
    plain.get('/api/projects', (_request, response) => {
      reached += 1;
      response.json({ success: true });
    });
    const listener = plain.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = (listener.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/projects`);
    assert.equal(response.status, 200, 'the single-user path must behave exactly as before');
    assert.equal(reached, 1);
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  } finally {
    if (previous === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = previous;
  }
});
