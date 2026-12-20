/**
 * AC2 (gap-shared-instance-session-bootstrap-on-live-cookie): a live cookie session
 * is adopted even when this tab's `sessionStorage` is empty.
 *
 * The mount probe used to require BOTH per-tab copies (identity + CSRF), so a second
 * tab, an evicted mobile tab or a reload was shown the login form while the session
 * cookie was still valid. `GET /api/shared-instance/session` now returns the account,
 * role and the session's CSRF token; the mount adopts that server answer and writes
 * it through to `sessionStorage`. An older server (200 without `csrfToken`) keeps the
 * previous fallback to this tab's copies; a 401 never adopts anything.
 *
 * Run: npx vitest run src/modules/auth/tests/sharedInstanceSessionBootstrap.test.tsx
 */
import assert from 'node:assert/strict';

import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { SHARED_INSTANCE_CSRF_STORAGE_KEY } from '@/shared/authToken';
import { useSharedInstanceSession } from '@/modules/auth/shared-instance/sharedInstanceSession';
import { readSharedSessionBootstrap } from '@/modules/auth/shared-instance/sharedSessionProbe';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const IDENTITY_KEY = 'shared-instance-identity';

/** The bootstrap answer a live cookie session now receives. */
const BOOTSTRAP = {
  success: true,
  principal: { userId: '1', role: 'owner' },
  user: { id: 1, username: 'shared-owner' },
  role: 'owner',
  csrfToken: 'server-issued-csrf',
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Mounts the hook against one scripted session answer and waits for the probe. */
async function mount(status: number, body: unknown) {
  const adopted: unknown[] = [];
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse(status, body));
  vi.stubGlobal('fetch', fetchMock);
  const { result } = renderHook(() => useSharedInstanceSession({
    onUserAdopted: (user) => adopted.push(user),
  }));
  await waitFor(() => assert.equal(result.current.mode, true));
  return { result, adopted, fetchMock };
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('readSharedSessionBootstrap accepts a full answer and rejects an old/partial one', () => {
  assert.deepEqual(readSharedSessionBootstrap(BOOTSTRAP), {
    user: { id: 1, username: 'shared-owner' },
    role: 'owner',
    csrfToken: 'server-issued-csrf',
  });
  assert.equal(readSharedSessionBootstrap({ ...BOOTSTRAP, csrfToken: undefined }), null, 'no token = old server');
  assert.equal(readSharedSessionBootstrap({ ...BOOTSTRAP, user: undefined }), null);
  assert.equal(readSharedSessionBootstrap({ ...BOOTSTRAP, role: 'admin' }), null);
  assert.equal(readSharedSessionBootstrap(null), null);
});

test('a live cookie bootstraps a fresh tab with an empty sessionStorage', async () => {
  assert.equal(window.sessionStorage.getItem(IDENTITY_KEY), null, 'precondition: this tab holds no identity');

  const { result, adopted } = await mount(200, BOOTSTRAP);

  assert.equal(result.current.role, 'owner');
  assert.equal(result.current.csrfToken, 'server-issued-csrf');
  assert.equal(adopted.length, 1, 'the account is adopted into the provider');
  assert.equal((adopted[0] as { username: string }).username, 'shared-owner');
  // Written through so a later unsafe action in THIS tab finds the token.
  assert.equal(window.sessionStorage.getItem(SHARED_INSTANCE_CSRF_STORAGE_KEY), 'server-issued-csrf');
  assert.notEqual(window.sessionStorage.getItem(IDENTITY_KEY), null);
});

test('a 401 does not adopt anything', async () => {
  const { result, adopted } = await mount(401, {
    success: false,
    error: { code: 'SHARED_INSTANCE_UNAUTHENTICATED' },
  });

  assert.equal(result.current.mode, true, 'a shared instance is still detected');
  assert.equal(result.current.role, null);
  assert.equal(result.current.csrfToken, null);
  assert.equal(adopted.length, 0);
  assert.equal(window.sessionStorage.getItem(IDENTITY_KEY), null);
});

test('an older server without csrfToken falls back to this tab copies', async () => {
  window.sessionStorage.setItem(IDENTITY_KEY, JSON.stringify({ user: { username: 'stored-owner' }, role: 'writer' }));
  window.sessionStorage.setItem(SHARED_INSTANCE_CSRF_STORAGE_KEY, 'stored-csrf');

  const probe = { ...BOOTSTRAP } as { csrfToken?: string };
  delete probe.csrfToken;
  const { result, adopted } = await mount(200, probe);

  assert.equal(result.current.role, 'writer', 'the stored identity wins when the server does not bootstrap');
  assert.equal(result.current.csrfToken, 'stored-csrf');
  assert.equal((adopted[0] as { username: string }).username, 'stored-owner');
});

test('an older server without csrfToken and no stored copy does not adopt', async () => {
  const probe = { ...BOOTSTRAP } as { csrfToken?: string };
  delete probe.csrfToken;
  const { result, adopted } = await mount(200, probe);

  assert.equal(result.current.role, null);
  assert.equal(result.current.csrfToken, null);
  assert.equal(adopted.length, 0, 'without a token no unsafe action could pass the CSRF check');
});
