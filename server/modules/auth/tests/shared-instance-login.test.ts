/**
 * AC (MU-03, GOAL-067 / AC-532): login, cookie hardening, CSRF and logout.
 *
 * A real Express app over a real temp database drives the shipped shared-instance
 * router and middleware. The criterion pins:
 *
 *   · a successful login answers 200 and sets an HttpOnly, SameSite=Strict cookie
 *     (Secure in production, asserted on the cookie builder directly);
 *   · a mutating request with no CSRF token, or the wrong one, is refused 403 and
 *     the business handler never runs;
 *   · a missing, forged or expired session is refused 401;
 *   · logout invalidates the cookie on its very next use;
 *   · two accounts' cookies resolve to their own distinct principals (isolation).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-login-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { accessTokensDb, closeConnection, getConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { createAccountService } = await import('../shared-instance/accounts.js');
const { createPasswordVerifier } = await import('../shared-instance/passwords.js');
const { createSessionService, buildSessionCookie } = await import('../shared-instance/sessions.js');
const { createTokenService } = await import('../shared-instance/tokens.js');
const { createSharedInstanceAuth } = await import('../auth.middleware.js');
const { createSharedInstanceAuthRouter } = await import('../auth.routes.js');

const require = createRequire(import.meta.url);
const bcrypt = require('bcrypt') as {
  hash(password: string, saltRounds: number): Promise<string>;
  compare(password: string, passwordHash: string): Promise<boolean>;
};

const SECRET = 'shared-instance-login-criterion-secret';
// The production composition: new writes stay scrypt, and a legacy bcrypt row keeps logging in.
const accountService = createAccountService({
  accounts: userDb,
  verifier: createPasswordVerifier({ legacy: { compare: (password, stored) => bcrypt.compare(password, stored) } }),
});
const sessionService = createSessionService({ accounts: accountService, secret: SECRET });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });
const auth = createSharedInstanceAuth({ sessions: sessionService, tokens: tokenService });

const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };
const OWNER_PASSWORD = 'owner-password';
const READER_PASSWORD = 'reader-password';

let writeHandlerCalls = 0;

const app = express();
app.use(express.json());
app.use('/api', createSharedInstanceAuthRouter({ accounts: accountService, sessions: sessionService, tokens: tokenService, auth }));
app.get('/api/protected/read', auth.authenticate, (req, res) => {
  res.json({ success: true, principal: (req as unknown as { sharedInstancePrincipal: unknown }).sharedInstancePrincipal });
});
app.post('/api/protected/write', auth.authenticate, auth.requireCsrf, (_req, res) => {
  writeHandlerCalls += 1;
  res.json({ success: true });
});
app.use((error: unknown, _req: ExpressRequest, res: ExpressResponse, _next: NextFunction) => {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
});

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

function cookieFrom(response: globalThis.Response): string {
  const setCookies = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const raw = setCookies[0] ?? response.headers.get('set-cookie') ?? '';
  return raw.split(';')[0];
}

async function login(username: string, password: string): Promise<globalThis.Response> {
  return fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
}

test('setup: an owner and a reader account exist', async () => {
  await accountService.createAccount(OWNER, { username: 'owner', password: OWNER_PASSWORD, role: 'owner' });
  await accountService.createAccount(OWNER, { username: 'reader', password: READER_PASSWORD, role: 'reader' });
  assert.equal(accountService.listAccounts(OWNER).length, 2);
});

test('login sets a hardened cookie and returns the CSRF token', async () => {
  const response = await login('owner', OWNER_PASSWORD);
  assert.equal(response.status, 200);
  const setCookie = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.()[0] ?? '';
  assert.match(setCookie, /HttpOnly/, 'the session cookie must be HttpOnly');
  assert.match(setCookie, /SameSite=Strict/, 'the session cookie must be SameSite=Strict');
  assert.doesNotMatch(setCookie, /Secure/, 'a non-production install must not set Secure');

  const body = (await response.json()) as { role: string; csrfToken: string; user: { username: string } };
  assert.equal(body.role, 'owner');
  assert.equal(body.user.username, 'owner');
  assert.equal(typeof body.csrfToken, 'string');
  assert.ok(body.csrfToken.length > 20);

  // Production adds Secure; the builder is the one place the attribute is decided.
  assert.match(buildSessionCookie('value.signature', { secure: true }), /; Secure$/);
});

test('a write without CSRF, or with the wrong one, is refused before the handler', async () => {
  const loginResponse = await login('reader', READER_PASSWORD);
  const cookie = cookieFrom(loginResponse);
  const body = (await loginResponse.json()) as { csrfToken: string };

  const before = writeHandlerCalls;
  const noCsrf = await fetch(`${base}/api/protected/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: '{}',
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(((await noCsrf.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_CSRF_INVALID');

  const wrongCsrf = await fetch(`${base}/api/protected/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': 'not-the-token' },
    body: '{}',
  });
  assert.equal(wrongCsrf.status, 403);

  const allowed = await fetch(`${base}/api/protected/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': body.csrfToken },
    body: '{}',
  });
  assert.equal(allowed.status, 200);
  assert.equal(writeHandlerCalls, before + 1, 'only the CSRF-correct request reaches the handler');
});

test('missing, forged and expired sessions are refused 401', async () => {
  const missing = await fetch(`${base}/api/protected/read`);
  assert.equal(missing.status, 401);

  const loginResponse = await login('reader', READER_PASSWORD);
  const cookie = cookieFrom(loginResponse);
  const [name, value] = cookie.split('=');
  const forged = `${name}=${value.slice(0, -2)}xx`;
  const forgedResponse = await fetch(`${base}/api/protected/read`, { headers: { cookie: forged } });
  assert.equal(forgedResponse.status, 401);

  const expired = await fetch(`${base}/api/protected/read`, { headers: { cookie: `${name}=expired.value` } });
  assert.equal(expired.status, 401);
});

test('logout invalidates the cookie on its next use', async () => {
  const loginResponse = await login('reader', READER_PASSWORD);
  const cookie = cookieFrom(loginResponse);
  const { csrfToken } = (await loginResponse.json()) as { csrfToken: string };

  const before = await fetch(`${base}/api/protected/read`, { headers: { cookie } });
  assert.equal(before.status, 200);

  const logout = await fetch(`${base}/api/shared-instance/logout`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken },
  });
  assert.equal(logout.status, 200);

  const afterLogout = await fetch(`${base}/api/protected/read`, { headers: { cookie } });
  assert.equal(afterLogout.status, 401, 'the old cookie must be dead after logout');
});

test('two accounts resolve to their own principals (session isolation)', async () => {
  const ownerLogin = await login('owner', OWNER_PASSWORD);
  const readerLogin = await login('reader', READER_PASSWORD);
  const ownerCookie = cookieFrom(ownerLogin);
  const readerCookie = cookieFrom(readerLogin);

  const ownerSession = (await (await fetch(`${base}/api/shared-instance/session`, { headers: { cookie: ownerCookie } })).json()) as {
    principal: { userId: string; role: string };
  };
  const readerSession = (await (await fetch(`${base}/api/shared-instance/session`, { headers: { cookie: readerCookie } })).json()) as {
    principal: { userId: string; role: string };
  };

  assert.equal(ownerSession.principal.role, 'owner');
  assert.equal(readerSession.principal.role, 'reader');
  assert.notEqual(ownerSession.principal.userId, readerSession.principal.userId);
});

test('a pre-existing bcrypt row logs in through the shared-instance router, read-only', async () => {
  const password = 'legacy-bcrypt-password';
  const bcryptHash = await bcrypt.hash(password, 12);
  assert.match(bcryptHash, /^\$2[aby]\$/, 'precondition: the legacy row is a bcrypt digest');

  getConnection()
    .prepare("INSERT INTO users (username, password_hash, role, status, session_version) VALUES (?, ?, 'owner', 'active', 0)")
    .run('legacy-owner', bcryptHash);

  const hashBefore = createHash('sha256').update(bcryptHash, 'utf8').digest('hex');
  const response = await login('legacy-owner', password);
  assert.equal(response.status, 200);

  const setCookie = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.()[0] ?? '';
  assert.match(setCookie, /cp_shared_session=/, 'a bcrypt row must mint the shared-instance session cookie');
  const body = (await response.json()) as { role: string; user: { username: string } };
  assert.equal(body.role, 'owner');
  assert.equal(body.user.username, 'legacy-owner');

  // Verification is read-only: a successful login must NOT rewrite the stored hash.
  const row = getConnection()
    .prepare('SELECT password_hash FROM users WHERE username = ?')
    .get('legacy-owner') as { password_hash: string };
  const hashAfter = createHash('sha256').update(row.password_hash, 'utf8').digest('hex');
  assert.equal(hashAfter, hashBefore, 'a successful login must not rewrite password_hash (no automatic rehash)');
});

test('GET /session bootstraps a live cookie with THIS session CSRF token and refuses an absent one', async () => {
  const loginResponse = await login('owner', OWNER_PASSWORD);
  const cookie = cookieFrom(loginResponse);
  const { csrfToken, user } = (await loginResponse.json()) as { csrfToken: string; user: { username: string } };

  const response = await fetch(`${base}/api/shared-instance/session`, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store', 'a live-session answer must not be cached');
  const body = (await response.json()) as {
    success: boolean;
    principal: { userId: string; role: string };
    user: { username: string };
    role: string;
    csrfToken: string;
  };
  assert.equal(body.success, true);
  assert.equal(body.user.username, user.username, 'the bootstrap names the current account');
  assert.equal(body.role, 'owner');
  assert.equal(body.principal.role, 'owner');
  assert.equal(body.csrfToken, csrfToken, 'the re-issued token is the one the login issued for this session');
  assert.ok(body.csrfToken.length > 20);

  const missing = await fetch(`${base}/api/shared-instance/session`);
  assert.equal(missing.status, 401, 'no cookie is still an unauthenticated session');
  assert.equal(
    ((await missing.json()) as { error: { code: string } }).error.code,
    'SHARED_INSTANCE_UNAUTHENTICATED',
  );
});

test('a bearer session bootstrap carries the identity but never a CSRF token', async () => {
  const owner = accountService.listAccounts(OWNER).find((entry) => entry.username === 'owner');
  assert.ok(owner, 'precondition: the owner account exists');
  const issued = tokenService.issueToken(OWNER, { userId: owner.id, kind: 'cli' });

  const response = await fetch(`${base}/api/shared-instance/session`, {
    headers: { authorization: `Bearer ${issued.token}` },
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { user: { username: string }; role: string; csrfToken?: string };
  assert.equal(body.user.username, 'owner');
  assert.equal(body.role, 'owner');
  assert.equal('csrfToken' in body, false, 'a CLI/MCP bearer caller must not receive a CSRF secret');
});
