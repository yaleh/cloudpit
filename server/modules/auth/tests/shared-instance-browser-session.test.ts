/**
 * AC (gap-shared-instance-headless-browser-session): the short-lived, role-bound
 * browser-session handoff.
 *
 * A real Express app over a real temp database mounts the SHIPPED production
 * wiring (`mountSharedInstanceRestGate`), so the routes, the gate and the
 * account/session services are the ones production runs. The criterion pins:
 *
 *   · Reader/Writer/Owner each mint a grant for their OWN account; a request body
 *     naming another userId or a higher role changes nothing;
 *   · a grant lives at most fifteen minutes, only its SHA-256 hash is persisted,
 *     the first exchange wins exactly once (replay/expiry/revocation fail closed,
 *     including two racing exchanges);
 *   · a disabled account, a role change or a session-version change (revocation /
 *     password change) invalidates an unused grant AND the exchanged session, which
 *     keeps the same live account/role checks a normal cookie uses for REST;
 *   · the exchanged cookie authorizes the shipped WebSocket upgrade authorizer just
 *     like a login cookie;
 *   · no raw ticket, cookie or CSRF value appears in captured server output.
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';

process.env.NODE_ENV = 'test';
process.env.SHARED_INSTANCE = '1';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-browser-session-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'handoff.db');

const { closeConnection, getConnection, initializeDatabase } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { mountSharedInstanceRestGate } = await import('../shared-instance-rest-wiring.js');
const { createBrowserSessionHandoff, hashBrowserSessionTicket } = await import('../shared-instance/browser-session-handoff.js');
const { createWebSocketAuthorizer, SHARED_SESSION_COOKIE } = await import('../index.js');

const app = express();
app.use(express.json());
const wires = mountSharedInstanceRestGate(app);
assert.ok(wires !== null, 'shared-instance mode must install the production wiring');

const counters: Record<string, number> = {};
function mountRoute(method: 'get' | 'post' | 'put' | 'delete', route: string, name: string): void {
  const register = app[method] as unknown as (
    path: string,
    handler: (request: ExpressRequest, response: ExpressResponse) => void,
  ) => void;
  register.call(app, route, (_request, response) => {
    counters[name] = (counters[name] ?? 0) + 1;
    response.json({ success: true, handler: name });
  });
}
mountRoute('get', '/api/projects', 'projects-list');
mountRoute('post', '/api/projects/create-project', 'project-create');

app.use((error: unknown, _request: ExpressRequest, response: ExpressResponse, _next: NextFunction) => {
  if (error instanceof AppError) {
    response.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  response.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
});

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

const BOOTSTRAP = { userId: 'bootstrap', role: 'owner' as const, authMethod: 'session' as const };
const PASSWORD = 'shared-instance-handoff-password';
const accounts: Record<string, number> = {};

type Session = { cookie: string; csrf: string; role: string; userId: number };

async function createAccounts(): Promise<void> {
  assert.ok(wires !== null);
  for (const role of ['owner', 'writer', 'reader'] as const) {
    const account = await wires.accounts.createAccount(BOOTSTRAP, { username: role, password: PASSWORD, role });
    accounts[role] = account.id;
  }
  // A second reader: one for the status leg, one for the role-change leg.
  const spare = await wires.accounts.createAccount(BOOTSTRAP, { username: 'reader-spare', password: PASSWORD, role: 'reader' });
  accounts['reader-spare'] = spare.id;
}

function cookieFrom(response: globalThis.Response): string {
  const setCookies = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const raw = setCookies[0] ?? response.headers.get('set-cookie') ?? '';
  return raw.split(';')[0];
}

async function login(username: string): Promise<Session> {
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  assert.equal(response.status, 200, `${username} must log in`);
  const body = (await response.json()) as { role: string; csrfToken: string; user: { id: number } };
  return { cookie: cookieFrom(response), csrf: body.csrfToken, role: body.role, userId: body.user.id };
}

function authHeaders(session: Session, options: { csrf?: boolean } = {}): Record<string, string> {
  const headers: Record<string, string> = { cookie: session.cookie };
  if (options.csrf !== false) headers['x-csrf-token'] = session.csrf;
  return headers;
}

async function mintGrant(session: Session, body: unknown = {}): Promise<{ status: number; grantId: number; ticket: string; role: string; expiresAt: number }> {
  const response = await fetch(`${base}/api/shared-instance/browser-session/grant`, {
    method: 'POST',
    headers: { ...authHeaders(session), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json()) as { grantId?: number; ticket?: string; role?: string; expiresAt?: number };
  return {
    status: response.status,
    grantId: Number(parsed.grantId),
    ticket: String(parsed.ticket ?? ''),
    role: String(parsed.role ?? ''),
    expiresAt: Number(parsed.expiresAt ?? 0),
  };
}

type Exchanged = { status: number; cookie: string; role: string; csrf: string; body: Record<string, unknown> };

async function exchange(ticket: string | undefined): Promise<Exchanged> {
  const headers: Record<string, string> = {};
  if (ticket !== undefined) headers['x-browser-session-ticket'] = ticket;
  const response = await fetch(`${base}/api/shared-instance/browser-session/exchange`, { method: 'POST', headers });
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, cookie: cookieFrom(response), role: String(body.role ?? ''), csrf: String(body.csrfToken ?? ''), body };
}

/** The cookie value as the session service verifies it. */
function cookieValue(cookie: string): string {
  return cookie.slice(`${SHARED_SESSION_COOKIE}=`.length);
}

test('setup: Reader, Writer, Owner and a spare Reader exist', async () => {
  await createAccounts();
  assert.ok(wires !== null);
  assert.equal(wires.accounts.listAccounts(BOOTSTRAP).length, 4);
});

test('each role mints a grant for its OWN account; a body cannot name another account or a higher role', async () => {
  assert.ok(wires !== null);
  for (const role of ['owner', 'writer', 'reader'] as const) {
    const session = await login(role);
    const forged = await mintGrant(session, { userId: accounts.owner, role: 'owner' });
    assert.equal(forged.status, 201, `${role} must be allowed to mint its own grant`);
    assert.equal(forged.role, role, `${role} must mint its own role, not the body's`);
    assert.equal(forged.ticket.length > 20, true);

    const result = await exchange(forged.ticket);
    assert.equal(result.status, 200, `${role}'s grant must exchange`);
    assert.equal(result.role, role, `the exchanged principal must carry the issuer's role`);
    const resolved = wires.sessions.resolve(cookieValue(result.cookie));
    assert.ok(resolved !== null);
    assert.equal(resolved.principal.userId, String(session.userId), 'the grant belongs to the caller, not the body userId');
    assert.equal(resolved.principal.role, role);
  }
});

test('a grant lives at most 15 minutes and only its SHA-256 hash is persisted', async () => {
  const session = await login('writer');
  const issued = await mintGrant(session);
  assert.equal(issued.status, 201);
  const ttl = issued.expiresAt - Date.now();
  assert.ok(ttl > 0 && ttl <= 15 * 60 * 1000, `grant ttl must be within fifteen minutes, saw ${ttl}`);

  const row = getConnection()
    .prepare('SELECT * FROM shared_instance_browser_session_grants WHERE id = ?')
    .get(issued.grantId) as Record<string, unknown>;
  assert.equal(row.token_hash, createHash('sha256').update(issued.ticket).digest('hex'));
  assert.equal(row.token_hash, hashBrowserSessionTicket(issued.ticket));
  assert.notEqual(row.token_hash, issued.ticket, 'the plaintext ticket must never be stored');
  assert.ok(!JSON.stringify(row).includes(issued.ticket), 'no column may echo the raw ticket');
});

test('first exchange succeeds exactly once; replay and two racing exchanges fail closed', async () => {
  const session = await login('reader');
  const issued = await mintGrant(session);

  const first = await exchange(issued.ticket);
  assert.equal(first.status, 200);
  const replay = await exchange(issued.ticket);
  assert.equal(replay.status, 401);
  assert.equal((replay.body as { error: { code: string } }).error.code, 'SHARED_INSTANCE_BROWSER_SESSION_REFUSED');

  const another = await mintGrant(session);
  const racing = await Promise.all([exchange(another.ticket), exchange(another.ticket)]);
  assert.deepEqual(racing.map((result) => result.status).sort(), [200, 401], 'exactly one racing exchange may succeed');
});

test('expiry, explicit revocation and a cross-user revoke all fail closed', async () => {
  assert.ok(wires !== null);
  let clock = 1_000_000;
  const timed = createBrowserSessionHandoff({ accounts: wires.accounts, sessions: wires.sessions, now: () => clock });
  const writer = await login('writer');
  const principal = wires.sessions.resolve(cookieValue(writer.cookie))?.principal;
  assert.ok(principal);

  const issued = timed.issue(principal);
  clock += 15 * 60 * 1000 - 1;
  assert.ok(timed.exchange(issued.ticket, { secure: false }) !== null, 'a grant is valid just before expiry');
  // The previous exchange consumed that row; mint a fresh one for the expiry reading.
  const expired = timed.issue(principal);
  clock = expired.expiresAt + 1;
  assert.equal(timed.exchange(expired.ticket, { secure: false }), null, 'an expired grant must not exchange');

  clock = Date.now();
  const revoked = timed.issue(principal);
  assert.equal(timed.revoke(principal, revoked.grantId), true);
  assert.equal(timed.exchange(revoked.ticket, { secure: false }), null, 'a revoked grant must not exchange');

  const other = timed.issue(principal);
  const readerPrincipal = wires.sessions.resolve(cookieValue((await login('reader')).cookie))?.principal;
  assert.ok(readerPrincipal);
  assert.equal(timed.revoke(readerPrincipal, other.grantId), false, 'a user may not revoke another user\'s grant');
  assert.ok(timed.exchange(other.ticket, { secure: false }) !== null, 'the owner-only refusal leaves the grant alive');

  // The HTTP route refuses an unauthenticated caller and a cookie request without CSRF.
  const unauthenticated = await fetch(`${base}/api/shared-instance/browser-session/grant`, { method: 'POST', body: '{}' });
  assert.equal(unauthenticated.status, 401);
  const noCsrf = await fetch(`${base}/api/shared-instance/browser-session/grant`, {
    method: 'POST',
    headers: { cookie: writer.cookie, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(((await noCsrf.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_CSRF_INVALID');

  const viaRoute = await mintGrant(writer);
  const revokedRoute = await fetch(`${base}/api/shared-instance/browser-session/grants/${viaRoute.grantId}`, {
    method: 'DELETE',
    headers: authHeaders(writer),
  });
  assert.equal(revokedRoute.status, 200);
  assert.equal(((await revokedRoute.json()) as { success: boolean }).success, true);
  assert.equal((await exchange(viaRoute.ticket)).status, 401);
});

test('disabled, role-changed and session-version-changed accounts cannot use the grant or the session', async () => {
  assert.ok(wires !== null);
  // Disabled before exchange.
  const writerSession = await login('writer');
  const beforeDisable = await mintGrant(writerSession);
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'disabled'), true);
  assert.equal((await exchange(beforeDisable.ticket)).status, 401, 'a disabled account must not exchange a grant');
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'active'), true);

  // Role changed before exchange.
  const beforeDowngrade = await mintGrant(writerSession);
  assert.equal(wires.accounts.setRole(BOOTSTRAP, accounts.writer, 'reader'), true);
  assert.equal((await exchange(beforeDowngrade.ticket)).status, 401, 'a role change must invalidate an unused grant');
  assert.equal(wires.accounts.setRole(BOOTSTRAP, accounts.writer, 'writer'), true);

  // Session version changed (revocation) before exchange.
  const beforeRevoke = await mintGrant(writerSession);
  wires.accounts.revokeSessions(accounts.writer);
  assert.equal((await exchange(beforeRevoke.ticket)).status, 401, 'a session-version change must invalidate an unused grant');

  // The EXCHANGED session uses the same live checks as a normal cookie.
  const freshWriter = await login('writer');
  const exchanged = await exchange((await mintGrant(freshWriter)).ticket);
  assert.equal(exchanged.status, 200);
  const raw = cookieValue(exchanged.cookie);
  assert.equal(wires.sessions.resolve(raw)?.principal.role, 'writer');
  assert.equal(wires.accounts.setRole(BOOTSTRAP, accounts.writer, 'reader'), true);
  assert.equal(wires.sessions.resolve(raw)?.principal.role, 'reader', 'the exchanged session takes the live role');
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'disabled'), true);
  assert.equal(wires.sessions.resolve(raw), null, 'the exchanged session dies with a disable');
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'active'), true);
  assert.equal(wires.accounts.setRole(BOOTSTRAP, accounts.writer, 'writer'), true);
  wires.accounts.revokeSessions(accounts.writer);
  assert.equal(wires.sessions.resolve(raw), null, 'the exchanged session dies with a revocation');
});

test('the exchanged cookie is an ordinary REST credential: Writer write allowed, downgrade 403, disable 401', async () => {
  assert.ok(wires !== null);
  const writer = await login('writer');
  const exchanged = await exchange((await mintGrant(writer)).ticket);
  assert.equal(exchanged.status, 200);
  const headers = { cookie: exchanged.cookie, 'x-csrf-token': exchanged.csrf, 'content-type': 'application/json' };

  const before = counters['project-create'] ?? 0;
  const allowed = await fetch(`${base}/api/projects/create-project`, { method: 'POST', headers, body: '{}' });
  assert.equal(allowed.status, 200, 'the exchanged cookie must carry the issuing Writer authority');
  assert.equal(counters['project-create'], before + 1);

  assert.equal(wires.accounts.setRole(BOOTSTRAP, accounts.writer, 'reader'), true);
  const refused = await fetch(`${base}/api/projects/create-project`, { method: 'POST', headers, body: '{}' });
  assert.equal(refused.status, 403, 'a downgraded exchanged session must be refused by the live role');
  assert.equal(((await refused.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');
  assert.equal(counters['project-create'], before + 1, 'the refused write must not reach its handler');

  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'disabled'), true);
  const disabled = await fetch(`${base}/api/projects`, { headers: { cookie: exchanged.cookie } });
  assert.equal(disabled.status, 401, 'a disabled exchanged session must be unauthenticated');
  assert.equal(((await disabled.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_UNAUTHENTICATED');
  // Restore the fixture for the later WebSocket criterion.
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'active'), true);
  assert.equal(wires.accounts.setRole(BOOTSTRAP, accounts.writer, 'writer'), true);
});

test('the exchanged cookie authorizes the shipped WebSocket upgrade exactly like a login cookie', async () => {
  assert.ok(wires !== null);
  const upgraded = createWebSocketAuthorizer({ sessions: wires.sessions, tokens: wires.tokens });
  const writer = await login('writer');
  const exchanged = await exchange((await mintGrant(writer)).ticket);
  assert.equal(exchanged.status, 200);
  const viaExchange = upgraded({ cookie: exchanged.cookie });
  assert.equal(viaExchange?.role, 'writer');
  assert.equal(viaExchange?.authMethod, 'session');
  assert.equal(upgraded({ cookie: writer.cookie })?.role, 'writer', 'direct login-cookie authorization stays green');
  assert.equal(upgraded({ cookie: 'cp_shared_session=forged' }), null);

  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'disabled'), true);
  assert.equal(upgraded({ cookie: exchanged.cookie }), null, 'a disabled exchanged session must be refused at the upgrade');
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'active'), true);
});

test('no raw ticket, cookie or CSRF value appears in captured server output', async () => {
  const captured: string[] = [];
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const capture = (...args: unknown[]): void => {
    captured.push(args.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join(' '));
  };
  console.log = capture;
  console.warn = capture;
  console.error = capture;
  console.info = capture;
  let issued: Awaited<ReturnType<typeof mintGrant>>;
  let result: Exchanged;
  try {
    issued = await mintGrant(await login('owner'));
    result = await exchange(issued.ticket);
  } finally {
    console.log = originals.log;
    console.warn = originals.warn;
    console.error = originals.error;
    console.info = originals.info;
  }
  assert.equal(result.status, 200);
  const output = captured.join('\n');
  for (const secret of [issued.ticket, result.cookie, result.csrf]) {
    assert.ok(!output.includes(secret), 'server output must not carry a ticket, cookie or CSRF value');
  }
});
