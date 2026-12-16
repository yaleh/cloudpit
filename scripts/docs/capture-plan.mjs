/**
 * The reproducible capture plan: one entry per documentation screenshot.
 *
 * WHY THIS IS DATA. "Re-running the capture reproduces the same routes, viewports and themes" is
 * a definition-of-done item, so the page each screenshot shows, the viewport it is drawn at, the
 * theme it is drawn in and the clicks that get the page into the captured state are named here
 * rather than repeated in prose. `capture-screenshots.mjs` walks this list.
 *
 * MARKERS ARE ASSERTIONS, NOT DECORATION. Every entry names visible text that must be on the page
 * (and, when the state is not plain text, a selector that must match), so a silently failed
 * navigation cannot be captured as a blank screenshot.
 */

import { VIEWPORTS } from './manifest.mjs';

/** The demo sessions the plan navigates to (invented fixture ids, stable across re-seeds). */
export const DEMO_SESSIONS = {
  hero: '6f3a1c72-2c4e-4a1b-9d31-7f0e2a5b9c41',
  api: 'c41e7a90-6d3b-4f82-8a15-2e9b7c0d4a63',
};

/** Clicks the settings entry and one of its `data-settings-tab` sections. */
export async function openSettings(page, tab) {
  await page.locator('[data-testid="open-settings"]').first().click();
  await page.locator('[data-settings-tab="agents"]').first().waitFor({ state: 'visible' });
  if (tab !== 'agents') await page.locator(`[data-settings-tab="${tab}"]`).first().click();
  await page.waitForTimeout(1400);
}

/** Expands one project row so its sessions are visible. */
export async function expandProject(page, name) {
  const row = page.locator('[data-testid="sidebar-project-row"]', { hasText: name }).first();
  await row.click();
  await page.waitForTimeout(900);
}

/** Opens the New Session state for one project. */
export async function openNewSession(page, name) {
  await expandProject(page, name);
  await page.getByText('New Session', { exact: true }).first().click();
  await page.waitForTimeout(1600);
}

/** Switches the workspace's side tab. Tabs that did not fit the strip live in its overflow menu. */
export async function openTab(page, name) {
  const tab = page.getByRole('tab', { name });
  if ((await tab.count()) > 0 && (await tab.first().isVisible())) {
    await tab.first().click();
  } else {
    const more = page.getByRole('button', { name: /More views|More actions/i });
    await more.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    await more.first().click();
    const item = page.getByRole('menuitem', { name }).first();
    if (await item.count()) await item.click();
    else await page.getByText(name, { exact: true }).last().click();
  }
  await page.waitForTimeout(1800);
}

/** @typedef {{ slug: string, route: string, viewport: 'desktop'|'mobile', theme: 'light'|'dark',
 *   state: string, visible?: string[], selector?: string, prepare?: (page: import('playwright').Page) => Promise<void>,
 *   onboarding?: boolean, substitutedFor?: string, reason?: string }} CaptureEntry */

/** The sixteen captures, in gallery order. */
/** @type {CaptureEntry[]} */
export const CAPTURE_PLAN = [
  {
    slug: 'home-overview',
    route: '/',
    viewport: 'desktop',
    theme: 'light',
    state: 'Landing overview with the three demo projects and the fleet readings',
    visible: ['Fleet overview', 'northwind-api', 'northwind-console', 'northwind-notes'],
  },
  {
    slug: 'chat-hero',
    route: `/session/${DEMO_SESSIONS.hero}`,
    viewport: 'desktop',
    theme: 'light',
    state: 'Demo conversation with tool rows, thinking rows and the composer',
    visible: ['The composer loses focus right after I send a message', 'Composer.tsx'],
  },
  {
    slug: 'chat-dark',
    route: `/session/${DEMO_SESSIONS.hero}`,
    viewport: 'desktop',
    theme: 'dark',
    state: 'The same conversation in the dark theme',
    visible: ['The composer loses focus right after I send a message', 'Composer.tsx'],
  },
  {
    slug: 'new-session',
    route: '/',
    viewport: 'desktop',
    theme: 'light',
    state: 'New Session state for northwind-console: provider card, resident switch and composer',
    visible: ['Choose Your AI Assistant', 'Keep this session running'],
    prepare: (page) => openNewSession(page, 'northwind-console'),
  },
  {
    slug: 'agents-settings',
    route: '/',
    viewport: 'desktop',
    theme: 'light',
    state: 'Settings dialog, Agents section',
    visible: ['Agents', 'Connection Status'],
    prepare: (page) => openSettings(page, 'agents'),
  },
  {
    slug: 'resident-running',
    route: '/',
    viewport: 'desktop',
    theme: 'light',
    state: 'northwind-api expanded; the resident session row in its real, not-running state',
    visible: ['Migrate the legacy handlers onto the shared router'],
    selector: '[data-resident-state]',
    substitutedFor: 'a live running resident process',
    reason:
      'A running resident needs a provider process and model credential the isolated instance does not have; '
      + 'the captured row is the same session with lifecycle_mode=resident in the isolated database, reporting its real state (not running).',
  },
  {
    slug: 'cockpit-stage',
    route: '/cockpit',
    viewport: 'desktop',
    theme: 'light',
    state: 'Cockpit stage over the demo fleet, with the fixture card provider switched on',
    visible: ['Cockpit'],
  },
  {
    slug: 'quay-panel',
    route: `/session/${DEMO_SESSIONS.api}`,
    viewport: 'desktop',
    theme: 'light',
    state: 'Quay side panel for northwind-api reading the demo board through the quay CLI',
    visible: ['quay status'],
    prepare: (page) => openTab(page, 'Quay'),
  },
  {
    slug: 'architecture',
    route: `/session/${DEMO_SESSIONS.hero}/architecture`,
    viewport: 'desktop',
    theme: 'light',
    state: 'Standalone architecture page: the demo file/entity graph around the mentioned Composer entity',
    visible: ['src/app.ts.App', 'Composer', 'File graph'],
  },
  {
    slug: 'workspace-tabs',
    route: `/session/${DEMO_SESSIONS.hero}`,
    viewport: 'desktop',
    theme: 'light',
    state: 'Workspace Files view: the side tab strip and the demo project tree',
    visible: ['Project Files', 'package.json', 'src'],
    prepare: (page) => openTab(page, 'Files'),
  },
  {
    slug: 'inference-profiles',
    route: '/',
    viewport: 'desktop',
    theme: 'light',
    state: 'Settings dialog, Inference section: the shared provider and the two fixed profiles',
    visible: ['INFERENCE', 'REPLY SUGGESTIONS', 'PROVIDER'],
    prepare: (page) => openSettings(page, 'inference'),
  },
  {
    slug: 'diagnostics',
    route: '/',
    viewport: 'desktop',
    theme: 'light',
    state: 'Settings dialog, Diagnostics section: feature health and recent failures',
    visible: ['Diagnostics & Logs', 'Feature health', 'Recent failures'],
    prepare: (page) => openSettings(page, 'diagnostics'),
  },
  {
    slug: 'onboarding',
    route: '/',
    viewport: 'desktop',
    theme: 'light',
    state: 'First-run onboarding wizard (has_completed_onboarding=0 in the isolated database)',
    visible: ['Git'],
    onboarding: true,
  },
  {
    slug: 'mobile-chat',
    route: `/session/${DEMO_SESSIONS.hero}`,
    viewport: 'mobile',
    theme: 'light',
    state: 'The demo conversation at 390x844',
    visible: ['Chat', 'Composer.tsx'],
  },
  {
    slug: 'mobile-tabs',
    route: `/session/${DEMO_SESSIONS.hero}`,
    viewport: 'mobile',
    theme: 'light',
    state: 'The Files view at 390x844, with the scrollable workspace tab strip',
    visible: ['Project Files', 'package.json'],
    prepare: (page) => openTab(page, 'Files'),
  },
  {
    slug: 'cockpit-remote',
    route: '/cockpit/remote',
    viewport: 'desktop',
    theme: 'light',
    state: 'The cockpit phone remote: the input half of the same hub',
    visible: ['Cockpit'],
  },
];

/** The viewport object one entry renders at. */
/** @param {CaptureEntry} entry @returns {{width:number,height:number}} */
export function viewportOf(entry) {
  return VIEWPORTS[entry.viewport];
}
