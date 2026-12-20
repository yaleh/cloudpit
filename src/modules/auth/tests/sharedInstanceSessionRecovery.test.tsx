/**
 * AC1 (gap-shared-instance-ws-session-revalidation-and-reconnect): a shared-instance
 * session probe that answers 401 ends the tab's session; a 403 authorization denial
 * and a transient 5xx / transport failure do NOT.
 *
 * The recovery path asks `/api/shared-instance/session` before it reopens a closed
 * socket. Only the server's 401 is evidence the cookie is gone — a Reader's write
 * refusal (403) and a gateway outage (5xx) are not, and treating either as a lapse
 * would sign a user out over a permission denial or a restart. This file pins the
 * one classifier and the hook's revalidation side effects against a scripted fetch.
 *
 * Run: npx vitest run src/modules/auth/tests/sharedInstanceSessionRecovery.test.tsx
 */
import assert from 'node:assert/strict';

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { SHARED_INSTANCE_CSRF_STORAGE_KEY } from '@/shared/authToken';
import { useSharedInstanceSession } from '@/modules/auth/shared-instance/sharedInstanceSession';
import { classifySharedSessionProbe } from '@/modules/auth/shared-instance/sharedSessionProbe';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal() as object),
  // The tests assert behavior, not copy; the key is a readable stub.
  useTranslation: () => ({ t: (key: string) => key }),
}));

const IDENTITY_KEY = 'shared-instance-identity';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A live shared-instance tab: per-tab identity + CSRF copy, no legacy JWT. */
function plantSharedSession(): void {
  window.sessionStorage.setItem(IDENTITY_KEY, JSON.stringify({ user: { username: 'shared-owner' }, role: 'owner' }));
  window.sessionStorage.setItem(SHARED_INSTANCE_CSRF_STORAGE_KEY, 'csrf-issued-at-login');
  window.localStorage.removeItem('auth-token');
}

/** Mounts the hook against a session probe that first answers `mountStatus`. */
async function mountHook(mountStatus: number) {
  const adopted: unknown[] = [];
  const onSessionLapsed = vi.fn();
  const fetchMock = vi.fn().mockResolvedValue(
    mountStatus === 200
      ? jsonResponse(200, { success: true, principal: { userId: '1', role: 'owner' } })
      : jsonResponse(mountStatus, { success: false }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const { result } = renderHook(() => useSharedInstanceSession({
    onUserAdopted: (user) => adopted.push(user),
    onSessionLapsed,
  }));
  await waitFor(() => assert.equal(result.current.mode, true));
  return { result, fetchMock, onSessionLapsed, adopted };
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  plantSharedSession();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('classify: only 401 lapses; 403 is a denial, 5xx/unreachable are unavailable', () => {
  assert.equal(classifySharedSessionProbe(200), 'valid');
  assert.equal(classifySharedSessionProbe(204), 'valid');
  assert.equal(classifySharedSessionProbe(401), 'lapsed');
  assert.equal(classifySharedSessionProbe(403), 'denied');
  assert.equal(classifySharedSessionProbe(404), 'denied');
  assert.equal(classifySharedSessionProbe(500), 'unavailable');
  assert.equal(classifySharedSessionProbe(502), 'unavailable');
  assert.equal(classifySharedSessionProbe(0), 'unavailable', 'no status is not a lapse');
});

test('a 401 revalidation leaves the authenticated UI and clears the per-tab identity + CSRF copy', async () => {
  const { result, fetchMock, onSessionLapsed } = await mountHook(200);
  assert.equal(window.sessionStorage.getItem(IDENTITY_KEY) !== null, true);

  fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: { code: 'SHARED_INSTANCE_UNAUTHENTICATED' } }));
  let verdict = '';
  await act(async () => {
    verdict = await result.current.revalidate();
  });

  assert.equal(verdict, 'lapsed');
  assert.equal(window.sessionStorage.getItem(IDENTITY_KEY), null, 'the per-tab identity is cleared');
  assert.equal(window.sessionStorage.getItem(SHARED_INSTANCE_CSRF_STORAGE_KEY), null, 'the CSRF copy is cleared');
  assert.equal(onSessionLapsed.mock.calls.length, 1, 'the provider is told to leave the authenticated UI');
  assert.equal(result.current.role, null, 'no stale role is presented');
});

test('a 403 authorization denial does NOT log the user out', async () => {
  const { result, fetchMock, onSessionLapsed } = await mountHook(200);

  fetchMock.mockResolvedValueOnce(jsonResponse(403, { error: { code: 'SHARED_INSTANCE_FORBIDDEN' } }));
  const verdict = await result.current.revalidate();

  assert.equal(verdict, 'denied');
  assert.notEqual(window.sessionStorage.getItem(IDENTITY_KEY), null, 'the identity survives a permission refusal');
  assert.notEqual(window.sessionStorage.getItem(SHARED_INSTANCE_CSRF_STORAGE_KEY), null);
  assert.equal(onSessionLapsed.mock.calls.length, 0);
});

test('a transient 5xx does NOT log the user out', async () => {
  const { result, fetchMock, onSessionLapsed } = await mountHook(200);

  fetchMock.mockResolvedValueOnce(jsonResponse(503, { error: 'upstream unavailable' }));
  const verdict = await result.current.revalidate();

  assert.equal(verdict, 'unavailable');
  assert.notEqual(window.sessionStorage.getItem(IDENTITY_KEY), null);
  assert.equal(onSessionLapsed.mock.calls.length, 0);
});

test('an unreachable probe (network failure) does NOT log the user out', async () => {
  const { result, fetchMock, onSessionLapsed } = await mountHook(200);

  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const verdict = await result.current.revalidate();

  assert.equal(verdict, 'unavailable');
  assert.notEqual(window.sessionStorage.getItem(IDENTITY_KEY), null);
  assert.equal(onSessionLapsed.mock.calls.length, 0);
});
