import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import { SETTINGS_MAIN_TABS } from '@/shared/settingsTabRegistry';
import { READER_SETTINGS_TABS } from '@/shared/context/SharedInstanceAccessContext';
import enSettings from '@/modules/i18n/locales/en/settings.json';
import zhSettings from '@/modules/i18n/locales/zh-CN/settings.json';

/**
 * The settings controller's deep-link normalization and the Reader's allowed set.
 *
 * The controller used to keep a SECOND hand-maintained whitelist (`KNOWN_MAIN_TABS`,
 * 13 ids) that omitted account, voice, diagnostics and sharedInstanceUsers, so those
 * deep links silently landed on Agents. `normalizeMainTab` now reads the one registry,
 * and `READER_SETTINGS_TABS` derives from its `minRole` policy instead of a fourth copy.
 */

vi.mock('@/shared/api', () => {
  const ok = async () => new Response('{}', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

  return {
    api: {
      settings: {
        notificationPreferences: () => Promise.resolve({ ok: false }),
        saveNotificationPreferences: () => Promise.resolve({ ok: true, json: async () => ({}) }),
      },
      user: {
        preferences: async () => new Response(JSON.stringify({ preferences: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
        savePreferences: ok,
        drafts: ok,
        saveDraft: ok,
        deleteDraft: ok,
      },
    },
  };
});

vi.mock('@/shared/context/ThemeContext', () => {
  const theme = { isDarkMode: false, toggleDarkMode: () => undefined };
  return { useTheme: () => theme };
});

vi.mock('@/modules/provider-auth', () => {
  const authStatus = {
    providerAuthStatus: {},
    checkProviderAuthStatus: () => Promise.resolve({ authenticated: false }),
    refreshProviderAuthStatuses: () => Promise.resolve(),
  };
  return { useProviderAuthStatus: () => authStatus };
});

const loadNormalize = async () => {
  const { normalizeMainTab } = await import('@/modules/settings/hooks/useSettingsController');
  return normalizeMainTab;
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

afterEach(() => {
  vi.resetModules();
});

test('deep links to every registered tab survive normalization instead of falling back to agents', async () => {
  const normalizeMainTab = await loadNormalize();

  for (const tab of SETTINGS_MAIN_TABS) {
    assert.equal(normalizeMainTab(tab.id), tab.id, `${tab.id} must normalize to itself`);
  }

  // The four the old 13-id whitelist dropped are the regression this task fixes.
  for (const deepLink of ['account', 'voice', 'diagnostics', 'sharedInstanceUsers']) {
    assert.equal(normalizeMainTab(deepLink), deepLink, `${deepLink} must not fall back to agents`);
  }
});

test('legacy "tools" and unknown values still normalize to agents', async () => {
  const normalizeMainTab = await loadNormalize();

  assert.equal(normalizeMainTab('tools'), 'agents', 'the old "tools" alias is kept');
  assert.equal(normalizeMainTab('nonsense'), 'agents');
  assert.equal(normalizeMainTab(''), 'agents');
});

test('the Reader allowed set is derived from the registry (6 personal ids, not a fourth list)', () => {
  const expected = SETTINGS_MAIN_TABS
    .filter((tab) => tab.minRole === 'reader')
    .map((tab) => tab.id)
    .sort();
  assert.deepEqual([...READER_SETTINGS_TABS].sort(), expected);
  assert.deepEqual(
    [...READER_SETTINGS_TABS].sort(),
    ['about', 'account', 'api', 'appearance', 'notifications', 'thisDevice'],
  );
});

test('en and zh-CN reader notices both describe the personal set (notifications + API & tokens)', () => {
  const en = enSettings.sharedInstanceReader.readOnlyNotice;
  const zh = zhSettings.sharedInstanceReader.readOnlyNotice;
  assert.ok(en.includes('Notifications'), `en notice must name Notifications; got ${JSON.stringify(en)}`);
  assert.ok(en.includes('API & tokens'), `en notice must name API & tokens; got ${JSON.stringify(en)}`);
  assert.ok(en.includes('Account'), `en notice must name Account; got ${JSON.stringify(en)}`);
  assert.ok(zh.includes('通知'), `zh-CN notice must translate Notifications; got ${JSON.stringify(zh)}`);
  assert.ok(zh.includes('API'), `zh-CN notice must name API; got ${JSON.stringify(zh)}`);
  assert.ok(zh.includes('账户'), `zh-CN notice must translate Account; got ${JSON.stringify(zh)}`);
  assert.notEqual(zh, en, 'zh-CN must not ship the English notice');
});
