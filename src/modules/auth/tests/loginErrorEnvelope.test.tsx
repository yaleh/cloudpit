import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, test, vi } from 'vitest';

import ProtectedRoute from '@/modules/auth/ProtectedRoute';
import { AuthProvider } from '@/modules/auth/context/AuthContext';
import enAuth from '@/modules/i18n/locales/en/auth.json';

/**
 * A refused login answers with the server's structured AppError envelope
 * (`error: { code, message }`). Before this pin the auth context returned that
 * object as the error message, the login form rendered it as a React child, and
 * React unmounted the whole tree — the page went blank on every wrong password.
 *
 * The regression is visible from the DOM: the alert must carry the server's
 * sentence and the login screen must still be mounted afterwards.
 */

const SERVER_MESSAGE = 'Invalid username or password';

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    ns: ['auth'],
    defaultNS: 'auth',
    resources: { en: { auth: enAuth } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/auth/status')) {
      return new Response(JSON.stringify({ needsSetup: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/auth/login')) {
      return new Response(JSON.stringify({
        success: false,
        error: { code: 'AUTH_INVALID_CREDENTIALS', message: SERVER_MESSAGE },
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('a structured login-error envelope renders its message instead of blanking the app', async () => {
  render(
    <AuthProvider>
      <ProtectedRoute>
        <div data-testid="app-shell">signed in</div>
      </ProtectedRoute>
    </AuthProvider>,
  );

  await screen.findByText('Welcome Back');
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'nobody' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

  const alert = await screen.findByRole('alert');
  assert.equal(alert.textContent, SERVER_MESSAGE);
  await waitFor(() => assert.ok(screen.getByText('Welcome Back')));
  assert.equal(screen.queryByTestId('app-shell'), null);
});
