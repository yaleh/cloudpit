import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import CommandPalette from '@/modules/command-palette/CommandPalette';
import {
  SharedInstanceAccessProvider,
  resolveSharedInstanceAccess,
  type SharedInstanceAccess,
} from '@/shared/context/SharedInstanceAccessContext';
import { SETTINGS_MAIN_TABS } from '@/shared/settingsTabRegistry';

/**
 * The command palette's settings group is the same registry the sidebar renders.
 *
 * The palette used to map `SETTINGS_MAIN_TABS`'s 10 stale entries with a hard-coded
 * English `label`, so it listed 7 fewer commands than the sidebar and ignored the
 * caller's access. It now calls `visibleSettingsTabs` on the registry and labels each
 * item through `t(labelKey, { defaultValue })`, so an Owner sees 17, a single-user
 * install sees 16 (no shared-instance-only Users & Roles), a Writer sees 11 and a
 * Reader sees the 6 personal tabs.
 */

vi.mock('@/modules/command-palette/hooks/useSessionsSource', () => ({
  useSessionsSource: () => [],
}));
vi.mock('@/modules/command-palette/hooks/useSessionMessageSearch', () => ({
  useSessionMessageSearch: () => [],
}));
vi.mock('@/modules/command-palette/hooks/useFilesSource', () => ({ useFilesSource: () => [] }));
vi.mock('@/modules/command-palette/hooks/useCommitsSource', () => ({ useCommitsSource: () => [] }));
vi.mock('@/modules/command-palette/hooks/useBranchesSource', () => ({ useBranchesSource: () => [] }));
vi.mock('@/modules/command-palette/hooks/useGitActions', () => ({
  useGitActions: () => ({
    fetch: vi.fn(),
    pull: vi.fn(),
    push: vi.fn(),
    checkout: vi.fn(),
  }),
}));
vi.mock('@/shared/hooks/useServerFeatures', () => ({
  useServerFeatures: () => ({ status: 'loaded' as const, cockpitEnabled: true }),
}));
vi.mock('@/shared/context/ThemeContext', () => ({
  useTheme: () => ({ toggleDarkMode: vi.fn() }),
}));

// jsdom ships neither API that cmdk's list subscribes to on mount.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = NoopResizeObserver as unknown as typeof ResizeObserver;
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => {};
}

const SINGLE_USER = resolveSharedInstanceAccess('single-user', null);
const SHARED_WRITER = resolveSharedInstanceAccess('shared-instance', 'writer');
const SHARED_OWNER = resolveSharedInstanceAccess('shared-instance', 'owner');
const SHARED_READER = resolveSharedInstanceAccess('shared-instance', 'reader');

function renderPalette(access: SharedInstanceAccess, onOpenSettings: (tab?: string) => void = () => undefined) {
  const tree = (
    <MemoryRouter>
      <CommandPalette
        selectedProject={null}
        onStartNewChat={() => undefined}
        onOpenSettings={onOpenSettings}
        onShowTab={() => undefined}
      />
    </MemoryRouter>
  );
  return render(
    <I18nextProvider i18n={i18n}>
      <SharedInstanceAccessProvider access={access}>{tree}</SharedInstanceAccessProvider>
    </I18nextProvider>,
  );
}

/** Ctrl+K is the palette's own opener; using it keeps the test off internal state. */
async function openPalette() {
  fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
  await waitFor(() =>
    expect(screen.queryByPlaceholderText(i18n.t('commandPalette.searchAnything'))).not.toBeNull(),
  );
}

function commandIds(): string[] {
  return Array.from(document.querySelectorAll('[data-settings-command]'))
    .map((element) => element.getAttribute('data-settings-command') ?? '');
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

test('the settings command count follows access: 16 / 11 / 17 / 6', async () => {
  const expected: Array<[SharedInstanceAccess, number]> = [
    [SINGLE_USER, 16],
    [SHARED_WRITER, 11],
    [SHARED_OWNER, 17],
    [SHARED_READER, 6],
  ];
  for (const [access, count] of expected) {
    const view = renderPalette(access);
    await openPalette();
    const ids = commandIds();
    expect(ids.length, `${access.mode}/${String(access.role)} command count`).toBe(count);
    if (access === SHARED_OWNER) {
      expect(ids).toContain('sharedInstanceUsers');
    } else {
      expect(ids).not.toContain('sharedInstanceUsers');
    }
    view.unmount();
  }
});

test('clicking any settings command calls onOpenSettings with that tab id', async () => {
  const onOpenSettings = vi.fn();
  for (const tab of SETTINGS_MAIN_TABS) {
    const view = renderPalette(SHARED_OWNER, onOpenSettings);
    await openPalette();
    const command = document.querySelector(`[data-settings-command="${tab.id}"]`);
    expect(command, `the palette must render a command for "${tab.id}"`).not.toBeNull();
    fireEvent.click(command as Element);
    expect(onOpenSettings).toHaveBeenLastCalledWith(tab.id);
    view.unmount();
  }
});

test('zh-CN labels come from mainTabs, and no tab falls back to its raw key', async () => {
  await i18n.changeLanguage('zh-CN');
  const view = renderPalette(SHARED_OWNER);
  await openPalette();

  const text = (id: string) => document.querySelector(`[data-settings-command="${id}"]`)?.textContent ?? '';
  // The label is the zh-CN `mainTabs.*` copy for every tab, including the two
  // (thisDevice/remoteAccess) that used to be untranslated and fell back to defaultLabel.
  expect(text('agents')).toContain('智能体');
  expect(text('appearance')).toContain('外观');
  expect(text('thisDevice')).toContain('本设备');
  expect(text('remoteAccess')).toContain('远程访问');
  expect(document.body.textContent ?? '').not.toContain('mainTabs.');

  view.unmount();
});
