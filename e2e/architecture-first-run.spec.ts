/**
 * The Architecture tab's first run, in a real browser.
 *
 * WHY THIS FILE EXISTS. The tab used to be gated on `hasArchguardCache`, so a
 * project that had never been analysed could not reach the very screen that
 * offers the first analysis. The fix has three user-facing readings that no
 * component test can judge:
 *
 *  · the tab is offered by a project with NO cache, including with no session
 *    selected (the project-level entry);
 *  · starting the first analysis from that screen is project-scoped, shows a
 *    running reading, and the successful run's graph loads into the same tab;
 *  · a PRESENT-but-unreadable cache is labelled as an analysis-data problem with
 *    a recovery action, while a genuinely ABSENT cache is the ordinary first
 *    run — the control reading is that the two are not the same screen.
 *
 * THE FAKE CLI. `playwright.config.ts` writes the stand-in ArchGuard CLI, its
 * control/counter files and this selection's server settings file; the server
 * finds the CLI through the production `architecture.refresh.cliPath` knob. The
 * fixture workspace starts with NO `.archguard` tree at all, which is the state
 * this file is about.
 */
import fs from 'node:fs';
import path from 'node:path';

import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';

import { warmClientStartup, type RequestFailure } from './support/client-startup-warmup';

test.describe.configure({ timeout: 300_000 });

const VIEWPORT_PC = { width: 1440, height: 900 };
const USERNAME = 'architecture-first-run-e2e';
const PASSWORD = 'architecture-first-run-e2e-pass';
const WORKSPACE_DIR = 'architecture-first-run-workspace';
const SHOTS_DIR = path.resolve(process.cwd(), 'tmp', 'architecture-first-run');

const SEL = {
  panel: '[data-architecture-panel]',
  graphRoot: '[data-architecture-plantuml-graph]',
  host: '[data-architecture-plantuml]',
  node: '.uml-node[data-entity-id]',
  architectureTab: '[role="tab"][data-workspace-tab="architecture"]',
  projectRow: '[data-testid="sidebar-project-row"]',
  firstRun: '[data-architecture-first-run="true"]',
  firstRunStart: '[data-architecture-first-run-start]',
  firstRunRunning: '[data-architecture-first-run-running]',
  firstRunError: '[data-architecture-first-run-error]',
  firstRunReason: '[data-architecture-first-run-reason]',
  footerRefresh: '[data-architecture-refresh]',
  dialog: '[data-architecture-refresh-dialog]',
  dialogConfirm: '[data-architecture-refresh-confirm]',
  dialogCancel: '[data-architecture-refresh-cancel]',
  dialogError: '[data-architecture-refresh-error]',
} as const;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (typeof value !== 'string' || value === '') {
    throw new Error(`playwright.config.ts must publish ${name} for architecture-first-run.spec.ts`);
  }
  return value;
}

const SETTINGS_PATH = requireEnv('QUAY_E2E_ARCHITECTURE_REFRESH_SETTINGS');
const COUNTER_PATH = requireEnv('QUAY_E2E_ARCHITECTURE_REFRESH_COUNTER');
const CONTROL_PATH = requireEnv('QUAY_E2E_ARCHITECTURE_REFRESH_CONTROL');
const CLI_PATH = requireEnv('QUAY_E2E_ARCHITECTURE_REFRESH_CLI');

let settingsBump = 0;

type SettingsDocument = { architecture?: { refresh?: Record<string, unknown> } };

function readSettings(): SettingsDocument {
  return JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) as SettingsDocument;
}

/** Rewrites the production settings file and forces a strictly newer mtime. */
function writeSettings(document: SettingsDocument): void {
  fs.writeFileSync(SETTINGS_PATH, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  settingsBump += 1;
  const stamp = new Date(Date.now() + settingsBump * 1_000);
  fs.utimesSync(SETTINGS_PATH, stamp, stamp);
}

function setCliPath(cliPath: string): void {
  const document = readSettings();
  const refresh = (document.architecture ??= {}).refresh ?? ((document.architecture.refresh = {}));
  refresh.cliPath = cliPath;
  writeSettings(document);
}

function writeControl(mode: 'success' | 'fail', delayMs: number): void {
  fs.writeFileSync(CONTROL_PATH, JSON.stringify({ mode, delayMs }), 'utf8');
}

function resetCounter(): void {
  fs.writeFileSync(COUNTER_PATH, '', 'utf8');
}

function counterCount(): number {
  try {
    return fs.readFileSync(COUNTER_PATH, 'utf8').split('\n').filter((line) => line.trim() !== '').length;
  } catch {
    return 0;
  }
}

/* ── the fixture ─────────────────────────────────────────────────────────────────────────── */

function writeFixture(workspaceDir: string): void {
  // Only a source tree: the whole point is that `.archguard` does not exist yet.
  fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, 'src', 'alpha.ts'), 'export class Alpha {}\n', 'utf8');
}

function queryDir(): string {
  return path.join(workspace, '.archguard', 'query');
}

function manifestPath(): string {
  return path.join(queryDir(), 'manifest.json');
}

function corruptManifest(): void {
  fs.mkdirSync(queryDir(), { recursive: true });
  fs.writeFileSync(manifestPath(), '{ this is not JSON', 'utf8');
}

function removeAnalysis(): void {
  fs.rmSync(path.join(workspace, '.archguard'), { recursive: true, force: true });
}

/* ── the server's own faces ──────────────────────────────────────────────────────────────── */

async function createAccount(api: APIRequestContext): Promise<string> {
  const register = await api.post('/api/auth/register', { data: { username: USERNAME, password: PASSWORD } });
  const registered = await register.json().catch(() => null);
  if (typeof registered?.token === 'string') {
    await api.post('/api/user/complete-onboarding', {
      headers: { Authorization: `Bearer ${registered.token}` },
    });
    return registered.token;
  }
  const login = await api.post('/api/auth/login', { data: { username: USERNAME, password: PASSWORD } });
  const loggedIn = await login.json().catch(() => null);
  if (typeof loggedIn?.token !== 'string') {
    throw new Error(
      `could not create or sign in as ${USERNAME}: register ${register.status()} ${JSON.stringify(registered)}, `
        + `login ${login.status()} ${JSON.stringify(loggedIn)}`,
    );
  }
  return loggedIn.token;
}

/** Arms a debug-agent session: the project row exists, but the page opens with no session. */
async function armScenario(api: APIRequestContext, projectPath: string): Promise<void> {
  const scenario = {
    version: 1,
    dialect: 'claude',
    home: 'gate',
    transcript: { mode: 'per-row-jsonl' },
    seed: {
      title: 'Architecture first run',
      userText: 'Please review `Alpha` before the refactor.',
    },
    steps: [{ at: 0, op: 'wait' }],
    expect: { rows: { delta: 0 }, content: { mustContain: ['Alpha'] } },
  };
  const response = await api.post('/api/debug-agent/scenarios', { data: { projectPath, scenario } });
  const body = await response.json().catch(() => null);
  if (!response.ok()) throw new Error(`arming failed (${response.status()}): ${JSON.stringify(body)}`);
}

/* ── page setup ─────────────────────────────────────────────────────────────────────────── */

type StartupEvidence = {
  pageErrors: string[];
  consoleErrors: string[];
  requestFailures: RequestFailure[];
  warmup: null;
};

const startupEvidence: StartupEvidence = {
  pageErrors: [],
  consoleErrors: [],
  requestFailures: [],
  warmup: null,
};

let warmClientPromise: Promise<unknown> | null = null;

function attachEvidence(page: Page): void {
  page.on('pageerror', (error) => startupEvidence.pageErrors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') startupEvidence.consoleErrors.push(message.text());
  });
  page.on('requestfailed', (request_) => {
    startupEvidence.requestFailures.push({
      url: request_.url(),
      failureText: request_.failure()?.errorText ?? 'no error text',
    });
  });
}

async function openContext(browser: Browser, baseURL: string, token: string): Promise<BrowserContext> {
  const dataDir = process.env.QUAY_E2E_DATA_DIR;
  if (!dataDir) throw new Error('playwright.config.ts must publish QUAY_E2E_DATA_DIR');
  warmClientPromise ??= warmClientStartup(baseURL, dataDir);
  const context = await browser.newContext({ baseURL, viewport: VIEWPORT_PC });
  await context.addInitScript(
    ({ authKey, authToken }: { authKey: string; authToken: string }) => {
      window.localStorage.setItem(authKey, authToken);
      window.localStorage.setItem('userLanguage', 'en');
    },
    { authKey: 'auth-token', authToken: token },
  );
  return context;
}

async function newEvidencePage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  attachEvidence(page);
  return page;
}

async function settle(page: Page, ms = 250): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await page.waitForTimeout(ms);
}

/**
 * Opens the workspace with the project selected and NO session.
 *
 * The project row's own click is `handleProjectSelect` (selected project, no
 * session, `/`), which is exactly the first-run entry the criterion names.
 */
async function openProjectWithoutSession(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 20_000 });
  // The fixture home is shared with the other criteria, so the sidebar holds
  // many projects: pick THIS one by its name, never "the first row".
  const row = page
    .locator('[data-testid="sidebar-project-row"], [data-testid="sidebar-project-card"]')
    .filter({ hasText: WORKSPACE_DIR })
    .first();
  await expect(row, 'the fixture project appears in the sidebar').toBeVisible({ timeout: 25_000 });
  await row.click();
  await expect(page.locator(SEL.architectureTab)).toBeVisible({ timeout: 25_000 });
}

async function enterArchitecture(page: Page): Promise<void> {
  await page.locator(SEL.architectureTab).first().click();
  await expect(page.locator(`[data-workspace-view="architecture"]`)).toBeVisible({ timeout: 25_000 });
}

async function waitForDiagram(page: Page): Promise<void> {
  await expect(page.locator(SEL.panel)).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction(
    ({ root, host, node }) => {
      const graphRoot = document.querySelector(root);
      const hostElement = document.querySelector(host);
      return Number(graphRoot?.getAttribute('data-architecture-visible-nodes') ?? '0') > 0
        && (hostElement?.querySelectorAll(node).length ?? 0) > 0;
    },
    { root: SEL.graphRoot, host: SEL.host, node: SEL.node },
    { timeout: 60_000 },
  );
  await settle(page, 300);
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

async function firstRunCause(page: Page): Promise<string | null> {
  return page.locator(SEL.firstRun).first().getAttribute('data-architecture-first-run-cause');
}

/* ── the run ───────────────────────────────────────────────────────────────────────────── */

let baseURL = '';
let token = '';
let workspace = '';

test.beforeAll(async () => {
  baseURL = test.info().project.use.baseURL ?? '';
  if (baseURL === '') throw new Error('playwright.config.ts must give this project a baseURL');
  const fixtureHome = process.env.QUAY_E2E_DEBUG_AGENT_HOME;
  if (!fixtureHome) {
    throw new Error(
      'playwright.config.ts must publish QUAY_E2E_DEBUG_AGENT_HOME for this selection '
        + '(the spec is listed in DEBUG_AGENT_SPEC_FILES)',
    );
  }
  workspace = path.join(fixtureHome, WORKSPACE_DIR);
  removeAnalysis();
  writeFixture(workspace);
  resetCounter();
  writeControl('success', 0);
  setCliPath(CLI_PATH);

  const bootstrap = await request.newContext({ baseURL });
  token = await createAccount(bootstrap);
  await bootstrap.dispose();

  const api = await request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  await armScenario(api, workspace);
  await api.dispose();

  console.log(`[architecture-first-run] workspace=${workspace}`);
});

test('first run, failure/retry, corrupt-cache recovery and the absent-cache control', async ({ browser }) => {
  const context = await openContext(browser, baseURL, token);
  try {
    const page = await newEvidencePage(context);

    // ── 1. No session, no cache: the tab is offered and the first-run screen
    //       is NOT a valid empty analysis. ────────────────────────────────────
    await openProjectWithoutSession(page);
    await enterArchitecture(page);
    await expect(page.locator(SEL.firstRun)).toBeVisible({ timeout: 25_000 });
    expect(await firstRunCause(page), 'no cache is the ordinary first run').toBe('missing');
    await expect(page.locator(SEL.panel)).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/showing 0 of 0/i);
    await shot(page, '01-first-run-missing');

    // ── 2. The project-level analysis: running, then success loads the graph. ─
    writeControl('success', 6_000);
    resetCounter();
    await page.locator(SEL.firstRunStart).click();
    await expect(page.locator(SEL.firstRunRunning), 'the run is visible while it lasts').toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator(SEL.firstRunStart)).toBeDisabled();
    await shot(page, '02-running');

    await waitForDiagram(page);
    expect(counterCount(), 'the first analysis ran the CLI exactly once').toBe(1);
    await expect(page.locator(SEL.firstRun)).toHaveCount(0);
    await shot(page, '03-first-graph');

    // ── 3. A failing re-analysis shows its reason and a Retry. ────────────────
    writeControl('fail', 0);
    await page.locator(SEL.footerRefresh).click();
    await expect(page.locator(SEL.dialog)).toBeVisible({ timeout: 10_000 });
    await page.locator(SEL.dialogConfirm).click();
    await expect(page.locator(SEL.dialogError)).toContainText('deliberate analysis failure', {
      timeout: 30_000,
    });
    await expect(page.locator(SEL.dialogConfirm)).toHaveText('Retry');
    await shot(page, '04-failed-retry');
    await page.locator(SEL.dialogCancel).click();

    // ── 4. A corrupt cache is LABELLED as unreadable, with recovery. ──────────
    corruptManifest();
    await openProjectWithoutSession(page);
    await enterArchitecture(page);
    await expect(page.locator(SEL.firstRun)).toBeVisible({ timeout: 25_000 });
    expect(await firstRunCause(page), 'a broken analysis is not "no analysis"').toBe('unreadable');
    await expect(page.locator(SEL.firstRunReason)).toContainText(/could not be read|not valid JSON/i);
    await expect(page.locator(SEL.firstRunStart)).toHaveText(/Re-run analysis/);
    await shot(page, '05-corrupt-unreadable');

    writeControl('success', 0);
    resetCounter();
    await page.locator(SEL.firstRunStart).click();
    await waitForDiagram(page);
    expect(counterCount(), 'recovery re-ran the analysis').toBe(1);
    await shot(page, '06-recovered');

    // ── 5. Control: a genuinely ABSENT cache is the first run, not corruption. ─
    removeAnalysis();
    await openProjectWithoutSession(page);
    await enterArchitecture(page);
    await expect(page.locator(SEL.firstRun)).toBeVisible({ timeout: 25_000 });
    expect(await firstRunCause(page), 'an absent cache must not read as corruption').toBe('missing');
    await expect(page.locator(SEL.firstRunReason)).toHaveCount(0);
    await shot(page, '07-control-absent');

    // ── 6. A CLI-resolution failure is legible and retryable. ────────────────
    setCliPath(path.join(workspace, 'no-such-archguard.js'));
    await page.locator(SEL.firstRunStart).click();
    await expect(page.locator(SEL.firstRunError)).toContainText('which does not exist', { timeout: 20_000 });
    await expect(page.locator(SEL.firstRunStart)).toBeEnabled();
    await expect(page.locator(SEL.firstRunStart)).toHaveText(/Re-run analysis/);
    await shot(page, '08-cli-resolution-failure');

    setCliPath(CLI_PATH);
    writeControl('success', 0);
    resetCounter();
    await page.locator(SEL.firstRunStart).click();
    await waitForDiagram(page);
    expect(counterCount(), 'the retry after a resolution failure ran the CLI').toBe(1);
    await shot(page, '09-cli-retry-success');
  } finally {
    writeControl('success', 0);
    setCliPath(CLI_PATH);
    await context.close();
  }
});
