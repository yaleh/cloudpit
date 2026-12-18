/**
 * MU-07 / GOAL-067 — the shared-instance 登录 UI criterion.
 *
 * A real React tree (AuthProvider + LoginForm) rendered into jsdom drives the shipped
 * client plumbing against a scripted fetch surface, so the assertions are about the
 * component's own behavior rather than a parallel reimplementation:
 *
 *   · a shared-instance server's 401 session probe opens the login form, and a
 *     successful login adopts the server's role and per-tab CSRF token — no bearer
 *     token is stored in localStorage, because the session is the HttpOnly cookie;
 *   · an unknown username and a wrong password produce the SAME message (no account
 *     enumeration), and a missing CSRF token on an unsafe request is refused 403;
 *   · logout echoes the issued CSRF token and clears every per-tab copy;
 *   · a single-user server (session probe 404) keeps the classic JWT form and the
 *     existing localStorage token path, so the shared UI never appears there.
 *
 * Run: npx tsx --tsconfig tsconfig.json --test server/modules/auth/tests/shared-instance-login-ui.test.tsx
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after, afterEach } from 'node:test';

// React components reached through `@/shared/ui` import image assets, which node's ESM
// loader cannot evaluate. A stub module is enough: none of these tests read artwork.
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
const { render, screen, fireEvent, waitFor, cleanup } = await import('@testing-library/react');
const { AuthProvider, useAuth } = await import('@/modules/auth/context/AuthContext.tsx');
const { fetchSharedInstance } = await import('@/modules/auth/shared-instance/sharedInstanceRequest');
const LoginForm = (await import('@/modules/auth/LoginForm.tsx')).default;

function Probe() {
  const { user, sharedInstance, sharedInstanceRole, sharedInstanceCsrfToken, logout } = useAuth();
  return (
    <div>
      <div data-testid="probe">
        {JSON.stringify({
          user: user?.username ?? null,
          sharedInstance,
          role: sharedInstanceRole,
          // Only presence here: the raw token must never be rendered to assert on it.
          csrf: sharedInstanceCsrfToken !== null,
        })}
      </div>
      <button type="button" onClick={() => logout()}>probe-logout</button>
    </div>
  );
}

function probeState(): { user: string | null; sharedInstance: boolean; role: string | null; csrf: boolean } {
  return JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
}

function resetSurface(): void {
  calls.length = 0;
  consoleLines.length = 0;
  routes = {};
  dom.window.localStorage.clear();
  dom.window.sessionStorage.clear();
  cleanup();
}

const SHARED_SESSION = '/api/shared-instance/session';
const SHARED_LOGIN = '/api/shared-instance/login';
const SHARED_LOGOUT = '/api/shared-instance/logout';

function installConsoleCapture(): void {
  const record = (...args: unknown[]) => consoleLines.push(args.map(String).join(' '));
  console.log = record;
  console.info = record;
  console.warn = record;
  console.error = record;
}

const originalConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error };

function restoreConsole(): void {
  console.log = originalConsole.log;
  console.info = originalConsole.info;
  console.warn = originalConsole.warn;
  console.error = originalConsole.error;
}

afterEach(() => {
  cleanup();
});
after(() => {
  dom.window.close();
});

test('single-user install keeps the classic JWT form and stores its bearer token', async () => {
  resetSurface();
  routes[SHARED_SESSION] = () => json(404, { error: 'not found' });
  routes['/api/auth/status'] = () => json(200, { needsSetup: false, isAuthenticated: false });
  routes['/api/auth/login'] = () => json(200, {
    success: true,
    user: { id: 1, username: 'solo' },
    token: 'header.payload.signature',
  });

  render(<AuthProvider><Probe /><LoginForm /></AuthProvider>);
  await screen.findByTestId('login-form');
  const state = probeState();
  assert.equal(state.sharedInstance, false, 'a 404 session probe must keep single-user mode');
  assert.equal(document.querySelector('[data-testid="shared-instance-login-form"]'), null);

  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'solo' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'solo-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  await waitFor(() => assert.equal(probeState().user, 'solo'));
  assert.equal(calls.filter((call) => call.url === '/api/auth/login').length, 1);
  assert.equal(calls.some((call) => call.url === SHARED_LOGIN), false);
  assert.equal(dom.window.localStorage.getItem('auth-token'), 'header.payload.signature');
});

test('shared-instance login adopts role and CSRF without storing a bearer token', async () => {
  resetSurface();
  installConsoleCapture();
  routes[SHARED_SESSION] = () => json(401, { success: false });
  routes[SHARED_LOGIN] = () => json(200, {
    success: true,
    user: { id: 7, username: 'owner', role: 'owner' },
    role: 'owner',
    csrfToken: 'csrf-owner-token',
  });

  render(<AuthProvider><Probe /><LoginForm /></AuthProvider>);
  await screen.findByTestId('shared-instance-login-form');

  try {
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'owner' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'owner-password' } });
    fireEvent.submit(screen.getByTestId('shared-instance-login-form'));
    await waitFor(() => assert.equal(probeState().user, 'owner'));

    const state = probeState();
    assert.equal(state.sharedInstance, true);
    assert.equal(state.role, 'owner');
    assert.equal(state.csrf, true);
    assert.equal(dom.window.sessionStorage.getItem('shared-instance-csrf'), 'csrf-owner-token');
    assert.equal(dom.window.localStorage.getItem('auth-token'), null, 'a cookie session must not store a bearer token');

    // The entered secret may live in the password INPUT's own value (that is what an
    // input is for); what must never happen is rendering it as page text elsewhere.
    const renderedText = dom.window.document.body.textContent ?? '';
    assert.equal(renderedText.includes('owner-password'), false, 'the password must not be rendered as text');
    assert.equal(dom.window.document.body.innerHTML.includes('csrf-owner-token'), false, 'the CSRF token must not be rendered');
    assert.equal(consoleLines.some((line) => line.includes('owner-password')), false);
    assert.equal(consoleLines.some((line) => line.includes('csrf-owner-token')), false);
  } finally {
    restoreConsole();
  }
});

test('failed login gives one message for an unknown user and a wrong password', async () => {
  resetSurface();
  routes[SHARED_SESSION] = () => json(401, { success: false });
  routes[SHARED_LOGIN] = () => json(401, {
    success: false,
    error: { code: 'SHARED_INSTANCE_INVALID_CREDENTIALS', message: 'Invalid username or password' },
  });

  render(<AuthProvider><Probe /><LoginForm /></AuthProvider>);
  await screen.findByTestId('shared-instance-login-form');

  const attempt = async (username: string, password: string): Promise<string> => {
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: username } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
    fireEvent.submit(screen.getByTestId('shared-instance-login-form'));
    const alert = await screen.findByRole('alert');
    return alert.textContent ?? '';
  };

  const unknownUser = await attempt('no-such-account', 'whatever-1');
  const wrongPassword = await attempt('owner', 'wrong-password');
  assert.equal(unknownUser, 'Invalid username or password');
  assert.equal(wrongPassword, unknownUser, 'the answer must not distinguish the two failures');
  assert.equal(unknownUser.includes('no-such-account'), false);
  assert.equal(probeState().user, null);
});

test('logout sends the CSRF token and clears the per-tab copies', async () => {
  resetSurface();
  routes[SHARED_SESSION] = () => json(401, { success: false });
  routes[SHARED_LOGIN] = () => json(200, {
    success: true,
    user: { id: 7, username: 'owner', role: 'owner' },
    role: 'owner',
    csrfToken: 'csrf-owner-token',
  });
  routes[SHARED_LOGOUT] = (call) => (call.csrf === 'csrf-owner-token'
    ? json(200, { success: true })
    : json(403, { success: false, error: { code: 'SHARED_INSTANCE_CSRF_INVALID' } }));

  render(<AuthProvider><Probe /><LoginForm /></AuthProvider>);
  await screen.findByTestId('shared-instance-login-form');
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'owner' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'owner-password' } });
  fireEvent.submit(screen.getByTestId('shared-instance-login-form'));
  await waitFor(() => assert.equal(probeState().user, 'owner'));

  fireEvent.click(screen.getByText('probe-logout'));
  await waitFor(() => assert.equal(probeState().user, null));
  const logoutCall = calls.find((call) => call.url === SHARED_LOGOUT);
  assert.ok(logoutCall, 'logout must reach the server');
  assert.equal(logoutCall?.method, 'POST');
  assert.equal(logoutCall?.csrf, 'csrf-owner-token');
  assert.equal(dom.window.sessionStorage.getItem('shared-instance-csrf'), null);
  assert.equal(dom.window.sessionStorage.getItem('shared-instance-identity'), null);
  assert.equal(probeState().role, null);
});

test('an unsafe request without a CSRF token carries no header and is refused 403', async () => {
  resetSurface();
  routes['/api/shared-instance/accounts'] = (call) => (call.method !== 'GET' && call.csrf === null
    ? json(403, { success: false, error: { code: 'SHARED_INSTANCE_CSRF_INVALID', message: 'CSRF token required' } })
    : json(200, { success: true, accounts: [] }));

  const refused = await fetchSharedInstance('/api/shared-instance/accounts', {
    method: 'POST',
    body: { username: 'reader', password: 'reader-password', role: 'reader' },
    csrfToken: null,
  });
  assert.equal(refused.status, 403);
  const lastCall = calls.at(-1);
  assert.equal(lastCall?.csrf, null, 'no token must mean no header, not an empty/forged one');

  const accepted = await fetchSharedInstance('/api/shared-instance/accounts', {
    method: 'POST',
    body: { username: 'reader', password: 'reader-password', role: 'reader' },
    csrfToken: 'csrf-owner-token',
  });
  assert.equal(accepted.status, 200);
  assert.equal(calls.at(-1)?.csrf, 'csrf-owner-token');
});

test('login form is keyboard-operable and labelled for mobile layouts', async () => {
  resetSurface();
  routes[SHARED_SESSION] = () => json(401, { success: false });

  render(<AuthProvider><Probe /><LoginForm /></AuthProvider>);
  const form = await screen.findByTestId('shared-instance-login-form');
  assert.equal(form.tagName, 'FORM');
  assert.ok(screen.getByLabelText('Username'));
  assert.ok(screen.getByLabelText('Password'));
  const submit = screen.getByRole('button', { name: 'Sign In' });
  assert.equal(submit.getAttribute('type'), 'submit');
  assert.equal(submit.disabled, false);
  // The responsive shell is the existing auth card: full-width on a phone, capped
  // and centred from the `sm` breakpoint up.
  assert.match(form.closest('[class*="max-w-md"]')?.className ?? '', /max-w-md/);
});
