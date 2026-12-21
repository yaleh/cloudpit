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

/** The five groups a settings tab belongs to. The sidebar owns their labels and draw order. */
export type SettingsTabGroup = 'models' | 'personal' | 'access' | 'tools' | 'system';

/**
 * The three local roles of a shared instance, from the narrowest to the broadest.
 * The registry owns their ORDER so the visibility policy is one table, not a set of
 * hand-maintained `readerAllowed`/`ownerOnly` booleans that can disagree.
 */
export const SETTINGS_TAB_ROLES = ['reader', 'writer', 'owner'] as const;
export type SettingsTabRole = (typeof SETTINGS_TAB_ROLES)[number];

/** The access reading the visibility policy needs: single-user, or a shared-instance principal. */
export type SettingsTabAccess = {
  readonly mode: 'single-user' | 'shared-instance';
  readonly role: SettingsTabRole | null;
};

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
  /**
   * The narrowest shared-instance role that may see this tab. Single-user mode has no
   * roles and sees every tab except the `requiresSharedInstance` surfaces. This is the
   * ONE role-aware visibility policy: the sidebar, the command palette, the deep-link
   * whitelist and the Reader's allowed set all derive from it.
   */
  minRole: SettingsTabRole;
  /**
   * True for a surface that only exists on a shared instance. Single-user mode mounts no
   * `/api/shared-instance/*` routes, so such a tab would render an empty "not owner"
   * notice there; `visibleSettingsTabs` omits it. Declared on the registry entry (not as
   * a second list) so the four consumers keep deriving from one table.
   */
  requiresSharedInstance?: boolean;
};

/**
 * The role-aware settings matrix. Personal state (appearance, device, notifications,
 * credentials/API, own account) is visible to every authenticated role; project/model
 * surfaces need Writer; instance administration needs Owner.
 */
export const SETTINGS_MAIN_TABS: SettingsMainTabMeta[] = [
  { id: 'agents', labelKey: 'mainTabs.agents', defaultLabel: 'Agents', keywords: 'agents subagents claude code', icon: Bot, group: 'models', minRole: 'writer' },
  { id: 'inference', labelKey: 'mainTabs.inference', defaultLabel: 'Inference', keywords: 'inference llm profiles gateway model api key', icon: BrainCircuit, group: 'models', minRole: 'writer' },
  { id: 'voice', labelKey: 'mainTabs.voice', defaultLabel: 'Voice', keywords: 'voice microphone vad realtime speech', icon: Mic, group: 'models', minRole: 'writer' },
  { id: 'cockpit', labelKey: 'mainTabs.cockpit', defaultLabel: 'Cockpit', keywords: 'cockpit operators fleet', icon: Rocket, group: 'models', minRole: 'owner' },
  { id: 'appearance', labelKey: 'mainTabs.appearance', defaultLabel: 'Appearance', keywords: 'appearance theme dark light language', icon: Palette, group: 'personal', minRole: 'reader' },
  { id: 'thisDevice', labelKey: 'mainTabs.thisDevice', defaultLabel: 'This device', keywords: 'this device theme send key voice shortcuts local', icon: Laptop, group: 'personal', minRole: 'reader' },
  { id: 'notifications', labelKey: 'mainTabs.notifications', defaultLabel: 'Notifications', keywords: 'notifications alerts push', icon: Bell, group: 'personal', minRole: 'reader' },
  { id: 'account', labelKey: 'mainTabs.account', defaultLabel: 'Account', keywords: 'account username role password identity', icon: User, group: 'access', minRole: 'reader' },
  { id: 'git', labelKey: 'mainTabs.git', defaultLabel: 'Git', keywords: 'git github commits', icon: GitBranch, group: 'access', minRole: 'writer' },
  { id: 'api', labelKey: 'mainTabs.apiTokens', defaultLabel: 'API & Tokens', keywords: 'api tokens auth keys', icon: KeyRound, group: 'access', minRole: 'reader' },
  { id: 'remoteAccess', labelKey: 'mainTabs.remoteAccess', defaultLabel: 'Remote Access', keywords: 'remote access tunnel host network share', icon: Globe, group: 'access', minRole: 'owner' },
  { id: 'sharedInstanceUsers', labelKey: 'mainTabs.sharedInstanceUsers', defaultLabel: 'Users & Roles', keywords: 'users roles accounts shared instance owner', icon: Users, group: 'access', minRole: 'owner', requiresSharedInstance: true },
  { id: 'browser', labelKey: 'mainTabs.browser', defaultLabel: 'Browser', keywords: 'browser playwright chromium automation', icon: MonitorPlay, group: 'tools', minRole: 'owner' },
  { id: 'tasks', labelKey: 'mainTabs.tasks', defaultLabel: 'Tasks', keywords: 'tasks taskmaster', icon: ListChecks, group: 'tools', minRole: 'writer' },
  { id: 'plugins', labelKey: 'mainTabs.plugins', defaultLabel: 'Plugins', keywords: 'plugins extensions integrations', icon: Plug, group: 'tools', minRole: 'owner' },
  { id: 'about', labelKey: 'mainTabs.about', defaultLabel: 'About', keywords: 'about version info', icon: Info, group: 'system', minRole: 'reader' },
  { id: 'diagnostics', labelKey: 'mainTabs.diagnostics', defaultLabel: 'Diagnostics', keywords: 'diagnostics logs health debug', icon: Activity, group: 'system', minRole: 'owner' },
];

/** @returns true when `value` names one of the registered settings tabs. */
export function isSettingsMainTab(value: unknown): value is SettingsMainTab {
  return typeof value === 'string' && SETTINGS_MAIN_TABS.some((tab) => tab.id === value);
}

const ROLE_RANK: Record<SettingsTabRole, number> = { reader: 0, writer: 1, owner: 2 };

/**
 * The tabs a principal may see. Single-user mode sees the full registry except the
 * shared-instance-only surfaces (no roles apply, but the instance administration they
 * open is not mounted). A shared-instance principal sees every tab whose `minRole` is
 * at or below its own role; an unresolved role in shared-instance mode is treated as
 * Reader (least privilege). This is visibility, never authorization — the server gate
 * still refuses a write.
 */
export function visibleSettingsTabs({ mode, role }: SettingsTabAccess): SettingsMainTabMeta[] {
  if (mode !== 'shared-instance') {
    return SETTINGS_MAIN_TABS.filter((tab) => !tab.requiresSharedInstance);
  }

  const rank = ROLE_RANK[role ?? 'reader'];
  return SETTINGS_MAIN_TABS.filter((tab) => ROLE_RANK[tab.minRole] <= rank);
}
