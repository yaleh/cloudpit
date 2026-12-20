import { spawn, spawnSync, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

/**
 * The settings sidebar's real reachability: grouped desktop navigation, a scrollable
 * sidebar, and a phone entry that does not depend on a hidden horizontal scroller.
 *
 * WHY THIS FILE OWNS IT. jsdom has no layout: `scrollHeight`/`clientHeight`, whether the
 * last entry is clipped by the dialog, and whether a phone user can reach Diagnostics in
 * two taps are all browser readings. The unit criteria pin the registry order and the
 * rendered group headings; this file pins the geometry.
 *
 * THE STACK. One throwaway SQLite database in a temp directory, provisioned with a single
 * `owner` account through the shipped account service, then the shipped server composition
 * booted with `SHARED_INSTANCE=1` (so the Owner really gets the owner-only `Users & Roles`
 * section) plus one Vite client whose `/api` proxy points at it. Nothing is stubbed: the
 * pages, the login form and the settings dialog are the shipped ones. Like
 * `shared-instance-multi-browser.spec.ts`, the spec spawns its own pair, so the config's
 * own webServer pair is unused.
 *
 * BASELINE MODE. `SETTINGS_REORDER_CAPTURE=baseline` records `before-<viewport>.json` on
 * whatever tree is checked out and skips every assertion about the new shape. It was run
 * against the pre-change registry (2026-12-20) to produce the committed baseline.
 */

const REPO_ROOT = process.cwd();
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const VITE_BIN = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const PROVISION_SCRIPT = path.join(REPO_ROOT, 'scripts', 'shared-instance', 'provision-accounts.mjs');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'docs', 'evidence', 'settings-tab-reorder');

const BASELINE = process.env.SETTINGS_REORDER_CAPTURE === 'baseline';
const OWNER = 'owner';
const PASSWORD = 'settings-reorder-owner-password';
const CHILD_READY_TIMEOUT_MS = 120_000;

/** The two desktop viewports the criterion names. */
const DESKTOP_VIEWPORTS = [
  { id: '1366x768', width: 1366, height: 768 },
  { id: '1600x900', width: 1600, height: 900 },
] as const;
const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

/** The registry order this task ships, and the five group headings it renders. */
const SHIPPED_ORDER = [
  'agents', 'inference', 'voice', 'cockpit',
  'appearance', 'thisDevice', 'notifications',
  'account', 'git', 'api', 'remoteAccess', 'sharedInstanceUsers',
  'browser', 'tasks', 'plugins',
  'about', 'diagnostics',
];
const SHIPPED_GROUPS = ['Agents & models', 'Personal', 'Identity & access', 'Tools & extensions', 'System'];

type Rect = { x: number; y: number; width: number; height: number };
type TabReading = { id: string; label: string; rect: Rect };
type NavReading = { scrollHeight: number; clientHeight: number; scrollTop: number; clientWidth: number };

let dataDir = '';
let server: ChildProcess | undefined;
let vite: ChildProcess | undefined;
let context: BrowserContext | undefined;
/** The page the Owner signed in on; the case reuses it so the app is already mounted. */
let sessionPage: Page | undefined;
let clientUrl = '';

function killGroup(child: ChildProcess | undefined): void {
  if (child?.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Already gone, or never a group leader.
  }
}

function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  for (const name of [
    'DATABASE_PATH', 'HOST', 'SERVER_PORT', 'VITE_PORT', 'JWT_SECRET', 'NODE_OPTIONS',
    'SHARED_INSTANCE', 'SHARED_INSTANCE_SESSION_SECRET', 'SERVER_SETTINGS_PATH',
  ]) {
    delete env[name];
  }
  return env;
}

function childEnv(dir: string, overrides: Record<string, string>): Record<string, string> {
  return {
    ...baseEnv(),
    HOME: path.join(dir, 'home'),
    CODEX_HOME: path.join(dir, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(dir, 'claude-config'),
    XDG_CONFIG_HOME: path.join(dir, '.config'),
    XDG_DATA_HOME: path.join(dir, '.local', 'share'),
    XDG_CACHE_HOME: path.join(dir, '.cache'),
    XDG_STATE_HOME: path.join(dir, '.local', 'state'),
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
    NODE_ENV: 'test',
    FORCE_COLOR: '0',
    ...overrides,
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close(() => reject(new Error('no numeric loopback port')));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url: string, describeLog: () => string): Promise<void> {
  const deadline = Date.now() + CHILD_READY_TIMEOUT_MS;
  let last = 'no request attempted';
  while (Date.now() < deadline) {
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const request = http.get(url, (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        });
        request.once('error', reject);
        request.setTimeout(2_000, () => request.destroy(new Error('probe timeout')));
      });
      if (status >= 200 && status < 400) return;
      last = `HTTP ${status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${url} never answered inside ${CHILD_READY_TIMEOUT_MS}ms (last: ${last}); child log tail:\n${describeLog().split('\n').slice(-30).join('\n')}`);
}

function runProvision(database: string): string {
  const result = spawnSync(process.execPath, [
    PROVISION_SCRIPT,
    '--database', database,
    '--password', PASSWORD,
    '--account', `owner:${OWNER}`,
  ], { cwd: REPO_ROOT, env: childEnv(dataDir, {}), encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`provision-accounts failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout ?? '';
}

function buildCommit(): string {
  try {
    return execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function writeEvidence(name: string, payload: unknown): string {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const file = path.join(EVIDENCE_DIR, name);
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  return path.relative(REPO_ROOT, file);
}

/** Signs the Owner in through the shipped shared-instance login form. */
async function login(page: Page): Promise<void> {
  await page.goto(clientUrl, { waitUntil: 'domcontentloaded' });
  const form = page.getByTestId('shared-instance-login-form');
  await form.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await page.locator('#username').fill(OWNER);
  await page.locator('#password').fill(PASSWORD);
  await form.locator('button[type="submit"]').click();
  await expect(page.getByRole('button', { name: 'Settings', exact: true }).first())
    .toBeVisible({ timeout: CHILD_READY_TIMEOUT_MS });
}

/** Opens the settings dialog unless it is already open. */
async function ensureSettingsOpen(page: Page): Promise<void> {
  if (await page.locator('.modal-backdrop').count() > 0) return;
  await page.getByRole('button', { name: 'Settings', exact: true }).first()
    .click({ timeout: 30_000 });
  await page.locator('.modal-backdrop').first().waitFor({ state: 'visible', timeout: 15_000 });
}

type DesktopReading = {
  mode: 'baseline' | 'after';
  commit: string;
  capturedAt: string;
  viewport: { width: number; height: number };
  dialog: Rect | null;
  nav: NavReading & { rect: Rect | null };
  tabs: TabReading[];
  lastTab: string | null;
  lastTabFullyVisibleAtTop: boolean;
  clippedTabs: string[];
  scrollContained: boolean;
  afterScroll: { lastTabRect: Rect | null; lastTabInsideNav: boolean; lastTabInsideDialog: boolean; scrollTop: number };
  groupHeadings: string[];
};

/** Reads the desktop sidebar geometry with the scroll position reset to the top. */
async function measureDesktop(page: Page, viewport: { width: number; height: number }, mode: 'baseline' | 'after'): Promise<DesktopReading> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await ensureSettingsOpen(page);
  await page.waitForTimeout(200);
  const initial = await page.evaluate(() => {
    const dialog = document.querySelector('.modal-backdrop > div');
    const aside = document.querySelector('.modal-backdrop aside');
    const nav = aside?.querySelector('nav') ?? null;
    const toRect = (element: Element | null) => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    if (nav !== null) nav.scrollTop = 0;
    const dialogRect = toRect(dialog);
    const navRect = toRect(nav);
    const tabs = Array.from(aside?.querySelectorAll('[data-settings-tab]') ?? []).map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        id: element.getAttribute('data-settings-tab') ?? '',
        label: (element.textContent ?? '').trim(),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    });
    const navBottom = navRect === null ? 0 : navRect.y + navRect.height;
    const dialogBottom = dialogRect === null ? 0 : dialogRect.y + dialogRect.height;
    const fullyVisible = (entry: { rect: { y: number; height: number } }) =>
      navRect !== null
      && dialogRect !== null
      && entry.rect.y >= navRect.y - 0.5
      && entry.rect.y + entry.rect.height <= navBottom + 0.5
      && entry.rect.y + entry.rect.height <= dialogBottom + 0.5;
    return {
      dialogRect,
      navRect,
      nav: nav === null
        ? { scrollHeight: 0, clientHeight: 0, scrollTop: 0, clientWidth: 0 }
        : { scrollHeight: nav.scrollHeight, clientHeight: nav.clientHeight, scrollTop: nav.scrollTop, clientWidth: nav.clientWidth },
      tabs,
      lastTabFullyVisibleAtTop: tabs.length > 0 ? fullyVisible(tabs[tabs.length - 1]) : false,
      clippedTabs: tabs.filter((entry) => !fullyVisible(entry)).map((entry) => entry.id),
      scrollContained: nav !== null && nav.scrollHeight > nav.clientHeight,
      groupHeadings: Array.from(aside?.querySelectorAll('[data-settings-group]') ?? [])
        .map((element) => (element.textContent ?? '').trim()),
    };
  });
  const afterScroll = await page.evaluate(() => {
    const dialog = document.querySelector('.modal-backdrop > div');
    const aside = document.querySelector('.modal-backdrop aside');
    const nav = aside?.querySelector('nav') ?? null;
    if (nav === null) return { lastTabRect: null, lastTabInsideNav: false, lastTabInsideDialog: false, scrollTop: 0 };
    nav.scrollTop = nav.scrollHeight;
    const navRect = nav.getBoundingClientRect();
    const dialogRect = dialog === null ? null : dialog.getBoundingClientRect();
    const tabs = Array.from(aside?.querySelectorAll('[data-settings-tab]') ?? []);
    const last = tabs[tabs.length - 1];
    if (last === undefined) return { lastTabRect: null, lastTabInsideNav: false, lastTabInsideDialog: false, scrollTop: nav.scrollTop };
    const rect = last.getBoundingClientRect();
    return {
      lastTabRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      lastTabInsideNav: rect.y >= navRect.y - 0.5 && rect.y + rect.height <= navRect.y + navRect.height + 0.5,
      lastTabInsideDialog: dialogRect === null
        ? false
        : rect.y >= dialogRect.y - 0.5 && rect.y + rect.height <= dialogRect.y + dialogRect.height + 0.5,
      scrollTop: nav.scrollTop,
    };
  });
  return {
    mode,
    commit: buildCommit(),
    capturedAt: new Date().toISOString(),
    viewport: { width: viewport.width, height: viewport.height },
    dialog: initial.dialogRect,
    nav: { ...initial.nav, rect: initial.navRect },
    tabs: initial.tabs,
    lastTab: initial.tabs.length > 0 ? initial.tabs[initial.tabs.length - 1].id : null,
    lastTabFullyVisibleAtTop: initial.lastTabFullyVisibleAtTop,
    clippedTabs: initial.clippedTabs,
    afterScroll,
    groupHeadings: initial.groupHeadings,
  };
}

/** Reads the active section id and clicks a desktop tab, scrolling it into view. */
async function clickDesktopTab(page: Page, id: string): Promise<void> {
  const tab = page.locator(`.modal-backdrop aside [data-settings-tab="${id}"]`);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-current', 'page', { timeout: 10_000 });
}

type MobileReading = {
  viewport: { width: number; height: number };
  triggerText: string;
  operationCount: number;
  listedTabs: string[];
  activeAfterPick: string | null;
  escapeCloses: boolean;
  escapeReturnsFocusToTrigger: boolean;
  backdropCloses: boolean;
  backdropReturnsFocusToTrigger: boolean;
  groupHeadings: string[];
};

async function measureMobile(page: Page): Promise<MobileReading> {
  await page.setViewportSize({ width: MOBILE_VIEWPORT.width, height: MOBILE_VIEWPORT.height });
  await ensureSettingsOpen(page);
  await page.waitForTimeout(250);
  const trigger = page.locator('[data-settings-mobile-trigger]');
  await expect(trigger).toBeVisible();
  const triggerText = (await trigger.textContent() ?? '').trim();

  // Two operations: open the entry, pick Diagnostics.
  let operationCount = 0;
  await trigger.click();
  operationCount += 1;
  const menu = page.locator('[data-settings-mobile-menu]');
  await expect(menu).toBeVisible();
  const listedTabs = await menu.locator('[data-settings-tab]').evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('data-settings-tab') ?? ''));
  const groupHeadings = await menu.locator('[data-settings-group]').evaluateAll((elements) =>
    elements.map((element) => (element.textContent ?? '').trim()));
  await menu.locator('[data-settings-tab="diagnostics"]').click();
  operationCount += 1;
  await expect(menu).toBeHidden();
  const activeAfterPick = (await trigger.textContent() ?? '').trim();

  // Escape closes and returns focus to the trigger.
  await trigger.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  const escapeCloses = true;
  const escapeReturnsFocusToTrigger = await page.evaluate(() =>
    document.activeElement?.hasAttribute('data-settings-mobile-trigger') === true);
  await expect(page.locator('.modal-backdrop')).toBeVisible();

  // The backdrop closes too, and focus comes back to the trigger.
  await trigger.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(menu).toBeHidden();
  const backdropCloses = true;
  const backdropReturnsFocusToTrigger = await page.evaluate(() =>
    document.activeElement?.hasAttribute('data-settings-mobile-trigger') === true);

  return {
    viewport: { width: MOBILE_VIEWPORT.width, height: MOBILE_VIEWPORT.height },
    triggerText,
    operationCount,
    listedTabs,
    activeAfterPick,
    escapeCloses,
    escapeReturnsFocusToTrigger,
    backdropCloses,
    backdropReturnsFocusToTrigger,
    groupHeadings,
  };
}

type LocaleReading = { language: string; thisDevice: string; remoteAccess: string; accessGroup: string; groups: string[] };

/** Switches the shipped UI to zh-CN through the Appearance language select and reads the sidebar. */
async function measureZhCn(page: Page): Promise<LocaleReading> {
  await page.setViewportSize({ width: 1366, height: 768 });
  await ensureSettingsOpen(page);
  await clickDesktopTab(page, 'appearance');
  const select = page.locator('select:has(option[value="zh-CN"])').first();
  await expect(select).toBeVisible();
  await select.selectOption('zh-CN');
  await page.waitForTimeout(300);
  const reading = await page.evaluate(() => {
    const aside = document.querySelector('.modal-backdrop aside');
    const text = (id: string) => (aside?.querySelector(`[data-settings-tab="${id}"]`)?.textContent ?? '').trim();
    const group = (id: string) =>
      (aside?.querySelector(`[data-settings-group="${id}"]`)?.textContent ?? '').trim();
    return {
      thisDevice: text('thisDevice'),
      remoteAccess: text('remoteAccess'),
      accessGroup: group('access'),
      groups: Array.from(aside?.querySelectorAll('[data-settings-group]') ?? [])
        .map((element) => (element.textContent ?? '').trim()),
    };
  });
  return { language: 'zh-CN', ...reading };
}

test.describe('settings sidebar reachability', () => {
  test.setTimeout(300_000);

  test.beforeAll(async ({ browser }) => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-reorder-e2e-'));
    fs.mkdirSync(path.join(dataDir, 'home'), { recursive: true });
    const database = path.join(dataDir, 'auth.db');
    const provisioned = runProvision(database);
    expect(provisioned).toContain('__PROVISION__');

    const serverPort = await freePort();
    const clientPort = await freePort();
    clientUrl = `http://127.0.0.1:${clientPort}`;

    const serverLog: string[] = [];
    server = spawn(process.execPath, [TSX_CLI, '--tsconfig', 'server/tsconfig.json', 'server/index.ts'], {
      cwd: REPO_ROOT,
      env: childEnv(dataDir, {
        SHARED_INSTANCE: '1',
        DATABASE_PATH: database,
        HOST: '127.0.0.1',
        SERVER_PORT: String(serverPort),
        JWT_SECRET: 'settings-reorder-e2e-jwt-secret',
        SHARED_INSTANCE_SESSION_SECRET: 'settings-reorder-e2e-session-secret',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    server.stdout?.on('data', (chunk) => serverLog.push(String(chunk)));
    server.stderr?.on('data', (chunk) => serverLog.push(String(chunk)));
    await waitForHttp(`http://127.0.0.1:${serverPort}/health`, () => serverLog.join(''));

    const viteLog: string[] = [];
    vite = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--strictPort'], {
      cwd: REPO_ROOT,
      env: childEnv(dataDir, {
        HOST: '127.0.0.1',
        SERVER_PORT: String(serverPort),
        VITE_PORT: String(clientPort),
        VITE_CACHE_DIR: path.join(dataDir, 'vite-cache'),
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    vite.stdout?.on('data', (chunk) => viteLog.push(String(chunk)));
    vite.stderr?.on('data', (chunk) => viteLog.push(String(chunk)));
    await waitForHttp(`${clientUrl}/`, () => viteLog.join(''));

    context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    sessionPage = await context.newPage();
    await login(sessionPage);
  });

  test.afterAll(async () => {
    await context?.close().catch(() => undefined);
    killGroup(vite);
    killGroup(server);
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('the grouped sidebar and the phone entry reach every visible settings section', async () => {
    const page = sessionPage!;
    await ensureSettingsOpen(page);

    if (BASELINE) {
      const written: string[] = [];
      for (const viewport of DESKTOP_VIEWPORTS) {
        const reading = await measureDesktop(page, viewport, 'baseline');
        written.push(writeEvidence(`before-${viewport.id}.json`, reading));
      }
      test.info().annotations.push({ type: 'baseline', description: written.join(', ') });
      return;
    }

    const desktop: Record<string, DesktopReading> = {};
    for (const viewport of DESKTOP_VIEWPORTS) {
      const reading = await measureDesktop(page, viewport, 'after');
      desktop[viewport.id] = reading;

      const aside = page.locator('.modal-backdrop aside');
      const ids = await aside.locator('[data-settings-tab]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-settings-tab') ?? ''));
      expect(ids, `${viewport.id} renders the shipped registry order`).toEqual(SHIPPED_ORDER);
      expect(reading.groupHeadings, `${viewport.id} renders the five group headings`).toEqual(SHIPPED_GROUPS);

      // Every visible entry is actionable (click would land); this scrolls overflow entries in.
      for (const id of SHIPPED_ORDER) {
        await aside.locator(`[data-settings-tab="${id}"]`).click({ trial: true });
      }
      await clickDesktopTab(page, 'diagnostics');
      const activeAfterDiagnostics = await aside.locator('[data-settings-tab="diagnostics"]').getAttribute('aria-current');
      expect(activeAfterDiagnostics, `${viewport.id} Diagnostics becomes the active section`).toBe('page');
      await clickDesktopTab(page, 'sharedInstanceUsers');
      expect(await aside.locator('[data-settings-tab="sharedInstanceUsers"]').getAttribute('aria-current'))
        .toBe('page');

      // Last item: reachable by scrolling, and inside the dialog once scrolled.
      const last = reading.afterScroll;
      expect(last.lastTabInsideNav, `${viewport.id} last entry scrolls into the sidebar`).toBe(true);
      expect(last.lastTabInsideDialog, `${viewport.id} last entry sits inside the dialog`).toBe(true);
      if (reading.nav.scrollHeight > reading.nav.clientHeight) {
        expect(last.scrollTop, `${viewport.id} sidebar scrolled to reach the last entry`).toBeGreaterThan(0);
      }

      // Screenshot the settled shape with the last section active.
      await clickDesktopTab(page, 'diagnostics');
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `after-${viewport.id}.png`) });
    }

    const mobile = await measureMobile(page);
    expect(mobile.triggerText.length).toBeGreaterThan(0);
    expect(mobile.listedTabs, 'the phone entry lists every visible section').toEqual(SHIPPED_ORDER);
    expect(mobile.groupHeadings, 'the phone entry groups the sections').toEqual(SHIPPED_GROUPS);
    expect(mobile.operationCount, 'Diagnostics is reachable in at most two operations').toBeLessThanOrEqual(2);
    expect(mobile.activeAfterPick, 'the trigger names the active section').toContain('Diagnostics');
    expect(mobile.escapeCloses).toBe(true);
    expect(mobile.escapeReturnsFocusToTrigger, 'Escape returns focus to the trigger').toBe(true);
    expect(mobile.backdropCloses).toBe(true);
    expect(mobile.backdropReturnsFocusToTrigger, 'the backdrop returns focus to the trigger').toBe(true);

    await page.setViewportSize({ width: MOBILE_VIEWPORT.width, height: MOBILE_VIEWPORT.height });
    await page.locator('[data-settings-mobile-trigger]').click();
    await expect(page.locator('[data-settings-mobile-menu]')).toBeVisible();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'after-390x844.png') });
    await page.keyboard.press('Escape');

    const locale = await measureZhCn(page);
    expect(locale.thisDevice, 'zh-CN names This device in Chinese').toBe('本设备');
    expect(locale.remoteAccess, 'zh-CN names Remote Access in Chinese').toBe('远程访问');
    expect(locale.accessGroup, 'zh-CN translates the group heading').toBe('身份与访问');
    expect(locale.groups, 'all five group headings render in Chinese').toEqual([
      '智能体与模型', '个人', '身份与访问', '工具与扩展', '系统',
    ]);

    // The mobile and locale readings ride in the 1366x768 JSON: the DoD names exactly four
    // evidence JSON files, and this keeps the evidence set to that list.
    const first = desktop['1366x768'];
    const payload = {
      ...first,
      mobile,
      locale,
      viewports: Object.fromEntries(Object.entries(desktop).map(([id, reading]) => [id, {
        dialog: reading.dialog,
        nav: reading.nav,
        tabs: reading.tabs,
        lastTab: reading.lastTab,
        lastTabFullyVisibleAtTop: reading.lastTabFullyVisibleAtTop,
        clippedTabs: reading.clippedTabs,
        scrollContained: reading.scrollContained,
        afterScroll: reading.afterScroll,
        groupHeadings: reading.groupHeadings,
      }])),
    };
    writeEvidence('after-1366x768.json', payload);
    writeEvidence('after-1600x900.json', { ...desktop['1600x900'] });

    await page.close();
  });
});
