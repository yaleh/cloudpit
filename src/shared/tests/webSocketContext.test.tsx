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

import { act, cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { getShellWebSocketUrl } from '@/modules/shell/utils/socket';
import { voiceRealtimeSocketUrl } from '@/shared/api/requests';
import { SHARED_INSTANCE_CSRF_STORAGE_KEY } from '@/shared/authToken';
import { useWebSocketOptional, WebSocketProvider } from '@/shared/context/WebSocketContext';

/** Records every URL the provider asks the browser to upgrade, and every frame it sends. */
class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  sent: string[] = [];

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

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
  vi.useRealTimers();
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

// ─────────────── shared instance: bounded transport recovery ──────────────────

type ProbeAuth = {
  isLoading: boolean;
  token: string | null;
  user: unknown;
  cookieAuth?: boolean;
  revalidateSession?: () => Promise<'valid' | 'lapsed' | 'denied' | 'unavailable'>;
};

/**
 * Renders the provider with a child that captures the live context and every
 * frame it dispatches, so the recovery tests read the SAME socket/subscribe
 * bridge a real consumer uses rather than a parallel harness.
 */
function renderProbe(auth: ProbeAuth) {
  const events: Array<{ kind?: string }> = [];
  const live: Array<ReturnType<typeof useWebSocketOptional>> = [];
  const Probe = () => {
    const context = useWebSocketOptional();
    const subscribe = context?.subscribe;
    // Record the live value in an effect (never during render) so the test reads
    // the same context a real consumer would, without a render side effect.
    React.useEffect(() => { live.push(context); }, [context]);
    React.useEffect(() => (subscribe ? subscribe((event) => { events.push(event as { kind?: string }); }) : undefined), [subscribe]);
    return null;
  };
  render(React.createElement(WebSocketProvider, { auth }, React.createElement(Probe)));
  return { events, context: () => live.at(-1) ?? null };
}

const chatSendFrames = (socket: FakeWebSocket): string[] =>
  socket.sent.filter((frame) => (JSON.parse(frame) as { type?: string }).type === 'chat.send');

test('AC2: repeated online/focus/visible after a close open exactly one replacement socket', async () => {
  vi.useFakeTimers();
  plantSharedInstanceSession();
  const { events } = renderProbe({
    isLoading: false,
    token: null,
    user: { id: 'u-1', username: 'shared-owner' },
    cookieAuth: true,
  });

  const first = FakeWebSocket.instances.at(-1);
  assert.ok(first);
  act(() => { first.onopen?.(); });
  assert.equal(FakeWebSocket.instances.length, 1, 'one established socket');

  // The transport drops.
  act(() => { first.onclose?.(); });

  // Three recovery signals in one burst must coalesce into ONE attempt.
  await act(async () => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
  });
  assert.equal(FakeWebSocket.instances.length, 2, 'exactly one replacement socket, no duplicate timer');

  // Further signals while the replacement is live add nothing.
  await act(async () => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
  });
  assert.equal(FakeWebSocket.instances.length, 2, 'a live socket is never replaced by a signal');

  // The reconnect is announced once so the replay bridge catches up.
  const second = FakeWebSocket.instances.at(-1);
  act(() => { second?.onopen?.(); });
  assert.equal(
    events.filter((event) => event.kind === 'websocket_reconnected').length,
    1,
    'one reconnect announcement, not one per signal',
  );
});

test('AC2: an elapsed announced heartbeat window replaces a half-open socket exactly once', async () => {
  vi.useFakeTimers();
  plantSharedInstanceSession();
  renderProbe({
    isLoading: false,
    token: null,
    user: { id: 'u-1', username: 'shared-owner' },
    cookieAuth: true,
  });

  const first = FakeWebSocket.instances.at(-1);
  assert.ok(first);
  act(() => { first.onopen?.(); });
  // The subscribe hello announces the server's beat window; a silent socket is
  // then provably half-open when the window elapses (no onclose fires for it).
  act(() => {
    first.onmessage?.({ data: JSON.stringify({ kind: 'chat_subscribed', unreachableAfterMs: 1000 }) });
  });
  assert.equal(FakeWebSocket.instances.length, 1);

  await act(async () => {
    vi.advanceTimersByTime(1000);
    await Promise.resolve();
  });
  assert.equal(FakeWebSocket.instances.length, 2, 'the half-open socket is replaced exactly once');

  // The replacement has announced no window, so no further socket is invented.
  await act(async () => {
    vi.advanceTimersByTime(5000);
    await Promise.resolve();
  });
  assert.equal(FakeWebSocket.instances.length, 2);
});

test('AC2: a lapsed session revalidation stops recovery so the login state can be shown', async () => {
  vi.useFakeTimers();
  plantSharedInstanceSession();
  const revalidateSession = vi.fn().mockResolvedValue('lapsed');
  renderProbe({
    isLoading: false,
    token: null,
    user: { id: 'u-1', username: 'shared-owner' },
    cookieAuth: true,
    revalidateSession,
  });

  const first = FakeWebSocket.instances.at(-1);
  assert.ok(first);
  act(() => { first.onopen?.(); });
  act(() => { first.onclose?.(); });

  await act(async () => {
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
  });
  assert.equal(revalidateSession.mock.calls.length, 1, 'the session is checked before reopening');
  assert.equal(FakeWebSocket.instances.length, 1, 'a lapsed session must not open another socket');
});

test('AC3: reconnect never replays a pending send (zero second chat.send frames)', async () => {
  vi.useFakeTimers();
  plantSharedInstanceSession();
  const { context } = renderProbe({
    isLoading: false,
    token: null,
    user: { id: 'u-1', username: 'shared-owner' },
    cookieAuth: true,
  });

  const first = FakeWebSocket.instances.at(-1);
  assert.ok(first);
  act(() => { first.onopen?.(); });
  // The composer sent one frame that has not been acknowledged yet.
  act(() => {
    context()?.sendMessage({ type: 'chat.send', sessionId: 's-1', content: 'pending' });
  });
  assert.equal(chatSendFrames(first).length, 1);

  // The transport drops and recovers.
  act(() => { first.onclose?.(); });
  await act(async () => {
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
  });
  const second = FakeWebSocket.instances.at(-1);
  assert.ok(second);
  assert.notEqual(second, first, 'a replacement socket was opened');
  act(() => { second.onopen?.(); });

  assert.equal(chatSendFrames(second).length, 0, 'reconnect must not replay the pending send');
  assert.equal(
    chatSendFrames(first).length + chatSendFrames(second).length,
    1,
    'exactly one chat.send was ever emitted; the user retries through the composer',
  );
});
