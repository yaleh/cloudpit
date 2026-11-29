import assert from 'node:assert/strict';

import { test } from 'vitest';

import {
  __createDeviceSettingsMemoryStorage,
  DEFAULT_DEVICE_SETTINGS,
  DEVICE_SETTINGS_MIGRATION_KEY,
  DEVICE_SETTINGS_STORAGE_KEY,
  DeviceSettingsStore,
} from '@/shared/settings/deviceSettings';

/**
 * The three device-scoped settings: theme, send key and voice shortcuts.
 *
 * The contract this file pins:
 *  - the values live in the browser's own storage, so two browsers sharing an
 *    account do not share them;
 *  - they are written and read synchronously and survive a reload;
 *  - the one-time upgrade pulls this device's old local value first, and the
 *    account's old value only when the device has none;
 *  - the migration marker makes that a once-per-device event, after which the
 *    account copy is never consulted again;
 *  - none of the three ever enters the user-preference mirror or the account
 *    write path.
 */

const seededMirror = (values: Record<string, unknown>) => JSON.stringify(values);

test('a fresh device has no theme, sends on Enter and has no voice binding', () => {
  const store = new DeviceSettingsStore(__createDeviceSettingsMemoryStorage());

  assert.deepEqual(store.getSnapshot(), DEFAULT_DEVICE_SETTINGS);
  assert.equal(store.readTheme(), null);
  assert.equal(store.readSendByCtrlEnter(), false);
  assert.equal(store.readVoiceShortcuts(), null);
});

test('two devices with separate storage do not share a value', () => {
  const deviceA = new DeviceSettingsStore(__createDeviceSettingsMemoryStorage());
  const deviceB = new DeviceSettingsStore(__createDeviceSettingsMemoryStorage());

  deviceA.writeTheme('dark');
  deviceA.writeSendByCtrlEnter(true);
  deviceB.writeVoiceShortcuts({ enabled: true });

  assert.equal(deviceA.readTheme(), 'dark');
  assert.equal(deviceA.readSendByCtrlEnter(), true);
  assert.equal(deviceA.readVoiceShortcuts(), null, "B's binding must not reach A");

  assert.equal(deviceB.readTheme(), null, "A's theme must not reach B");
  assert.equal(deviceB.readSendByCtrlEnter(), false);
  assert.deepEqual(deviceB.readVoiceShortcuts(), { enabled: true });
});

test('the values are persisted and read back by a fresh store (a reload)', () => {
  const storage = __createDeviceSettingsMemoryStorage();
  const first = new DeviceSettingsStore(storage);
  first.writeTheme('light');
  first.writeSendByCtrlEnter(true);
  first.writeVoiceShortcuts({ enabled: true, dictationChord: { code: 'KeyD' } });

  const second = new DeviceSettingsStore(storage);
  assert.equal(second.readTheme(), 'light');
  assert.equal(second.readSendByCtrlEnter(), true);
  assert.deepEqual(second.readVoiceShortcuts(), { enabled: true, dictationChord: { code: 'KeyD' } });
});

test('the device blob ignores malformed values and keeps a usable default', () => {
  const storage = __createDeviceSettingsMemoryStorage();
  storage.setItem(DEVICE_SETTINGS_STORAGE_KEY, seededMirror({
    theme: 'purple',
    sendByCtrlEnter: 'not-a-boolean',
    voiceShortcuts: { enabled: true },
  }));

  const store = new DeviceSettingsStore(storage);
  assert.equal(store.readTheme(), null);
  assert.equal(store.readSendByCtrlEnter(), false);
  assert.deepEqual(store.readVoiceShortcuts(), { enabled: true }, 'a readable key survives');
});

test("the first migration prefers this device's old local values over the account's", () => {
  const storage = __createDeviceSettingsMemoryStorage();
  // The old shapes this app wrote: the preference mirror, the legacy uiPreferences
  // blob, and the raw legacy theme key.
  storage.setItem('user-preferences', seededMirror({
    userLanguage: 'de',
    voiceShortcuts: { enabled: true, dictationChord: { code: 'KeyD' } },
  }));
  storage.setItem('uiPreferences', JSON.stringify({ showThinking: false, sendByCtrlEnter: true }));

  const store = new DeviceSettingsStore(storage);
  store.finalizeMigration({
    theme: 'light',
    uiPreferences: { sendByCtrlEnter: false },
    voiceShortcuts: { enabled: false },
  });

  assert.equal(store.readTheme(), 'light', 'the account theme is used only when the device has none');
  assert.equal(store.readSendByCtrlEnter(), true, 'the device blob wins over the account value');
  assert.deepEqual(store.readVoiceShortcuts(), { enabled: true, dictationChord: { code: 'KeyD' } });
});

test('a raw legacy theme key is a local value and wins the same way', () => {
  const storage = __createDeviceSettingsMemoryStorage();
  storage.setItem('theme', 'dark');

  const store = new DeviceSettingsStore(storage);
  store.finalizeMigration({ theme: 'light' });

  assert.equal(store.readTheme(), 'dark');
});

test('a device with no local value takes the account value as its initial value', () => {
  const storage = __createDeviceSettingsMemoryStorage();
  const store = new DeviceSettingsStore(storage);

  store.finalizeMigration({
    theme: 'dark',
    uiPreferences: { sendByCtrlEnter: true },
    voiceShortcuts: { enabled: true },
  });

  assert.equal(store.readTheme(), 'dark');
  assert.equal(store.readSendByCtrlEnter(), true);
  assert.deepEqual(store.readVoiceShortcuts(), { enabled: true });
});

test('the migration runs once per device and is recorded by a persisted marker', () => {
  const storage = __createDeviceSettingsMemoryStorage();
  const first = new DeviceSettingsStore(storage);
  first.finalizeMigration({ theme: 'dark' });
  assert.equal(storage.getItem(DEVICE_SETTINGS_MIGRATION_KEY), '1');

  first.writeTheme('light');

  // A later page load re-reads the marker: the account copy may not overwrite it.
  const second = new DeviceSettingsStore(storage);
  second.finalizeMigration({ theme: 'dark' });
  assert.equal(second.readTheme(), 'light');
});

test('before the marker a device read uses the local legacy copy; after it, never the account', () => {
  const storage = __createDeviceSettingsMemoryStorage();
  storage.setItem('user-preferences', seededMirror({ theme: 'dark' }));
  const store = new DeviceSettingsStore(storage);

  // Not migrated yet: the device's own old local value is visible immediately.
  assert.equal(store.readTheme(), 'dark');

  // The account later says light. Once the marker is written, that account value
  // must not replace the device's own choice on a subsequent load.
  store.finalizeMigration({ theme: 'light' });
  assert.equal(store.readTheme(), 'dark');
  const reloaded = new DeviceSettingsStore(storage);
  reloaded.finalizeMigration({ theme: 'light' });
  assert.equal(reloaded.readTheme(), 'dark');
});

test('device writes never touch the user-preference mirror', () => {
  const storage = __createDeviceSettingsMemoryStorage();
  const store = new DeviceSettingsStore(storage);

  store.writeTheme('dark');
  store.writeSendByCtrlEnter(true);
  store.writeVoiceShortcuts({ enabled: true });

  assert.equal(storage.getItem('user-preferences'), null);
  assert.equal(storage.getItem('uiPreferences'), null);
  assert.deepEqual(
    JSON.parse(storage.getItem(DEVICE_SETTINGS_STORAGE_KEY) ?? '{}'),
    { theme: 'dark', sendByCtrlEnter: true, voiceShortcuts: { enabled: true } },
  );
});

test('subscribers are notified on a write and the snapshot reference stays stable between reads', () => {
  const store = new DeviceSettingsStore(__createDeviceSettingsMemoryStorage());
  let notifications = 0;
  const unsubscribe = store.subscribe(() => {
    notifications += 1;
  });

  const before = store.getSnapshot();
  assert.equal(store.getSnapshot(), before, 'a stable reference is what useSyncExternalStore requires');

  store.writeTheme('dark');
  assert.equal(notifications, 1);
  assert.notEqual(store.getSnapshot(), before);

  unsubscribe();
  store.writeTheme('light');
  assert.equal(notifications, 1, 'an unsubscribed listener is not called');
});

test('clearing returns the device to a fresh state', () => {
  const storage = __createDeviceSettingsMemoryStorage();
  const store = new DeviceSettingsStore(storage);
  store.writeTheme('dark');
  store.finalizeMigration({ theme: 'dark' });

  store.clear();

  assert.deepEqual(store.getSnapshot(), DEFAULT_DEVICE_SETTINGS);
  assert.equal(storage.getItem(DEVICE_SETTINGS_STORAGE_KEY), null);
  assert.equal(storage.getItem(DEVICE_SETTINGS_MIGRATION_KEY), null);
});
