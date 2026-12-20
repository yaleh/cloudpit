/**
 * AC-5 (gap-shared-instance-github-oauth-owner-config): the Owner configuration UI
 * and the configured-aware Link block.
 *
 * Real components against a scripted surface: the Owner sees the OAuth form, a
 * non-Owner never does, the reading renders source/version/mask (never a secret),
 * a save carries the CSRF header and the read version (a blank secret is omitted),
 * and 409/403 render distinct prompts. The Link block is absent while unconfigured,
 * disabled when the browser origin differs from the configured public origin, and
 * re-read after a successful save.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

const authState = vi.hoisted(() => ({ role: 'owner' as 'reader' | 'writer' | 'owner' }));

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
import GithubOAuthConfigSection from '@/modules/settings/tabs/GithubOAuthConfigSection';
import { SHARED_INSTANCE_GITHUB_PATHS } from '@/modules/auth';

type RecordedCall = { method: string; url: string; csrf: string | null; body: string | null };
const calls: RecordedCall[] = [];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Dispatch by `${METHOD} ${url}`; anything unlisted answers 404. */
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
    const handler = routes[`${call.method} ${call.url}`];
    return handler === undefined ? jsonResponse(404, { success: false }) : handler(call);
  });
}

const reading = (overrides: Record<string, unknown> = {}) => ({
  configured: true,
  source: 'settings',
  clientId: 'cid-1',
  publicOrigin: 'https://cp.example',
  callbackUrl: 'https://cp.example/api/shared-instance/github/callback',
  secret: { set: true, masked: '********' },
  environmentConfigured: true,
  warnings: [] as string[],
  corrupt: false,
  version: 'v1',
  ...overrides,
});

const linkPayload = (overrides: Record<string, unknown> = {}) => ({
  success: true,
  linked: false,
  username: null,
  configured: true,
  publicOrigin: window.location.origin,
  ...overrides,
});

beforeEach(() => {
  authState.role = 'owner';
  calls.length = 0;
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('only the Owner sees the GitHub OAuth configuration block', async () => {
  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(200, { success: true, config: reading() }),
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.link}`]: () => jsonResponse(200, linkPayload()),
  });

  authState.role = 'owner';
  let view = render(<AccountSettingsTab />);
  assert.ok(view.getByTestId('github-oauth-config'), 'the Owner reaches the configuration');
  await waitFor(() => assert.ok(view.getByTestId('github-config-client-id')));
  cleanup();

  for (const role of ['reader', 'writer'] as const) {
    authState.role = role;
    view = render(<AccountSettingsTab />);
    assert.equal(view.queryByTestId('github-oauth-config'), null, `${role} must not see the configuration`);
    cleanup();
  }
});

test('the reading renders source, version and a mask — never the secret', async () => {
  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(200, { success: true, config: reading() }),
  });
  const view = render(<GithubOAuthConfigSection csrfToken="csrf-test" />);
  await waitFor(() => assert.equal(view.getByTestId('github-config-source').textContent, 'settings'));
  assert.equal(view.getByTestId('github-config-version').textContent, 'v1');
  assert.equal(view.getByTestId('github-config-secret').textContent, '********');
  assert.ok(!view.container.textContent?.includes('super-secret-value'), 'the DOM must not contain a secret value');
  assert.equal(
    (view.getByTestId('github-config-public-origin') as HTMLInputElement).value,
    'https://cp.example',
  );
});

test('save sends the CSRF header and expectedVersion, omitting a blank secret', async () => {
  const onSaved = vi.fn();
  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(200, { success: true, config: reading() }),
    [`PUT ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(200, {
      success: true,
      config: reading({ clientId: 'cid-2', version: 'v2' }),
    }),
  });
  const view = render(<GithubOAuthConfigSection csrfToken="csrf-test" onSaved={onSaved} />);
  const clientId = await view.findByTestId('github-config-client-id');
  fireEvent.change(clientId, { target: { value: 'cid-2' } });
  fireEvent.click(view.getByTestId('github-config-save'));

  await waitFor(() => assert.equal(onSaved.mock.calls.length, 1, 'a successful save notifies the Link block'));
  const put = calls.find((call) => call.method === 'PUT' && call.url === SHARED_INSTANCE_GITHUB_PATHS.config);
  assert.ok(put, 'the PUT is sent');
  assert.equal(put?.csrf, 'csrf-test', 'the issued CSRF token is attached');
  const body = JSON.parse(put?.body ?? '{}') as Record<string, unknown>;
  assert.equal(body.expectedVersion, 'v1', 'the read version is sent back');
  assert.equal(body.clientId, 'cid-2');
  assert.equal(body.publicOrigin, 'https://cp.example');
  assert.ok(!('clientSecret' in body), 'a blank secret is omitted so the stored one is kept');
});

test('a version conflict and a forbidden save render distinct prompts', async () => {
  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(200, { success: true, config: reading() }),
    [`PUT ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(409, { success: false, error: { code: 'VERSION_CONFLICT' } }),
  });
  let view = render(<GithubOAuthConfigSection csrfToken="csrf-test" />);
  fireEvent.click(await view.findByTestId('github-config-save'));
  await waitFor(() => assert.ok(view.getByTestId('github-config-conflict')));
  cleanup();

  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(200, { success: true, config: reading() }),
    [`PUT ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(403, { success: false, error: { code: 'SHARED_INSTANCE_FORBIDDEN' } }),
  });
  view = render(<GithubOAuthConfigSection csrfToken="csrf-test" />);
  fireEvent.click(await view.findByTestId('github-config-save'));
  await waitFor(() => assert.ok(view.getByTestId('github-config-forbidden')));
});

test('the Link block is absent while unconfigured and names who must configure it', async () => {
  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.link}`]: () => jsonResponse(200, linkPayload({ configured: false, publicOrigin: null })),
  });
  const view = render(<AccountGithubLinkSection csrfToken="csrf-test" isOwner />);
  await waitFor(() => assert.ok(view.getByTestId('account-github-unconfigured')));
  assert.equal(view.getByTestId('account-github-unconfigured').textContent, 'account.githubNeedConfigurationOwner');
  assert.equal(view.queryByTestId('account-github-connect'), null, 'no Link control is shown while unconfigured');
});

test('the Link block shows at a matching origin and disables at a different one', async () => {
  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.link}`]: () => jsonResponse(200, linkPayload()),
  });
  let view = render(<AccountGithubLinkSection csrfToken="csrf-test" />);
  const connect = await view.findByTestId('account-github-connect');
  assert.equal((connect as HTMLButtonElement).disabled, false, 'a matching origin offers the Link control');
  cleanup();

  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.link}`]: () => jsonResponse(200, linkPayload({ publicOrigin: 'https://other.example' })),
  });
  view = render(<AccountGithubLinkSection csrfToken="csrf-test" />);
  const disabled = await view.findByTestId('account-github-connect');
  assert.equal((disabled as HTMLButtonElement).disabled, true, 'a mismatched origin disables the Link control');
  assert.ok(view.getByTestId('account-github-origin-mismatch'));
});

test('a successful save makes the Link block re-read', async () => {
  installFetch({
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(200, { success: true, config: reading() }),
    [`PUT ${SHARED_INSTANCE_GITHUB_PATHS.config}`]: () => jsonResponse(200, { success: true, config: reading({ version: 'v2' }) }),
    [`GET ${SHARED_INSTANCE_GITHUB_PATHS.link}`]: () => jsonResponse(200, linkPayload()),
  });
  const view = render(<AccountSettingsTab />);
  await view.findByTestId('github-config-save');

  await waitFor(() => assert.ok(calls.some((call) => call.method === 'GET' && call.url === SHARED_INSTANCE_GITHUB_PATHS.link)));
  const linkReadsBefore = calls.filter((call) => call.method === 'GET' && call.url === SHARED_INSTANCE_GITHUB_PATHS.link).length;
  fireEvent.click(view.getByTestId('github-config-save'));
  await waitFor(() => {
    const linkReads = calls.filter((call) => call.method === 'GET' && call.url === SHARED_INSTANCE_GITHUB_PATHS.link).length;
    assert.ok(linkReads > linkReadsBefore, `the Link block must re-read after a save (${linkReadsBefore}→${linkReads})`);
  });
});

test('locale completeness: every locale carries the new settings/auth keys with matching tokens', () => {
  const locales = ['de', 'en', 'es', 'fr', 'id', 'it', 'ja', 'ko', 'ru', 'tr', 'zh-CN', 'zh-TW'];
  const required = [
    'githubConnected', 'githubNotConfigured', 'githubNeedConfigurationOwner', 'githubNeedConfiguration',
    'githubOriginMismatch', 'githubConfigTitle', 'githubConfigDescription', 'githubConfigLoading',
    'githubConfigLoadError', 'githubConfigClientId', 'githubConfigClientSecret', 'githubConfigClientSecretHint',
    'githubConfigPublicOrigin', 'githubConfigPublicOriginHint', 'githubConfigCallbackUrl', 'githubConfigCopy',
    'githubConfigCopied', 'githubConfigSource', 'githubConfigVersion', 'githubConfigSecret', 'githubConfigSave',
    'githubConfigSaving', 'githubConfigClearSecret', 'githubConfigConflict', 'githubConfigForbidden',
    'githubConfigSaveError',
  ];
  for (const locale of locales) {
    const dir = path.join(process.cwd(), 'src', 'modules', 'i18n', 'locales', locale);
    const settings = JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8')) as { account: Record<string, string> };
    const auth = JSON.parse(readFileSync(path.join(dir, 'auth.json'), 'utf8')) as { login: Record<string, string> };
    for (const key of required) {
      assert.equal(typeof settings.account[key], 'string', `${locale} settings.account.${key} is missing`);
    }
    assert.ok(settings.account.githubOriginMismatch.includes('{{origin}}'), `${locale} must interpolate {{origin}}`);
    assert.equal(typeof auth.login.githubNotConfigured, 'string', `${locale} auth.login.githubNotConfigured is missing`);
  }
});
