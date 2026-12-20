import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { READER_SETTINGS_TABS } from '@/shared/context/SharedInstanceAccessContext';
import { SHARED_INSTANCE_CSRF_STORAGE_KEY } from '@/shared/authToken';
import { useSharedInstanceSession } from '@/modules/auth';
import AccountSettingsTab from '@/modules/settings/tabs/AccountSettingsTab';
import SharedInstanceUsersSettingsTab from '@/modules/settings/tabs/SharedInstanceUsersSettingsTab';
import SharedInstanceResetPasswordDialog from '@/modules/settings/tabs/SharedInstanceResetPasswordDialog';

/**
 * PW-03: the Account settings tab (self-service password change) and the Owner
 * reset control, plus the shipped copy in every locale.
 *
 * The real components render; only the data sources (`useAuth`, and the Owner
 * account controller) are doubled. The UI half is what is under test here — the
 * server's own 400/401 semantics are pinned by `shared-instance-password.test.ts`.
 * The two properties this file exists to keep: a wrong current password renders
 * inline and does NOT log the user out, and a Reader can reach Account while a
 * non-Owner never sees the reset control.
 */

const authState = vi.hoisted(() => ({
  role: 'reader' as 'reader' | 'writer' | 'owner' | null,
  changePassword: vi.fn(),
  logout: vi.fn(),
}));

const accountsState = vi.hoisted(() => ({
  resetPassword: vi.fn(),
  accounts: [{ id: 7, username: 'writer', role: 'writer' as const, status: 'active' as const }],
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal() as object),
  // The key is the readable label, so each case asserts the exact copy key rendered.
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/modules/auth', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useAuth: () => ({
    user: { username: 'reader' },
    sharedInstance: true,
    sharedInstanceRole: authState.role,
    changePassword: authState.changePassword,
    logout: authState.logout,
  }),
}));

vi.mock('@/modules/settings/tabs/useSharedInstanceAccounts', () => ({
  useSharedInstanceAccounts: () => ({
    accounts: accountsState.accounts,
    isLoading: false,
    isCreating: false,
    busyAccountId: null,
    feedback: null,
    createAccount: vi.fn(),
    changeRole: vi.fn(),
    changeStatus: vi.fn(),
    resetPassword: accountsState.resetPassword,
    revokeTokens: vi.fn(),
  }),
}));

function field(container: HTMLElement, name: string): HTMLInputElement {
  const element = container.querySelector(`input[name="${name}"]`);
  assert.ok(element instanceof HTMLInputElement, `the ${name} field must render`);
  return element;
}

function submit(container: HTMLElement): void {
  const form = container.querySelector('[data-testid="account-password-form"]');
  assert.ok(form instanceof HTMLFormElement, 'the password form must render');
  fireEvent.submit(form);
}

beforeEach(() => {
  authState.role = 'reader';
  authState.changePassword.mockReset();
  authState.logout.mockReset();
  accountsState.resetPassword.mockReset();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('a Reader reaches Account: it names the principal and renders the password form', () => {
  const view = render(<AccountSettingsTab />);
  assert.ok(view.container.querySelector('[data-testid="account-settings"]'), 'the Account section renders');
  assert.ok(view.getByText('account.signedInAs'), 'the signed-in username copy renders');
  assert.ok(view.container.querySelector('[data-testid="account-role"]'), 'a shared-instance role is shown');
  for (const name of ['currentPassword', 'newPassword', 'confirmPassword']) {
    assert.ok(field(view.container, name), `the ${name} field renders`);
  }
  // The Reader allowlist is what makes the tab reachable at all.
  assert.ok((READER_SETTINGS_TABS as readonly string[]).includes('account'), 'Account is a Reader settings tab');
});

test('the Account tab exposes a sign-out control that calls the auth facade exactly once', () => {
  const view = render(<AccountSettingsTab />);
  const button = view.container.querySelector('[data-testid="account-logout"]');
  assert.ok(button instanceof HTMLButtonElement, 'the logout button renders');
  // A visible label is the accessible name; the copy comes from the shipped auth namespace.
  assert.equal(button.textContent, 'auth:logout.button', 'the shipped sign-out copy labels the control');
  assert.equal(authState.logout.mock.calls.length, 0, 'rendering does not sign out');
  fireEvent.click(button);
  assert.equal(authState.logout.mock.calls.length, 1, 'one click is exactly one logout call');
  assert.equal(authState.changePassword.mock.calls.length, 0, 'signing out does not touch the password path');
});

test('a wrong current password is an inline error and never signs the user out', async () => {
  authState.changePassword.mockResolvedValue({ success: false, code: 'invalidCurrent', error: 'Current password is incorrect.' });
  const view = render(<AccountSettingsTab />);

  fireEvent.change(field(view.container, 'currentPassword'), { target: { value: 'wrong-password' } });
  fireEvent.change(field(view.container, 'newPassword'), { target: { value: 'new-password' } });
  fireEvent.change(field(view.container, 'confirmPassword'), { target: { value: 'new-password' } });
  submit(view.container);

  await waitFor(() => {
    const error = view.container.querySelector('[data-testid="account-error"]');
    assert.ok(error, 'the 400 renders inline');
    assert.equal(error.getAttribute('data-code'), 'invalidCurrent', 'the server code maps to the inline vocabulary');
  });
  // The form is still on screen with its values: no logout, no navigation.
  assert.ok(view.container.querySelector('[data-testid="account-password-form"]'), 'the form stays mounted');
  assert.equal(field(view.container, 'currentPassword').value, 'wrong-password', 'the typed password is not silently discarded');
  assert.equal(view.container.querySelector('[data-testid="account-success"]'), null, 'a refusal is not a success banner');
});

test('an expired session is surfaced as its own code, not as a policy refusal', async () => {
  authState.changePassword.mockResolvedValue({ success: false, code: 'sessionExpired', error: 'Your session expired.' });
  const view = render(<AccountSettingsTab />);

  fireEvent.change(field(view.container, 'currentPassword'), { target: { value: 'current-password' } });
  fireEvent.change(field(view.container, 'newPassword'), { target: { value: 'new-password' } });
  fireEvent.change(field(view.container, 'confirmPassword'), { target: { value: 'new-password' } });
  submit(view.container);

  await waitFor(() => {
    assert.equal(
      view.container.querySelector('[data-testid="account-error"]')?.getAttribute('data-code'),
      'sessionExpired',
    );
  });
});

test('client-side checks answer before the request: required, minimum length, match, unchanged', async () => {
  const view = render(<AccountSettingsTab />);

  submit(view.container);
  await waitFor(() => assert.equal(
    view.container.querySelector('[data-testid="account-error"]')?.getAttribute('data-code'),
    'currentRequired',
  ));

  fireEvent.change(field(view.container, 'currentPassword'), { target: { value: 'current-password' } });
  fireEvent.change(field(view.container, 'newPassword'), { target: { value: 'short' } });
  fireEvent.change(field(view.container, 'confirmPassword'), { target: { value: 'short' } });
  submit(view.container);
  await waitFor(() => assert.equal(
    view.container.querySelector('[data-testid="account-error"]')?.getAttribute('data-code'),
    'tooShort',
  ));

  fireEvent.change(field(view.container, 'newPassword'), { target: { value: 'new-password' } });
  fireEvent.change(field(view.container, 'confirmPassword'), { target: { value: 'different-password' } });
  submit(view.container);
  await waitFor(() => assert.equal(
    view.container.querySelector('[data-testid="account-error"]')?.getAttribute('data-code'),
    'mismatch',
  ));

  fireEvent.change(field(view.container, 'newPassword'), { target: { value: 'current-password' } });
  fireEvent.change(field(view.container, 'confirmPassword'), { target: { value: 'current-password' } });
  submit(view.container);
  await waitFor(() => assert.equal(
    view.container.querySelector('[data-testid="account-error"]')?.getAttribute('data-code'),
    'unchanged',
  ));
  assert.equal(authState.changePassword.mock.calls.length, 0, 'no invalid request reaches the server');
});

test('a successful change clears the plaintext and shows one success banner', async () => {
  authState.changePassword.mockResolvedValue({ success: true });
  const view = render(<AccountSettingsTab />);

  fireEvent.change(field(view.container, 'currentPassword'), { target: { value: 'current-password' } });
  fireEvent.change(field(view.container, 'newPassword'), { target: { value: 'new-password' } });
  fireEvent.change(field(view.container, 'confirmPassword'), { target: { value: 'new-password' } });
  submit(view.container);

  await waitFor(() => assert.ok(view.container.querySelector('[data-testid="account-success"]'), 'success is shown'));
  assert.deepEqual(authState.changePassword.mock.calls[0], ['current-password', 'new-password']);
  assert.equal(field(view.container, 'currentPassword').value, '');
  assert.equal(field(view.container, 'newPassword').value, '');
  assert.equal(field(view.container, 'confirmPassword').value, '');
});

test('an Owner sees the reset control; a Reader never does', () => {
  authState.role = 'owner';
  const ownerView = render(<SharedInstanceUsersSettingsTab />);
  assert.ok(
    ownerView.container.querySelector('[data-testid="shared-instance-account-7-reset-password"]'),
    'the Owner row carries the reset control',
  );
  cleanup();

  for (const role of ['reader', 'writer'] as const) {
    authState.role = role;
    const view = render(<SharedInstanceUsersSettingsTab />);
    assert.equal(
      view.container.querySelector('[data-testid="shared-instance-account-7-reset-password"]'),
      null,
      `${role} must not render the reset control`,
    );
    assert.ok(view.container.querySelector('[data-testid="shared-instance-users-forbidden"]'), `${role} gets the forbidden notice`);
    cleanup();
  }
});

test('the Owner reset dialog validates locally and only closes after the server accepts', async () => {
  accountsState.resetPassword.mockResolvedValue(true);
  const onClose = vi.fn();
  const view = render(
    <SharedInstanceResetPasswordDialog username="writer" onSubmit={(password) => accountsState.resetPassword(7, password)} onClose={onClose} />,
  );
  const dialog = view.container.querySelector('[data-testid="shared-instance-reset-password-dialog"]');
  assert.ok(dialog, 'the dialog renders');

  const password = view.container.querySelector('input[name="resetPassword"]');
  const confirm = view.container.querySelector('input[name="resetPasswordConfirm"]');
  assert.ok(password instanceof HTMLInputElement && confirm instanceof HTMLInputElement);

  fireEvent.change(password, { target: { value: 'short' } });
  fireEvent.change(confirm, { target: { value: 'short' } });
  fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);
  await waitFor(() => assert.ok(view.container.querySelector('[data-testid="shared-instance-reset-password-error"]'), 'too short is refused'));
  assert.equal(accountsState.resetPassword.mock.calls.length, 0);

  fireEvent.change(password, { target: { value: 'new-password' } });
  fireEvent.change(confirm, { target: { value: 'different-password' } });
  fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);
  await waitFor(() => assert.ok(view.container.querySelector('[data-testid="shared-instance-reset-password-error"]'), 'mismatch is refused'));

  fireEvent.change(confirm, { target: { value: 'new-password' } });
  fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);
  await waitFor(() => assert.deepEqual(accountsState.resetPassword.mock.calls[0], [7, 'new-password']));
  assert.equal(onClose.mock.calls.length, 1, 'a 200 closes the dialog');
});

/** A JSON response with the status the route would answer. */
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('the shared hook adopts the re-signed CSRF token and a 400 leaves the session intact', async () => {
  const adopted: unknown[] = [];
  const fetchMock = vi.fn()
    // The one-time mount probe: a live Reader cookie.
    .mockResolvedValueOnce(jsonResponse(200, { success: true, principal: { role: 'reader' } }))
    // A wrong current password: 400 validation, not an expiry.
    .mockResolvedValueOnce(jsonResponse(400, {
      success: false,
      error: { code: 'SHARED_INSTANCE_PASSWORD_CURRENT_INVALID', message: 'Current password is incorrect' },
    }))
    // A successful change re-signs the browser.
    .mockResolvedValueOnce(jsonResponse(200, {
      success: true,
      user: { username: 'reader' },
      role: 'reader',
      csrfToken: 'csrf-next',
    }));
  vi.stubGlobal('fetch', fetchMock);

  const { result } = renderHook(() => useSharedInstanceSession({ onUserAdopted: (user) => adopted.push(user) }));
  await waitFor(() => assert.equal(result.current.mode, true));

  const refused = await result.current.changePassword('wrong-password', 'new-password');
  assert.deepEqual(refused, { success: false, code: 'invalidCurrent', error: 'Current password is incorrect' });
  assert.equal(result.current.csrfToken, null, 'a 400 does not invent or clear a CSRF token');

  const changed = await result.current.changePassword('current-password', 'new-password');
  assert.deepEqual(changed, { success: true });
  assert.equal(result.current.csrfToken, 'csrf-next', 'the re-signed token is adopted in hook state');
  assert.equal(
    window.sessionStorage.getItem(SHARED_INSTANCE_CSRF_STORAGE_KEY),
    'csrf-next',
    'the re-signed token reaches per-tab storage',
  );
  assert.deepEqual(adopted.at(-1), { username: 'reader' }, 'the re-signed account is adopted');
  // The two password requests both carried the CSRF header slot (none on mount) and a JSON body.
  const [, firstChange] = fetchMock.mock.calls.at(-2) as [string, RequestInit];
  assert.equal(firstChange.method, 'POST');
  assert.equal(firstChange.body, JSON.stringify({ currentPassword: 'wrong-password', newPassword: 'new-password' }));
});

test('a 401 on password change clears the shared session (the only expiry path)', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(jsonResponse(200, { success: true, principal: { role: 'reader' } }))
    .mockResolvedValueOnce(jsonResponse(401, { success: false, error: { code: 'SHARED_INSTANCE_UNAUTHENTICATED', message: 'no session' } }));
  vi.stubGlobal('fetch', fetchMock);

  const { result } = renderHook(() => useSharedInstanceSession({ onUserAdopted: () => undefined }));
  await waitFor(() => assert.equal(result.current.mode, true));

  const refused = await result.current.changePassword('current-password', 'new-password');
  assert.deepEqual(refused, { success: false, code: 'sessionExpired', error: 'errors.sessionExpired' });
  assert.equal(result.current.csrfToken, null, 'the per-tab CSRF copy is dropped');
  assert.equal(window.sessionStorage.getItem(SHARED_INSTANCE_CSRF_STORAGE_KEY), null);
});

/** The copy every locale must ship for the two surfaces this task adds. */
const REQUIRED_ACCOUNT_KEYS = [
  'passwordTitle',
  'passwordDescription',
  'currentPassword',
  'newPassword',
  'confirmPassword',
  'saving',
  'success',
  'signedInAs',
  'roleLabel',
  'errors.currentRequired',
  'errors.tooShort',
  'errors.mismatch',
  'errors.unchanged',
  'errors.invalidCurrent',
  'errors.policy',
  'errors.sessionExpired',
  'errors.network',
  'errors.unknown',
];

const REQUIRED_SHARED_USER_KEYS = [
  'newPassword',
  'confirmPassword',
  'resetPassword',
  'resetPasswordTitle',
  'resetPasswordDescription',
  'resetPasswordSubmit',
  'resetPasswordCancel',
  'resetPasswordSuccess',
  'errors.resetPassword',
  'errors.resetPasswordTooShort',
  'errors.resetPasswordMismatch',
];

/** @returns the value at a dotted key path, or undefined. */
function readKey(record: unknown, dotted: string): unknown {
  return dotted.split('.').reduce<unknown>(
    (current, part) => (typeof current === 'object' && current !== null ? (current as Record<string, unknown>)[part] : undefined),
    record,
  );
}

test('every shipped locale carries the Account and reset copy, with no raw key left to render', () => {
  const localesDir = path.resolve(process.cwd(), 'src', 'modules', 'i18n', 'locales');
  const locales = readdirSync(localesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.ok(locales.length >= 12, `expected the twelve shipped locales, got ${locales.join(', ')}`);

  for (const locale of locales) {
    const bundle = JSON.parse(readFileSync(path.join(localesDir, locale, 'settings.json'), 'utf8')) as unknown;
    assert.equal(readKey(bundle, 'mainTabs.account'), 'Account', `${locale}: mainTabs.account`);
    for (const key of REQUIRED_ACCOUNT_KEYS) {
      const value = readKey(bundle, `account.${key}`);
      assert.equal(typeof value, 'string', `${locale}: account.${key} must be a string`);
      assert.ok((value as string).length > 0, `${locale}: account.${key} must not be empty`);
    }
    for (const key of REQUIRED_SHARED_USER_KEYS) {
      const value = readKey(bundle, `sharedInstanceUsers.${key}`);
      assert.equal(typeof value, 'string', `${locale}: sharedInstanceUsers.${key} must be a string`);
      assert.ok((value as string).length > 0, `${locale}: sharedInstanceUsers.${key} must not be empty`);
    }
  }
});
