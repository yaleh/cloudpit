import assert from 'node:assert/strict';

import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';
import type * as ReactI18next from 'react-i18next';
import { beforeEach, test, vi } from 'vitest';

import AppearanceSettingsTab from '@/modules/settings/tabs/AppearanceSettingsTab';
import ThisDeviceSettingsTab from '@/modules/settings/tabs/ThisDeviceSettingsTab';
import { ThemeProvider } from '@/shared/context/ThemeContext';
import {
  __resetDeviceSettingsForTests,
  DEVICE_SETTINGS_STORAGE_KEY,
  readStoredDeviceSendByCtrlEnter,
  readStoredDeviceTheme,
  writeStoredDeviceSendByCtrlEnter,
} from '@/shared/settings/deviceSettings';
import { readStoredVoiceShortcuts } from '@/shared/voice/voiceShortcuts';

/**
 * Settings → This device. The tab that finally names the three settings this
 * browser owns, and the shared surface the other entries (Appearance's theme
 * switch, Voice's shortcuts, the workspace menu) must agree with.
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
  React.createElement(ThemeProvider, null, children);

beforeEach(() => {
  localStorage.clear();
  __resetDeviceSettingsForTests();
  document.documentElement.classList.remove('dark');
});

const deviceBlob = (): Record<string, unknown> => {
  const raw = localStorage.getItem(DEVICE_SETTINGS_STORAGE_KEY);
  return raw === null ? {} : JSON.parse(raw) as Record<string, unknown>;
};

const switchInside = (view: ReturnType<typeof render>, testId: string): HTMLButtonElement => {
  const node = view.getByTestId(testId).querySelector('[role="switch"]');
  assert.ok(node, `expected a switch inside ${testId}`);
  return node as HTMLButtonElement;
};

test('the This device tab shows the three device settings', () => {
  const view = render(<ThisDeviceSettingsTab />, { wrapper });

  assert.ok(switchInside(view, 'this-device-theme'), 'theme switch');
  assert.ok(switchInside(view, 'this-device-send-key'), 'send-key switch');
  assert.ok(
    view.getByTestId('this-device-voice-shortcuts').querySelector('[role="switch"]'),
    'voice-shortcut master switch',
  );
  assert.ok(
    view.getByText(/These settings are saved in this browser only/),
    'the user is told these settings do not follow the account',
  );
});

test('the This device send-key switch writes the device setting, not the account', () => {
  const view = render(<ThisDeviceSettingsTab />, { wrapper });
  const sendKey = switchInside(view, 'this-device-send-key');
  assert.equal(sendKey.getAttribute('aria-checked'), 'false');

  fireEvent.click(sendKey);

  assert.equal(sendKey.getAttribute('aria-checked'), 'true');
  assert.equal(readStoredDeviceSendByCtrlEnter(), true);
  assert.equal(deviceBlob().sendByCtrlEnter, true);
  assert.equal(localStorage.getItem('user-preferences'), null, 'no account mirror write');
});

test('the This device voice-shortcut switch writes the device blob', () => {
  const view = render(<ThisDeviceSettingsTab />, { wrapper });
  const master = view.getByRole('switch', { name: 'Enable voice shortcuts' });

  fireEvent.click(master);

  assert.equal(readStoredVoiceShortcuts().enabled, true);
  assert.equal((deviceBlob().voiceShortcuts as { enabled: boolean }).enabled, true);
  assert.equal(localStorage.getItem('user-preferences'), null);
});

test('the Appearance theme entry reads and writes the same device setting', () => {
  const view = render(
    <AppearanceSettingsTab
      projectSortOrder="name"
      onProjectSortOrderChange={() => {}}
      codeEditorSettings={{ wordWrap: true, showMinimap: true, lineNumbers: true, fontSize: '13' }}
      onCodeEditorWordWrapChange={() => {}}
      onCodeEditorShowMinimapChange={() => {}}
      onCodeEditorLineNumbersChange={() => {}}
      onCodeEditorFontSizeChange={() => {}}
    />,
    { wrapper },
  );

  const themeSwitch = view.getByRole('switch', { name: 'appearanceSettings.darkMode.label' });
  fireEvent.click(themeSwitch);

  assert.equal(readStoredDeviceTheme(), 'dark');
  assert.equal(deviceBlob().theme, 'dark');
  assert.equal(localStorage.getItem('user-preferences'), null);
});

test('a device value arrives in the This device controls after it changes elsewhere', () => {
  const view = render(<ThisDeviceSettingsTab />, { wrapper });
  const sendKey = switchInside(view, 'this-device-send-key');

  // Stands in for the workspace menu toggling the same setting.
  act(() => {
    writeStoredDeviceSendByCtrlEnter(true);
  });

  assert.equal(sendKey.getAttribute('aria-checked'), 'true');
  assert.equal(readStoredDeviceSendByCtrlEnter(), true);
});
