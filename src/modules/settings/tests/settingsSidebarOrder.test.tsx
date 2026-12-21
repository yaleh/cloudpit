import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { test } from 'vitest';

import SettingsSidebar from '@/modules/settings/SettingsSidebar';
import enSettings from '@/modules/i18n/locales/en/settings.json';
import {
  SharedInstanceAccessProvider,
  resolveSharedInstanceAccess,
  type SharedInstanceAccess,
} from '@/shared/context/SharedInstanceAccessContext';
import {
  SETTINGS_MAIN_TABS,
  visibleSettingsTabs,
} from '@/shared/settingsTabRegistry';

/**
 * The desktop sidebar's grouped rendering, read from the real component.
 *
 * WHAT THIS PINS. The dialog's left column draws FIVE group headings in
 * the sidebar's declared order and the registry's tabs under them: an Owner sees all
 * 17, a single-user install sees 16 (the shared-instance-only `Users & Roles` entry is
 * absent, because single-user mode mounts no shared-instance routes), a Writer sees 11
 * (the project/model tabs plus the personal set, with every instance-administration
 * entry absent), and a Reader sees the 6 personal tabs under the three groups that own
 * them. `settingsTabs.test.ts` pins the registry itself; this file pins what the
 * sidebar does with it, including that an empty group is not drawn.
 */

const SINGLE_USER = resolveSharedInstanceAccess('single-user', null);
const WRITER = resolveSharedInstanceAccess('shared-instance', 'writer');
const OWNER = resolveSharedInstanceAccess('shared-instance', 'owner');
const READER = resolveSharedInstanceAccess('shared-instance', 'reader');
/** The five groups the sidebar draws, in order. */
const GROUP_IDS = ['models', 'personal', 'access', 'tools', 'system'];

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['settings'],
  defaultNS: 'settings',
  resources: { en: { settings: enSettings } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

function renderSidebar(access: SharedInstanceAccess) {
  const sidebar = (
    <SettingsSidebar
      activeTab="agents"
      onChange={() => undefined}
    />
  );
  const view = render(
    access.mode === 'single-user'
      ? sidebar
      : <SharedInstanceAccessProvider access={access}>{sidebar}</SharedInstanceAccessProvider>,
  );
  const aside = view.container.querySelector('aside');
  assert.ok(aside, 'the desktop sidebar must render');
  const groupHeadings = Array.from(aside.querySelectorAll('[data-settings-group]'))
    .map((element) => element.getAttribute('data-settings-group') ?? '');
  const tabIds = Array.from(aside.querySelectorAll('[data-settings-tab]'))
    .map((element) => element.getAttribute('data-settings-tab') ?? '');
  return { view, aside, groupHeadings, tabIds };
}

test('an Owner sees all five group headings and the registry\'s 17 tabs', () => {
  const { view, groupHeadings, tabIds } = renderSidebar(OWNER);
  assert.deepEqual(groupHeadings, GROUP_IDS);
  assert.equal(tabIds.length, 17);
  assert.deepEqual(tabIds, SETTINGS_MAIN_TABS.map((tab) => tab.id));
  assert.equal(tabIds[tabIds.length - 1], 'diagnostics', 'Diagnostics stays last');
  assert.ok(tabIds.includes('sharedInstanceUsers'), 'the Owner sees Users & Roles');
  view.unmount();
});

test('a Writer sees 11 tabs under the same five groups; a single-user install sees 16', () => {
  const writer = renderSidebar(WRITER);
  assert.deepEqual(writer.groupHeadings, GROUP_IDS, 'shared-instance/writer');
  assert.equal(writer.tabIds.length, 11, 'shared-instance/writer tab count');
  assert.deepEqual(writer.tabIds, visibleSettingsTabs(WRITER).map((tab) => tab.id));
  const writerTabSet = new Set<string>(writer.tabIds);
  for (const ownerTab of ['cockpit', 'remoteAccess', 'sharedInstanceUsers', 'browser', 'plugins', 'diagnostics']) {
    assert.ok(!writerTabSet.has(ownerTab), `a Writer must not see ${ownerTab}`);
  }
  writer.view.unmount();

  const singleUser = renderSidebar(SINGLE_USER);
  assert.deepEqual(singleUser.groupHeadings, GROUP_IDS, 'single-user');
  assert.equal(singleUser.tabIds.length, 16, 'single-user sees the registry minus the shared-instance-only tab');
  assert.deepEqual(singleUser.tabIds, visibleSettingsTabs(SINGLE_USER).map((tab) => tab.id));
  assert.ok(
    !singleUser.view.container.querySelector('[data-settings-tab="sharedInstanceUsers"]'),
    'single-user must not draw the shared-instance Users & Roles tab',
  );
  singleUser.view.unmount();
});

test('a Reader sees only the three non-empty groups and its six personal tabs', () => {
  const { view, groupHeadings, tabIds } = renderSidebar(READER);
  assert.deepEqual(groupHeadings, ['personal', 'access', 'system'], 'empty groups are not drawn');
  assert.deepEqual(tabIds, ['appearance', 'thisDevice', 'notifications', 'account', 'api', 'about']);
  view.unmount();
});

test('the phone entry names the active section until the grouped dialog is opened', () => {
  const { view } = renderSidebar(OWNER);
  const trigger = view.container.querySelector('[data-settings-mobile-trigger]');
  assert.ok(trigger, 'a phone entry must exist');
  assert.match(trigger.textContent ?? '', /Agents/);
  assert.equal(
    view.container.querySelector('[data-settings-mobile-menu]'),
    null,
    'the dialog is closed until the trigger is pressed',
  );
  view.unmount();
});
