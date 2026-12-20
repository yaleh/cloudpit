import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { test } from 'vitest';

import SettingsSidebar from '@/modules/settings/SettingsSidebar';
import deSettings from '@/modules/i18n/locales/de/settings.json';
import enSettings from '@/modules/i18n/locales/en/settings.json';
import esSettings from '@/modules/i18n/locales/es/settings.json';
import frSettings from '@/modules/i18n/locales/fr/settings.json';
import idSettings from '@/modules/i18n/locales/id/settings.json';
import itSettings from '@/modules/i18n/locales/it/settings.json';
import jaSettings from '@/modules/i18n/locales/ja/settings.json';
import koSettings from '@/modules/i18n/locales/ko/settings.json';
import ruSettings from '@/modules/i18n/locales/ru/settings.json';
import trSettings from '@/modules/i18n/locales/tr/settings.json';
import zhCNSettings from '@/modules/i18n/locales/zh-CN/settings.json';
import zhTWSettings from '@/modules/i18n/locales/zh-TW/settings.json';
import { SharedInstanceAccessProvider, resolveSharedInstanceAccess } from '@/shared/context/SharedInstanceAccessContext';
import { SETTINGS_TAB_GROUPS } from '@/shared/settingsTabRegistry';

/**
 * The sidebar's own copy in all twelve shipped locales.
 *
 * `This device` and `Remote Access` were the two tabs whose labels only existed as the
 * registry's English fallback; the group headings are new keys. This criterion pins that
 * every locale carries all seven as non-empty strings, that zh-CN is a real translation
 * (not the English fallback), and that changing the language renders those strings.
 */

const LOCALES = {
  de: deSettings,
  en: enSettings,
  es: esSettings,
  fr: frSettings,
  id: idSettings,
  it: itSettings,
  ja: jaSettings,
  ko: koSettings,
  ru: ruSettings,
  tr: trSettings,
  'zh-CN': zhCNSettings,
  'zh-TW': zhTWSettings,
};

const REQUIRED_MAIN_TABS = ['thisDevice', 'remoteAccess'];
const REQUIRED_GROUPS = SETTINGS_TAB_GROUPS.map((group) => group.id);

const resources = Object.fromEntries(
  Object.entries(LOCALES).map(([code, settings]) => [code, { settings }]),
);

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['settings'],
  defaultNS: 'settings',
  resources,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

test('all 12 locales translate This device, Remote Access and the five group headings', () => {
  for (const [code, settings] of Object.entries(LOCALES)) {
    for (const key of REQUIRED_MAIN_TABS) {
      const value = (settings.mainTabs as Record<string, unknown>)[key];
      assert.equal(typeof value, 'string', `${code} mainTabs.${key} must be a string`);
      assert.ok((value as string).trim().length > 0, `${code} mainTabs.${key} must not be empty`);
    }
    for (const group of REQUIRED_GROUPS) {
      const groups = settings.settingsGroups as Record<string, unknown> | undefined;
      const value = groups?.[group];
      assert.equal(typeof value, 'string', `${code} settingsGroups.${group} must be a string`);
      assert.ok((value as string).trim().length > 0, `${code} settingsGroups.${group} must not be empty`);
    }
  }
});

test('zh-CN translates the two former fallbacks rather than shipping the English default', () => {
  const mainTabs = zhCNSettings.mainTabs as Record<string, string>;
  assert.notEqual(mainTabs.thisDevice, 'This device');
  assert.notEqual(mainTabs.remoteAccess, 'Remote Access');
  assert.equal(mainTabs.thisDevice, '本设备');
  assert.equal(mainTabs.remoteAccess, '远程访问');
});

test('changing the language to zh-CN renders the Chinese labels in the sidebar', async () => {
  await i18next.changeLanguage('zh-CN');
  const owner = resolveSharedInstanceAccess('shared-instance', 'owner');
  const view = render(
    <SharedInstanceAccessProvider access={owner}>
      <SettingsSidebar activeTab="thisDevice" onChange={() => undefined} canManageSharedInstanceUsers />
    </SharedInstanceAccessProvider>,
  );
  const aside = view.container.querySelector('aside');
  assert.ok(aside);
  const text = aside.textContent ?? '';
  assert.match(text, /本设备/, 'This device must render in Chinese');
  assert.match(text, /远程访问/, 'Remote Access must render in Chinese');
  assert.match(text, /身份与访问/, 'the access group heading must render in Chinese');
  assert.doesNotMatch(text, /This device|Remote Access/, 'the English fallback must not be used');
  view.unmount();
  await i18next.changeLanguage('en');
});
