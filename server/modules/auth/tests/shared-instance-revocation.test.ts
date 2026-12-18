/**
 * AC (MU-03, GOAL-067 / AC-535): revocation and downgrade take effect immediately.
 *
 * After an Owner disables, revokes or downgrades an account, the account's existing
 * cookie, CLI token and MCP token must lose access on their very next use, and a
 * live WebSocket must be closed or refused — no restart, no cache, no residual
 * write. This criterion drives the real HTTP middleware and a real `ws` server over
 * a real database:
 *
 *   · a disabled account's cookie is refused 401 and the write handler never runs;
 *   · its CLI/MCP tokens resolve to null and HTTP bearer requests get 401;
 *   · a downgrade changes the role the same cookie resolves to, and the shared gate
 *     then refuses the write capability;
 *   · revoking one token (not the account) refuses only that token;
 *   · a live socket is closed (code 4001) and a new upgrade with the dead identity
 *     is refused 401.
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-revocation-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { accessTokensDb, closeConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { createAccountService } = await import('../shared-instance/accounts.js');
const { createSessionService } = await import('../shared-instance/sessions.js');
const { createTokenService } = await import('../shared-instance/tokens.js');
const { createSharedInstanceAuth } = await import('../auth.middleware.js');
const { createSharedInstanceAuthRouter } = await import('../auth.routes.js');
const { authorize } = await import('../shared-instance/gate.js');

const SECRET = 'shared-instance-revocation-criterion-secret';
const accountService = createAccountService({ accounts: userDb });
const sessionService = createSessionService({ accounts: accountService, secret: SECRET });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });
const auth = createSharedInstanceAuth({ sessions: sessionService, tokens: tokenService });
const authorizeWebSocket = (await import('../shared-instance/sessions.js')).createWebSocketAuthorizer({
  sessions: sessionService,
  tokens: tokenService,
});

const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };

let writeHandlerCalls = 0;

const app = express();
app.use(express.json());
app.use('/api', createSharedInstanceAuthRouter({ accounts: accountService, sessions: sessionService, tokens: tokenService, auth }));
app.get('/api/protected/read', auth.authenticate, (_req, res) => {
  res.json({ success: true });
});
app.post('/api/protected/write', auth.authenticate, auth.requireCsrf, (_req, res) => {
  writeHandlerCalls += 1;
  res.json({ success: true });
});
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (request, socket, head) => {
  const principal = authorizeWebSocket({ cookie: request.headers.cookie, authorization: request.headers.authorization });
  if (principal === null) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (ws) => {
    accountService.registerConnection(Number(principal.userId), () => ws.close(4001, 'revoked'));
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;

let readerId = 0;
let writerId = 0;

after(async () => {
  wss.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

async function login(username: string, password: string): Promise<{ cookie: string; csrfToken: string }> {
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const setCookies = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const body = (await response.json()) as { csrfToken: string };
  return { cookie: (setCookies[0] ?? '').split(';')[0], csrfToken: body.csrfToken };
}

test('setup: owner, writer and reader accounts exist', async () => {
  await accountService.createAccount(OWNER, { username: 'owner', password: 'owner-password', role: 'owner' });
  writerId = (await accountService.createAccount(OWNER, { username: 'writer', password: 'writer-password', role: 'writer' })).id;
  readerId = (await accountService.createAccount(OWNER, { username: 'reader', password: 'reader-password', role: 'reader' })).id;
  assert.ok(readerId > 0 && writerId > 0);
});

test('disabling an account refuses its cookie and both tokens on the next use', async () => {
  const session = await login('reader', 'reader-password');
  const cli = tokenService.issueToken(OWNER, { userId: readerId, kind: 'cli' });
  const mcp = tokenService.issueToken(OWNER, { userId: readerId, kind: 'mcp' });

  assert.equal((await fetch(`${base}/api/protected/read`, { headers: { cookie: session.cookie } })).status, 200);

  assert.equal(accountService.setStatus(OWNER, readerId, 'disabled'), true);

  const cookieResponse = await fetch(`${base}/api/protected/read`, { headers: { cookie: session.cookie } });
  assert.equal(cookieResponse.status, 401, 'the old cookie must be refused after disable');
  assert.equal(tokenService.resolve(cli.token), null, 'the CLI token must be refused after disable');
  assert.equal(tokenService.resolve(mcp.token), null, 'the MCP token must be refused after disable');

  const bearerResponse = await fetch(`${base}/api/protected/read`, {
    headers: { authorization: `Bearer ${cli.token}` },
  });
  assert.equal(bearerResponse.status, 401);

  const before = writeHandlerCalls;
  const write = await fetch(`${base}/api/protected/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrfToken },
    body: '{}',
  });
  assert.equal(write.status, 401);
  assert.equal(writeHandlerCalls, before, 'a revoked identity must not reach a write handler');

  accountService.setStatus(OWNER, readerId, 'active');
});

test('a downgrade changes the role the same cookie resolves to, and the gate drops the write', async () => {
  const session = await login('writer', 'writer-password');
  const cookieValue = session.cookie.slice(session.cookie.indexOf('=') + 1);
  const before = sessionService.resolve(cookieValue);
  assert.equal(before?.principal.role, 'writer');
  assert.equal(authorize(before?.principal, { operation: 'messages.send' }).allowed, true);

  assert.equal(accountService.setRole(OWNER, writerId, 'reader'), true);

  const afterDowngrade = sessionService.resolve(cookieValue);
  assert.equal(afterDowngrade?.principal.role, 'reader', 'the downgrade is read live by the same cookie');
  const decision = authorize(afterDowngrade?.principal, { operation: 'messages.send' });
  assert.equal(decision.allowed, false, 'a Reader principal must not keep the write capability');
  assert.equal(decision.reason, 'reader-not-whitelisted');

  accountService.setRole(OWNER, writerId, 'writer');
});

test('revoking one token refuses only that token', async () => {
  const first = tokenService.issueToken(OWNER, { userId: writerId, kind: 'cli' });
  const second = tokenService.issueToken(OWNER, { userId: writerId, kind: 'mcp' });
  assert.equal(tokenService.revokeToken(OWNER, first.tokenId), true);
  assert.equal(tokenService.resolve(first.token), null);
  assert.notEqual(tokenService.resolve(second.token), null, 'the sibling token stays valid');
});

test('a live WebSocket is closed on revocation and a new upgrade is refused', async () => {
  const issued = tokenService.issueToken(OWNER, { userId: readerId, kind: 'mcp' });
  const client = new WebSocket(`ws://127.0.0.1:${port}`, {
    headers: { authorization: `Bearer ${issued.token}` },
  });
  await once(client, 'open');

  const closed = once(client, 'close');
  accountService.setStatus(OWNER, readerId, 'disabled');
  const [code] = (await closed) as [number];
  assert.equal(code, 4001, 'the live socket must be closed when the account is revoked');

  const refused = new WebSocket(`ws://127.0.0.1:${port}`, {
    headers: { authorization: `Bearer ${issued.token}` },
  });
  const [error] = (await once(refused, 'error')) as [Error];
  assert.match(error.message, /401|Unexpected server response/, 'a new upgrade with the dead identity must be refused');

  accountService.setStatus(OWNER, readerId, 'active');
});
