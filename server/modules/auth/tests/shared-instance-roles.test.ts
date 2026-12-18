/**
 * AC-532 (GOAL-067 / MU-03): three roles co-exist, each logs in, sessions isolate.
 *
 * One shared-instance install holds a Reader, a Writer and an Owner account at the
 * same time. This criterion proves they are genuinely separate identities and that
 * the ONE shared-instance gate agrees with the role matrix:
 *
 *   · each account logs in over real HTTP and receives a cookie bound to its own
 *     userId and role;
 *   · the three cookies resolve to three different principals (no shared session);
 *   · the gate allows Reader browse, Writer project/session/message, and Owner
 *     account management, and refuses the cross-product that should not be allowed
 *     (Reader write, Writer account management).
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

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-roles-'));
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
type Principal = import('../shared-instance/contract.js').Principal;

const accountService = createAccountService({ accounts: userDb });
const sessionService = createSessionService({ accounts: accountService, secret: 'shared-instance-roles-secret' });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });
const auth = createSharedInstanceAuth({ sessions: sessionService, tokens: tokenService });

const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };
const PASSWORDS = { owner: 'owner-password', writer: 'writer-password', reader: 'reader-password' } as const;

const app = express();
app.use(express.json());
app.use('/api', createSharedInstanceAuthRouter({ accounts: accountService, sessions: sessionService, tokens: tokenService, auth }));
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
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

async function login(username: keyof typeof PASSWORDS): Promise<{ cookie: string; role: string; userId: string; csrfToken: string }> {
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORDS[username] }),
  });
  assert.equal(response.status, 200, `${username} must be able to log in`);
  const setCookies = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const body = (await response.json()) as { role: string; csrfToken: string; user: { id: number } };
  return { cookie: (setCookies[0] ?? '').split(';')[0], role: body.role, userId: String(body.user.id), csrfToken: body.csrfToken };
}

test('three accounts co-exist and each logs in with its own role', async () => {
  await accountService.createAccount(OWNER, { username: 'owner', password: PASSWORDS.owner, role: 'owner' });
  await accountService.createAccount(OWNER, { username: 'writer', password: PASSWORDS.writer, role: 'writer' });
  await accountService.createAccount(OWNER, { username: 'reader', password: PASSWORDS.reader, role: 'reader' });

  const [owner, writer, reader] = await Promise.all([login('owner'), login('writer'), login('reader')]);
  assert.deepEqual([owner.role, writer.role, reader.role], ['owner', 'writer', 'reader']);
});

test('the three sessions resolve to three different principals', async () => {
  const [owner, writer, reader] = await Promise.all([login('owner'), login('writer'), login('reader')]);

  const sessions = await Promise.all(
    [owner, writer, reader].map(async (entry) =>
      (await (await fetch(`${base}/api/shared-instance/session`, { headers: { cookie: entry.cookie } })).json()) as {
        principal: { userId: string; role: string };
      },
    ),
  );

  assert.deepEqual(sessions.map((entry) => entry.principal.role), ['owner', 'writer', 'reader']);
  const ids = new Set(sessions.map((entry) => entry.principal.userId));
  assert.equal(ids.size, 3, 'each cookie must resolve to its own account');
  assert.equal(sessions[0].principal.userId, owner.userId);
  assert.equal(sessions[1].principal.userId, writer.userId);
  assert.equal(sessions[2].principal.userId, reader.userId);
});

test('the gate allows each role its own surface and refuses the cross-product', async () => {
  const [owner, writer, reader] = await Promise.all([login('owner'), login('writer'), login('reader')]);

  const readerPrincipal: Principal = { userId: reader.userId, role: 'reader', authMethod: 'session' };
  const writerPrincipal: Principal = { userId: writer.userId, role: 'writer', authMethod: 'session' };
  const ownerPrincipal: Principal = { userId: owner.userId, role: 'owner', authMethod: 'session' };

  // Reader browses.
  assert.equal(authorize(readerPrincipal, { operation: 'projects.list' }).allowed, true);
  assert.equal(authorize(readerPrincipal, { operation: 'transcripts.read' }).allowed, true);
  // Reader cannot write or manage accounts.
  assert.equal(authorize(readerPrincipal, { operation: 'messages.send' }).allowed, false);
  assert.equal(authorize(readerPrincipal, { operation: 'accounts.list' }).allowed, false);

  // Writer keeps the existing project/session/message operations.
  assert.equal(authorize(writerPrincipal, { operation: 'projects.create' }).allowed, true);
  assert.equal(authorize(writerPrincipal, { operation: 'messages.send' }).allowed, true);
  // Writer cannot manage accounts.
  assert.equal(authorize(writerPrincipal, { operation: 'accounts.list' }).allowed, false);

  // Owner manages accounts.
  assert.equal(authorize(ownerPrincipal, { operation: 'accounts.list' }).allowed, true);
  assert.equal(authorize(ownerPrincipal, { operation: 'accounts.revoke' }).allowed, true);
});

test('Owner-only account management refuses a Writer at the service edge', async () => {
  const [writer] = await Promise.all([login('writer')]);
  const writerPrincipal: Principal = { userId: writer.userId, role: 'writer', authMethod: 'session' };
  assert.throws(() => accountService.listAccounts(writerPrincipal), /Owner role required/);
});
