import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { PillBar, Pill } from '@/shared/ui';
import { useSharedInstanceAccess } from '@/shared/context/SharedInstanceAccessContext';
import { visibleSettingsTabs } from '@/shared/settingsTabRegistry';
import type { SettingsMainTab } from '@/shared/types';

type SettingsSidebarProps = {
  activeTab: SettingsMainTab;
  onChange: (tab: SettingsMainTab) => void;
  /** True only for an Owner of a shared instance; the owner-only entry is not rendered otherwise. */
  canManageSharedInstanceUsers?: boolean;
};

/**
 * Rendered by Settings to switch between the settings dialog's main sections.
 *
 * The tab list is NOT re-declared here: `visibleSettingsTabs` derives it from the one
 * registry in `@/shared/constants`, so the sidebar, the command palette, the deep-link
 * whitelist and the Reader's allowed set cannot drift apart.
 */
export default function SettingsSidebar({ activeTab, onChange, canManageSharedInstanceUsers = false }: SettingsSidebarProps) {
  const { t } = useTranslation('settings');
  const access = useSharedInstanceAccess();
  const items = visibleSettingsTabs({
    readOnly: access.readOnly,
    canManageAccounts: canManageSharedInstanceUsers,
  });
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
