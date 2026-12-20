/**
 * AC-2/3/4/7 (gap-shared-instance-github-account-auth): the real shared-instance
 * GitHub HTTP surface, over a real temp SQLite database and the shipped router,
 * session issuer and repository. Only the GitHub upstream (code exchange + /user)
 * is injected — no fixture calls a pure function in place of the flow.
 *
 * Pinned here:
 *   · an existing active Reader/Writer/Owner whose GitHub subject is already mapped
 *     completes OAuth and receives the local `cp_shared_session` cookie + CSRF; the
 *     resolved principal and role are the LOCAL account's, unchanged;
 *   · negatives: an unbound subject, a same-username/different-subject subject, a
 *     subject bound elsewhere (bind), a disabled account, and tampered/expired/
 *     bad-purpose/replayed state all refuse and write no mapping or user;
 *   · a bind callback whose local session is absent, someone else's, or stale writes
 *     nothing;
 *   · no GitHub token is ever persisted (`user_credentials` stays empty, no token
 *     column), and login never creates an account;
 *   · the unlink route acts only on the caller's own identity;
 *   · every GitHub route is mounted on the real router and carries its own guard
 *     (anonymous only login start/callback; bind/link/unlink need a session; unsafe
 *     bind/unlink need CSRF).
 *
 * Run: npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-github-auth.test.ts
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-github-auth-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'github-auth.db');

const { accessTokensDb, closeConnection, getConnection, githubIdentitiesDb, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { createAccountService } = await import('../shared-instance/accounts.js');
const { createSessionService } = await import('../shared-instance/sessions.js');
const { createTokenService } = await import('../shared-instance/tokens.js');
const { createSharedInstanceAuth } = await import('../auth.middleware.js');
const { createSharedInstanceAuthRouter } = await import('../auth.routes.js');
const { createGithubOAuthService } = await import('../shared-instance/github-auth.js');
const { createGithubOAuthConfigSource } = await import('../shared-instance/github-oauth-config.js');
const { createSharedInstanceGithubRouter } = await import('../shared-instance/github-routes.js');

const SECRET = 'shared-instance-github-auth-criterion-secret';
const accountService = createAccountService({ accounts: userDb });
const sessionService = createSessionService({ accounts: accountService, secret: SECRET });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });
const auth = createSharedInstanceAuth({ sessions: sessionService, tokens: tokenService });

/** code → the GitHub identity the fake `/user` will report for that code. */
const CODE_USERS: Record<string, { subject: string; username: string }> = {
  'code-owner': { subject: '1001', username: 'gh-owner' },
  'code-writer': { subject: '1002', username: 'gh-writer' },
  'code-reader': { subject: '1003', username: 'gh-reader' },
  'code-unbound': { subject: '9999', username: 'gh-unbound' },
  'code-merge': { subject: '8888', username: 'owner' },
  'code-conflict': { subject: '1001', username: 'gh-owner' },
  'code-bind': { subject: '2001', username: 'gh-reader-bind' },
};
const seenVerifiers: string[] = [];
const upstream = {
  async exchangeCode({ code, codeVerifier }: { code: string; codeVerifier: string }): Promise<string | null> {
    seenVerifiers.push(codeVerifier);
    return CODE_USERS[code] === undefined ? null : `token:${code}`;
  },
  async fetchUser(token: string): Promise<{ subject: string; username: string } | null> {
    return token.startsWith('token:') ? CODE_USERS[token.slice(6)] ?? null : null;
  },
};
const config = {
  clientId: 'cid',
  clientSecret: 'csecret',
  callbackUrl: 'https://cp.example/api/shared-instance/github/callback',
  authorizeUrl: 'https://github.example/login/oauth/authorize',
  tokenUrl: 'https://github.example/login/oauth/access_token',
  apiBaseUrl: 'https://api.github.example',
};
const github = createGithubOAuthService({ identities: githubIdentitiesDb, accounts: accountService, upstream, config });
// The route-level configuration source is independent of the static config the
// service uses here (AC-2 builds its own source-backed service below). It reports
// the same environment triple so `/link` and the Owner GET/PUT agree with reality.
const oauthConfig = createGithubOAuthConfigSource({
  configPath: path.join(tempDirectory, 'github-oauth.json'),
  env: {
    SHARED_INSTANCE_GITHUB_CLIENT_ID: config.clientId,
    SHARED_INSTANCE_GITHUB_CLIENT_SECRET: config.clientSecret,
    SHARED_INSTANCE_PUBLIC_ORIGIN: 'https://cp.example',
    SHARED_INSTANCE_GITHUB_AUTHORIZE_URL: config.authorizeUrl,
    SHARED_INSTANCE_GITHUB_TOKEN_URL: config.tokenUrl,
    SHARED_INSTANCE_GITHUB_API_BASE_URL: config.apiBaseUrl,
  },
});
const BIND_PROOF_SECRET = 'shared-instance-github-bind-proof-criterion-secret';
const githubRoutes = createSharedInstanceGithubRouter({
  github,
  sessions: sessionService,
  auth,
  oauthConfig,
  bindProofSecret: BIND_PROOF_SECRET,
  requireOwner: accountService.requireOwner,
});
const sharedAuthRouter = createSharedInstanceAuthRouter({
  accounts: accountService,
  sessions: sessionService,
  tokens: tokenService,
  auth,
  githubRoutes,
});

const app = express();
app.use(express.json());
app.use('/api', sharedAuthRouter);
app.use((error: unknown, _req: ExpressRequest, res: ExpressResponse, _next: NextFunction) => {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR' } });
});

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

// --- helpers ---------------------------------------------------------------

const count = (table: string): number =>
  (getConnection().prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
const userCount = (): number => count('users');
const mappingCount = (): number => count('shared_instance_github_identities');
const credentialCount = (): number => count('user_credentials');
const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

function cookieFrom(response: globalThis.Response): string {
  const setCookies = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  return (setCookies[0] ?? response.headers.get('set-cookie') ?? '').split(';')[0];
}

function locationOf(response: globalThis.Response): URL {
  return new URL(response.headers.get('location') ?? '/', base);
}

async function startGithubLogin(): Promise<{ state: string; location: URL }> {
  const response = await fetch(`${base}/api/shared-instance/github/login/start`, { redirect: 'manual' });
  assert.equal(response.status, 302, 'login start redirects to GitHub');
  const location = locationOf(response);
  return { state: location.searchParams.get('state') ?? '', location };
}

async function callback(
  query: { code?: string; state?: string },
  cookie?: string,
): Promise<globalThis.Response> {
  const url = new URL(`${base}/api/shared-instance/github/callback`);
  if (query.code !== undefined) url.searchParams.set('code', query.code);
  if (query.state !== undefined) url.searchParams.set('state', query.state);
  return fetch(url, { redirect: 'manual', headers: cookie === undefined ? {} : { cookie } });
}

async function passwordLogin(username: string, password: string): Promise<{ cookie: string; csrf: string }> {
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(response.status, 200, `${username} password login must succeed`);
  const body = (await response.json()) as { csrfToken: string };
  return { cookie: cookieFrom(response), csrf: body.csrfToken };
}

async function bindStart(cookie: string, csrf: string): Promise<{ status: number; state: string; authorizationUrl: string }> {
  const response = await fetch(`${base}/api/shared-instance/github/bind/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
    body: '{}',
  });
  const body = response.status === 200 ? ((await response.json()) as { authorizationUrl: string }) : { authorizationUrl: '' };
  const state = body.authorizationUrl === '' ? '' : new URL(body.authorizationUrl).searchParams.get('state') ?? '';
  return { status: response.status, state, authorizationUrl: body.authorizationUrl };
}

test('setup: an Owner, Writer and Reader each have a bound GitHub subject', async () => {
  const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };
  const owner = await accountService.createAccount(OWNER, { username: 'owner', password: 'owner-password', role: 'owner' });
  const writer = await accountService.createAccount(OWNER, { username: 'writer', password: 'writer-password', role: 'writer' });
  const reader = await accountService.createAccount(OWNER, { username: 'reader', password: 'reader-password', role: 'reader' });
  // A bound-to-nobody account so the bind flows have an unlinked local account.
  await accountService.createAccount(OWNER, { username: 'binder', password: 'binder-password', role: 'writer' });
  for (const [account, subject, username] of [
    [owner, '1001', 'gh-owner'],
    [writer, '1002', 'gh-writer'],
    [reader, '1003', 'gh-reader'],
  ] as const) {
    assert.ok(
      githubIdentitiesDb.createIdentity({ provider: 'github', providerSubject: subject, userId: account.id, providerUsername: username }),
      `identity ${subject} must be bound to ${account.username}`,
    );
  }
});

test('AC-2: every existing role completes OAuth and keeps its LOCAL principal and role', async (t) => {
  for (const [role, code, user, expectedRole] of [
    ['reader', 'code-reader', 'reader', 'reader'],
    ['writer', 'code-writer', 'writer', 'writer'],
    ['owner', 'code-owner', 'owner', 'owner'],
  ] as const) {
    const { state, location } = await startGithubLogin();
    assert.equal(location.origin + location.pathname, config.authorizeUrl, 'start redirects to the configured GitHub authorize URL');
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256', 'PKCE S256 is requested');
    assert.ok((location.searchParams.get('code_challenge') ?? '').length > 10, 'a PKCE challenge is present');

    const response = await callback({ code, state });
    assert.equal(response.status, 302);
    assert.equal(locationOf(response).pathname, '/', 'login success redirects to the fixed SPA root');
    const cookie = cookieFrom(response);
    assert.match(cookie, /^cp_shared_session=/, 'login mints the shared session cookie');

    const session = await fetch(`${base}/api/shared-instance/session`, { headers: { cookie } });
    assert.equal(session.status, 200);
    const principal = ((await session.json()) as { principal: { userId: string; role: string } }).principal;
    const localId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get(user) as { id: number }).id;
    assert.equal(principal.userId, String(localId), `${role}: session userId is the LOCAL account id`);
    assert.equal(principal.role, expectedRole, `${role}: role is unchanged`);
    const storedRole = (getConnection().prepare('SELECT role FROM users WHERE id = ?').get(localId) as { role: string }).role;
    assert.equal(storedRole, expectedRole, `${role}: stored role is unchanged`);
    t.diagnostic(`login role=${role} http=302 set-cookie=cp_shared_session session.userId=${principal.userId} role=${principal.role}`);
  }
  assert.ok(seenVerifiers.every((verifier) => verifier.length > 20), 'the PKCE verifier reaches the code exchange');
  assert.equal(seenVerifiers.length >= 3, true);
});

test('AC-3: unbound / unmerged / disabled subjects and bad state all refuse without writes', async (t) => {
  const usersBefore = userCount();
  const mappingsBefore = mappingCount();

  // Unbound subject: no account is created, no mapping appears.
  let started = await startGithubLogin();
  let response = await callback({ code: 'code-unbound', state: started.state });
  assert.equal(locationOf(response).searchParams.get('reason'), 'not_linked');
  assert.equal(cookieFrom(response), '', 'a refused login sets no cookie');
  assert.equal(userCount(), usersBefore, 'an unbound subject must not create a user');
  assert.equal(mappingCount(), mappingsBefore, 'an unbound subject must not create a mapping');
  t.diagnostic(`unbound=http302 reason=not_linked users=${usersBefore}->${userCount()} mappings=${mappingsBefore}->${mappingCount()}`);

  // Same GitHub username as an existing account, different subject: never merged.
  started = await startGithubLogin();
  response = await callback({ code: 'code-merge', state: started.state });
  assert.equal(locationOf(response).searchParams.get('reason'), 'not_linked');
  assert.equal(userCount(), usersBefore, 'a matching username must NOT merge into an existing account');
  t.diagnostic(`same-username-other-subject=http302 reason=not_linked users=${userCount()}`);

  // Tampered state.
  started = await startGithubLogin();
  response = await callback({ code: 'code-reader', state: `${started.state}x` });
  assert.equal(locationOf(response).searchParams.get('reason'), 'invalid_state');
  assert.equal(cookieFrom(response), '');

  // Expired state (planted directly, already past its expiry).
  getConnection()
    .prepare('INSERT INTO shared_instance_oauth_attempts (state_hash, purpose, user_id, pkce_verifier, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(sha256Hex('expired-state'), 'login', null, 'verifier', new Date(Date.now() - 5_000).toISOString());
  response = await callback({ code: 'code-reader', state: 'expired-state' });
  assert.equal(locationOf(response).searchParams.get('reason'), 'invalid_state');

  // Bad purpose (an attempt whose purpose is not a real flow).
  getConnection()
    .prepare('INSERT INTO shared_instance_oauth_attempts (state_hash, purpose, user_id, pkce_verifier, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(sha256Hex('forged-purpose'), 'forged', null, 'verifier', new Date(Date.now() + 60_000).toISOString());
  response = await callback({ code: 'code-reader', state: 'forged-purpose' });
  assert.equal(locationOf(response).searchParams.get('reason'), 'purpose');

  // Replay: a successful state cannot be redeemed twice.
  started = await startGithubLogin();
  const firstUse = await callback({ code: 'code-reader', state: started.state });
  assert.match(cookieFrom(firstUse), /^cp_shared_session=/);
  const replay = await callback({ code: 'code-reader', state: started.state });
  assert.equal(locationOf(replay).searchParams.get('reason'), 'invalid_state', 'a replayed state is refused');

  // Disabled local account: bound subject cannot log in.
  const readerId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('reader') as { id: number }).id;
  userDb.updateAccountStatus(readerId, 'disabled');
  started = await startGithubLogin();
  response = await callback({ code: 'code-reader', state: started.state });
  assert.equal(locationOf(response).searchParams.get('reason'), 'account_inactive');
  assert.equal(cookieFrom(response), '', 'a disabled account gets no cookie');
  userDb.updateAccountStatus(readerId, 'active');
  t.diagnostic(`tampered/expired/purpose/replay/disabled=http302 reason=invalid_state|purpose|account_inactive users=${userCount()}`);
});

test('AC-3: a bind callback with a missing, foreign or stale session writes no mapping', async (t) => {
  const binderId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('binder') as { id: number }).id;
  const ownerId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('owner') as { id: number }).id;

  // Missing session.
  const binder = await passwordLogin('binder', 'binder-password');
  let started = await bindStart(binder.cookie, binder.csrf);
  assert.equal(started.status, 200);
  let mappings = mappingCount();
  let response = await callback({ code: 'code-bind', state: started.state });
  assert.equal(locationOf(response).searchParams.get('reason'), 'session_required');
  assert.equal(mappingCount(), mappings, 'a bind with no session writes nothing');

  // A subject already bound to ANOTHER account is a conflict, not a re-bind.
  started = await bindStart(binder.cookie, binder.csrf);
  response = await callback({ code: 'code-conflict', state: started.state }, binder.cookie);
  assert.equal(locationOf(response).searchParams.get('reason'), 'conflict');
  assert.equal(mappingCount(), mappings, 'a subject bound elsewhere cannot be re-pointed');
  assert.equal(githubIdentitiesDb.findByIdentity('github', '1001')?.user_id, ownerId, 'the owner keeps its subject');

  // Foreign session (the Owner's cookie on the binder's attempt).
  started = await bindStart(binder.cookie, binder.csrf);
  const owner = await passwordLogin('owner', 'owner-password');
  response = await callback({ code: 'code-bind', state: started.state }, owner.cookie);
  assert.equal(locationOf(response).searchParams.get('reason'), 'session_mismatch');
  assert.equal(mappingCount(), mappings, 'a bind from another account writes nothing');

  // Stale session: the cookie minted before a session_version bump no longer resolves.
  started = await bindStart(binder.cookie, binder.csrf);
  userDb.bumpSessionVersion(binderId);
  response = await callback({ code: 'code-bind', state: started.state }, binder.cookie);
  assert.equal(locationOf(response).searchParams.get('reason'), 'session_required');
  assert.equal(mappingCount(), mappings, 'a bind whose session went stale writes nothing');

  assert.equal(githubIdentitiesDb.findForUser('github', binderId), undefined, 'the binder has no mapping');
  assert.equal(githubIdentitiesDb.findForUser('github', ownerId)?.provider_subject, '1001', 'the owner mapping is intact');
  t.diagnostic(`bind missing/foreign/stale/conflict=http302 reason=session_required|session_mismatch|conflict mappings=${mappings}->${mappingCount()}`);
});

test('AC-4: login and bind persist no GitHub token and create no account', async (t) => {
  const usersBefore = userCount();
  const credentialsBefore = credentialCount();

  const login = await startGithubLogin();
  const loginResponse = await callback({ code: 'code-owner', state: login.state });
  assert.match(cookieFrom(loginResponse), /^cp_shared_session=/);

  const binder = await passwordLogin('binder', 'binder-password');
  const started = await bindStart(binder.cookie, binder.csrf);
  const bindResponse = await callback({ code: 'code-bind', state: started.state }, binder.cookie);
  assert.equal(locationOf(bindResponse).searchParams.get('github'), 'connected');
  assert.match(locationOf(bindResponse).pathname, /^\//, 'bind success redirects to a fixed local path');

  const binderId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('binder') as { id: number }).id;
  const bound = githubIdentitiesDb.findForUser('github', binderId);
  assert.equal(bound?.provider_subject, '2001', 'bind writes the mapping for the local account');
  assert.equal(bound?.provider_username, 'gh-reader-bind', 'the display username is stored, not a token');

  assert.equal(userCount(), usersBefore, 'neither login nor bind creates a user');
  assert.equal(credentialCount(), credentialsBefore, 'no user_credentials row is written');
  assert.equal(
    (getConnection().prepare("SELECT COUNT(*) AS c FROM user_credentials WHERE credential_type LIKE '%github%'").get() as { c: number }).c,
    0,
    'no GitHub credential is stored',
  );
  t.diagnostic(`token-persistence users=${usersBefore}->${userCount()} user_credentials=${credentialsBefore}->${credentialCount()} github_creds=0`);
});

test('AC-3/AC-5: link reports own binding; unlink removes only the caller identity', async (t) => {
  const binderId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('binder') as { id: number }).id;
  const ownerId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('owner') as { id: number }).id;
  const binder = await passwordLogin('binder', 'binder-password');

  const link = await fetch(`${base}/api/shared-instance/github/link`, { headers: { cookie: binder.cookie } });
  assert.equal(link.status, 200);
  const linkBody = (await link.json()) as { success: boolean; linked: boolean; username: string | null; configured: boolean };
  assert.equal(linkBody.success, true);
  assert.equal(linkBody.linked, true);
  assert.equal(linkBody.username, 'gh-reader-bind');
  assert.equal(linkBody.configured, true, 'the link reading reports the OAuth flow is configured');

  // Unlink carries a forged target, but only the caller's own identity is removed.
  const unlink = await fetch(`${base}/api/shared-instance/github/unlink`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: binder.cookie, 'x-csrf-token': binder.csrf },
    body: JSON.stringify({ userId: ownerId }),
  });
  assert.equal(unlink.status, 200);
  assert.equal(((await unlink.json()) as { success: boolean }).success, true);
  assert.equal(githubIdentitiesDb.findForUser('github', binderId), undefined, 'the binder identity is removed');
  assert.equal(githubIdentitiesDb.findForUser('github', ownerId)?.provider_subject, '1001', 'the owner identity is untouched by the target');

  // After unlink the GitHub subject no longer logs in.
  const started = await startGithubLogin();
  const response = await callback({ code: 'code-bind', state: started.state });
  assert.equal(locationOf(response).searchParams.get('reason'), 'not_linked', 'an unlinked subject cannot log in');
  t.diagnostic(`unlink target=forged success=true reader-mapping=removed owner-mapping=intact post-unlink-login=not_linked`);
});

test('AC-7: every GitHub route is mounted and carries its own guard', async (t) => {
  const keys = new Set(
    [...collectRoutes(sharedAuthRouter as never, ''), ...collectRoutes(githubRoutes as never, '')]
      .map((route) => `${route.method} ${route.path}`),
  );
  for (const expected of [
    'GET /shared-instance/github/login/start',
    'GET /shared-instance/github/callback',
    'POST /shared-instance/github/bind/start',
    'GET /shared-instance/github/link',
    'POST /shared-instance/github/unlink',
    'GET /shared-instance/github/config',
    'PUT /shared-instance/github/config',
  ]) {
    assert.ok(keys.has(expected), `the real router must mount ${expected} (saw ${[...keys].join(', ')})`);
  }

  // Anonymous may reach start + callback only.
  assert.equal((await fetch(`${base}/api/shared-instance/github/login/start`, { redirect: 'manual' })).status, 302);
  assert.equal((await callback({ code: 'x', state: 'x' })).status, 302);
  for (const request of [
    fetch(`${base}/api/shared-instance/github/bind/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    fetch(`${base}/api/shared-instance/github/link`),
    fetch(`${base}/api/shared-instance/github/unlink`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    fetch(`${base}/api/shared-instance/github/config`),
    fetch(`${base}/api/shared-instance/github/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' }),
  ]) {
    assert.equal((await request).status, 401, 'an anonymous session-protected GitHub route is 401');
  }

  // A session without CSRF is refused on the unsafe routes.
  const reader = await passwordLogin('reader', 'reader-password');
  assert.equal(
    (await fetch(`${base}/api/shared-instance/github/bind/start`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: reader.cookie }, body: '{}' })).status,
    403,
    'bind start without CSRF is refused',
  );
  assert.equal(
    (await fetch(`${base}/api/shared-instance/github/unlink`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: reader.cookie }, body: '{}' })).status,
    403,
    'unlink without CSRF is refused',
  );
  // With the session's own CSRF the safe/unlocked routes answer.
  assert.equal((await fetch(`${base}/api/shared-instance/github/link`, { headers: { cookie: reader.cookie } })).status, 200);
  assert.equal((await bindStart(reader.cookie, reader.csrf)).status, 200);

  // Reader and Writer are refused the Owner-only configuration, GET and PUT alike.
  const writer = await passwordLogin('writer', 'writer-password');
  for (const session of [reader, writer]) {
    const get = await fetch(`${base}/api/shared-instance/github/config`, { headers: { cookie: session.cookie } });
    assert.equal(get.status, 403, 'a non-Owner configuration GET is refused');
    const put = await fetch(`${base}/api/shared-instance/github/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
      body: JSON.stringify({ clientId: 'x', publicOrigin: 'https://x.example', clientSecret: 'x', expectedVersion: 'missing' }),
    });
    assert.equal(put.status, 403, 'a non-Owner configuration PUT is refused');
    assert.ok(!(await put.text()).includes('x-secret'), 'a refused response never carries a secret');
  }

  // The Owner can read, and a PUT without CSRF is refused before any write.
  const owner = await passwordLogin('owner', 'owner-password');
  const ownerGet = await fetch(`${base}/api/shared-instance/github/config`, { headers: { cookie: owner.cookie } });
  assert.equal(ownerGet.status, 200);
  const ownerReading = ((await ownerGet.json()) as { config: { configured: boolean; version: string } }).config;
  assert.equal(ownerReading.configured, true);
  const noCsrf = await fetch(`${base}/api/shared-instance/github/config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie: owner.cookie },
    body: JSON.stringify({ clientId: 'owner-saved', publicOrigin: 'https://cp.example', clientSecret: 'owner-secret', expectedVersion: ownerReading.version }),
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(((await noCsrf.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_CSRF_INVALID');

  // A CSRF-guarded Owner PUT succeeds; neither response ever echoes the secret.
  const ownerPut = await fetch(`${base}/api/shared-instance/github/config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
    body: JSON.stringify({ clientId: 'owner-saved', publicOrigin: 'https://cp.example', clientSecret: 'owner-secret', expectedVersion: ownerReading.version }),
  });
  const ownerPutText = await ownerPut.text();
  assert.equal(ownerPut.status, 200);
  assert.ok(!ownerPutText.includes('owner-secret'), 'a configuration response never carries the secret');
  const saved = (JSON.parse(ownerPutText) as { config: { source: string; secret: { set: boolean; masked: string } } }).config;
  assert.equal(saved.source, 'settings');
  assert.equal(saved.secret.set, true);
  assert.equal(saved.secret.masked, '********');
  t.diagnostic(`routes mounted=${keys.size} anonymous=start/callback:302 protected:401 no-csrf=403 reader/writer-config=403 owner-config=200 source=settings secret=never-echoed`);
});

test('AC-2: an Owner save is effective on the NEXT start and callback without a rebuild', async (t) => {
  const ownerId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('owner') as { id: number }).id;
  const liveConfig = createGithubOAuthConfigSource({
    configPath: path.join(tempDirectory, 'live-github-oauth.json'),
    env: {},
  });
  const seenConfigs: Array<{ clientId: string; clientSecret: string; callbackUrl: string }> = [];
  const liveGithub = createGithubOAuthService({
    identities: githubIdentitiesDb,
    accounts: accountService,
    configSource: () => liveConfig.effective(),
    upstreamFactory: (live) => {
      seenConfigs.push({ clientId: live.clientId, clientSecret: live.clientSecret, callbackUrl: live.callbackUrl });
      return upstream;
    },
  });

  // Not configured: no URL is issued, in either flow.
  assert.equal(liveGithub.isConfigured(), false);
  assert.equal(liveGithub.startBind(ownerId), null);
  assert.equal(liveGithub.startLogin(), null);

  // First save: the SAME service instance now issues URLs from it.
  liveConfig.write({ clientId: 'first-client', publicOrigin: 'https://one.example', clientSecret: 'first-secret', expectedVersion: 'missing' });
  assert.equal(liveGithub.isConfigured(), true);
  const bindUrl = new URL(liveGithub.startBind(ownerId) ?? '');
  assert.equal(bindUrl.searchParams.get('client_id'), 'first-client');
  assert.equal(bindUrl.searchParams.get('redirect_uri'), 'https://one.example/api/shared-instance/github/callback');
  const firstLogin = new URL(liveGithub.startLogin() ?? '');
  assert.equal(firstLogin.searchParams.get('client_id'), 'first-client');
  const firstOutcome = await liveGithub.callback({ code: 'code-owner', state: firstLogin.searchParams.get('state'), sessionUserId: null });
  assert.equal(firstOutcome.kind, 'login');
  assert.equal(seenConfigs.at(-1)?.clientSecret, 'first-secret', 'the callback exchange uses the saved secret');

  // Second save with a different App: effective immediately, no restart.
  liveConfig.write({
    clientId: 'second-client',
    publicOrigin: 'https://two.example',
    clientSecret: 'second-secret',
    expectedVersion: liveConfig.read().version,
  });
  const secondBind = new URL(liveGithub.startBind(ownerId) ?? '');
  assert.equal(secondBind.searchParams.get('client_id'), 'second-client');
  assert.equal(secondBind.searchParams.get('redirect_uri'), 'https://two.example/api/shared-instance/github/callback');
  const secondLogin = new URL(liveGithub.startLogin() ?? '');
  const secondOutcome = await liveGithub.callback({ code: 'code-owner', state: secondLogin.searchParams.get('state'), sessionUserId: null });
  assert.equal(secondOutcome.kind, 'login');
  assert.equal(seenConfigs.at(-1)?.clientSecret, 'second-secret', 'the second save is effective without a rebuild');
  t.diagnostic(`live-config starts=null->first-client->second-client saved-secret-used=first-secret->second-secret`);
});

// --- real router walk (the coverage half of AC-7) --------------------------
// Collects the flat method+path declarations of ONE real router. The GitHub
// sub-router is mounted with `router.use(githubRoutes)` and its paths are already
// absolute, so walking it with an empty mount recovers them; the behavioural
// fetches above prove the same paths are reachable through the mounted app.

type LayerLike = {
  readonly route?: { readonly path: string | string[]; readonly methods: Record<string, boolean> };
};

function collectRoutes(router: { stack?: readonly LayerLike[] }, mount: string): Array<{ method: string; path: string }> {
  const result: Array<{ method: string; path: string }> = [];
  for (const layer of router.stack ?? []) {
    if (layer.route === undefined) continue;
    const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
    for (const method of Object.keys(layer.route.methods)) {
      if (method === '_all') continue;
      for (const routePath of paths) result.push({ method: method.toUpperCase(), path: `${mount}${routePath}` });
    }
  }
  return result;
}
