/**
 * AC-5 (gap-shared-instance-github-account-auth): the shared-instance GitHub LOGIN UI.
 *
 * Real components against a scripted surface — no parallel reimplementation:
 *   · the shared-instance login form offers a GitHub entry whose href is the login
 *     start route (the server redirects to GitHub);
 *   · a failed callback (`/?github=error&reason=...`) renders a recoverable alert and
 *     leaves username/password login usable;
 *   · after a successful callback the SPA adopts the SERVER's local identity/role
 *     (the session probe answers 200 and the stored identity is resumed).
 */

import assert from 'node:assert/strict';

import { cleanup, render, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

const authState = vi.hoisted(() => ({ sharedInstance: true as boolean }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal() as object),
  // The key is the readable label, so each case asserts the rendered copy key.
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/modules/auth/context/AuthContext', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useAuth: () => ({
    user: null,
    sharedInstance: authState.sharedInstance,
    sharedInstanceRole: null,
    sharedInstanceCsrfToken: null,
    error: null,
    login: vi.fn(),
  }),
}));

import { SHARED_INSTANCE_CSRF_STORAGE_KEY } from '@/shared/authToken';
import LoginForm from '@/modules/auth/LoginForm';
import { SHARED_INSTANCE_GITHUB_PATHS } from '@/modules/auth/shared-instance/sharedInstanceGithub';
import { useSharedInstanceSession } from '@/modules/auth/shared-instance/sharedInstanceSession';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  authState.sharedInstance = true;
  window.history.replaceState({}, '', '/');
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('the shared-instance login form starts GitHub login via the login start route', () => {
  const view = render(<LoginForm />);
  const link = view.getByTestId('shared-instance-github-login');
  assert.ok(link instanceof HTMLAnchorElement, 'the GitHub entry is a real link');
  assert.equal(link.getAttribute('href'), SHARED_INSTANCE_GITHUB_PATHS.loginStart);
  // Username/password remains present beside it.
  assert.ok(view.getByLabelText('login.username'));
  assert.ok(view.getByLabelText('login.password'));
});

test('a failed GitHub callback renders a recoverable alert and keeps password login', () => {
  window.history.replaceState({}, '', '/?github=error&reason=not_linked');
  const view = render(<LoginForm />);
  const alert = view.getByTestId('github-login-error');
  assert.equal(alert.getAttribute('role'), 'alert');
  assert.equal(alert.textContent, 'login.githubError');
  // The dead end is recoverable: the form and its submit are still available.
  assert.ok(view.getByRole('button', { name: 'login.submit' }));
});

test('an unconfigured deployment tells the user to ask the Owner', () => {
  window.history.replaceState({}, '', '/?github=error&reason=not_configured');
  const view = render(<LoginForm />);
  assert.equal(view.getByTestId('github-login-error').textContent, 'login.githubNotConfigured');
  assert.ok(view.getByTestId('shared-instance-github-login'), 'the GitHub entry stays visible to retry');
  assert.ok(view.getByRole('button', { name: 'login.submit' }), 'password login remains available');
});

test('a single-user install shows no GitHub entry', () => {
  authState.sharedInstance = false;
  const view = render(<LoginForm />);
  assert.equal(view.queryByTestId('shared-instance-github-login'), null);
  assert.ok(view.getByTestId('login-form'));
});

test('after the callback the app adopts the SERVER local identity and role', async () => {
  // A successful callback set the HttpOnly cookie and redirected to `/`; the SPA then
  // probes the session (200) and resumes the per-tab copy of the server's answer.
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { success: true, principal: { userId: '3', role: 'reader' } }));
  vi.stubGlobal('fetch', fetchMock);
  window.sessionStorage.setItem('shared-instance-identity', JSON.stringify({ user: { username: 'reader' }, role: 'reader' }));
  window.sessionStorage.setItem(SHARED_INSTANCE_CSRF_STORAGE_KEY, 'csrf-reader');

  const adopted: Array<{ username?: string }> = [];
  const { result } = renderHook(() => useSharedInstanceSession({ onUserAdopted: (user) => adopted.push(user) }));

  await waitFor(() => assert.equal(result.current.mode, true));
  assert.equal(result.current.role, 'reader', 'the session resolves to the local role');
  assert.deepEqual(adopted.at(-1), { username: 'reader' }, 'the server local account is adopted');
  assert.equal(result.current.csrfToken, 'csrf-reader', 'the issued CSRF token is resumed for unsafe calls');
  assert.equal(fetchMock.mock.calls[0]?.[0], '/api/shared-instance/session');
});
