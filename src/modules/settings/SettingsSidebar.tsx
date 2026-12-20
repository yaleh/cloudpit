import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';

import { cn } from '@/shared/utils';
import { useSharedInstanceAccess } from '@/shared/context/SharedInstanceAccessContext';
import {
  visibleSettingsTabs,
  type SettingsMainTabMeta,
  type SettingsTabGroup,
} from '@/shared/settingsTabRegistry';
import type { SettingsMainTab } from '@/shared/types';

/**
 * The groups in draw order, with the `settingsGroups.*` keys and English fallbacks. Presentation
 * lives here rather than in the registry leaf: the registry owns the tab order and each tab's
 * group, this component owns how the groups are labelled and drawn.
 */
const SETTINGS_SIDEBAR_GROUPS: Array<{
  id: SettingsTabGroup;
  labelKey: string;
  defaultLabel: string;
}> = [
  { id: 'models', labelKey: 'settingsGroups.models', defaultLabel: 'Agents & models' },
  { id: 'personal', labelKey: 'settingsGroups.personal', defaultLabel: 'Personal' },
  { id: 'access', labelKey: 'settingsGroups.access', defaultLabel: 'Identity & access' },
  { id: 'tools', labelKey: 'settingsGroups.tools', defaultLabel: 'Tools & extensions' },
  { id: 'system', labelKey: 'settingsGroups.system', defaultLabel: 'System' },
];

type SettingsSidebarProps = {
  activeTab: SettingsMainTab;
  onChange: (tab: SettingsMainTab) => void;
  /** True only for an Owner of a shared instance; the owner-only entry is not rendered otherwise. */
  canManageSharedInstanceUsers?: boolean;
};

type SidebarGroup = (typeof SETTINGS_SIDEBAR_GROUPS)[number];
type GroupedTabs = { group: SidebarGroup; tabs: SettingsMainTabMeta[] };

/**
 * Rendered by Settings to switch between the settings dialog's main sections.
 *
 * The tab list is NOT re-declared here: `visibleSettingsTabs` derives it from the one
 * registry in `@/shared/settingsTabRegistry`, and the groups it is drawn under come from
 * each tab's `group` there. So the sidebar, the command palette, the deep-link whitelist
 * and the Reader's allowed set cannot drift apart.
 *
 * DESKTOP: group headings with separators in a sidebar that is its own scroll container
 * (`min-h-0` + `overflow-y-auto`), so a tall list — the Owner's 17 entries plus headings —
 * stays reachable inside the dialog instead of being clipped by it.
 *
 * PHONE: one trigger naming the active section, opening a grouped dialog. The old single-row
 * pill bar relied on a hidden horizontal scroller; the trigger + dialog needs no such scroll
 * and reaches any visible section in two taps. Escape and the backdrop close it and return
 * focus to the trigger.
 */
export default function SettingsSidebar({ activeTab, onChange, canManageSharedInstanceUsers = false }: SettingsSidebarProps) {
  const { t } = useTranslation('settings');
  const access = useSharedInstanceAccess();
  const items = visibleSettingsTabs({
    readOnly: access.readOnly,
    canManageAccounts: canManageSharedInstanceUsers,
  });
  const roleLayout = access.mode === 'shared-instance' ? access.role ?? 'unauthenticated' : undefined;
  const groups: GroupedTabs[] = SETTINGS_SIDEBAR_GROUPS
    .map((group) => ({ group, tabs: items.filter((tab) => tab.group === group.id) }))
    .filter((entry) => entry.tabs.length > 0);
  const activeItem = items.find((tab) => tab.id === activeTab) ?? items[0];
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const closeMenu = () => {
    setMenuOpen(false);
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!menuOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Settings' own Escape handler ignores a layer that marks `data-escape-layer`; the
      // overlay is still mounted while this listener runs, so this Escape closes the menu only.
      setMenuOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener('keydown', handleKeyDown);
    const current = menuRef.current?.querySelector<HTMLElement>('[data-settings-tab][aria-current="page"]')
      ?? menuRef.current?.querySelector<HTMLElement>('[data-settings-tab]');
    current?.focus();
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [menuOpen]);

  const groupLabel = (group: SidebarGroup) =>
    t(group.labelKey, { defaultValue: group.defaultLabel });
  const tabLabel = (tab: SettingsMainTabMeta) =>
    t(tab.labelKey, { defaultValue: tab.defaultLabel });

  return (
    <>
      {/* Desktop sidebar: grouped headings in its own scroll container. */}
      <aside
        data-settings-role-layout={roleLayout}
        className="hidden min-h-0 w-56 flex-shrink-0 flex-col overflow-hidden border-r border-border bg-muted/30 md:flex"
      >
        <nav data-settings-nav className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-3">
          {groups.map(({ group, tabs }, index) => (
            <div
              key={group.id}
              className={cn('flex flex-col gap-1', index > 0 && 'mt-2 border-t border-border/60 pt-2')}
            >
              <h3
                data-settings-group={group.id}
                className="px-3 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
              >
                {groupLabel(group)}
              </h3>
              {tabs.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;

                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-settings-tab={tab.id}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => onChange(tab.id)}
                    className={cn(
                      'flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors duration-150',
                      isActive
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground active:bg-accent/50',
                    )}
                  >
                    <Icon className="h-4 w-4 flex-shrink-0" />
                    {tabLabel(tab)}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>

      {/* Phone entry: names the active section and opens the grouped dialog below. */}
      <div
        data-settings-role-layout={roleLayout}
        className="flex-shrink-0 border-b border-border px-3 py-2 md:hidden"
      >
        <button
          ref={triggerRef}
          type="button"
          data-settings-mobile-trigger
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(true)}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-left text-sm font-medium text-foreground"
        >
          <span className="flex min-w-0 items-center gap-2">
            {activeItem ? <activeItem.icon className="h-4 w-4 flex-shrink-0" /> : null}
            <span className="truncate">{activeItem ? tabLabel(activeItem) : ''}</span>
          </span>
          <ChevronDown className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        </button>
      </div>

      {menuOpen && (
        <div
          data-settings-mobile-menu
          data-escape-layer="true"
          className="fixed inset-0 z-[60] flex items-end bg-background/70 p-3 backdrop-blur-sm md:hidden"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeMenu();
          }}
        >
          <div
            ref={menuRef}
            role="dialog"
            aria-modal="true"
            aria-label={t('title')}
            className="max-h-[80vh] w-full overflow-y-auto rounded-xl border border-border bg-background p-3 shadow-2xl"
          >
            {groups.map(({ group, tabs }) => (
              <div key={group.id} className="mb-2 last:mb-0">
                <h3
                  data-settings-group={group.id}
                  className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                >
                  {groupLabel(group)}
                </h3>
                {tabs.map((tab) => {
                  const Icon = tab.icon;
                  const isActive = activeTab === tab.id;

                  return (
                    <button
                      key={tab.id}
                      type="button"
                      data-settings-tab={tab.id}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => {
                        onChange(tab.id);
                        closeMenu();
                      }}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors duration-150',
                        isActive
                          ? 'bg-accent text-accent-foreground'
                          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground active:bg-accent/50',
                      )}
                    >
                      <Icon className="h-4 w-4 flex-shrink-0" />
                      {tabLabel(tab)}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
