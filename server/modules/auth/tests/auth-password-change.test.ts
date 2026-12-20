/**
 * AC (PW-02): the single-user `POST /api/auth/password` route.
 *
 * It runs the real auth service over a real temp database and the production JWT
 * middleware. The criterion pins:
 *
 *   · a correct current password answers 200 with a NEW JWT that authenticates;
 *   · the old password stops logging in and the new one starts;
 *   · a wrong current password is 400 and issues no token;
 *   · the route is mounted by INJECTION, not by the handler reading the
 *     environment: a router built with `null` has no `/password` path (404), and one
 *     built while `SHARED_INSTANCE=1` still serves it.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse, Router } from 'express';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'pw-02-single-user-criterion-secret';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'auth-password-change-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { closeConnection, getConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { createAuthService } = await import('../auth.service.js');
const { createAuthRouter } = await import('../auth.routes.js');
const { authenticateToken, generateToken } = await import('../auth.middleware.js');
const { createPasswordVerifier, scryptPasswordHasher } = await import('../password/index.js');

const verifier = createPasswordVerifier();
const database = getConnection();
const authService = createAuthService({
  users: {
    hasUsers: () => userDb.hasUsers(),
    createUser: (username, passwordHash) => userDb.createUser(username, passwordHash),
    getUserByUsername: (username) => userDb.getUserByUsername(username),
    updateLastLogin: (userId) => userDb.updateLastLogin(userId),
    changePassword: (userId, passwordHash) => userDb.changePassword(userId, passwordHash),
  },
  transaction: {
    begin: () => database.prepare('BEGIN').run(),
    commit: () => database.prepare('COMMIT').run(),
    rollback: () => database.prepare('ROLLBACK').run(),
  },
  hashPassword: (password) => scryptPasswordHasher.hash(password),
  comparePassword: (password, passwordHash) => verifier.verify(password, passwordHash).then((result) => result.valid),
  generateToken,
});

/** Builds one Express app over a router built with the given password-change injection. */
async function listen(router: Router, mount: string): Promise<{ base: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use(mount, router);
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
  return {
    base,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const enabled = await listen(
  createAuthRouter(
    authService,
    authenticateToken,
    (user, currentPassword, newPassword) => authService.changePassword(user, currentPassword, newPassword),
  ),
  '/api/auth',
);
const absent = await listen(createAuthRouter(authService, authenticateToken, null), '/api/auth-absent');

after(async () => {
  await enabled.close();
  await absent.close();
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

async function changePassword(base: string, token: string, currentPassword: string, newPassword: string): Promise<globalThis.Response> {
  return fetch(`${base}/api/auth/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

async function login(base: string, username: string, password: string): Promise<globalThis.Response> {
  return fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
}

test('a correct current password returns a working replacement JWT; the old password stops working', async () => {
  const registered = (await (await fetch(`${enabled.base}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'single-user', password: 'initial-password' }),
  })).json()) as { token: string };
  assert.equal(typeof registered.token, 'string');

  const changed = await changePassword(enabled.base, registered.token, 'initial-password', 'changed-password');
  assert.equal(changed.status, 200);
  const body = (await changed.json()) as { success: boolean; token: string };
  assert.equal(body.success, true);
  assert.equal(typeof body.token, 'string');
  // JWT signing is second-granular, so a change within the same second can be
  // byte-identical to the login token; what matters is that the route answers and
  // the returned token authenticates.

  const current = await fetch(`${enabled.base}/api/auth/user`, { headers: { authorization: `Bearer ${body.token}` } });
  assert.equal(current.status, 200, 'the replacement JWT must authenticate');
  assert.equal(((await current.json()) as { user: { username: string } }).user.username, 'single-user');

  assert.equal((await login(enabled.base, 'single-user', 'initial-password')).status, 401, 'the old password must stop logging in');
  assert.equal((await login(enabled.base, 'single-user', 'changed-password')).status, 200, 'the new password must log in');
  console.log('[PW-02] single-user change reading:', JSON.stringify({ status: changed.status, newTokenAuth: 200, oldPasswordLogin: 401, newPasswordLogin: 200 }));
});

test('a wrong current password is 400 and issues no token', async () => {
  const loginResponse = await login(enabled.base, 'single-user', 'changed-password');
  assert.equal(loginResponse.status, 200);
  const { token } = (await loginResponse.json()) as { token: string };

  const rowBefore = getConnection()
    .prepare('SELECT password_hash, session_version FROM users WHERE username = ?')
    .get('single-user') as { password_hash: string; session_version: number };

  const response = await changePassword(enabled.base, token, 'wrong-password', 'another-password');
  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'AUTH_PASSWORD_CURRENT_INVALID');
  assert.equal((body as { token?: string }).token, undefined, 'a failed change must not return a token');

  const rowAfter = getConnection()
    .prepare('SELECT password_hash, session_version FROM users WHERE username = ?')
    .get('single-user') as { password_hash: string; session_version: number };
  assert.deepEqual(rowAfter, rowBefore, 'a failed change must not write either column');
  console.log('[PW-02] wrong-current single-user reading:', JSON.stringify({ status: response.status, code: body.error.code }));
});

test('the route is injected, not decided by the environment', async () => {
  const { token } = (await (await login(enabled.base, 'single-user', 'changed-password')).json()) as { token: string };

  // A router built with `null` has no `/password` path at all (the shared-mode shape).
  const missing = await fetch(`${absent.base}/api/auth-absent/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ currentPassword: 'changed-password', newPassword: 'changed-again' }),
  });
  assert.equal(missing.status, 404, 'without the injected use case the route must not exist');

  // The same factory still serves the route while the mode env says shared: the
  // handler itself never reads it, so the composition root (not the request) decides.
  process.env.SHARED_INSTANCE = '1';
  try {
    const stillServed = await listen(
      createAuthRouter(
        authService,
        authenticateToken,
        (user, currentPassword, newPassword) => authService.changePassword(user, currentPassword, newPassword),
      ),
      '/api/auth-env',
    );
    try {
      const wrong = await fetch(`${stillServed.base}/api/auth-env/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ currentPassword: 'wrong-password', newPassword: 'another-password' }),
      });
      assert.equal(wrong.status, 400, 'the injected route must answer even when SHARED_INSTANCE is set');
    } finally {
      await stillServed.close();
    }
  } finally {
    delete process.env.SHARED_INSTANCE;
  }

  const source = await readFile(new URL('../auth.routes.ts', import.meta.url), 'utf8');
  assert.equal(source.includes('process.env.SHARED_INSTANCE'), false, 'auth.routes.ts must not read the shared-instance mode env');
});
