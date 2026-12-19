/**
 * AC (PW-02): self-service and Owner password changes for shared instance.
 *
 * A real Express app over a real temp database drives the shipped router, the
 * credential service and the session service. The criterion pins:
 *
 *   · a wrong current password is 400 with NO `X-Auth-Error` (the browser must not
 *     treat it as an expired session), and writes NEITHER column;
 *   · a self change re-signs the current browser (new cookie + CSRF), while the old
 *     cookie and a second already-logged-in session are refused 401 on next use;
 *   · the old password stops logging in and the new one starts;
 *   · an Owner reset invalidates the target's cookie, keeps a CLI/MCP token working
 *     (explicit credentials are not auto-revoked), and fans out `password-changed`
 *     to listeners and the live-connection registry;
 *   · Reader/Writer are refused 403, an Owner cannot reset themselves, and an
 *     unknown target is 404.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-password-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { accessTokensDb, closeConnection, getConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { createAccountService } = await import('../shared-instance/accounts.js');
const { createAccountCredentials } = await import('../shared-instance/credentials.js');
const { createPasswordChangeService } = await import('../shared-instance/password-change.service.js');
const { createSessionService } = await import('../shared-instance/sessions.js');
const { createTokenService } = await import('../shared-instance/tokens.js');
const { createSharedInstanceAuth } = await import('../auth.middleware.js');
const { createSharedInstanceAuthRouter } = await import('../auth.routes.js');

const SECRET = 'shared-instance-password-criterion-secret';
const accountService = createAccountService({ accounts: userDb });
const sessionService = createSessionService({ accounts: accountService, secret: SECRET });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });
const credentials = createAccountCredentials({ accounts: accountService, store: userDb });
const passwordChange = createPasswordChangeService({ credentials, sessions: sessionService, accounts: accountService });
const auth = createSharedInstanceAuth({ sessions: sessionService, tokens: tokenService });

const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };

const app = express();
app.use(express.json());
app.use('/api', createSharedInstanceAuthRouter({
  accounts: accountService,
  sessions: sessionService,
  tokens: tokenService,
  auth,
  passwordChange,
}));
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

async function sessionWith(cookie: string): Promise<globalThis.Response> {
  return fetch(`${base}/api/shared-instance/session`, { headers: { cookie } });
}

async function sessionWithToken(token: string): Promise<globalThis.Response> {
  return fetch(`${base}/api/shared-instance/session`, { headers: { authorization: `Bearer ${token}` } });
}

async function changeOwn(cookie: string, csrf: string, currentPassword: string, newPassword: string): Promise<globalThis.Response> {
  return fetch(`${base}/api/shared-instance/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

async function resetByOwner(cookie: string, csrf: string, userId: number, newPassword: string): Promise<globalThis.Response> {
  return fetch(`${base}/api/shared-instance/accounts/${userId}/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ newPassword }),
  });
}

function readerRow(): { password_hash: string; session_version: number } {
  return getConnection()
    .prepare('SELECT password_hash, session_version FROM users WHERE username = ?')
    .get('reader') as { password_hash: string; session_version: number };
}

/** The frontend's expiry predicate: only a 401 carrying `X-Auth-Error` expires the session. */
function authenticatedFetchWouldExpire(response: globalThis.Response): boolean {
  return response.status === 401 && response.headers.get('x-auth-error') !== null;
}

test('setup: owner, reader and writer accounts exist', async () => {
  await accountService.createAccount(OWNER, { username: 'owner', password: 'owner-password', role: 'owner' });
  await accountService.createAccount(OWNER, { username: 'reader', password: 'reader-password', role: 'reader' });
  await accountService.createAccount(OWNER, { username: 'writer', password: 'writer-password', role: 'writer' });
  assert.equal(accountService.listAccounts(OWNER).length, 3);
});

test('a wrong current password is 400 without X-Auth-Error and writes nothing', async () => {
  const loginResponse = await login('reader', 'reader-password');
  assert.equal(loginResponse.status, 200);
  const cookie = cookieFrom(loginResponse);
  const { csrfToken } = (await loginResponse.json()) as { csrfToken: string };

  const before = readerRow();
  const response = await changeOwn(cookie, csrfToken, 'not-the-current-password', 'brand-new-password');

  assert.equal(response.status, 400, 'a wrong current password must be a 400, never a 401');
  assert.equal(response.headers.get('x-auth-error'), null, 'the 400 must not carry the session-expiry header');
  assert.equal(authenticatedFetchWouldExpire(response), false, 'authenticatedFetch must not sign the user out');
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'SHARED_INSTANCE_PASSWORD_CURRENT_INVALID');
  assert.deepEqual(readerRow(), before, 'a failed change must not touch password_hash or session_version');
  console.log('[PW-02] wrong-current reading:', JSON.stringify({ status: response.status, code: body.error.code, xAuthError: null }));
});

test('a self change re-signs this browser and invalidates the old cookie and other sessions', async () => {
  const first = await login('reader', 'reader-password');
  const second = await login('reader', 'reader-password');
  const firstCookie = cookieFrom(first);
  const secondCookie = cookieFrom(second);
  const { csrfToken: firstCsrf } = (await first.json()) as { csrfToken: string };
  assert.equal((await second.json() as { csrfToken: string }).csrfToken.length > 20, true);
  const before = readerRow();

  const response = await changeOwn(firstCookie, firstCsrf, 'reader-password', 'reader-new-password');
  assert.equal(response.status, 200);
  const setCookie = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.()[0] ?? '';
  assert.match(setCookie, /cp_shared_session=/, 'the self change must re-sign the current browser');
  const body = (await response.json()) as { user: { username: string }; role: string; csrfToken: string };
  assert.equal(body.user.username, 'reader');
  assert.equal(body.role, 'reader');
  assert.notEqual(body.csrfToken, firstCsrf, 'the re-signed session must carry a fresh CSRF secret');

  const newCookie = cookieFrom(response);
  assert.equal((await sessionWith(newCookie)).status, 200, 'the re-signed cookie must authenticate');
  assert.equal((await sessionWith(firstCookie)).status, 401, 'the old cookie must be dead immediately');
  assert.equal((await sessionWith(secondCookie)).status, 401, 'another already-logged-in session must be refused next use');

  assert.equal((await login('reader', 'reader-password')).status, 401, 'the old password must stop logging in');
  assert.equal((await login('reader', 'reader-new-password')).status, 200, 'the new password must log in');

  const after = readerRow();
  assert.notEqual(after.password_hash, before.password_hash, 'the stored hash must change');
  assert.equal(after.session_version, before.session_version + 1, 'the atomic write bumps the version once');
  console.log('[PW-02] self-change reading:', JSON.stringify({
    status: response.status,
    newCookieOk: 200,
    oldCookie: 401,
    otherSession: 401,
    sessionVersion: `${before.session_version}->${after.session_version}`,
  }));
});

test('policy: unchanged and too-short new passwords are 400 and write nothing', async () => {
  const loginResponse = await login('reader', 'reader-new-password');
  const cookie = cookieFrom(loginResponse);
  const { csrfToken } = (await loginResponse.json()) as { csrfToken: string };
  const before = readerRow();

  const unchanged = await changeOwn(cookie, csrfToken, 'reader-new-password', 'reader-new-password');
  assert.equal(unchanged.status, 400);
  assert.equal(((await unchanged.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_PASSWORD_UNCHANGED');

  const short = await changeOwn(cookie, csrfToken, 'reader-new-password', 'abc');
  assert.equal(short.status, 400);
  assert.equal(((await short.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_PASSWORD_TOO_SHORT');

  assert.deepEqual(readerRow(), before);
});

test('Owner reset forces re-login, keeps explicit tokens, and closes the live connection', async () => {
  const ownerLogin = await login('owner', 'owner-password');
  const ownerCookie = cookieFrom(ownerLogin);
  const { csrfToken: ownerCsrf } = (await ownerLogin.json()) as { csrfToken: string };

  const targetLogin = await login('reader', 'reader-new-password');
  const targetCookie = cookieFrom(targetLogin);
  assert.equal((await sessionWith(targetCookie)).status, 200);

  const readerId = accountService.listAccounts(OWNER).find((account) => account.username === 'reader')!.id;
  const issued = tokenService.issueToken(OWNER, { userId: readerId, kind: 'cli' });
  assert.equal((await sessionWithToken(issued.token)).status, 200, 'precondition: the CLI token authenticates');

  const reasons: string[] = [];
  const unsubscribe = accountService.onRevoked((userId, reason) => reasons.push(`${userId}:${reason}`));
  let closed = false;
  accountService.registerConnection(readerId, () => { closed = true; });

  const response = await resetByOwner(ownerCookie, ownerCsrf, readerId, 'owner-reset-password');
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { changed: boolean }).changed, true);

  assert.equal((await sessionWith(targetCookie)).status, 401, "the target's old cookie must be dead");
  assert.equal((await login('reader', 'reader-new-password')).status, 401);
  assert.equal((await login('reader', 'owner-reset-password')).status, 200, 'the target logs in with the new password');
  assert.equal((await sessionWithToken(issued.token)).status, 200, 'explicit CLI/MCP tokens are NOT auto-revoked by a password change');
  assert.equal(closed, true, 'the live in-process connection must be closed');
  assert.ok(reasons.includes(`${readerId}:password-changed`), `listener must see password-changed, saw ${reasons.join(',')}`);
  unsubscribe();
  console.log('[PW-02] owner-reset reading:', JSON.stringify({
    status: response.status,
    targetCookie: 401,
    resetPasswordLogin: 200,
    tokenStillValid: 200,
    liveConnectionClosed: closed,
    reasons,
  }));
});

test('Reader and Writer are refused 403; an Owner cannot reset themselves; unknown target is 404', async () => {
  const ownerId = accountService.listAccounts(OWNER).find((account) => account.username === 'owner')!.id;

  const readerLogin = await login('reader', 'owner-reset-password');
  const readerCookie = cookieFrom(readerLogin);
  const { csrfToken: readerCsrf } = (await readerLogin.json()) as { csrfToken: string };
  const readerAttempt = await resetByOwner(readerCookie, readerCsrf, ownerId, 'hijacked-password');
  assert.equal(readerAttempt.status, 403);
  assert.equal(((await readerAttempt.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');

  const writerLogin = await login('writer', 'writer-password');
  const writerCookie = cookieFrom(writerLogin);
  const { csrfToken: writerCsrf } = (await writerLogin.json()) as { csrfToken: string };
  const writerAttempt = await resetByOwner(writerCookie, writerCsrf, ownerId, 'hijacked-password');
  assert.equal(writerAttempt.status, 403);

  const ownerLogin = await login('owner', 'owner-password');
  const ownerCookie = cookieFrom(ownerLogin);
  const { csrfToken: ownerCsrf } = (await ownerLogin.json()) as { csrfToken: string };
  const selfReset = await resetByOwner(ownerCookie, ownerCsrf, ownerId, 'self-reset-password');
  assert.equal(selfReset.status, 400);
  assert.equal(((await selfReset.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_PASSWORD_SELF_RESET');

  const unknown = await resetByOwner(ownerCookie, ownerCsrf, 99999, 'nobody-password');
  assert.equal(unknown.status, 404);
  assert.equal(((await unknown.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_ACCOUNT_NOT_FOUND');
});
