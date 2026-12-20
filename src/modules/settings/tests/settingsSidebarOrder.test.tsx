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
 * 17, a Writer and a single-user install see 16 (the owner-only entry is absent), and
 * a Reader sees only its four read-only tabs under the three groups that own them.
 * `settingsTabs.test.ts` pins the registry itself; this file pins what the sidebar
 * does with it, including that an empty group is not drawn.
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
      canManageSharedInstanceUsers={access.canManageAccounts}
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

test('a Writer and a single-user install see 16 tabs under the same five groups', () => {
  for (const access of [WRITER, SINGLE_USER]) {
    const { view, groupHeadings, tabIds } = renderSidebar(access);
    assert.deepEqual(groupHeadings, GROUP_IDS, `${access.mode}/${String(access.role)}`);
    assert.equal(tabIds.length, 16, `${access.mode}/${String(access.role)} tab count`);
    assert.ok(!tabIds.includes('sharedInstanceUsers'), `${access.mode}/${String(access.role)} must not see Users & Roles`);
    assert.deepEqual(
      tabIds,
      visibleSettingsTabs({ readOnly: false, canManageAccounts: access.canManageAccounts }).map((tab) => tab.id),
    );
    view.unmount();
  }
});

test('a Reader sees only the three non-empty groups and its four read-only tabs', () => {
  const { view, groupHeadings, tabIds } = renderSidebar(READER);
  assert.deepEqual(groupHeadings, ['personal', 'access', 'system'], 'empty groups are not drawn');
  assert.deepEqual(tabIds, ['appearance', 'thisDevice', 'account', 'about']);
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
