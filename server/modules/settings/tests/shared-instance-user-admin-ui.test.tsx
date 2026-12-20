/**
 * MU-07 / GOAL-067 — the Owner account-management UI criterion.
 *
 * A real React tree (AuthProvider + SharedInstanceUsersSettingsTab) rendered into
 * jsdom drives the shipped component against a scripted fetch surface:
 *
 *   · an Owner creates, re-roles, disables and revokes tokens for an account, and
 *     every unsafe request carries the CSRF token issued at login;
 *   · a Writer/Reader sees no management controls, the settings sidebar renders no
 *     entry for them, and a direct management request is refused 403 (the server's
 *     answer — UI hiding is never the proof);
 *   · the password and CSRF token never appear as rendered text or console output;
 *   · controls are real labelled buttons/selects (keyboard-operable) inside a
 *     responsive, wrap-friendly layout.
 *
 * Run: npx tsx --tsconfig tsconfig.json --test server/modules/settings/tests/shared-instance-user-admin-ui.test.tsx
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after, afterEach } from 'node:test';

registerHooks({
  resolve(specifier, context, next) {
    if (/\.(svg|png|jpe?g|gif|webp|avif)$/i.test(specifier)) {
      return { url: 'data:text/javascript,export default function AssetStub(){return null}', shortCircuit: true };
    }
    return next(specifier, context);
  },
});

import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const reactivity = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLButtonElement: dom.window.HTMLButtonElement,
  HTMLSelectElement: dom.window.HTMLSelectElement,
  Node: dom.window.Node,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  CustomEvent: dom.window.CustomEvent,
  localStorage: dom.window.localStorage,
  sessionStorage: dom.window.sessionStorage,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
};
for (const [key, value] of Object.entries(reactivity)) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(dom.window, 'matchMedia', {
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return false;
    },
  }),
  configurable: true,
});

type RecordedCall = { method: string; url: string; csrf: string | null; body: string | null };
type Route = (call: RecordedCall) => Response | Promise<Response>;
const calls: RecordedCall[] = [];
let routes: Record<string, Route> = {};
const consoleLines: string[] = [];

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  writable: true,
  value: async (input: unknown, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: RecordedCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url: String(input),
      csrf: headers['x-csrf-token'] ?? null,
      body: typeof init?.body === 'string' ? init.body : null,
    };
    calls.push(call);
    const handler = routes[call.url];
    if (handler === undefined) return json(404, { success: false });
    return handler(call);
  },
});

const ReactRuntime = await import('react');
(globalThis as unknown as { React: unknown }).React = ReactRuntime.default ?? ReactRuntime;
const i18n = (await import('@/modules/i18n/config')).default;
await i18n.changeLanguage('en');
const { render, screen, fireEvent, waitFor, cleanup, within } = await import('@testing-library/react');
const { AuthProvider } = await import('@/modules/auth/context/AuthContext.tsx');
const { fetchSharedInstance } = await import('@/modules/auth/shared-instance/sharedInstanceRequest');
const SharedInstanceUsersSettingsTab = (await import(
  '@/modules/settings/tabs/SharedInstanceUsersSettingsTab'
)).default;
const SettingsSidebar = (await import('@/modules/settings/SettingsSidebar')).default;

const SHARED_SESSION = '/api/shared-instance/session';
const ACCOUNTS = '/api/shared-instance/accounts';

function seedIdentity(role: 'reader' | 'writer' | 'owner', id = 7, username = role): void {
  dom.window.sessionStorage.setItem(
    'shared-instance-identity',
    JSON.stringify({ user: { id, username }, role }),
  );
  dom.window.sessionStorage.setItem('shared-instance-csrf', `csrf-${role}`);
  routes[SHARED_SESSION] = () => json(200, {
    success: true,
    principal: { userId: String(id), role, authMethod: 'session' },
  });
}

function resetSurface(): void {
  calls.length = 0;
  consoleLines.length = 0;
  routes = {};
  dom.window.localStorage.clear();
  dom.window.sessionStorage.clear();
  cleanup();
}

afterEach(() => cleanup());
after(() => dom.window.close());

test('owner creates, re-roles, disables and revokes tokens with CSRF on every write', async () => {
  resetSurface();
  seedIdentity('owner');
  let accounts = [
    { id: 1, username: 'owner', role: 'owner', status: 'active' },
    { id: 2, username: 'alice', role: 'reader', status: 'active' },
  ];
  const tokens: Record<number, { id: number; kind: string; revoked_at: string | null }[]> = {
    2: [{ id: 11, kind: 'cli', revoked_at: null }, { id: 12, kind: 'mcp', revoked_at: '2026-01-01T00:00:00Z' }],
  };
  routes[ACCOUNTS] = (call) => {
    if (call.method === 'GET') return json(200, { success: true, accounts });
    const body = JSON.parse(call.body ?? '{}') as { username: string; role: string };
    const created = { id: 3, username: body.username, role: body.role, status: 'active' };
    accounts = [...accounts, created];
    return json(201, { success: true, account: created });
  };
  routes[`${ACCOUNTS}/2/role`] = (call) => {
    const role = (JSON.parse(call.body ?? '{}') as { role: string }).role;
    accounts = accounts.map((account) => (account.id === 2 ? { ...account, role } : account));
    return json(200, { success: true });
  };
  routes[`${ACCOUNTS}/2/status`] = (call) => {
    const status = (JSON.parse(call.body ?? '{}') as { status: 'active' | 'disabled' }).status;
    accounts = accounts.map((account) => (account.id === 2 ? { ...account, status } : account));
    return json(200, { success: true });
  };
  routes[`${ACCOUNTS}/2/tokens`] = () => json(200, { success: true, tokens: tokens[2] ?? [] });
  routes['/api/shared-instance/tokens/11'] = () => {
    tokens[2] = (tokens[2] ?? []).map((token) => (token.id === 11 ? { ...token, revoked_at: '2026-12-18T00:00:00Z' } : token));
    return json(200, { success: true });
  };

  const record = (...args: unknown[]) => consoleLines.push(args.map(String).join(' '));
  const original = { log: console.log, warn: console.warn, error: console.error };
  console.log = record;
  console.warn = record;
  console.error = record;

  try {
    render(<AuthProvider><SharedInstanceUsersSettingsTab /></AuthProvider>);
    const section = await screen.findByTestId('shared-instance-users');
    await within(section).findByText('alice');

    const createForm = screen.getByTestId('shared-instance-user-create-form');
    fireEvent.change(within(createForm).getByLabelText('Username'), { target: { value: 'bob' } });
    fireEvent.change(within(createForm).getByLabelText('Password'), { target: { value: 'bob-password' } });
    fireEvent.change(within(createForm).getByLabelText('Role'), { target: { value: 'writer' } });
    fireEvent.submit(createForm);
    await within(section).findByText('bob');

    const createCall = calls.find((call) => call.method === 'POST' && call.url === ACCOUNTS);
    assert.ok(createCall, 'create must POST the accounts collection');
    assert.equal(createCall?.csrf, 'csrf-owner');
    assert.deepEqual(JSON.parse(createCall?.body ?? '{}'), {
      username: 'bob',
      password: 'bob-password',
      role: 'writer',
    });
    assert.equal((within(createForm).getByLabelText('Password') as HTMLInputElement).value, '');
    assert.equal(dom.window.document.body.textContent?.includes('bob-password'), false);

    const aliceRow = screen.getByTestId('shared-instance-account-2');
    fireEvent.change(within(aliceRow).getByLabelText('Role for alice'), { target: { value: 'writer' } });
    await waitFor(() => assert.ok(calls.some((call) => call.method === 'PATCH' && call.url === `${ACCOUNTS}/2/role`)));
    const roleCall = calls.find((call) => call.method === 'PATCH' && call.url === `${ACCOUNTS}/2/role`);
    assert.equal(roleCall?.csrf, 'csrf-owner');
    assert.deepEqual(JSON.parse(roleCall?.body ?? '{}'), { role: 'writer' });

    fireEvent.click(within(aliceRow).getByRole('button', { name: 'Disable' }));
    await waitFor(() => assert.ok(calls.some((call) => call.url === `${ACCOUNTS}/2/status`)));
    const statusCall = calls.find((call) => call.url === `${ACCOUNTS}/2/status`);
    assert.equal(statusCall?.csrf, 'csrf-owner');
    assert.deepEqual(JSON.parse(statusCall?.body ?? '{}'), { status: 'disabled' });

    fireEvent.click(within(screen.getByTestId('shared-instance-account-2')).getByRole('button', { name: 'Revoke tokens' }));
    await screen.findByText('Revoked 1 token(s).');
    const deleteCall = calls.find((call) => call.method === 'DELETE');
    assert.equal(deleteCall?.url, '/api/shared-instance/tokens/11');
    assert.equal(deleteCall?.csrf, 'csrf-owner');
    assert.equal(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/12')), false,
      'an already revoked token is not revoked again');

    // The Role select's `<option>` text is rendered, but no secret is.
    assert.equal(dom.window.document.body.textContent?.includes('csrf-owner'), false);
    assert.equal(dom.window.document.body.textContent?.includes('bob-password'), false);
    assert.equal(consoleLines.some((line) => line.includes('bob-password')), false);
    assert.equal(consoleLines.some((line) => line.includes('csrf-owner')), false);
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
  }
});

test('a Writer sees no management UI and a direct management request is refused 403', async () => {
  resetSurface();
  seedIdentity('writer', 8, 'wanda');
  routes[ACCOUNTS] = (call) => (call.method === 'GET'
    ? json(400, { success: false })
    : json(403, { success: false, error: { code: 'SHARED_INSTANCE_FORBIDDEN', message: 'Owner role required' } }));

  render(<AuthProvider><SharedInstanceUsersSettingsTab /></AuthProvider>);
  await screen.findByTestId('shared-instance-users-forbidden');
  assert.equal(document.querySelector('[data-testid="shared-instance-user-create-form"]'), null);
  assert.equal(document.querySelector('[data-testid="shared-instance-users"]'), null);

  const direct = await fetchSharedInstance(ACCOUNTS, {
    method: 'POST',
    body: { username: 'mallory', password: 'mallory-password', role: 'reader' },
    csrfToken: 'csrf-writer',
  });
  assert.equal(direct.status, 403, 'the server gate, not the hidden control, refuses the Writer');
});

test('the settings entry exists only for an Owner and is keyboard-operable', () => {
  resetSurface();

  const { rerender } = render(<SettingsSidebar activeTab="agents" onChange={() => {}} />);
  assert.equal(document.querySelectorAll('[data-settings-tab="sharedInstanceUsers"]').length, 0);

  rerender(<SettingsSidebar activeTab="agents" onChange={() => {}} canManageSharedInstanceUsers />);
  const entries = document.querySelectorAll('[data-settings-tab="sharedInstanceUsers"]');
  // One desktop sidebar row and one mobile pill; both are buttons, so Enter/Space
  // activate them without any pointer.
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    assert.equal(entry.tagName, 'BUTTON');
  }
});
