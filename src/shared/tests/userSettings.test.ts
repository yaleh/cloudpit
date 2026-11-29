import assert from 'node:assert/strict';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * The store that replaced a dozen hand-rolled localStorage readers with one
 * server-backed copy. What matters here is the two behaviours the move must not
 * get wrong: an existing install's settings survive the migration, and a read
 * stays synchronous so the first paint is not a flash of defaults.
 *
 * Each test loads a fresh module copy because the store reads its localStorage
 * mirror once at module scope.
 */

type SavedPayload = Record<string, unknown>;

const saved: SavedPayload[] = [];
let serverPreferences: Record<string, unknown> = {};
let preferencesRequestFailed = false;

vi.mock('@/shared/api', () => ({
  api: {
    user: {
      preferences: async () => {
        if (preferencesRequestFailed) {
          throw new Error('offline');
        }
        return new Response(JSON.stringify({ success: true, preferences: serverPreferences }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
      savePreferences: async (updates: SavedPayload) => {
        saved.push(updates);
        return new Response('{}', { status: 200 });
      },
    },
  },
}));

const loadStore = async () => {
  vi.resetModules();
  return import('@/shared/settings/userSettings');
};

/**
 * The device store is a second module singleton; it must be the SAME instance
 * `userSettings` imported, so it is loaded after the reset with the store.
 */
const loadDevices = async () => import('@/shared/settings/deviceSettings');

beforeEach(() => {
  localStorage.clear();
  saved.length = 0;
  serverPreferences = {};
  preferencesRequestFailed = false;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('a write is readable synchronously and reaches the server after the debounce', async () => {
  const store = await loadStore();

  store.writeUserPreference('userLanguage', 'de');

  assert.equal(store.readUserPreference('userLanguage', 'en'), 'de');
  assert.deepEqual(saved, [], 'the request must not fire on every keystroke');

  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, [{ userLanguage: 'de' }]);
});

test('a burst of writes collapses into one request carrying every change', async () => {
  const store = await loadStore();

  store.writeUserPreference('userLanguage', 'de');
  store.writeUserPreference('tasksEnabled', true);
  store.writeUserPreference('projectSortOrder', 'date');

  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, [{ userLanguage: 'de', tasksEnabled: true, projectSortOrder: 'date' }]);
});

test('writing the value a preference already has sends nothing and notifies nobody', async () => {
  const store = await loadStore();
  store.writeUserPreference('userLanguage', 'de');
  await vi.advanceTimersByTimeAsync(500);
  saved.length = 0;

  const listener = vi.fn();
  store.subscribeToUserPreferences(listener);
  store.writeUserPreference('userLanguage', 'de');

  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, []);
  expect(listener).not.toHaveBeenCalled();
});

test('a value written in one page load is readable synchronously in the next', async () => {
  const first = await loadStore();
  first.writeUserPreference('userLanguage', 'de');

  // No hydrate: this is the very first paint of the next load, before any
  // network request could have resolved.
  const second = await loadStore();
  assert.equal(second.readUserPreference('userLanguage', 'en'), 'de');
});

test('hydrate adopts the server copy over the local mirror', async () => {
  const store = await loadStore();
  store.writeUserPreference('userLanguage', 'de');
  await vi.advanceTimersByTimeAsync(500);

  serverPreferences = { userLanguage: 'fr' };
  await store.hydrateUserPreferences();

  assert.equal(store.readUserPreference('userLanguage', 'en'), 'fr');
  assert.equal(store.hasHydratedUserPreferences(), true);
});

test('hydrate seeds a preference the server has never seen from its legacy key', async () => {
  localStorage.setItem('userLanguage', 'de');
  localStorage.setItem('tasks-enabled', 'true');
  localStorage.setItem('selected-provider', 'codex');
  localStorage.setItem('uiPreferences', JSON.stringify({ showThinking: false }));

  const store = await loadStore();
  await store.hydrateUserPreferences();

  assert.equal(store.readUserPreference('userLanguage', 'en'), 'de');
  assert.equal(store.readUserPreference('tasksEnabled', false), true);
  assert.equal(store.readUserPreference('selectedProvider', 'claude'), 'codex');
  assert.deepEqual(store.readUserPreference('uiPreferences', {}), { showThinking: false });

  await vi.advanceTimersByTimeAsync(500);
  assert.equal(saved.length, 1, 'the migrated values are pushed up in one request');
  assert.equal((saved[0] as Record<string, unknown>).userLanguage, 'de');
});

test('hydrate seeds the device settings and never writes them to the account', async () => {
  // The pre-split install: a legacy theme, the send key inside the legacy
  // uiPreferences blob, and the voice bindings on the account.
  localStorage.setItem('theme', 'dark');
  localStorage.setItem('uiPreferences', JSON.stringify({ showThinking: false, sendByCtrlEnter: true }));
  serverPreferences = {
    userLanguage: 'de',
    voiceShortcuts: { enabled: true, dictationChord: null },
  };

  const store = await loadStore();
  const devices = await loadDevices();
  await store.hydrateUserPreferences();

  assert.equal(devices.readStoredDeviceTheme(), 'dark', 'the device keeps its own old theme');
  assert.equal(devices.readStoredDeviceSendByCtrlEnter(), true);
  assert.deepEqual(devices.readStoredDeviceVoiceShortcuts(), { enabled: true, dictationChord: null });

  await vi.advanceTimersByTimeAsync(500);
  for (const update of saved) {
    const keys = Object.keys(update);
    assert.ok(!keys.includes('theme'), `theme must not be written to the account: ${keys.join(',')}`);
    assert.ok(!keys.includes('voiceShortcuts'), `voiceShortcuts must not be written: ${keys.join(',')}`);
    const ui = update.uiPreferences;
    if (ui && typeof ui === 'object') {
      assert.equal(
        (ui as Record<string, unknown>).sendByCtrlEnter,
        undefined,
        'sendByCtrlEnter must not ride along inside a migrated uiPreferences blob',
      );
    }
  }

  assert.equal(store.readUserPreference('userLanguage', 'en'), 'de');
});

test('a device with no local copy takes the account value as its initial value', async () => {
  serverPreferences = {
    theme: 'dark',
    uiPreferences: { sendByCtrlEnter: true, showThinking: true },
    voiceShortcuts: { enabled: true },
  };

  const store = await loadStore();
  const devices = await loadDevices();
  await store.hydrateUserPreferences();

  assert.equal(devices.readStoredDeviceTheme(), 'dark');
  assert.equal(devices.readStoredDeviceSendByCtrlEnter(), true);
  assert.deepEqual(devices.readStoredDeviceVoiceShortcuts(), { enabled: true });

  // Those values are device state now: adopting them must not echo them back
  // to the account as user preferences.
  await vi.advanceTimersByTimeAsync(500);
  for (const update of saved) {
    assert.ok(!Object.keys(update).includes('theme'));
    assert.ok(!Object.keys(update).includes('voiceShortcuts'));
  }
});

test('hydrate never overwrites a device value it already migrated', async () => {
  serverPreferences = { theme: 'dark' };
  const store = await loadStore();
  const devices = await loadDevices();
  await store.hydrateUserPreferences();
  assert.equal(devices.readStoredDeviceTheme(), 'dark');

  // The user later picks light ON THIS DEVICE. A sign-in on the same browser
  // must keep that choice even though the account still carries the old dark.
  devices.writeStoredDeviceTheme('light');
  serverPreferences = { theme: 'dark' };
  await store.hydrateUserPreferences();

  assert.equal(devices.readStoredDeviceTheme(), 'light');
});

test('hydrate splits the legacy claude-settings blob into permissions and sort order', async () => {
  localStorage.setItem('claude-settings', JSON.stringify({
    allowedTools: ['Read'],
    disallowedTools: ['Bash'],
    skipPermissions: true,
    projectSortOrder: 'date',
    lastUpdated: '2026-01-01T00:00:00.000Z',
  }));

  const store = await loadStore();
  await store.hydrateUserPreferences();

  assert.deepEqual(store.readUserPreference('claudePermissions', null), {
    allowedTools: ['Read'],
    disallowedTools: ['Bash'],
    skipPermissions: true,
  });
  assert.equal(store.readUserPreference('projectSortOrder', 'name'), 'date');
});

test('hydrate reassembles the four separate code-editor keys into one preference', async () => {
  localStorage.setItem('codeEditorWordWrap', 'true');
  localStorage.setItem('codeEditorShowMinimap', 'false');
  localStorage.setItem('codeEditorFontSize', '16');

  const store = await loadStore();
  await store.hydrateUserPreferences();

  assert.deepEqual(store.readUserPreference('codeEditorSettings', null), {
    wordWrap: true,
    showMinimap: false,
    fontSize: '16',
  });
});

test('a legacy value is never allowed to overwrite what the server already holds', async () => {
  localStorage.setItem('userLanguage', 'de');
  serverPreferences = { userLanguage: 'fr' };

  const store = await loadStore();
  await store.hydrateUserPreferences();

  assert.equal(store.readUserPreference('userLanguage', 'en'), 'fr');
  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, [], 'nothing was migrated, so nothing is pushed up');
});

test('a failed hydrate keeps the mirrored values instead of snapping back to defaults', async () => {
  const store = await loadStore();
  store.writeUserPreference('userLanguage', 'de');
  await vi.advanceTimersByTimeAsync(500);

  preferencesRequestFailed = true;
  await store.hydrateUserPreferences();

  assert.equal(store.readUserPreference('userLanguage', 'en'), 'de');
  assert.equal(store.hasHydratedUserPreferences(), false);
});

test('hydrate cancels a write queued before it, so a second device cannot clobber the server', async () => {
  // The failure this pins, observed end to end: on a device with an empty
  // mirror, the language started as the default and queued a write; hydrate
  // then delivered the stored language and the component stopped writing
  // because the in-memory value already matched — so the stale default flushed
  // a moment later and reset the user's language for every device.
  serverPreferences = { userLanguage: 'fr' };
  const store = await loadStore();

  store.writeUserPreference('userLanguage', 'en');
  await store.hydrateUserPreferences();
  await vi.advanceTimersByTimeAsync(500);

  assert.deepEqual(saved, [], 'the pre-hydrate write must not reach the server');
  assert.equal(store.readUserPreference('userLanguage', null), 'fr');
});

test('hydrate leaves a queued write for a key the server has no answer for', async () => {
  serverPreferences = { userLanguage: 'fr' };
  const store = await loadStore();

  store.writeUserPreference('tasksEnabled', true);
  await store.hydrateUserPreferences();
  await vi.advanceTimersByTimeAsync(500);

  assert.deepEqual(saved, [{ tasksEnabled: true }]);
});

test('reset clears the copy so the next user does not inherit the previous one', async () => {
  const store = await loadStore();
  store.writeUserPreference('userLanguage', 'de');

  store.resetUserPreferences();

  assert.equal(store.readUserPreference('userLanguage', 'en'), 'en');
  assert.equal(localStorage.getItem('user-preferences'), null);
});
