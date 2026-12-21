import assert from 'node:assert/strict';

import { test } from 'vitest';

import {
  SETTINGS_MAIN_TABS,
  isSettingsMainTab,
  visibleSettingsTabs,
} from '@/shared/settingsTabRegistry';
import {
  resolveSharedInstanceAccess,
  type SharedInstanceAccess,
} from '@/shared/context/SharedInstanceAccessContext';

/**
 * The one settings-tab registry.
 *
 * Before this task the same tab list was re-declared four times: `SETTINGS_MAIN_TABS`
 * (10 entries, no longer rendered), the sidebar's `NAV_ITEMS` + `OWNER_NAV_ITEM` (16 + 1),
 * `useSettingsController`'s `KNOWN_MAIN_TABS` (13, silently dropping account/voice/
 * diagnostics/sharedInstanceUsers deep links) and `READER_SETTINGS_TABS` (4). The
 * criteria below pin the registry as the single source: its order is the sidebar's
 * visible order, every entry carries one `minRole`, and one `visibleSettingsTabs`
 * derivation answers single-user plus the three shared-instance roles.
 */

/** The visible order named by the task: grouped by concern, Diagnostics last. */
const EXPECTED_ORDER = [
  'agents',
  'inference',
  'voice',
  'cockpit',
  'appearance',
  'thisDevice',
  'notifications',
  'account',
  'git',
  'api',
  'remoteAccess',
  'sharedInstanceUsers',
  'browser',
  'tasks',
  'plugins',
  'about',
  'diagnostics',
];

/** The group each tab is drawn under. `models | personal | access | tools | system`. */
const EXPECTED_GROUPS: Record<string, string> = {
  agents: 'models',
  inference: 'models',
  voice: 'models',
  cockpit: 'models',
  appearance: 'personal',
  thisDevice: 'personal',
  notifications: 'personal',
  account: 'access',
  git: 'access',
  api: 'access',
  remoteAccess: 'access',
  sharedInstanceUsers: 'access',
  browser: 'tools',
  tasks: 'tools',
  plugins: 'tools',
  about: 'system',
  diagnostics: 'system',
};

const GROUPS = new Set(['models', 'personal', 'access', 'tools', 'system']);

const SINGLE_USER = resolveSharedInstanceAccess('single-user', null);
const SHARED_WRITER = resolveSharedInstanceAccess('shared-instance', 'writer');
const SHARED_OWNER = resolveSharedInstanceAccess('shared-instance', 'owner');
const SHARED_READER = resolveSharedInstanceAccess('shared-instance', 'reader');

function visibleIds(access: SharedInstanceAccess): string[] {
  return visibleSettingsTabs(access).map((tab) => tab.id);
}

test('the registry has exactly the 17 registered ids, in the shipped order', () => {
  const ids = SETTINGS_MAIN_TABS.map((tab) => tab.id);
  assert.deepEqual(ids, EXPECTED_ORDER);
  assert.equal(ids.length, 17);
  assert.equal(new Set(ids).size, 17, `ids must be unique; got ${JSON.stringify(ids)}`);
});

test('every registry entry carries non-empty label/keywords metadata in a declared group', () => {
  for (const tab of SETTINGS_MAIN_TABS) {
    assert.equal(typeof tab.labelKey, 'string', `${tab.id} labelKey`);
    assert.ok(tab.labelKey.length > 0, `${tab.id} must carry a non-empty labelKey`);
    assert.equal(typeof tab.defaultLabel, 'string', `${tab.id} defaultLabel`);
    assert.ok(tab.defaultLabel.length > 0, `${tab.id} must carry a non-empty defaultLabel`);
    assert.equal(typeof tab.keywords, 'string', `${tab.id} keywords`);
    assert.ok(tab.keywords.length > 0, `${tab.id} must carry non-empty keywords`);
    assert.ok(typeof tab.icon === 'function' || typeof tab.icon === 'object', `${tab.id} icon`);
    assert.ok(GROUPS.has(tab.group), `${tab.id} has an undeclared group ${String(tab.group)}`);
    assert.equal(tab.group, EXPECTED_GROUPS[tab.id], `${tab.id} is drawn under the wrong group`);
  }
});

test('the five groups appear in the registry in draw order, models first and system last', () => {
  const order: string[] = [];
  for (const tab of SETTINGS_MAIN_TABS) {
    if (!order.includes(tab.group)) order.push(tab.group);
  }
  assert.deepEqual(order, ['models', 'personal', 'access', 'tools', 'system']);
});

test('minRole "reader" is exactly the personal set: appearance/thisDevice/notifications/account/api/about', () => {
  const readerTabs = SETTINGS_MAIN_TABS.filter((tab) => tab.minRole === 'reader').map((tab) => tab.id);
  assert.deepEqual(
    [...readerTabs].sort(),
    ['about', 'account', 'api', 'appearance', 'notifications', 'thisDevice'],
  );
});

test('minRole "owner" is exactly the instance administration set', () => {
  const ownerTabs = SETTINGS_MAIN_TABS.filter((tab) => tab.minRole === 'owner').map((tab) => tab.id);
  assert.deepEqual(
    [...ownerTabs].sort(),
    ['browser', 'cockpit', 'diagnostics', 'plugins', 'remoteAccess', 'sharedInstanceUsers'],
  );
});

test('`requiresSharedInstance` marks exactly the shared-instance-only Users & Roles tab', () => {
  const sharedOnly = SETTINGS_MAIN_TABS
    .filter((tab) => tab.requiresSharedInstance === true)
    .map((tab) => tab.id);
  assert.deepEqual(sharedOnly, ['sharedInstanceUsers'], 'the shared-instance-only surface is a registry fact, not a second list');
});

test('visibleSettingsTabs answers every access mode: 16 / 11 / 17 / 6', () => {
  assert.equal(
    visibleIds(SINGLE_USER).length,
    16,
    'single-user sees the registry minus the shared-instance-only surfaces',
  );
  assert.equal(visibleIds(SHARED_WRITER).length, 11, 'a shared writer sees its project + personal tabs');
  assert.equal(visibleIds(SHARED_OWNER).length, 17, 'an owner sees every tab');
  assert.equal(visibleIds(SHARED_READER).length, 6, 'a reader sees only the personal tabs');

  assert.ok(!visibleIds(SINGLE_USER).includes('sharedInstanceUsers'), 'single-user must not get the Owner account surface');
  assert.ok(!visibleIds(SHARED_WRITER).includes('sharedInstanceUsers'));
  assert.ok(visibleIds(SHARED_OWNER).includes('sharedInstanceUsers'), 'an Owner still manages accounts from Users & Roles');
  assert.deepEqual(
    visibleIds(SINGLE_USER),
    SETTINGS_MAIN_TABS.filter((tab) => !tab.requiresSharedInstance).map((tab) => tab.id),
    'single-user is the registry minus exactly the shared-instance-only set',
  );
  assert.deepEqual(
    [...visibleIds(SHARED_READER)].sort(),
    ['about', 'account', 'api', 'appearance', 'notifications', 'thisDevice'],
  );
});

test('an unresolved shared-instance role is treated as the least-privileged (reader) set', () => {
  const unauthenticated = visibleSettingsTabs({ mode: 'shared-instance', role: null }).map((tab) => tab.id);
  assert.deepEqual([...unauthenticated].sort(), [...visibleIds(SHARED_READER)].sort());
});

test('isSettingsMainTab accepts the 17 registered ids and rejects legacy/unknown values', () => {
  for (const id of EXPECTED_ORDER) {
    assert.equal(isSettingsMainTab(id), true, `${id} must be a registered settings tab`);
  }
  assert.equal(isSettingsMainTab('tools'), false, 'legacy "tools" is not a registry id');
  assert.equal(isSettingsMainTab('nonsense'), false);
  assert.equal(isSettingsMainTab(''), false);
});
