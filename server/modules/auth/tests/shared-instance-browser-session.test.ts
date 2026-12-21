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
process.env.SHARED_INSTANCE_SESSION_SECRET = 'shared-instance-browser-session-criterion-secret';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-browser-session-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'handoff.db');

const { closeConnection, getConnection, initializeDatabase } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { mountSharedInstanceRestGate } = await import('../shared-instance-rest-wiring.js');
const { createBrowserSessionHandoff, hashBrowserSessionTicket, BROWSER_SESSION_REMEMBERED_TTL_MS, BROWSER_SESSION_STANDARD_TTL_MS } = await import('../shared-instance/browser-session-handoff.js');
const { createSessionService } = await import('../shared-instance/sessions.js');
const { createBrowserSessionDeviceFlow } = await import('../shared-instance/browser-session-device-flow.js');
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

type Exchanged = {
  status: number;
  cookie: string;
  /** The whole Set-Cookie header, so a criterion can read Max-Age. */
  setCookie: string;
  role: string;
  csrf: string;
  expiresAt: number;
  body: Record<string, unknown>;
};

async function exchange(ticket: string | undefined, body?: unknown): Promise<Exchanged> {
  const headers: Record<string, string> = {};
  if (ticket !== undefined) headers['x-browser-session-ticket'] = ticket;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}/api/shared-instance/browser-session/exchange`, {
    method: 'POST',
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = (await response.json()) as Record<string, unknown>;
  return {
    status: response.status,
    cookie: cookieFrom(response),
    setCookie: response.headers.get('set-cookie') ?? '',
    role: String(parsed.role ?? ''),
    csrf: String(parsed.csrfToken ?? ''),
    expiresAt: Number(parsed.expiresAt ?? 0),
    body: parsed,
  };
}

/** The raw cookie value out of a `LoginResult.cookie` header string. */
function loginCookieValue(cookie: string): string {
  return cookie.split(';')[0].slice(`${SHARED_SESSION_COOKIE}=`.length);
}

/** The `Max-Age` the browser is told to keep the exchanged cookie. */
function maxAgeSeconds(setCookie: string): number {
  const match = /Max-Age=(\d+)/.exec(setCookie);
  assert.ok(match, `Set-Cookie must carry Max-Age, saw ${setCookie}`);
  return Number(match[1]);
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

test('a grant (the one-time ticket) lives at most 15 minutes and only its SHA-256 hash is persisted', async () => {
  const session = await login('writer');
  const issued = await mintGrant(session);
  assert.equal(issued.status, 201);
  // This is the TICKET window, not the exchanged cookie: the cookie's lifetime is
  // the standard or remembered tier asserted separately below.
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

// ─────────────── device authorization (gap-shared-instance-mcp-device-flow) ───────────────
// The loopback ticket intake is replaced by a server-mediated Device Authorization
// Grant: the runner starts a request for one exact origin/session + declared policy,
// the user's already-signed-in browser reads and approves it, and the runner polls
// for ONE handoff ticket. These arms prove the request lifecycle over the SHIPPED
// routes and, with an injected clock, the expiry/interval/slow_down edges.

const DEVICE_ORIGIN = 'https://cloudpit.example';
const DEVICE_SESSION_PATH = '/session/hbs-seeded-test-session';

async function startDevice(body: Record<string, unknown> = {}): Promise<{
  status: number;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}> {
  const response = await fetch(`${base}/api/shared-instance/device/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ origin: DEVICE_ORIGIN, sessionPath: DEVICE_SESSION_PATH, ...body }),
  });
  const parsed = (await response.json()) as Record<string, unknown>;
  return {
    status: response.status,
    deviceCode: String(parsed.deviceCode ?? ''),
    userCode: String(parsed.userCode ?? ''),
    verificationUri: String(parsed.verificationUri ?? ''),
    expiresIn: Number(parsed.expiresIn ?? 0),
    interval: Number(parsed.interval ?? 0),
  };
}

async function deviceCall(
  path: string,
  session: Session,
  body: Record<string, unknown>,
  origin = DEVICE_ORIGIN,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${base}/api/shared-instance/device/${path}`, {
    method: 'POST',
    headers: { ...authHeaders(session), 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function pollDevice(deviceCode: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${base}/api/shared-instance/device/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceCode }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

test('device flow: each role starts, the page shows the exact request, approval binds the principal, one ticket retrieves', async () => {
  assert.ok(wires !== null);
  for (const role of ['reader', 'writer', 'owner'] as const) {
    const requested = ['DELETE /api/shared-instance/browser-session/grants/1'];
    const started = await startDevice({ requestedMutations: requested });
    assert.equal(started.status, 201, `${role}: the public start must answer 201`);
    assert.ok(started.deviceCode.length >= 32, `${role}: a high-entropy device code is required`);
    assert.match(started.userCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(started.verificationUri, `${DEVICE_ORIGIN}/device?user-code=${started.userCode}`);
    assert.ok(started.expiresIn > 0 && started.expiresIn <= 15 * 60, `${role}: expiry is bounded to fifteen minutes`);
    assert.ok(started.interval >= 5);

    // Hash-only storage: no plaintext device or user code is persisted.
    const row = getConnection()
      .prepare('SELECT * FROM shared_instance_browser_session_device_requests WHERE device_code_hash = ?')
      .get(createHash('sha256').update(started.deviceCode).digest('hex')) as Record<string, unknown>;
    assert.ok(row, `${role}: the request must be stored`);
    assert.equal(row.user_code_hash, createHash('sha256').update(started.userCode.replace(/-/g, '')).digest('hex'));
    assert.equal(row.origin, DEVICE_ORIGIN);
    assert.equal(row.session_path, DEVICE_SESSION_PATH);
    assert.equal(row.requested_mutations, JSON.stringify(requested));
    assert.equal(row.status, 'pending');
    assert.ok(!JSON.stringify(row).includes(started.deviceCode), `${role}: the device code must not be stored in plaintext`);
    assert.ok(!JSON.stringify(row).includes(started.userCode), `${role}: the user code must not be stored in plaintext`);

    const session = await login(role);
    // An approval posted from another origin is refused BEFORE it is written.
    const foreign = await deviceCall('lookup', session, { userCode: started.userCode }, 'https://evil.example');
    assert.equal(foreign.status, 403, `${role}: a foreign Origin must not read the request`);

    const looked = await deviceCall('lookup', session, { userCode: started.userCode });
    assert.equal(looked.status, 200);
    const view = looked.body.request as Record<string, unknown>;
    assert.equal(view.origin, DEVICE_ORIGIN);
    assert.equal(view.sessionPath, DEVICE_SESSION_PATH);
    assert.deepEqual(view.requestedMutations, requested);
    assert.equal(view.readOnlyDefault, true);
    assert.equal(view.role, role);

    // A body naming another account or a higher role changes nothing.
    const decided = await deviceCall('decision', session, {
      userCode: started.userCode,
      decision: 'approve',
      userId: accounts.owner,
      role: 'owner',
    });
    assert.equal(decided.status, 200, `${role}: the signed-in principal must be able to approve`);
    assert.equal((decided.body.request as Record<string, unknown>).role, role, `${role}: the approval binds the principal's role`);

    const approved = await pollDevice(started.deviceCode);
    assert.equal(approved.status, 200, `${role}: the runner must retrieve the approved ticket`);
    assert.equal(approved.body.role, role);
    const exchanged = await exchange(String(approved.body.ticket ?? ''));
    assert.equal(exchanged.status, 200, `${role}: the retrieved ticket must exchange`);
    assert.equal(exchanged.role, role);
    const resolved = wires.sessions.resolve(cookieValue(exchanged.cookie));
    assert.equal(resolved?.principal.role, role, `${role}: the cookie must carry the approving principal`);
    // Single retrieval: the same device code cannot mint a second ticket.
    const replay = await pollDevice(started.deviceCode);
    assert.equal(replay.status, 400);
    assert.equal((replay.body.error as { code: string }).code, 'access_denied');
  }
});

test('device flow: denial, wrong user, expiry and live role/session changes never produce a ticket', async () => {
  assert.ok(wires !== null);
  let clock = 1_000_000;
  const flow = createBrowserSessionDeviceFlow({ accounts: wires.accounts, handoff: wires.browserSession, now: () => clock });
  const readerSession = await login('reader');
  const writerSession = await login('writer');
  const readerPrincipal = wires.sessions.resolve(cookieValue(readerSession.cookie))?.principal;
  const writerPrincipal = wires.sessions.resolve(cookieValue(writerSession.cookie))?.principal;
  assert.ok(readerPrincipal && writerPrincipal);
  const started = () => flow.start({ origin: DEVICE_ORIGIN, sessionPath: DEVICE_SESSION_PATH }, 'device-criterion');

  // Denial: the runner never receives a ticket.
  const denied = started();
  assert.equal(flow.decide(readerPrincipal, { userCode: denied.userCode, decision: 'deny' }, 'device-criterion').status, 'denied');
  assert.equal(flow.poll(denied.deviceCode).status, 'access_denied');

  // Wrong user: a second signed-in account cannot read or decide another's approval.
  const wrong = started();
  flow.decide(writerPrincipal, { userCode: wrong.userCode, decision: 'approve' }, 'device-criterion');
  assert.throws(
    () => flow.lookup(readerPrincipal, wrong.userCode, 'device-criterion'),
    (error: unknown) => error instanceof AppError && error.code === 'SHARED_INSTANCE_DEVICE_WRONG_USER' && error.statusCode === 403,
  );
  assert.throws(
    () => flow.decide(readerPrincipal, { userCode: wrong.userCode, decision: 'deny' }, 'device-criterion'),
    (error: unknown) => error instanceof AppError && error.code === 'SHARED_INSTANCE_DEVICE_WRONG_USER',
  );

  // Expiry: a pending request past its window can never be approved or polled into a ticket.
  const expiring = started();
  const expiringRow = flow.inspect(expiring.deviceCode);
  assert.ok(expiringRow);
  clock = expiringRow.expires_at + 1;
  const expiredPoll = flow.poll(expiring.deviceCode);
  assert.equal(expiredPoll.status, 'expired_token');
  assert.throws(
    () => flow.decide(writerPrincipal, { userCode: expiring.userCode, decision: 'approve' }, 'device-criterion'),
    (error: unknown) => error instanceof AppError && error.code === 'SHARED_INSTANCE_DEVICE_EXPIRED',
  );

  // A role change after approval refuses the pending ticket.
  clock = 2_000_000;
  const roleChanged = started();
  flow.decide(writerPrincipal, { userCode: roleChanged.userCode, decision: 'approve' }, 'device-criterion');
  assert.equal(wires.accounts.setRole(BOOTSTRAP, accounts.writer, 'reader'), true);
  assert.equal(flow.poll(roleChanged.deviceCode).status, 'access_denied');
  assert.equal(wires.accounts.setRole(BOOTSTRAP, accounts.writer, 'writer'), true);

  // A session-version change (revocation/password change) refuses it too.
  const revoked = started();
  flow.decide(writerPrincipal, { userCode: revoked.userCode, decision: 'approve' }, 'device-criterion');
  wires.accounts.revokeSessions(accounts.writer);
  assert.equal(flow.poll(revoked.deviceCode).status, 'access_denied');

  // A disabled account refuses it as well.
  const disabled = started();
  flow.decide(writerPrincipal, { userCode: disabled.userCode, decision: 'approve' }, 'device-criterion');
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'disabled'), true);
  assert.equal(flow.poll(disabled.deviceCode).status, 'access_denied');
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, accounts.writer, 'active'), true);
});

test('device flow: pending outlives 120 seconds, slow_down is respected, retrieval is single', async () => {
  assert.ok(wires !== null);
  let clock = 1_000_000;
  const flow = createBrowserSessionDeviceFlow({ accounts: wires.accounts, handoff: wires.browserSession, now: () => clock });
  const writerSession = await login('writer');
  const principal = wires.sessions.resolve(cookieValue(writerSession.cookie))?.principal;
  assert.ok(principal);
  const started = flow.start({ origin: DEVICE_ORIGIN, sessionPath: DEVICE_SESSION_PATH }, 'device-interval');

  // Well past the old two-minute intake: still pending, not failed.
  clock += 121_000;
  assert.equal(flow.poll(started.deviceCode).status, 'pending');

  // Polling faster than the advertised interval answers slow_down and grows it.
  const fast = flow.poll(started.deviceCode);
  assert.equal(fast.status, 'slow_down');
  assert.ok(fast.status === 'slow_down' && fast.intervalMs > 5_000);

  assert.equal(flow.decide(principal, { userCode: started.userCode, decision: 'approve' }, 'device-interval').status, 'approved');
  clock += 11_000;
  const approved = flow.poll(started.deviceCode);
  assert.equal(approved.status, 'approved');
  assert.ok(approved.status === 'approved' && approved.ticket.length > 20);
  // A second poll after retrieval is refused.
  clock += 11_000;
  assert.equal(flow.poll(started.deviceCode).status, 'access_denied');
});

test('device flow: start and decision attempts are rate-limited and codes are never logged', async () => {
  assert.ok(wires !== null);
  const flow = createBrowserSessionDeviceFlow({
    accounts: wires.accounts,
    handoff: wires.browserSession,
    now: () => 1_000_000,
    startLimit: 2,
    decisionLimit: 2,
  });
  const one = { origin: DEVICE_ORIGIN, sessionPath: DEVICE_SESSION_PATH };
  flow.start(one, 'start-ip');
  flow.start(one, 'start-ip');
  assert.throws(
    () => flow.start(one, 'start-ip'),
    (error: unknown) => error instanceof AppError && error.code === 'SHARED_INSTANCE_DEVICE_RATE_LIMITED' && error.statusCode === 429,
  );
  const started = flow.start(one, 'other-ip');
  const readerSession = await login('reader');
  const principal = wires.sessions.resolve(cookieValue(readerSession.cookie))?.principal;
  assert.ok(principal);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.throws(
      () => flow.lookup(principal, 'AAAA-AAAA', 'decision-ip'),
      (error: unknown) => error instanceof AppError && error.code === 'SHARED_INSTANCE_DEVICE_CODE_INVALID',
    );
  }
  assert.throws(
    () => flow.lookup(principal, started.userCode, 'decision-ip'),
    (error: unknown) => error instanceof AppError && error.code === 'SHARED_INSTANCE_DEVICE_RATE_LIMITED',
  );

  // Captured output of one complete HTTP lifecycle must carry no code/ticket/cookie/CSRF.
  const captured: string[] = [];
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const capture = (...args: unknown[]): void => {
    captured.push(args.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join(' '));
  };
  console.log = capture;
  console.warn = capture;
  console.error = capture;
  console.info = capture;
  let reached: { started: Awaited<ReturnType<typeof startDevice>>; exchanged: Exchanged } | null = null;
  try {
    const live = await startDevice();
    const session = await login('reader');
    await deviceCall('lookup', session, { userCode: live.userCode });
    await deviceCall('decision', session, { userCode: live.userCode, decision: 'approve', remember: true });
    const polled = await pollDevice(live.deviceCode);
    reached = { started: live, exchanged: await exchange(String(polled.body.ticket ?? '')) };
  } finally {
    console.log = originals.log;
    console.warn = originals.warn;
    console.error = originals.error;
    console.info = originals.info;
  }
  assert.ok(reached);
  assert.equal(maxAgeSeconds(reached.exchanged.setCookie), 604_800, 'the no-secret capture also covers the remembered path');
  const output = captured.join('\n');
  for (const secret of [reached.started.deviceCode, reached.started.userCode, reached.exchanged.cookie, reached.exchanged.csrf, PASSWORD]) {
    assert.ok(!output.includes(secret), 'server output must not carry a device code, user code, cookie, CSRF value or password');
  }
});

// ─────────────── remembered browser lifetime (gap-shared-instance-device-flow-remembered-browser) ───────────────
// The fifteen-minute ceiling is replaced by two named tiers. The approving user picks
// the standard fifteen minutes or, with an explicit tick, at most seven days; the
// lifetime is recorded server-side on the grant, so the unauthenticated exchange can
// only read it. These arms pin the tier mapping, the consent, the refusals, the two
// expiry boundaries and the post-exchange revocation.

test('only an explicit remembered approval grants seven days; the runner cannot choose or upgrade the lifetime', async () => {
  assert.ok(wires !== null);
  const owner = await login('owner');

  // The direct grant route has no lifetime input: a body naming one is ignored and
  // the exchanged cookie is the standard fifteen minutes.
  const direct = await mintGrant(owner, { lifetime: 'remembered', sessionTtlMs: BROWSER_SESSION_REMEMBERED_TTL_MS });
  const directExchanged = await exchange(direct.ticket);
  assert.equal(directExchanged.status, 200);
  assert.equal(maxAgeSeconds(directExchanged.setCookie), BROWSER_SESSION_STANDARD_TTL_MS / 1000);
  const directRow = getConnection()
    .prepare('SELECT session_ttl_ms FROM shared_instance_browser_session_grants WHERE id = ?')
    .get(direct.grantId) as { session_ttl_ms: number };
  assert.equal(directRow.session_ttl_ms, BROWSER_SESSION_STANDARD_TTL_MS, 'a direct grant is always the standard tier');

  // The page learns both lifetimes from the server, and an unapproved request is not remembered.
  const remembered = await startDevice();
  const looked = await deviceCall('lookup', owner, { userCode: remembered.userCode });
  assert.equal(looked.status, 200);
  const pendingView = looked.body.request as Record<string, unknown>;
  assert.deepEqual(pendingView.sessionLifetimes, { standardSeconds: 900, rememberedSeconds: 604_800 });
  assert.equal(pendingView.remembered, false);

  const decided = await deviceCall('decision', owner, { userCode: remembered.userCode, decision: 'approve', remember: true });
  assert.equal(decided.status, 200);
  assert.equal((decided.body.request as Record<string, unknown>).remembered, true, 'the consent is echoed from the recorded row');

  const polled = await pollDevice(remembered.deviceCode);
  assert.equal(polled.status, 200);
  const granted = await exchange(String(polled.body.ticket ?? ''));
  assert.equal(granted.status, 200);
  assert.equal(maxAgeSeconds(granted.setCookie), BROWSER_SESSION_REMEMBERED_TTL_MS / 1000);
  // The remembered CONSENT never lengthens the one-time TICKET: the retrieved
  // ticket still expires within the fifteen-minute grant ceiling.
  assert.ok(
    Number(polled.body.expiresAt) - Date.now() <= BROWSER_SESSION_STANDARD_TTL_MS,
    'a remembered request\'s one-time ticket still expires within fifteen minutes',
  );
  assert.ok(granted.expiresAt - Date.now() > 6 * 24 * 60 * 60 * 1000, 'the exchanged session must actually be days long');
  const grantRow = getConnection()
    .prepare('SELECT session_ttl_ms FROM shared_instance_browser_session_grants WHERE token_hash = ?')
    .get(hashBrowserSessionTicket(String(polled.body.ticket))) as { session_ttl_ms: number };
  assert.equal(grantRow.session_ttl_ms, BROWSER_SESSION_REMEMBERED_TTL_MS, 'the lifetime is recorded on the grant, not chosen at exchange');

  // The same flow without the tick grants the standard fifteen minutes. This arm
  // runs the service in-process so the file stays inside the public start limiter
  // (five starts per source per minute) that the earlier HTTP arms consume.
  const flow = createBrowserSessionDeviceFlow({ accounts: wires.accounts, handoff: wires.browserSession });
  const ownerPrincipal = wires.sessions.resolve(cookieValue(owner.cookie))?.principal;
  assert.ok(ownerPrincipal);
  const standard = flow.start({ origin: DEVICE_ORIGIN, sessionPath: DEVICE_SESSION_PATH }, 'remembered-standard');
  const standardDecided = flow.decide(ownerPrincipal, { userCode: standard.userCode, decision: 'approve' }, 'remembered-standard');
  assert.equal(standardDecided.remembered, false);
  const standardPoll = flow.poll(standard.deviceCode);
  assert.equal(standardPoll.status, 'approved');
  const standardExchanged = await exchange(standardPoll.status === 'approved' ? standardPoll.ticket : '');
  assert.equal(maxAgeSeconds(standardExchanged.setCookie), BROWSER_SESSION_STANDARD_TTL_MS / 1000);
  assert.ok(
    standardPoll.status === 'approved' && standardPoll.expiresAt - Date.now() <= BROWSER_SESSION_STANDARD_TTL_MS,
    'a standard request\'s one-time ticket still expires within fifteen minutes',
  );

  // The exchange accepts no lifetime input: an extra `lifetime`/`sessionTtlMs` in
  // the unauthenticated body is ignored and the cookie stays the tier recorded on
  // the grant. A runner cannot upgrade its own session by asking.
  const extraField = await exchange((await mintGrant(owner)).ticket, {
    lifetime: 'remembered',
    sessionTtlMs: BROWSER_SESSION_REMEMBERED_TTL_MS,
  });
  assert.equal(extraField.status, 200);
  assert.equal(maxAgeSeconds(extraField.setCookie), BROWSER_SESSION_STANDARD_TTL_MS / 1000, 'an exchange body cannot widen the lifetime');

  // A non-boolean remember is refused before any decision is written.
  const refused = flow.start({ origin: DEVICE_ORIGIN, sessionPath: DEVICE_SESSION_PATH }, 'remembered-invalid');
  assert.throws(
    () => flow.decide(ownerPrincipal, { userCode: refused.userCode, decision: 'approve', remember: 'yes' }, 'remembered-invalid'),
    (error: unknown) => error instanceof AppError
      && error.code === 'SHARED_INSTANCE_DEVICE_DECISION_INVALID'
      && error.statusCode === 400,
  );
  assert.equal(flow.inspect(refused.deviceCode)?.status, 'pending', 'a refused consent must leave the request undecided');
});

test('remembered and standard lifetimes each expire on their own clock; a session-version change kills the remembered cookie', async () => {
  assert.ok(wires !== null);
  let clock = 5_000_000;
  const sessions = createSessionService({
    accounts: wires.accounts,
    secret: 'remembered-lifetime-criterion-secret',
    now: () => clock,
  });
  const handoff = createBrowserSessionHandoff({ accounts: wires.accounts, sessions, now: () => clock });
  const writerSession = await login('writer');
  const principal = wires.sessions.resolve(cookieValue(writerSession.cookie))?.principal;
  assert.ok(principal);

  // Remembered: valid one millisecond before seven days, refused at seven days and after.
  const rememberedGrant = handoff.issue(principal, { lifetime: 'remembered' });
  const remembered = handoff.exchange(rememberedGrant.ticket, { secure: false });
  assert.ok(remembered);
  assert.equal(remembered.expiresAt - clock, BROWSER_SESSION_REMEMBERED_TTL_MS);
  const rememberedRaw = loginCookieValue(remembered.cookie);
  clock += BROWSER_SESSION_REMEMBERED_TTL_MS - 1;
  assert.ok(sessions.resolve(rememberedRaw) !== null, 'a remembered cookie is valid just before seven days');
  clock += 2;
  assert.equal(sessions.resolve(rememberedRaw), null, 'a remembered cookie must be refused after seven days');

  // Standard: the same construction with the default lifetime refuses just after fifteen minutes.
  clock = 6_000_000;
  const standardGrant = handoff.issue(principal);
  const standard = handoff.exchange(standardGrant.ticket, { secure: false });
  assert.ok(standard);
  assert.equal(standard.expiresAt - clock, BROWSER_SESSION_STANDARD_TTL_MS);
  const standardRaw = loginCookieValue(standard.cookie);
  clock += BROWSER_SESSION_STANDARD_TTL_MS - 1;
  assert.ok(sessions.resolve(standardRaw) !== null, 'a standard cookie is valid just before fifteen minutes');
  clock += 2;
  assert.equal(sessions.resolve(standardRaw), null, 'a standard cookie must be refused after fifteen minutes');

  // Session-version change (logout/password change/revocation): an unused remembered
  // grant refuses, and an exchanged remembered cookie stops resolving.
  clock = 7_000_000;
  const unused = handoff.issue(principal, { lifetime: 'remembered' });
  wires.accounts.revokeSessions(accounts.writer);
  assert.equal(handoff.exchange(unused.ticket, { secure: false }), null, 'a version change must invalidate an unused remembered grant');

  const afterBump = handoff.issue(principal, { lifetime: 'remembered' });
  const live = handoff.exchange(afterBump.ticket, { secure: false });
  assert.ok(live);
  const liveRaw = loginCookieValue(live.cookie);
  assert.ok(sessions.resolve(liveRaw) !== null);
  wires.accounts.revokeSessions(accounts.writer);
  assert.equal(sessions.resolve(liveRaw), null, 'a version change must kill an exchanged remembered session');
});

test('an exchanged remembered cookie authenticates REST and WebSocket until a session-version change', async () => {
  assert.ok(wires !== null);
  const writer = await login('writer');
  const principal = wires.sessions.resolve(cookieValue(writer.cookie))?.principal;
  assert.ok(principal);
  // The SHIPPED handoff (default session secret) mints the remembered session so the
  // shipped REST gate and WebSocket authorizer, not a criterion-local service, judge it.
  const grant = wires.browserSession.issue(principal, { lifetime: 'remembered' });
  const issued = wires.browserSession.exchange(grant.ticket, { secure: false });
  assert.ok(issued !== null);
  assert.ok(issued.expiresAt - Date.now() > 6 * 24 * 60 * 60 * 1000, 'a remembered exchange must be days long');
  const cookie = `${SHARED_SESSION_COOKIE}=${loginCookieValue(issued.cookie)}`;

  const upgraded = createWebSocketAuthorizer({ sessions: wires.sessions, tokens: wires.tokens });
  assert.equal(upgraded({ cookie })?.role, 'writer', 'a remembered cookie authorizes the WebSocket upgrade');
  const rest = await fetch(`${base}/api/projects`, { headers: { cookie } });
  assert.equal(rest.status, 200, 'a remembered cookie authenticates REST before revocation');

  wires.accounts.revokeSessions(accounts.writer);
  assert.equal(upgraded({ cookie }), null, 'a version change must kill the remembered WebSocket upgrade');
  const after = await fetch(`${base}/api/projects`, { headers: { cookie } });
  assert.equal(after.status, 401, 'a version change must kill the remembered REST credential');
});
