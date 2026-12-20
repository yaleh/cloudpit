/**
 * Criterion: a shared-instance browser authenticates every browser WebSocket with
 * the HttpOnly session cookie it already holds, not with a legacy JWT.
 *
 * The shared-instance login never mints `localStorage['auth-token']`: the browser
 * has only the cookie (sent automatically on a same-origin handshake) and the
 * per-tab CSRF copy this suite plants. Before the fix the chat provider built
 * `/ws?token=…` only when that JWT existed, so it returned `null` and warned
 * "No authentication token found for WebSocket connection"; `/shell` and
 * `/voice-realtime` had the same credential-selection bug. The single-user arms
 * below are the unchanged control: a JWT still rides in the query, and a missing
 * one is still refused.
 *
 * Run: npx vitest run src/shared/tests/webSocketContext.test.tsx
 */
import assert from 'node:assert/strict';

import { cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { getShellWebSocketUrl } from '@/modules/shell/utils/socket';
import { voiceRealtimeSocketUrl } from '@/shared/api/requests';
import { SHARED_INSTANCE_CSRF_STORAGE_KEY } from '@/shared/authToken';
import { WebSocketProvider } from '@/shared/context/WebSocketContext';

/** Records every URL the provider asks the browser to upgrade. */
class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(): void {}
  close(): void {
    this.readyState = 3;
  }
}

const protocol = () => (window.location.protocol === 'https:' ? 'wss:' : 'ws:');
const origin = () => `${protocol()}//${window.location.host}`;

/** The shared-instance tab's client-visible proof: identity + per-tab CSRF copy. */
const plantSharedInstanceSession = () => {
  sessionStorage.setItem(
    'shared-instance-identity',
    JSON.stringify({ user: { username: 'shared-owner' }, role: 'owner' }),
  );
  sessionStorage.setItem(SHARED_INSTANCE_CSRF_STORAGE_KEY, 'csrf-probe');
};

const renderProvider = (auth: {
  isLoading: boolean;
  token: string | null;
  user: unknown;
  cookieAuth?: boolean;
}) => {
  render(React.createElement(WebSocketProvider, { auth }));
  return FakeWebSocket.instances.at(-1) ?? null;
};

const warnings = () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  return warn;
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ─────────────────────────── shared instance: cookie auth ──────────────────────

test('AC1: a shared-instance user with no JWT opens the chat socket without a token query', () => {
  plantSharedInstanceSession();
  localStorage.removeItem('auth-token');
  const warn = warnings();

  const socket = renderProvider({
    isLoading: false,
    token: null,
    user: { id: 'u-1', username: 'shared-owner' },
    cookieAuth: true,
  });

  assert.ok(socket, 'the provider must construct a socket for a cookie-authenticated session');
  assert.equal(socket.url, `${origin()}/ws`, 'the upgrade must be the same-origin cookie handshake');
  assert.ok(!socket.url.includes('token='), 'no query-token credential may be presented');
  assert.ok(!socket.url.includes('?'), 'the URL carries no query at all');
  assert.equal(localStorage.getItem('auth-token'), null, 'no legacy JWT is invented for the handshake');
  assert.ok(
    !warn.mock.calls.some((call) => String(call[0]).includes('No authentication token found')),
    'the single-user missing-token refusal must not fire in shared-instance mode',
  );
});

test('AC2: the shared-instance shell upgrade omits the token and stays same-origin', () => {
  plantSharedInstanceSession();
  localStorage.removeItem('auth-token');

  assert.equal(getShellWebSocketUrl(), `${origin()}/shell`);
});

test('AC2: the shared-instance voice upgrade omits the token and keeps the session binding', () => {
  plantSharedInstanceSession();

  const url = voiceRealtimeSocketUrl(null, 'session-1');
  assert.equal(url, `${origin()}/voice-realtime?session=session-1`);
  assert.ok(!url.includes('token='), 'the cookie is the credential; no query token may be added');

  // Even a stale credential left by an earlier single-user build is not forwarded
  // in shared-instance mode: the cookie resolves first on the server.
  assert.ok(!voiceRealtimeSocketUrl('stale-jwt', 'session-1').includes('token='));
});

// ───────────────────── single user: the existing JWT path, byte-for-byte ───────

test('AC2 control: single-user chat still carries the JWT in the query', () => {
  localStorage.setItem('auth-token', 'single-user-jwt');
  sessionStorage.clear();

  const socket = renderProvider({
    isLoading: false,
    token: 'single-user-jwt',
    user: { id: 1, username: 'owner' },
    cookieAuth: false,
  });

  assert.ok(socket);
  assert.equal(socket.url, `${origin()}/ws?token=single-user-jwt`);
});

test('AC2 control: single-user chat with no JWT is still refused', () => {
  localStorage.clear();
  sessionStorage.clear();
  const warn = warnings();

  const socket = renderProvider({
    isLoading: false,
    token: null,
    user: { id: 1, username: 'owner' },
    cookieAuth: false,
  });

  assert.equal(socket, null, 'the historical missing-JWT refusal must stay in single-user mode');
  assert.ok(
    warn.mock.calls.some((call) => String(call[0]).includes('No authentication token found')),
    'the refusal is the shipped warning, not a silent no-op',
  );
});

test('AC2 control: single-user shell keeps the JWT URL and the missing-JWT refusal', () => {
  sessionStorage.clear();
  localStorage.setItem('auth-token', 'single-user-jwt');
  assert.equal(getShellWebSocketUrl(), `${origin()}/shell?token=single-user-jwt`);

  localStorage.removeItem('auth-token');
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  assert.equal(getShellWebSocketUrl(), null);
  assert.ok(
    error.mock.calls.some((call) => String(call[0]).includes('No authentication token found for Shell')),
  );
});

test('AC2 control: single-user voice keeps the token query', () => {
  sessionStorage.clear();
  assert.equal(
    voiceRealtimeSocketUrl('single-user-jwt', 'session-1'),
    `${origin()}/voice-realtime?token=single-user-jwt&session=session-1`,
  );
});
