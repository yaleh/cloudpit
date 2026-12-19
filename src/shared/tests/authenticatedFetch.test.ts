import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import {
  AUTH_SESSION_EXPIRED_EVENT,
  AUTH_TOKEN_REFRESHED_EVENT,
  SHARED_INSTANCE_CSRF_STORAGE_KEY,
} from '@/shared/authToken';

/**
 * The consumer side of the JWT lifecycle that authToken.ts owns.
 * authToken.test.ts covers the primitives; nothing covered the request helper
 * that calls them on every API call in the app.
 *
 * IS_PLATFORM is resolved at module scope from a build-time flag and decides
 * whether the app authenticates with a bearer token at all, so each test loads
 * a fresh copy of api.ts with the flag stubbed. Reading the ambient value would
 * make these tests agree with whatever .env the machine happens to have — this
 * workspace has VITE_IS_PLATFORM=true, CI does not.
 */

const loadFetch = async (isPlatform: boolean) => {
  vi.stubEnv('VITE_IS_PLATFORM', isPlatform ? 'true' : 'false');
  vi.resetModules();
  return (await import('@/shared/api')).authenticatedFetch;
};

const makeToken = (payload: Record<string, unknown>) => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
};

// `issuedAtOffsetSeconds` lets a test order two tokens without waiting for the
// wall clock: a renewal is only adopted when it is STRICTLY newer than the token
// held (see `acceptRefreshedAuthToken`), and two `liveToken()` calls in the same
// second are indistinguishable by `iat`.
const liveToken = (issuedAtOffsetSeconds = 0) => {
  const now = Math.floor(Date.now() / 1000) + issuedAtOffsetSeconds;
  return makeToken({ iat: now, exp: now + 600 });
};

const expiredToken = () => {
  const now = Math.floor(Date.now() / 1000);
  return makeToken({ iat: now - 7200, exp: now - 3600 });
};

let lastInit: RequestInit | undefined;

const respondWith = (headers: Record<string, string> = {}) => {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    lastInit = init;
    return new Response('{}', { status: 200, headers });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const sentHeaders = () => (lastInit?.headers ?? {}) as Record<string, string>;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  lastInit = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('a live token is sent as a bearer credential', async () => {
  const token = liveToken();
  localStorage.setItem('auth-token', token);
  respondWith();

  await (await loadFetch(false))('/api/projects');

  assert.equal(sentHeaders().Authorization, `Bearer ${token}`);
});

test('platform builds send no bearer token, because the session is a cookie', async () => {
  const token = liveToken();
  localStorage.setItem('auth-token', token);
  respondWith();

  await (await loadFetch(true))('/api/projects');

  assert.equal('Authorization' in sentHeaders(), false);
});

test('an expired token is still sent, because only the server may refuse it', async () => {
  // The client no longer pre-judges `exp`. Dropping the token here — as it used
  // to — is exactly what made the server see a request with no credential, and
  // left a clock-skew sign-out indistinguishable from a real expiry on the wire.
  const token = expiredToken();
  localStorage.setItem('auth-token', token);
  let expiries = 0;
  const onExpired = () => {
    expiries += 1;
  };
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, onExpired);
  respondWith();

  await (await loadFetch(false))('/api/projects');

  window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, onExpired);
  assert.equal(sentHeaders().Authorization, `Bearer ${token}`);
  assert.equal(localStorage.getItem('auth-token'), token);
  assert.equal(expiries, 0, 'the client must not announce a lapse off its own clock');
});

test('no token means no Authorization header at all', async () => {
  respondWith();

  await (await loadFetch(false))('/api/projects');

  assert.equal('Authorization' in sentHeaders(), false);
});

test('a JSON body is labelled as JSON', async () => {
  respondWith();

  await (await loadFetch(false))('/api/projects', { method: 'POST', body: '{"a":1}' });

  assert.equal(sentHeaders()['Content-Type'], 'application/json');
});

test('a FormData body is left for the browser to label', async () => {
  // Setting Content-Type by hand drops the multipart boundary and the upload
  // arrives unparseable.
  respondWith();

  await (await loadFetch(false))('/api/upload', { method: 'POST', body: new FormData() });

  assert.equal('Content-Type' in sentHeaders(), false);
});

test('a caller header wins over the default', async () => {
  respondWith();

  await (await loadFetch(false))('/api/projects', {
    method: 'POST',
    body: 'raw',
    headers: { 'Content-Type': 'text/plain' },
  });

  assert.equal(sentHeaders()['Content-Type'], 'text/plain');
});

// ─── Shared-instance CSRF on the app's own request path ─────────────────────
//
// The session cookie is HttpOnly and the server refuses an unsafe request that
// does not echo the per-tab CSRF token (403 `SHARED_INSTANCE_CSRF_INVALID`,
// before any handler). These pin the reading whose absence made a new session
// impossible under shared mode: `POST /api/providers/sessions` went out with no
// header and could never reach the handler.

test('an unsafe shared-instance request echoes the per-tab CSRF token', async () => {
  sessionStorage.setItem(SHARED_INSTANCE_CSRF_STORAGE_KEY, 'csrf-owner-tab');
  respondWith();

  await (await loadFetch(false))('/api/providers/sessions', { method: 'POST', body: '{}' });

  assert.equal(sentHeaders()['x-csrf-token'], 'csrf-owner-tab');
});

test('every unsafe verb carries the token; safe methods never do', async () => {
  sessionStorage.setItem(SHARED_INSTANCE_CSRF_STORAGE_KEY, 'csrf-owner-tab');
  const fetch = respondWith();
  const send = await loadFetch(false);

  await send('/api/providers/sessions/x', { method: 'DELETE' });
  assert.equal(sentHeaders()['x-csrf-token'], 'csrf-owner-tab');

  await send('/api/providers/sessions/x', { method: 'PUT', body: '{}' });
  assert.equal(sentHeaders()['x-csrf-token'], 'csrf-owner-tab');

  await send('/api/projects');
  assert.equal('x-csrf-token' in sentHeaders(), false);
  await send('/api/projects', { method: 'HEAD' });
  assert.equal('x-csrf-token' in sentHeaders(), false);
  assert.equal(fetch.mock.calls.length, 4);
});

test('no stored token means no header — the client never forges one', async () => {
  respondWith();

  await (await loadFetch(false))('/api/providers/sessions', { method: 'POST', body: '{}' });

  assert.equal('x-csrf-token' in sentHeaders(), false);
});

test('a refreshed token on the response replaces the stored one', async () => {
  localStorage.setItem('auth-token', liveToken());
  // Strictly newer: a renewal that is not an improvement is dropped, and the
  // discard path is covered by staleRefreshedTokenCannotDowngradeSession.test.tsx.
  const rotated = liveToken(1).replace('signature', 'rotated');
  let announced: string | null = null;
  const onRefresh = (event: Event) => {
    announced = (event as CustomEvent<string>).detail;
  };
  window.addEventListener(AUTH_TOKEN_REFRESHED_EVENT, onRefresh);
  respondWith({ 'X-Refreshed-Token': rotated });

  await (await loadFetch(false))('/api/projects');

  window.removeEventListener(AUTH_TOKEN_REFRESHED_EVENT, onRefresh);
  assert.equal(localStorage.getItem('auth-token'), rotated);
  assert.equal(announced, rotated);
});

test('an auth error on the response ends the session', async () => {
  localStorage.setItem('auth-token', liveToken());
  let expiries = 0;
  const onExpired = () => {
    expiries += 1;
  };
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, onExpired);
  respondWith({ 'X-Auth-Error': 'invalid' });

  await (await loadFetch(false))('/api/projects');

  window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, onExpired);
  assert.equal(expiries, 1);
  assert.equal(localStorage.getItem('auth-token'), null);
});

test('an ordinary response leaves the stored token alone', async () => {
  const token = liveToken();
  localStorage.setItem('auth-token', token);
  respondWith();

  await (await loadFetch(false))('/api/projects');

  assert.equal(localStorage.getItem('auth-token'), token);
});
