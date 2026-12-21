/**
 * AC-561 criterion: the single-user escape hatch is an EXPLICIT `SHARED_INSTANCE=0`.
 *
 * GOAL-070 flips the default to multi-user (AC-558). This file pins the other
 * half of that contract: an install that sets `SHARED_INSTANCE=0` must keep the
 * single-user behavior Cloudpit ships today — one account, no login wall beyond
 * it, no role/account requirement, no CSRF and no new cookie — regardless of
 * what the unset default resolves to. The file therefore asserts only explicit
 * values; the unset/empty/unknown default is AC-558's criterion, not this one.
 *
 * What is real here:
 *
 *  · the production `authRoutes` assembled by `auth.module.ts` (register, login,
 *    status) over a real socket and a temp database;
 *  · the production `authenticateToken` protecting three representative real
 *    routers — `projects.routes`, the websocket `createActivityRouter`, and the
 *    providers router whose `/sessions/:sessionId/messages` is the app's message
 *    read;
 *  · the production write path `PUT /api/projects/:projectId/session-filter`,
 *    so "a write the current app allows is not refused with 403" is an actual
 *    database write, asserted by reading the row back.
 *
 * Only the activity store is a stand-in: its snapshot is a pinned reading, so the
 * session route's 200 does not depend on a live run. The resolver is exercised
 * directly for the explicit environment vocabulary, plus a mutation arm in the
 * task record (flipping the missing-value branch to enabled must not red the
 * explicit `= '0'` arm, while a `delete`-based copy reds it).
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request, Response } from 'express';

import type { ActivityStore } from '@/modules/websocket/index.js';

const TEST_JWT_SECRET = 'shared-instance-single-user-criterion-secret';

// Both are read at module-load time by the modules below: `auth.middleware.ts`
// captures `JWT_SECRET`, and `shared/utils.ts` freezes `IS_PLATFORM`. The
// aliased modules come in dynamically (below) so these assignments are seen.
process.env.JWT_SECRET = TEST_JWT_SECRET;
delete process.env.VITE_IS_PLATFORM;
// The escape hatch is explicit: this arm runs with `SHARED_INSTANCE=0`, not with
// the variable unset, so it keeps pinning single-user behavior after the default
// flips to multi-user (AC-558).
process.env.SHARED_INSTANCE = '0';

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-single-user-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { closeConnection, getConnection, initializeDatabase } = await import('@/modules/database/index.js');
await initializeDatabase();

const { authRoutes } = await import('../auth.module.js');
const { authenticateToken } = await import('../auth.middleware.js');
const { AppError } = await import('@/shared/utils.js');
const { createActivityRouter } = await import('@/modules/websocket/index.js');
// The projects module's barrel does not re-export its router; mounting the REAL
// router is the point of this criterion, so this one cross-module deep import is
// deliberate.
// oxlint-disable-next-line boundaries/dependencies
const projectRoutes = (await import('@/modules/projects/projects.routes.js')).default;
const { providerRoutes } = await import('@/modules/providers/index.js');
const { isSharedInstanceEnabled, resolveSharedInstanceMode } = await import('../shared-instance/mode.js');

const PROJECT_ID = 'criterion-project';
const PROJECT_PATH = '/criterion-project';
const SESSION_ID = 'criterion-session';
const USERNAME = 'criterion-user';
const PASSWORD = 'criterion-pass';

// A project row satisfies the sessions FK; the session has no provider id, so
// the real messages route answers its genuine empty-history page without a
// provider transcript on disk.
getConnection()
  .prepare('INSERT INTO projects (project_id, project_path) VALUES (?, ?)')
  .run(PROJECT_ID, PROJECT_PATH);
getConnection()
  .prepare('INSERT INTO sessions (session_id, provider, project_path) VALUES (?, ?, ?)')
  .run(SESSION_ID, 'claude', PROJECT_PATH);

// The one stand-in: a pinned activity snapshot for the session route.
const activityStore: ActivityStore = {
  snapshot(sessionId) {
    if (sessionId !== SESSION_ID) return null;
    return {
      sessionId,
      bootId: 'criterion-boot',
      rev: 0,
      asOf: 0,
      turn: { phase: 'idle', toolName: null, toolDurationMs: null },
      tasks: [],
      schedules: [],
      deliveries: [],
    };
  },
  recordChange() {},
  subscribe() {
    return () => {};
  },
  retireSession() {},
  sessionIds() {
    return [SESSION_ID];
  },
};

/** The server's global error envelope (server/mcp-gateway-oauth-wiring.ts). */
function errorMiddleware(error: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({
      success: false,
      error: { code: error.code, message: error.message, details: error.details },
    });
    return;
  }
  res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
}

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);
app.use('/api/projects', authenticateToken, projectRoutes);
app.use('/api/sessions', authenticateToken, createActivityRouter({ activityStore }));
app.use('/api/providers', authenticateToken, providerRoutes);
app.use(errorMiddleware);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

type Call = { label: string; status: number; headers: Headers; body: any };
const responses: Call[] = [];

/** One real HTTP call; every response is kept so the cookie/CSRF invariant sees it. */
async function call(label: string, pathname: string, init: RequestInit = {}): Promise<Call> {
  const response = await fetch(`${base}${pathname}`, init);
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  const result: Call = { label, status: response.status, headers: response.headers, body };
  responses.push(result);
  return result;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('AC1: the resolver pins the explicit vocabulary and never reads ambient process.env', () => {
  // Explicit values only: the unset/empty/unknown default is AC-558's criterion,
  // not this file's.
  for (const value of ['0', 'false']) {
    assert.deepEqual(
      resolveSharedInstanceMode({ SHARED_INSTANCE: value }),
      { enabled: false, source: 'default' },
      `SHARED_INSTANCE=${JSON.stringify(value)} must resolve disabled`,
    );
  }

  for (const value of ['1', 'true']) {
    assert.deepEqual(
      resolveSharedInstanceMode({ SHARED_INSTANCE: value }),
      { enabled: true, source: 'env' },
      `SHARED_INSTANCE=${JSON.stringify(value)} must resolve enabled`,
    );
  }

  // Ambient-isolation arm: the pure resolver must ignore the ambient
  // environment, so deleting it cannot change what an explicit record resolves
  // to. Restore the explicit '0' (never leave it unset — the surface arm below
  // reads `process.env`).
  delete process.env.SHARED_INSTANCE;
  try {
    assert.deepEqual(
      resolveSharedInstanceMode({ SHARED_INSTANCE: '0' }),
      { enabled: false, source: 'default' },
      'an unset ambient SHARED_INSTANCE must not leak into an explicit record',
    );
  } finally {
    process.env.SHARED_INSTANCE = '0';
  }
});

test('AC3/AC4: an explicit SHARED_INSTANCE=0 keeps the shipped single-user auth, JWT and write behavior', async () => {
  assert.equal(process.env.SHARED_INSTANCE, '0', 'the surface arm runs under an explicit SHARED_INSTANCE=0');
  assert.equal(resolveSharedInstanceMode(process.env).enabled, false);
  assert.equal(isSharedInstanceEnabled(), false);

  const status = await call('status', '/api/auth/status');
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, { needsSetup: true, isAuthenticated: false });

  // AC3/AC-560: the shared-instance surface is NOT mounted in the escape hatch. The
  // POST login is the reliable mount reading (a GET can be absorbed by an SPA layer in
  // a real server); here both are plain 404s.
  const sharedLogin = await call('shared-login-404', '/api/shared-instance/login', json('POST', { username: USERNAME, password: PASSWORD }));
  assert.equal(sharedLogin.status, 404, 'single-user mode must not mount the shared login');
  const sharedSession = await call('shared-session-404', '/api/shared-instance/session');
  assert.equal(sharedSession.status, 404, 'single-user mode must not mount the shared session');

  const firstRegister = await call('register-first', '/api/auth/register', json('POST', { username: USERNAME, password: PASSWORD }));
  assert.equal(firstRegister.status, 200);
  assert.equal(firstRegister.body.success, true);
  assert.equal(firstRegister.body.user.username, USERNAME);
  assert.equal(typeof firstRegister.body.token, 'string');

  const secondRegister = await call('register-second', '/api/auth/register', json('POST', { username: USERNAME, password: PASSWORD }));
  assert.equal(secondRegister.status, 403);
  assert.equal(secondRegister.body.success, false);
  assert.equal(secondRegister.body.error.code, 'AUTH_USER_ALREADY_CONFIGURED');

  const login = await call('login', '/api/auth/login', json('POST', { username: USERNAME, password: PASSWORD }));
  assert.equal(login.status, 200);
  assert.equal(login.body.success, true);
  assert.equal(typeof login.body.token, 'string');
  const token: string = login.body.token;

  // No token: the existing JWT middleware refuses all three representative routes.
  const unauthorized = [
    await call('project-401', '/api/projects?skipSynchronization=1'),
    await call('session-401', `/api/sessions/${SESSION_ID}/activity`),
    await call('message-401', `/api/providers/sessions/${SESSION_ID}/messages`),
  ];
  for (const refused of unauthorized) {
    assert.equal(refused.status, 401, `${refused.label} must stay JWT-protected`);
    assert.equal(refused.body.code, 'AUTH_TOKEN_INVALID');
  }

  const auth = { authorization: `Bearer ${token}` };

  const projects = await call('project-200', '/api/projects?skipSynchronization=1', { headers: auth });
  assert.equal(projects.status, 200);
  assert.ok(Array.isArray(projects.body), 'GET /api/projects answers the project list');

  const session = await call('session-200', `/api/sessions/${SESSION_ID}/activity`, { headers: auth });
  assert.equal(session.status, 200);
  assert.equal(session.body.sessionId, SESSION_ID);

  const messages = await call('message-200', `/api/providers/sessions/${SESSION_ID}/messages`, { headers: auth });
  assert.equal(messages.status, 200);
  assert.equal(messages.body.success, true);
  assert.deepEqual(messages.body.data.messages, []);

  // A write the current app allows: no shared-instance gate may turn it into a 403.
  const write = await call(
    'session-filter-write',
    `/api/projects/${PROJECT_ID}/session-filter`,
    { ...json('PUT', { hide: ['^criterion-'] }), headers: { 'content-type': 'application/json', ...auth } },
  );
  assert.equal(write.status, 200);
  assert.notEqual(write.status, 403, 'a default-mode write must never be refused by a shared-instance gate');
  assert.deepEqual(write.body.data.sessionFilter, { hide: ['^criterion-'] });
  const persisted = getConnection()
    .prepare('SELECT session_filter FROM projects WHERE project_id = ?')
    .get(PROJECT_ID) as { session_filter: string | null };
  assert.equal(persisted.session_filter, JSON.stringify({ hide: ['^criterion-'] }));

  // The shipped wire carries no cookie and no CSRF token in either direction.
  for (const entry of responses) {
    assert.equal(entry.headers.get('set-cookie'), null, `${entry.label} must not set a cookie`);
    for (const [name] of entry.headers) {
      assert.ok(!/csrf/i.test(name), `${entry.label} must not answer a CSRF header (${name})`);
    }
  }
});

test('AC5: the convenience reader follows process.env with no sticky module state', () => {
  process.env.SHARED_INSTANCE = '0';
  assert.equal(isSharedInstanceEnabled(), false);
  assert.deepEqual(resolveSharedInstanceMode(process.env), { enabled: false, source: 'default' });

  process.env.SHARED_INSTANCE = '1';
  try {
    assert.equal(isSharedInstanceEnabled(), true);
    assert.deepEqual(resolveSharedInstanceMode(process.env), { enabled: true, source: 'env' });
  } finally {
    process.env.SHARED_INSTANCE = '0';
  }

  // Flipping back to the explicit '0' must flip a FRESH call back; nothing is
  // cached, and no cleanup leaves the variable unset.
  assert.equal(isSharedInstanceEnabled(), false);
  assert.deepEqual(resolveSharedInstanceMode(process.env), { enabled: false, source: 'default' });
});
