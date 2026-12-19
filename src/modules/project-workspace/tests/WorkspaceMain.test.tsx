import assert from 'node:assert/strict';

import { render, renderHook, screen } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { test, vi } from 'vitest';

import type { Project } from '@/shared/types';
import enCommon from '@/modules/i18n/locales/en/common.json';
import {
  isArchitectureTabVisible,
  useEnsureArchitectureTabVisible,
} from '@/modules/architecture';
import WorkspaceHeader from '@/modules/project-workspace/WorkspaceHeader';

// The header's title menu reads the plugin registry; these cases are about the
// architecture gate, so the registry is the empty reading.
vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({ plugins: [], loading: false, pluginsError: null }),
}));

// jsdom ships no ResizeObserver; the header's tab strip observes its own
// overflow, and these cases only read which tabs it rendered.
class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver = NoopResizeObserver as unknown as typeof ResizeObserver;

/**
 * The workspace's Architecture-tab gate.
 *
 * The tab used to be gated on the project listing's `hasArchguardCache` reading,
 * so a project that had never been analysed could not reach the tab that offers
 * the first analysis. These cases pin the bootstrap fix at the workspace seam:
 * the tab is offered for a project with NO cache, and the guard effect that
 * otherwise snaps a vanished tab back to chat leaves it alone.
 *
 * The panel's own first-run/recovery screen (project-level analysis, no session
 * required) is pinned in `src/modules/architecture/tests/architectureTab.test.tsx`.
 */

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['common'],
  defaultNS: 'common',
  resources: { en: { common: enCommon } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const projectWithoutCache: Project = {
  projectId: 'project-1',
  displayName: 'probe',
  path: '/tmp/probe',
  fullPath: '/tmp/probe',
  hasArchguardCache: false,
};

const projectWithCache: Project = { ...projectWithoutCache, hasArchguardCache: true };

function renderHeader(project: Project) {
  return render(
    <WorkspaceHeader
      activeTab="chat"
      setActiveTab={() => {}}
      selectedProject={project}
      selectedSession={null}
      shouldShowTasksTab={false}
      shouldShowQuayTab
      shouldShowArchitectureTab={isArchitectureTabVisible(project)}
      shouldShowBrowserTab={false}
      isMobile={false}
      onMenuClick={() => {}}
    />,
  );
}

test('a project without an ArchGuard cache still offers the Architecture tab', () => {
  assert.equal(isArchitectureTabVisible(projectWithoutCache), true);

  renderHeader(projectWithoutCache);

  assert.ok(
    document.querySelector('[data-workspace-tab="architecture"]'),
    'the never-analysed project must reach the tab that offers its first analysis',
  );
});

test('a project with an ArchGuard cache offers the Architecture tab', () => {
  assert.equal(isArchitectureTabVisible(projectWithCache), true);

  renderHeader(projectWithCache);

  assert.ok(document.querySelector('[data-workspace-tab="architecture"]'));
});

test('no selected project means no Architecture tab', () => {
  assert.equal(isArchitectureTabVisible(null), false);
});

test('an active Architecture tab is not snapped back for a project without a cache', () => {
  const setActiveTab = vi.fn();
  renderHook(() => useEnsureArchitectureTabVisible(
    isArchitectureTabVisible(projectWithoutCache),
    'architecture',
    setActiveTab,
  ));

  assert.equal(setActiveTab.mock.calls.length, 0, 'the tab stays where the reader put it');
});
