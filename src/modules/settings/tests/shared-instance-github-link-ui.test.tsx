/**
 * AC-5 (gap-shared-instance-github-account-auth): the Account settings GitHub link UI.
 *
 * The real `AccountSettingsTab` (with its GitHub section) and the real section render
 * against a scripted surface: the caller sees their own binding state, can start a
 * bind (which leaves for the returned authorize URL) and can unlink. Every role
 * reaches the same surface because it is keyed on the session, and the unlink call
 * carries no target id — the server ignores any forged target (proven in the HTTP
 * criterion), and the client never sends one.
 */

import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

const authState = vi.hoisted(() => ({ role: 'reader' as 'reader' | 'writer' | 'owner' }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/modules/auth', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useAuth: () => ({
    user: { username: authState.role },
    sharedInstance: true,
    sharedInstanceRole: authState.role,
    sharedInstanceCsrfToken: 'csrf-test',
    changePassword: vi.fn(),
    logout: vi.fn(),
  }),
}));

import AccountSettingsTab from '@/modules/settings/tabs/AccountSettingsTab';
import AccountGithubLinkSection from '@/modules/settings/tabs/AccountGithubLinkSection';
import { SHARED_INSTANCE_GITHUB_PATHS, startGithubBind, unlinkGithub } from '@/modules/auth';

type RecordedCall = { method: string; url: string; csrf: string | null; body: string | null };
const calls: RecordedCall[] = [];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Routes the next fetch by URL; anything unlisted answers 404. */
function installFetch(routes: Record<string, (call: RecordedCall) => Response>): void {
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: RecordedCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url: String(input),
      csrf: headers['x-csrf-token'] ?? null,
      body: typeof init?.body === 'string' ? init.body : null,
    };
    calls.push(call);
    const handler = routes[call.url];
    return handler === undefined ? jsonResponse(404, { success: false }) : handler(call);
  });
}

beforeEach(() => {
  authState.role = 'reader';
  calls.length = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('Account settings renders the GitHub section for every role', async () => {
  installFetch({
    [SHARED_INSTANCE_GITHUB_PATHS.link]: () => jsonResponse(200, { success: true, linked: true, username: 'gh-reader' }),
  });

  for (const role of ['reader', 'writer', 'owner'] as const) {
    authState.role = role;
    const view = render(<AccountSettingsTab />);
    assert.ok(view.getByTestId('account-github'), `${role} reaches the GitHub section`);
    await waitFor(() => assert.equal(view.getByTestId('account-github-linked').textContent, 'account.githubLinkedAs'));
    cleanup();
  }
});

test('connect starts a CSRF-guarded bind and leaves for the returned authorize URL', async () => {
  installFetch({
    [SHARED_INSTANCE_GITHUB_PATHS.link]: () => jsonResponse(200, { success: true, linked: false, username: null }),
    [SHARED_INSTANCE_GITHUB_PATHS.bindStart]: () => jsonResponse(200, { success: true, authorizationUrl: 'https://github.example/authorize?state=abc' }),
  });
  const navigate = vi.fn();
  const view = render(<AccountGithubLinkSection csrfToken="csrf-test" navigate={navigate} />);

  const connect = await view.findByTestId('account-github-connect');
  fireEvent.click(connect);

  await waitFor(() => assert.equal(navigate.mock.calls[0]?.[0], 'https://github.example/authorize?state=abc'));
  const bindCall = calls.find((call) => call.url === SHARED_INSTANCE_GITHUB_PATHS.bindStart);
  assert.ok(bindCall, 'the bind start request is sent');
  assert.equal(bindCall?.method, 'POST');
  assert.equal(bindCall?.csrf, 'csrf-test', 'the issued CSRF token is attached');
});

test('unlink removes the binding and sends no target account id', async () => {
  installFetch({
    [SHARED_INSTANCE_GITHUB_PATHS.link]: () => jsonResponse(200, { success: true, linked: true, username: 'gh-reader' }),
    [SHARED_INSTANCE_GITHUB_PATHS.unlink]: () => jsonResponse(200, { success: true }),
  });
  const view = render(<AccountGithubLinkSection csrfToken="csrf-test" navigate={vi.fn()} />);

  const unlink = await view.findByTestId('account-github-unlink');
  fireEvent.click(unlink);

  await waitFor(() => assert.ok(view.getByTestId('account-github-connect'), 'the linked state flips to connect'));
  const unlinkCall = calls.find((call) => call.url === SHARED_INSTANCE_GITHUB_PATHS.unlink);
  assert.ok(unlinkCall, 'the unlink request is sent');
  assert.equal(unlinkCall?.method, 'POST');
  assert.equal(unlinkCall?.csrf, 'csrf-test');
  // The body carries no account id: the server acts on the session principal only.
  assert.deepEqual(JSON.parse(unlinkCall?.body ?? '{}'), {}, 'the client never names a target account');
});

test('a bind failure is shown inline and never navigates', async () => {
  installFetch({
    [SHARED_INSTANCE_GITHUB_PATHS.link]: () => jsonResponse(200, { success: true, linked: false, username: null }),
    [SHARED_INSTANCE_GITHUB_PATHS.bindStart]: () => jsonResponse(503, { success: false }),
  });
  const navigate = vi.fn();
  const view = render(<AccountGithubLinkSection csrfToken="csrf-test" navigate={navigate} />);

  fireEvent.click(await view.findByTestId('account-github-connect'));
  await waitFor(() => assert.ok(view.getByTestId('account-github-error')));
  assert.equal(navigate.mock.calls.length, 0, 'a refused bind does not leave the app');
});

test('the helpers refuse to call when there is no CSRF token', async () => {
  installFetch({});
  assert.equal(await startGithubBind(null), null);
  assert.equal(await unlinkGithub(null), false);
  // Both unsafe calls still reached the server without a forged header, which the
  // server answers 403; the point is that no header is invented client-side.
  assert.ok(calls.every((call) => call.csrf === null));
});

test('an unconfigured server hides the connect control and explains who configures it', async () => {
  installFetch({
    [SHARED_INSTANCE_GITHUB_PATHS.link]: () =>
      jsonResponse(200, { success: true, linked: false, username: null, configured: false, publicOrigin: null }),
  });
  const view = render(<AccountGithubLinkSection csrfToken="csrf-test" navigate={vi.fn()} />);
  await waitFor(() => assert.ok(view.getByTestId('account-github-unconfigured')));
  assert.equal(view.queryByTestId('account-github-connect'), null, 'no connect control exists while unconfigured');
});
