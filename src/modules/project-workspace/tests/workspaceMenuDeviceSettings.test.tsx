import assert from 'node:assert/strict';

import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';
import type * as ReactI18next from 'react-i18next';
import { beforeEach, test, vi } from 'vitest';

import WorkspaceMenu from '@/modules/project-workspace/WorkspaceMenu';
import { ThemeProvider } from '@/shared/context/ThemeContext';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import {
  __resetDeviceSettingsForTests,
  readStoredDeviceSendByCtrlEnter,
  readStoredDeviceTheme,
  writeStoredDeviceSendByCtrlEnter,
} from '@/shared/settings/deviceSettings';
import { resetUserPreferences } from '@/shared/settings/userSettings';

/**
 * The workspace overflow menu's two device rows — theme and send key — must read
 * and write the same device store as Settings → This device. The theme row is
 * the shared DarkModeToggle (already device-backed); the send-key row used to be
 * a user `uiPreferences` toggle and is now its own device control.
 */

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactI18next>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, options?: Record<string, unknown>) =>
        ((options?.defaultValue as string | undefined) ?? key),
      i18n: { language: 'en', changeLanguage: () => {} },
    }),
  };
});

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(ThemeProvider, null,
    React.createElement(UiPreferencesProvider, null, children));

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  __resetDeviceSettingsForTests();
  document.documentElement.classList.remove('dark');
  document.body.innerHTML = '';
});

const openMenu = (view: ReturnType<typeof render>) => {
  const trigger = view.getByRole('button', { name: 'workspaceMenu.trigger' });
  fireEvent.click(trigger);
};

test('the menu offers the device send-key and theme rows', () => {
  const view = render(<WorkspaceMenu />, { wrapper });
  openMenu(view);

  assert.ok(document.querySelector('[data-workspace-menu-item="sendByCtrlEnter"]'), 'send-key row');
  assert.ok(document.querySelector('[data-workspace-menu-item="darkMode"]'), 'theme row');
});

test('the send-key row reads and writes the device setting', () => {
  const view = render(<WorkspaceMenu />, { wrapper });
  openMenu(view);

  const row = document.querySelector('[data-workspace-menu-item="sendByCtrlEnter"]') as HTMLElement;
  assert.equal(row.getAttribute('aria-checked'), 'false');

  fireEvent.click(row);

  assert.equal(readStoredDeviceSendByCtrlEnter(), true);
  assert.equal(row.getAttribute('aria-checked'), 'true');
  assert.equal(localStorage.getItem('user-preferences'), null, 'no account mirror write');
});

test('the theme row writes the device theme', () => {
  const view = render(<WorkspaceMenu />, { wrapper });
  openMenu(view);

  const row = document.querySelector('[data-workspace-menu-item="darkMode"]') as HTMLElement;
  const themeSwitch = row.querySelector('[role="switch"]') as HTMLButtonElement;
  assert.equal(themeSwitch.getAttribute('aria-checked'), 'false');

  fireEvent.click(themeSwitch);

  assert.equal(readStoredDeviceTheme(), 'dark');
  assert.equal(themeSwitch.getAttribute('aria-checked'), 'true');
  assert.equal(localStorage.getItem('user-preferences'), null);
});

test('a device value set in Settings shows in the menu on the next open', () => {
  const view = render(<WorkspaceMenu />, { wrapper });
  openMenu(view);

  // Settings → This device writes the same store.
  act(() => {
    writeStoredDeviceSendByCtrlEnter(true);
  });

  const row = document.querySelector('[data-workspace-menu-item="sendByCtrlEnter"]') as HTMLElement;
  assert.equal(row.getAttribute('aria-checked'), 'true');
});
