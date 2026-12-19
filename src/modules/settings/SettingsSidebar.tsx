import { Activity, Bell, Bot, BrainCircuit, GitBranch, Globe, Info, Key, Laptop, ListChecks, Mic, MonitorPlay, Palette, Puzzle, Rocket, User, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { PillBar, Pill } from '@/shared/ui';
import { READER_SETTINGS_TABS, useSharedInstanceAccess } from '@/shared/context/SharedInstanceAccessContext';
import type { SettingsMainTab } from '@/shared/types';

type SettingsSidebarProps = {
  activeTab: SettingsMainTab;
  onChange: (tab: SettingsMainTab) => void;
  /** True only for an Owner of a shared instance; the entry is not rendered otherwise. */
  canManageSharedInstanceUsers?: boolean;
};

type NavItem = {
  id: SettingsMainTab;
  labelKey: string;
  /** Inline copy for a tab whose translations have not shipped yet. */
  defaultLabel?: string;
  icon: typeof Bot;
};

const NAV_ITEMS: NavItem[] = [
  { id: 'agents', labelKey: 'mainTabs.agents', icon: Bot },
  { id: 'appearance', labelKey: 'mainTabs.appearance', icon: Palette },
  // The device-scoped settings: theme, send key and voice shortcuts. Placed
  // next to Appearance because that is where a user expects to find the theme.
  { id: 'thisDevice', labelKey: 'mainTabs.thisDevice', defaultLabel: 'This device', icon: Laptop },
  // The signed-in principal's own identity: username, role and password change.
  { id: 'account', labelKey: 'mainTabs.account', defaultLabel: 'Account', icon: User },
  { id: 'git', labelKey: 'mainTabs.git', icon: GitBranch },
  { id: 'api', labelKey: 'mainTabs.apiTokens', icon: Key },
  { id: 'remoteAccess', labelKey: 'mainTabs.remoteAccess', defaultLabel: 'Remote Access', icon: Globe },
  { id: 'voice', labelKey: 'mainTabs.voice', icon: Mic },
  { id: 'tasks', labelKey: 'mainTabs.tasks', icon: ListChecks },
  // The shared inference document: the profiles every LLM-backed feature reads.
  { id: 'inference', labelKey: 'mainTabs.inference', defaultLabel: 'Inference', icon: BrainCircuit },
  { id: 'cockpit', labelKey: 'mainTabs.cockpit', icon: Rocket },
  { id: 'browser', labelKey: 'mainTabs.browser', icon: MonitorPlay },
  { id: 'plugins', labelKey: 'mainTabs.plugins', icon: Puzzle },
  { id: 'notifications', labelKey: 'mainTabs.notifications', icon: Bell },
  { id: 'about', labelKey: 'mainTabs.about', icon: Info },
  // Low-frequency operator entry, kept last: feature health and recent failures.
  { id: 'diagnostics', labelKey: 'mainTabs.diagnostics', icon: Activity },
];

const OWNER_NAV_ITEM: NavItem = {
  id: 'sharedInstanceUsers',
  labelKey: 'mainTabs.sharedInstanceUsers',
  defaultLabel: 'Users & Roles',
  icon: Users,
};

/** Rendered by Settings to switch between the settings dialog's main sections. */
export default function SettingsSidebar({ activeTab, onChange, canManageSharedInstanceUsers = false }: SettingsSidebarProps) {
  const { t } = useTranslation('settings');
  const access = useSharedInstanceAccess();
  const baseItems = canManageSharedInstanceUsers ? [...NAV_ITEMS, OWNER_NAV_ITEM] : NAV_ITEMS;
  // A shared-instance Reader keeps only the tabs that cannot change server state. The
  // server gate refuses the write either way; this only stops advertising it.
  const items = access.readOnly
    ? baseItems.filter((item) => (READER_SETTINGS_TABS as readonly string[]).includes(item.id))
    : baseItems;
  const roleLayout = access.mode === 'shared-instance' ? access.role ?? 'unauthenticated' : undefined;

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        data-settings-role-layout={roleLayout}
        className="hidden w-56 flex-shrink-0 border-r border-border bg-muted/30 md:flex md:flex-col"
      >
        <nav className="flex flex-col gap-1 p-3">
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;

            return (
              <button
                key={item.id}
                data-settings-tab={item.id}
                onClick={() => onChange(item.id)}
                className={cn(
                  'flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors duration-150',
                  isActive
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground active:bg-accent/50',
                )}
              >
                <Icon className="h-4 w-4 flex-shrink-0" />
                {t(item.labelKey, { defaultValue: item.defaultLabel })}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Mobile horizontal nav — pill bar */}
      <div
        data-settings-role-layout={roleLayout}
        className="flex-shrink-0 border-b border-border px-3 py-2 md:hidden"
      >
        <PillBar className="scrollbar-hide w-full overflow-x-auto">
          {items.map((item) => {
            const Icon = item.icon;

            return (
              <Pill
                key={item.id}
                data-settings-tab={item.id}
                isActive={activeTab === item.id}
                onClick={() => onChange(item.id)}
                className="flex-shrink-0"
              >
                <Icon className="h-3.5 w-3.5" />
                {t(item.labelKey, { defaultValue: item.defaultLabel })}
              </Pill>
            );
          })}
        </PillBar>
      </div>
    </>
  );
}
