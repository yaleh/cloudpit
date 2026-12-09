import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import { api } from '@/shared/api';
import { ThemeProvider, useTheme } from '@/shared/context/ThemeContext';
import {
  __resetDeviceSettingsForTests,
  DEVICE_SETTINGS_STORAGE_KEY,
  readStoredDeviceTheme,
  writeStoredDeviceTheme,
} from '@/shared/settings/deviceSettings';
import { resetUserPreferences } from '@/shared/settings/userSettings';

/**
 * The theme is a DEVICE setting. The provider has to distinguish a theme the
 * user picked on this browser from one this device merely started on, and it
 * must never push the choice into the account's preference store — that is what
 * would repaint the user's other devices.
 */

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(ThemeProvider, null, children);

beforeEach(() => {
  localStorage.clear();
  // The stores are module-level singletons, so their in-memory copies outlive
  // localStorage.clear() and would leak one test's writes into the next.
  resetUserPreferences();
  __resetDeviceSettingsForTests();
  document.documentElement.classList.remove('dark');
});

const deviceBlob = (): Record<string, unknown> => {
  const raw = localStorage.getItem(DEVICE_SETTINGS_STORAGE_KEY);
  return raw === null ? {} : JSON.parse(raw) as Record<string, unknown>;
};

test('mounting stores no theme for a device that has never chosen one', () => {
  renderHook(() => useTheme(), { wrapper });

  assert.equal(
    readStoredDeviceTheme(),
    null,
    'a device must not record the theme it happened to start on',
  );
  assert.equal(deviceBlob().theme, undefined);
});

test('mounting does not overwrite the device theme', () => {
  writeStoredDeviceTheme('dark');

  renderHook(() => useTheme(), { wrapper });

  assert.equal(readStoredDeviceTheme(), 'dark');
});

test('a stored device theme is applied on the first render', () => {
  writeStoredDeviceTheme('dark');

  const { result } = renderHook(() => useTheme(), { wrapper });

  assert.equal(result.current.isDarkMode, true);
  assert.ok(document.documentElement.classList.contains('dark'));
});

test('toggling stores the theme in the device blob, not the account', () => {
  const savePreferences = vi.spyOn(api.user, 'savePreferences').mockResolvedValue({} as Response);
  const { result } = renderHook(() => useTheme(), { wrapper });
  assert.equal(result.current.isDarkMode, false);

  act(() => {
    result.current.toggleDarkMode();
  });

  assert.equal(result.current.isDarkMode, true);
  assert.equal(readStoredDeviceTheme(), 'dark');
  assert.equal(deviceBlob().theme, 'dark');
  assert.equal(
    JSON.parse(localStorage.getItem('user-preferences') ?? '{}').theme,
    undefined,
    'the theme must not enter the account mirror',
  );
  assert.equal(savePreferences.mock.calls.length, 0, 'the theme must not be PATCHed to the server');
  savePreferences.mockRestore();
});

test('a theme arriving from the device store is applied without being written back', () => {
  const savePreferences = vi.spyOn(api.user, 'savePreferences').mockResolvedValue({} as Response);
  const { result } = renderHook(() => useTheme(), { wrapper });

  act(() => {
    // Stands in for another tab of this same browser changing the theme.
    writeStoredDeviceTheme('dark');
  });

  assert.equal(result.current.isDarkMode, true);
  assert.equal(readStoredDeviceTheme(), 'dark');
  assert.equal(savePreferences.mock.calls.length, 0);
  savePreferences.mockRestore();
});
