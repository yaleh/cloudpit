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

/** Opens the settings dialog, one section, and (optionally) one agent sub-category. */
/** @param {import('playwright').Page} page @param {string} tab @param {string|null} [category] */
export async function openSettings(page, tab, category = null) {
  await page.locator('[data-testid="open-settings"]').first().click();
  await page.locator('[data-settings-tab="agents"]').first().waitFor({ state: 'visible' });
  if (tab !== 'agents') await page.locator(`[data-settings-tab="${tab}"]`).first().click();
  if (category) {
    await page.locator(`[data-settings-category="${category}"]`).first().click();
  }
  await page.waitForTimeout(1400);
}

/** Expands one project row so its sessions are visible. A swallowed early click is retried. */
/** @param {import('playwright').Page} page @param {string} name */
export async function expandProject(page, name) {
  const row = page.locator('[data-testid="sidebar-project-row"]', { hasText: name }).first();
  await row.waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
  const newSession = page.getByText('New Session', { exact: true }).first();
  await row.click();
  try {
    await newSession.waitFor({ state: 'visible', timeout: 6000 });
  } catch {
    await row.click();
    await newSession.waitFor({ state: 'visible', timeout: 10000 });
  }
  await page.waitForTimeout(900);
}

/** Opens the New Session state for one project. */
/** @param {import('playwright').Page} page @param {string} name */
export async function openNewSession(page, name) {
  await expandProject(page, name);
  await page.getByText('New Session', { exact: true }).first().click();
  await page.waitForTimeout(1600);
}

/** The stable tab ids, so a label can address the same view on either layout. */
/** @type {Record<string, string>} */
const TAB_IDS = {
  Chat: 'chat',
  Architecture: 'architecture',
  Files: 'files',
  Quay: 'quay',
  Shell: 'shell',
  'Source Control': 'git',
  Tasks: 'tasks',
  Browser: 'browser',
};

/**
 * Switches the workspace's side tab.
 *
 * Desktop draws a pill bar of `role="tab"` cells; a phone draws one `Dialog` trigger that
 * labels the ACTIVE view and lists every view in its dialog. Both carry `data-workspace-tab`,
 * which is the address this helper uses when the tab role is not on screen.
 */
/** @param {import('playwright').Page} page @param {string} name */
export async function openTab(page, name) {
  const tab = page.getByRole('tab', { name });
  if ((await tab.count()) > 0 && (await tab.first().isVisible())) {
    await tab.first().click();
  } else {
    const trigger = page.locator('[aria-haspopup="dialog"][data-workspace-tab]').first();
    await trigger.waitFor({ state: 'visible', timeout: 8000 });
    await trigger.click();
    const id = TAB_IDS[name] ?? name.toLowerCase();
    await page.locator(`[data-workspace-tab="${id}"]`).last().click();
  }
  await page.waitForTimeout(1800);
}

/** @typedef {{ slug: string, route: string, viewport: 'desktop'|'liveDesktop'|'mobile', theme: 'light'|'dark',
 *   state: string, visible?: string[], selector?: string, prepare?: (page: import('playwright').Page) => Promise<void>,
 *   readyMarker?: string, onboarding?: boolean, substitutedFor?: string, reason?: string,
 *   manual?: boolean, origin?: 'isolated-demo'|'running-instance'|'running-instance-with-local-composer-state' }} CaptureEntry */

/**
 * How long a page may take to show its readiness marker before the capture is abandoned. An
 * asynchronous surface that never settles must fail the run, not freeze a blank state into a PNG.
 */
export const READY_TIMEOUT_MS = 20_000;

/**
 * Waits until the entry's readiness marker is in the page's visible text and returns it, or
 * `null` for an entry that declares no markers. The marker is the one piece of text that proves
 * the page's asynchronous content has landed; polling `innerText` (the same predicate the capture
 * asserts) avoids Playwright's visibility heuristics, and a timeout rejects so the caller records
 * a failure instead of screenshotting the empty state. Diagnostics names `Reply suggestions`, a
 * row of the feature health list the server reads asynchronously.
 * @param {import('playwright').Page} page @param {CaptureEntry} entry @param {number} [timeoutMs]
 * @returns {Promise<string | null>} the marker waited for, or null when the entry has none
 */
export async function waitForReady(page, entry, timeoutMs = READY_TIMEOUT_MS) {
  const marker = entry.readyMarker ?? entry.visible?.[0] ?? null;
  if (marker === null) return null;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await page.locator('body').innerText()).includes(marker)) return marker;
    if (Date.now() >= deadline) throw new Error(`Timeout ${timeoutMs}ms exceeded waiting for ${JSON.stringify(marker)}`);
    await page.waitForTimeout(100);
  }
}

/** Reproducible demo captures plus manual running-instance captures, in gallery order. */
/** @type {CaptureEntry[]} */
export const CAPTURE_PLAN = [
  {
    slug: 'home-overview',
    route: '/',
    viewport: 'liveDesktop',
    theme: 'light',
    state: 'Live fleet overview with running sessions and real project task readings',
    visible: ['Fleet overview', 'Running', 'Task · goal'],
    manual: true,
    origin: 'running-instance',
  },
  {
    slug: 'chat-hero',
    route: '/session/01a29398-90b3-7fe8-bc4c-80610404733f',
    viewport: 'liveDesktop',
    theme: 'light',
    state: 'Live CodeBuddy conversation with browser-local frequent-input chips and composer',
    visible: ['Untitled CodeBuddy Session', 'CodeBuddy', 'Frequent inputs'],
    manual: true,
    origin: 'running-instance',
  },
  {
    slug: 'chat-dark',
    route: '/session/01a29398-90b3-7fe8-bc4c-80610404733f',
    viewport: 'desktop',
    theme: 'dark',
    state: 'Live CodeBuddy draft in dark theme with the Polish action available; draft is not sent',
    visible: ['Untitled CodeBuddy Session', 'Please verify retry behavior', 'Polish'],
    manual: true,
    origin: 'running-instance-with-local-composer-state',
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
    state: 'Settings dialog, Agents section: the built-in model library',
    visible: ['Agents', 'BUILT-IN MODELS', 'Default (recommended)'],
    prepare: (page) => openSettings(page, 'agents', 'models'),
  },
  {
    slug: 'resident-running',
    route: '/session/54687c42-2a4e-40c6-977b-d2d6209099ab',
    viewport: 'desktop',
    theme: 'light',
    state: 'Live Claude resident session with its actual process state and project conversation',
    visible: ['发布与 user scope 安装流程', 'Resident'],
    manual: true,
    origin: 'running-instance',
  },
  {
    slug: 'cockpit-stage',
    route: '/cockpit?view=cards',
    viewport: 'desktop',
    theme: 'light',
    state: 'Cockpit Cards view over the demo fleet, with the fixture card provider switched on',
    visible: ['Cards', 'Deploy credential'],
  },
  {
    slug: 'quay-panel',
    route: `/session/${DEMO_SESSIONS.api}`,
    viewport: 'desktop',
    theme: 'light',
    state: 'Live Quay project board with a populated twelve-hour worker-run Gantt and suite timeline',
    visible: ['LOOP PULSE', 'TESTS', 'TASK LEDGER'],
    manual: true,
    origin: 'running-instance',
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
    visible: ['Diagnostics & Logs', 'Feature health', 'Recent failures', 'Reply suggestions'],
    readyMarker: 'Reply suggestions',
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
    state: 'The Files view at 390x844, with the active-view header and bottom view picker',
    visible: ['Project Files', 'package.json'],
    prepare: (page) => openTab(page, 'Files'),
  },
  {
    slug: 'cockpit-remote',
    route: '/cockpit/remote',
    viewport: 'desktop',
    theme: 'light',
    state: 'The cockpit phone remote: the input half of the same hub',
    visible: ['Phone remote', 'CONNECTED'],
  },
  {
    slug: 'input-history',
    route: '/session/01a29398-90b3-7fe8-bc4c-80610404733f',
    viewport: 'desktop',
    theme: 'light',
    state: 'Live CodeBuddy conversation with its loaded Your inputs outline',
    visible: ['Your inputs', 'Reply with exactly OK'],
    manual: true,
    origin: 'running-instance',
  },
  {
    slug: 'provider-sessions',
    route: '/',
    viewport: 'desktop',
    theme: 'light',
    state: 'Live conversations filtered to CodeBuddy in claudecodeui beside current fleet work',
    visible: ['Recent conversations', 'Untitled CodeBuddy Session', 'codebuddy'],
    manual: true,
    origin: 'running-instance',
  },
];

/** The viewport object one entry renders at. */
/** @param {CaptureEntry} entry @returns {{width:number,height:number}} */
export function viewportOf(entry) {
  return VIEWPORTS[entry.viewport];
}
