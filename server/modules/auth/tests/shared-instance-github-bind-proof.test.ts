/**
 * AC-4 (gap-shared-instance-github-oauth-owner-config): the first-authorization
 * bind proof cookie.
 *
 * The session cookie stays `SameSite=Strict`. GitHub's own consent page makes the
 * return navigation cross-site, so the Strict session is absent on the callback;
 * bind start therefore mints a scoped `SameSite=Lax` proof that proves the same
 * account and state. This criterion drives the REAL router over a temp SQLite
 * database and asserts the mapping row count does not move on every refusal.
 *
 * Run: npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-github-bind-proof.test.ts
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

import {
  GITHUB_BIND_PROOF_COOKIE,
  GITHUB_BIND_PROOF_MAX_AGE_SECONDS,
  GITHUB_BIND_PROOF_PATH,
  signGithubBindProof,
} from '../shared-instance/github-bind-proof.js';

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-github-bind-proof-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'bind-proof.db');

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

const SECRET = 'shared-instance-github-bind-proof-criterion-secret';
const accountService = createAccountService({ accounts: userDb });
const sessionService = createSessionService({ accounts: accountService, secret: SECRET });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });

const CODE_USERS: Record<string, { subject: string; username: string }> = {
  'code-a': { subject: '3001', username: 'gh-binder-a' },
  'code-b': { subject: '3002', username: 'gh-binder-b' },
  'code-c': { subject: '3003', username: 'gh-binder-c' },
};
const upstream = {
  async exchangeCode({ code }: { code: string }): Promise<string | null> {
    return CODE_USERS[code] === undefined ? null : `token:${code}`;
  },
  async fetchUser(token: string): Promise<{ subject: string; username: string } | null> {
    return token.startsWith('token:') ? CODE_USERS[token.slice(6)] ?? null : null;
  },
};
const config = {
  clientId: 'proof-client',
  clientSecret: 'proof-secret',
  callbackUrl: 'https://cp.example/api/shared-instance/github/callback',
  authorizeUrl: 'https://github.example/login/oauth/authorize',
  tokenUrl: 'https://github.example/login/oauth/access_token',
  apiBaseUrl: 'https://api.github.example',
};
const github = createGithubOAuthService({ identities: githubIdentitiesDb, accounts: accountService, upstream, config });
const oauthConfig = createGithubOAuthConfigSource({ configPath: path.join(tempDirectory, 'github-oauth.json'), env: {} });
const auth = createSharedInstanceAuth({ sessions: sessionService, tokens: tokenService });
const githubRoutes = createSharedInstanceGithubRouter({
  github,
  sessions: sessionService,
  auth,
  oauthConfig,
  bindProofSecret: SECRET,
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

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
const mappingCount = (): number =>
  (getConnection().prepare('SELECT COUNT(*) AS c FROM shared_instance_github_identities').get() as { c: number }).c;

function setCookies(response: globalThis.Response): string[] {
  return (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
}

async function passwordLogin(username: string, password: string): Promise<{ cookie: string; csrf: string }> {
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { csrfToken: string };
  const cookie = setCookies(response)[0]?.split(';')[0] ?? '';
  return { cookie, csrf: body.csrfToken };
}

async function bindStart(session: { cookie: string; csrf: string }) {
  const response = await fetch(`${base}/api/shared-instance/github/bind/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
    body: '{}',
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { authorizationUrl: string };
  const setCookie = setCookies(response)[0] ?? '';
  const proof = /(?:^|;\s*)cp_github_bind_proof=([^;]+)/.exec(setCookie)?.[1] ?? '';
  const state = new URL(body.authorizationUrl).searchParams.get('state') ?? '';
  return { setCookie, proof, state, authorizationUrl: body.authorizationUrl };
}

async function callback(state: string, cookie?: string, code = 'code-a'): Promise<globalThis.Response> {
  const url = new URL(`${base}/api/shared-instance/github/callback`);
  url.searchParams.set('code', code);
  url.searchParams.set('state', state);
  return fetch(url, { redirect: 'manual', headers: cookie === undefined ? {} : { cookie } });
}

test('setup: two unlinked local accounts', async () => {
  const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };
  await accountService.createAccount(OWNER, { username: 'binder', password: 'binder-password', role: 'writer' });
  await accountService.createAccount(OWNER, { username: 'binder2', password: 'binder2-password', role: 'writer' });
});

test('AC-4: bind start mints a scoped Lax proof and requires it when the Strict session is absent', async (t) => {
  const binder = await passwordLogin('binder', 'binder-password');
  const started = await bindStart(binder);
  assert.ok(started.proof.length > 20, 'bind start sets a proof cookie');
  assert.match(started.setCookie, /HttpOnly/);
  assert.match(started.setCookie, /SameSite=Lax/);
  assert.ok(started.setCookie.includes(`Path=${GITHUB_BIND_PROOF_PATH}`), 'the proof is scoped to the callback path');
  const maxAge = Number(/Max-Age=(\d+)/.exec(started.setCookie)?.[1] ?? Number.NaN);
  assert.ok(Number.isFinite(maxAge) && maxAge > 0 && maxAge <= GITHUB_BIND_PROOF_MAX_AGE_SECONDS, `Max-Age must be within the window, saw ${maxAge}`);
  assert.ok(!/SameSite=Strict/.test(started.setCookie), 'the proof must not be Strict');

  // No Strict session (the cross-site return), a valid proof: the bind succeeds, and
  // the callback clears the proof.
  let mappings = mappingCount();
  let response = await callback(started.state, `${GITHUB_BIND_PROOF_COOKIE}=${started.proof}`);
  assert.equal(new URL(response.headers.get('location') ?? '/', base).searchParams.get('github'), 'connected');
  assert.equal(mappingCount(), mappings + 1, 'a valid proof writes the mapping');
  const clear = setCookies(response).find((value) => value.includes(GITHUB_BIND_PROOF_COOKIE)) ?? '';
  assert.match(clear, /Max-Age=0/, 'the callback clears the proof');
  t.diagnostic(`bind proof http=302 github=connected mapping=+1 clear=Max-Age=0`);

  // No session and no proof: refused, nothing written.
  mappings = mappingCount();
  const noProof = await bindStart(binder);
  response = await callback(noProof.state);
  assert.equal(new URL(response.headers.get('location') ?? '/', base).searchParams.get('reason'), 'session_required');
  assert.equal(mappingCount(), mappings, 'a bind with neither session nor proof writes nothing');

  // A tampered proof is refused and writes nothing.
  const tampered = await bindStart(binder);
  response = await callback(tampered.state, `${GITHUB_BIND_PROOF_COOKIE}=${tampered.proof.slice(0, -2)}xx`);
  assert.equal(new URL(response.headers.get('location') ?? '/', base).searchParams.get('reason'), 'session_required');
  assert.equal(mappingCount(), mappings, 'a tampered proof writes nothing');

  // A proof signed for ANOTHER userId is refused.
  const binderId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('binder') as { id: number }).id;
  const ownerId = (getConnection().prepare('SELECT id FROM users WHERE username = ?').get('binder2') as { id: number }).id;
  const wrongUser = await bindStart(binder);
  const otherUserProof = signGithubBindProof({ userId: ownerId, stateHash: sha256Hex(wrongUser.state), exp: Date.now() + 60_000 }, SECRET);
  response = await callback(wrongUser.state, `${GITHUB_BIND_PROOF_COOKIE}=${otherUserProof}`);
  assert.equal(new URL(response.headers.get('location') ?? '/', base).searchParams.get('reason'), 'session_mismatch');
  assert.equal(mappingCount(), mappings, 'a proof for another user writes nothing');

  // A proof for the right user but a DIFFERENT state hash is refused.
  const wrongState = await bindStart(binder);
  const wrongStateProof = signGithubBindProof({ userId: binderId, stateHash: sha256Hex('other-state'), exp: Date.now() + 60_000 }, SECRET);
  response = await callback(wrongState.state, `${GITHUB_BIND_PROOF_COOKIE}=${wrongStateProof}`);
  assert.equal(new URL(response.headers.get('location') ?? '/', base).searchParams.get('reason'), 'session_mismatch');
  assert.equal(mappingCount(), mappings, 'a proof for another state writes nothing');
  t.diagnostic(`no-proof/tampered/wrong-user/wrong-state=302 refused mappings=${mappings}->${mappingCount()}`);
});

test('AC-4: a session-only bind (GitHub direct 302) still succeeds; login never sets a proof', async (t) => {
  const binder2 = await passwordLogin('binder2', 'binder2-password');
  const started = await bindStart(binder2);
  const mappings = mappingCount();
  // The Strict cookie IS sent for a same-site direct return; no proof is needed.
  const response = await callback(started.state, binder2.cookie, 'code-b');
  assert.equal(new URL(response.headers.get('location') ?? '/', base).searchParams.get('github'), 'connected');
  assert.equal(mappingCount(), mappings + 1, 'a valid session writes the mapping without a proof');

  // Login start sets no proof cookie; a login callback sets a session, never a proof.
  const loginStart = await fetch(`${base}/api/shared-instance/github/login/start`, { redirect: 'manual' });
  assert.equal(loginStart.status, 302);
  assert.ok(setCookies(loginStart).every((value) => !value.includes(GITHUB_BIND_PROOF_COOKIE)), 'login start sets no proof');
  const loginCallback = await fetch(`${base}/api/shared-instance/github/callback?code=x&state=x`, { redirect: 'manual' });
  assert.equal(loginCallback.status, 302);
  assert.ok(setCookies(loginCallback).every((value) => !value.includes(GITHUB_BIND_PROOF_COOKIE)), 'a login callback sets no proof');
  t.diagnostic(`session-bind=connected mapping=+1 login-proof=none`);
});
