import {
  Activity,
  Bell, Bot, BrainCircuit,
  GitBranch,
  Globe,
  Info,
  KeyRound,
  Laptop,
  ListChecks,
  Mic,
  MonitorPlay,
  Palette,
  Plug,
  Rocket,
  User,
  Users,
} from 'lucide-react';
import type { ComponentType } from 'react';

import type { SettingsMainTab } from '@/shared/types';

/**
 * The ONE ordered list of top-level settings tabs.
 *
 * This module is a LEAF: it imports only lucide icons and the `SettingsMainTab`
 * type, never a settings/palette/context runtime module. The settings sidebar, the
 * command palette's settings group, the deep-link whitelist (`normalizeMainTab`)
 * and the shared-instance Reader's allowed set all derive from it, so those four
 * can no longer drift apart. Array order is the sidebar's visible order.
 */

/** The five groups a settings tab belongs to, in the order the sidebar draws them. */
export type SettingsTabGroup = 'models' | 'personal' | 'access' | 'tools' | 'system';

/** One drawn group: its id, the translation key under `settingsGroups.*`, and the English fallback. */
export type SettingsTabGroupMeta = {
  id: SettingsTabGroup;
  labelKey: string;
  defaultLabel: string;
};

/**
 * The groups in visible order. A group with no visible tab is not drawn (a Reader sees three:
 * personal, access and system).
 */
export const SETTINGS_TAB_GROUPS: SettingsTabGroupMeta[] = [
  { id: 'models', labelKey: 'settingsGroups.models', defaultLabel: 'Agents & models' },
  { id: 'personal', labelKey: 'settingsGroups.personal', defaultLabel: 'Personal' },
  { id: 'access', labelKey: 'settingsGroups.access', defaultLabel: 'Identity & access' },
  { id: 'tools', labelKey: 'settingsGroups.tools', defaultLabel: 'Tools & extensions' },
  { id: 'system', labelKey: 'settingsGroups.system', defaultLabel: 'System' },
];

/** Shape of one entry in `SETTINGS_MAIN_TABS`. */
export type SettingsMainTabMeta = {
  id: SettingsMainTab;
  /** Translation key under the `settings` namespace (`mainTabs.*`). */
  labelKey: string;
  /** English copy used when the locale has not translated this tab yet. */
  defaultLabel: string;
  keywords: string;
  icon: ComponentType<{ className?: string }>;
  group: SettingsTabGroup;
  /** A shared-instance Reader may open this tab: it cannot change server state. */
  readerAllowed: boolean;
  /** Only an Owner of a shared instance may open this tab. */
  ownerOnly: boolean;
};

export const SETTINGS_MAIN_TABS: SettingsMainTabMeta[] = [
  { id: 'agents', labelKey: 'mainTabs.agents', defaultLabel: 'Agents', keywords: 'agents subagents claude code', icon: Bot, group: 'models', readerAllowed: false, ownerOnly: false },
  { id: 'inference', labelKey: 'mainTabs.inference', defaultLabel: 'Inference', keywords: 'inference llm profiles gateway model api key', icon: BrainCircuit, group: 'models', readerAllowed: false, ownerOnly: false },
  { id: 'voice', labelKey: 'mainTabs.voice', defaultLabel: 'Voice', keywords: 'voice microphone vad realtime speech', icon: Mic, group: 'models', readerAllowed: false, ownerOnly: false },
  { id: 'cockpit', labelKey: 'mainTabs.cockpit', defaultLabel: 'Cockpit', keywords: 'cockpit operators fleet', icon: Rocket, group: 'models', readerAllowed: false, ownerOnly: false },
  { id: 'appearance', labelKey: 'mainTabs.appearance', defaultLabel: 'Appearance', keywords: 'appearance theme dark light language', icon: Palette, group: 'personal', readerAllowed: true, ownerOnly: false },
  { id: 'thisDevice', labelKey: 'mainTabs.thisDevice', defaultLabel: 'This device', keywords: 'this device theme send key voice shortcuts local', icon: Laptop, group: 'personal', readerAllowed: true, ownerOnly: false },
  { id: 'notifications', labelKey: 'mainTabs.notifications', defaultLabel: 'Notifications', keywords: 'notifications alerts push', icon: Bell, group: 'personal', readerAllowed: false, ownerOnly: false },
  { id: 'account', labelKey: 'mainTabs.account', defaultLabel: 'Account', keywords: 'account username role password identity', icon: User, group: 'access', readerAllowed: true, ownerOnly: false },
  { id: 'git', labelKey: 'mainTabs.git', defaultLabel: 'Git', keywords: 'git github commits', icon: GitBranch, group: 'access', readerAllowed: false, ownerOnly: false },
  { id: 'api', labelKey: 'mainTabs.apiTokens', defaultLabel: 'API & Tokens', keywords: 'api tokens auth keys', icon: KeyRound, group: 'access', readerAllowed: false, ownerOnly: false },
  { id: 'remoteAccess', labelKey: 'mainTabs.remoteAccess', defaultLabel: 'Remote Access', keywords: 'remote access tunnel host network share', icon: Globe, group: 'access', readerAllowed: false, ownerOnly: false },
  { id: 'sharedInstanceUsers', labelKey: 'mainTabs.sharedInstanceUsers', defaultLabel: 'Users & Roles', keywords: 'users roles accounts shared instance owner', icon: Users, group: 'access', readerAllowed: false, ownerOnly: true },
  { id: 'browser', labelKey: 'mainTabs.browser', defaultLabel: 'Browser', keywords: 'browser playwright chromium automation', icon: MonitorPlay, group: 'tools', readerAllowed: false, ownerOnly: false },
  { id: 'tasks', labelKey: 'mainTabs.tasks', defaultLabel: 'Tasks', keywords: 'tasks taskmaster', icon: ListChecks, group: 'tools', readerAllowed: false, ownerOnly: false },
  { id: 'plugins', labelKey: 'mainTabs.plugins', defaultLabel: 'Plugins', keywords: 'plugins extensions integrations', icon: Plug, group: 'tools', readerAllowed: false, ownerOnly: false },
  { id: 'about', labelKey: 'mainTabs.about', defaultLabel: 'About', keywords: 'about version info', icon: Info, group: 'system', readerAllowed: true, ownerOnly: false },
  { id: 'diagnostics', labelKey: 'mainTabs.diagnostics', defaultLabel: 'Diagnostics', keywords: 'diagnostics logs health debug', icon: Activity, group: 'system', readerAllowed: false, ownerOnly: false },
];

/** @returns true when `value` names one of the registered settings tabs. */
export function isSettingsMainTab(value: unknown): value is SettingsMainTab {
  return typeof value === 'string' && SETTINGS_MAIN_TABS.some((tab) => tab.id === value);
}

/**
 * The tabs a principal may see: a Reader keeps only `readerAllowed` tabs, and an
 * owner-only tab is dropped unless the current principal can manage accounts.
 * This is visibility, never authorization — the server gate still refuses a write.
 */
export function visibleSettingsTabs({
  readOnly,
  canManageAccounts,
}: {
  readOnly: boolean;
  canManageAccounts: boolean;
}): SettingsMainTabMeta[] {
  if (readOnly) {
    return SETTINGS_MAIN_TABS.filter((tab) => tab.readerAllowed);
  }

  return SETTINGS_MAIN_TABS.filter((tab) => !tab.ownerOnly || canManageAccounts);
}
