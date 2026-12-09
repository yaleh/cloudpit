import fs from 'node:fs';
import path from 'node:path';

import { test as base, expect } from '@playwright/test';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';

/**
 * Antigravity (agy) selected in a real browser — RESIDENT-ONLY (A decision).
 *
 * Nothing in the product is stubbed: the shipped provider descriptor draws the
 * row, the shipped `AgyHostDriver` spawns the ACP stand-in selected by
 * `AGY_BIN`, and the transcript is the app's own live frame path. The criterion
 * proves two facts a person can see:
 *
 *   · the new-session screen offers NO per-run switch for agy (resident is the
 *     only mode, so there is no opposite to flip to);
 *   · the turn the send creates runs through the resident ACP path — the
 *     stand-in records an ACP session id and a permission request, and its
 *     headless log does not grow (the removed per-run runtime is never reached).
 *
 * The permission card is answered with Allow, the same client protocol the
 * sibling `agy-permission.spec.ts` reads in detail.
 */

type ChatLocale = {
  input: { send: string };
};

const enChat = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'src/modules/i18n/locales/en/chat.json'), 'utf8'),
) as ChatLocale;

const AUTH_TOKEN_KEY = 'auth-token';
const PREFERENCES_MIRROR_KEY = 'user-preferences';
const USERNAME = 'e2euser';
const PASSWORD = 'e2epassword';
const PROVIDER = 'agy';

const COMPOSER = '[data-slot="prompt-input-textarea"]';
const SEND_BUTTON = `button[aria-label="${enChat.input.send}"]`;
const PERMISSION_TITLE = 'Permission required';
/** The new-session resident switch; agy must NOT draw it (there is no per-run mode). */
const RESIDENT_SWITCH = '[data-resident-enable="true"]';
const PERMISSION_ALLOW = 'Allow once';

const requiredEnv = (key: string): string => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`${key} is unset — playwright.config.ts must publish it for the agy-provider-select selection`);
  }
  return value;
};

const READINGS_PATH = requiredEnv('QUAY_E2E_AGY_READINGS');
const WORKSPACE = requiredEnv('QUAY_E2E_AGY_SELECT_WORKSPACE');

/** One reading of the stand-in's own log. */
type FakeReadings = {
  pid: number;
  sessionIds: string[];
  permissionRequests: unknown[];
  prompts: unknown[];
  headless: Array<{ conversationId: string; prompt: string; startedAt: string }>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const readReadings = (): FakeReadings | null => {
  try {
    return JSON.parse(fs.readFileSync(READINGS_PATH, 'utf8')) as FakeReadings;
  } catch {
    return null;
  }
};

const waitForReadings = async (
  predicate: (readings: FakeReadings) => boolean,
  budgetMs = 20_000,
): Promise<FakeReadings | null> => {
  const deadline = Date.now() + budgetMs;
  let last = readReadings();
  while (Date.now() < deadline) {
    if (last && predicate(last)) return last;
    await sleep(100);
    last = readReadings();
  }
  return last;
};

let authToken = '';

const clientBaseURL = (): string => `http://127.0.0.1:${requiredEnv('QUAY_E2E_CLIENT_PORT')}`;
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** Signs in once for the whole file; same onboarding walk as the sibling resident specs. */
const ensureSignedIn = async (page: Page) => {
  const createAccount = page.getByRole('button', { name: 'Create Account' });
  const settings = page.getByRole('button', { name: 'Settings' }).first();
  const arrived = createAccount.or(settings).or(page.locator('#username')).first();

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.goto('/').catch(() => undefined);
    try {
      await expect(arrived).toBeVisible({ timeout: 15_000 });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(1_000);
    }
  }
  if (lastError !== null) {
    const body = await page.locator('body').innerText().catch(() => '<unreadable>');
    throw new Error(
      `the app never reached a sign-in or onboarding screen at ${page.url()}: `
      + `${body.replace(/\s+/g, ' ').trim().slice(0, 400) || '<empty body>'}`,
    );
  }

  if (await createAccount.count()) {
    await page.locator('#username').fill(USERNAME);
    await page.locator('input[type=password]').nth(0).fill(PASSWORD);
    await page.locator('input[type=password]').nth(1).fill(PASSWORD);
    await createAccount.click();
    await page.getByPlaceholder('John Doe').fill('E2E User');
    await page.getByPlaceholder('john@example.com').fill('e2e@example.com');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Complete Setup' }).click();
    await expect(settings).toBeVisible({ timeout: 15_000 });
  } else if (await page.locator('#username').count()) {
    await page.locator('#username').fill(USERNAME);
    await page.locator('input[type=password]').first().fill(PASSWORD);
    await page.locator('form button[type=submit]').click();
    await expect(settings).toBeVisible({ timeout: 15_000 });
  }
};

const bootstrapAuth = async (page: Page) => {
  await ensureSignedIn(page);
  authToken = (await page.evaluate((key) => window.localStorage.getItem(key), AUTH_TOKEN_KEY)) ?? '';
  if (!authToken) {
    throw new Error('onboarding completed but no auth token was stored — the criterion cannot authenticate');
  }
};

/** Installs the captured session and the stored-provider mirror before a navigation. */
const installSession = async (page: Page) => {
  await page.addInitScript(([key, token, mirrorKey, provider]) => {
    try {
      window.localStorage.setItem(key, token);
      window.localStorage.setItem(mirrorKey!, JSON.stringify({ selectedProvider: provider }));
    } catch {
      // about:blank has an opaque origin; the real navigation below is what matters.
    }
  }, [AUTH_TOKEN_KEY, authToken, PREFERENCES_MIRROR_KEY, PROVIDER] as const);
};

/** The project the criterion creates, and the agy provider as the stored selection. */
const prepareWorkspace = async (request: APIRequestContext) => {
  const created = await request.post('/api/projects/create-project', {
    headers: auth(authToken),
    data: { path: WORKSPACE, customName: path.basename(WORKSPACE) },
  });
  if (!created.ok()) {
    const body = await created.text().catch(() => '');
    // Idempotent reuse on a re-run: an active_conflict means the workspace is already there.
    if (created.status() !== 409) {
      throw new Error(`create-project answered ${created.status()}: ${body.slice(0, 300)}`);
    }
  }

  const written = await request.patch('/api/user/preferences', {
    headers: auth(authToken),
    data: { selectedProvider: PROVIDER },
  });
  expect(written.ok(), `PATCH /api/user/preferences answered ${written.status()}`).toBe(true);
};

const composer = (page: Page) => page.locator(COMPOSER);
const projectRow = (page: Page) => page.getByRole('heading', { name: path.basename(WORKSPACE) })
  .or(page.getByRole('button', { name: new RegExp(`^${path.basename(WORKSPACE).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }))
  .first();

/** Puts a composer on screen for this criterion's own project. */
const openComposer = async (page: Page) => {
  const textarea = composer(page);
  const row = projectRow(page);
  const newSession = page.getByRole('button', { name: 'New Session' }).first();

  await expect(row).toBeVisible({ timeout: 20_000 }).catch(() => undefined);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (await textarea.isVisible().catch(() => false)) return;
    if (!(await newSession.isVisible().catch(() => false))) {
      await row.click().catch(() => undefined);
      await newSession.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => undefined);
    }
    if (await newSession.isVisible().catch(() => false)) {
      await newSession.click().catch(() => undefined);
      await textarea.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => undefined);
    }
  }
  await expect(textarea).toBeVisible({ timeout: 15_000 });
};

/** The session id the send navigated to. */
const waitForSessionUrl = async (page: Page): Promise<string> => {
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/session\/[^/]+$/);
  return new URL(page.url()).pathname.split('/').pop() as string;
};

let sharedContext: BrowserContext | undefined;
let sharedPage: Page | undefined;

const test = base.extend<{ page: Page }>({
  // Playwright requires the fixture argument to be destructured; `browser` is
  // intentionally unused — this file shares one page across its serial cases.
  page: async ({ browser: _browser }, use) => {
    if (!sharedPage) {
      throw new Error('the file-shared page was never created — test.beforeAll must run before any case draws');
    }
    await use(sharedPage);
  },
});

test.describe.configure({ mode: 'serial' });
test.describe.configure({ timeout: 90_000 });

test.beforeAll(async ({ browser, request }) => {
  test.setTimeout(120_000);
  sharedContext = await browser.newContext({ baseURL: clientBaseURL() });
  sharedPage = await sharedContext.newPage();
  sharedPage.on('pageerror', (error) => {
    console.log(`[agy-provider-select] pageerror: ${error.message}`);
    console.log(String(error.stack ?? '').split('\n').slice(0, 12).join('\n'));
  });
  sharedPage.on('console', (message) => {
    if (message.type() === 'error') {
      console.log(`[agy-provider-select] console.error: ${message.text()}`);
    }
  });
  await bootstrapAuth(sharedPage);
  await prepareWorkspace(request);
  await installSession(sharedPage);
  // The first document was loaded before the project existed; a reload is what makes the
  // criterion's own workspace (and the stored agy selection) visible to the sidebar.
  await sharedPage.goto('/');
});

test.afterAll(async () => {
  await sharedContext?.close();
});

test('Antigravity is selectable, offers no per-run switch, and completes one resident turn', async ({ page }) => {
  await openComposer(page);
  await expect(
    page.getByText('Antigravity').first(),
    'the new-session screen must name the selected Antigravity provider',
  ).toBeVisible({ timeout: 20_000 });

  // The A decision: resident is the only mode, so the new-session switch has
  // nothing to flip and must not be drawn.
  await expect(
    page.locator(RESIDENT_SWITCH),
    'a resident-only agy session must not offer a per-run switch',
  ).toHaveCount(0);

  const before = readReadings();
  const sessionIdsBefore = before?.sessionIds.length ?? 0;
  const headlessBefore = before?.headless.length ?? 0;
  const permissionRequestsBefore = before?.permissionRequests.length ?? 0;

  await composer(page).fill('Run exactly this command: echo AGY_E2E_TOOL');
  await page.locator(SEND_BUTTON).click();
  const sessionId = await waitForSessionUrl(page);
  console.log(`session.id=${sessionId}`);

  // The stand-in's own account: a resident ACP session was opened and asked for
  // permission. The removed per-run runtime left no headless invocation.
  const asked = await waitForReadings(
    (readings) => readings.sessionIds.length > sessionIdsBefore
      && readings.permissionRequests.length > permissionRequestsBefore,
    20_000,
  );
  expect(asked, 'the turn must run on the resident ACP path').not.toBeNull();
  expect(
    asked!.headless.length,
    'the removed per-run runtime must never be spawned',
  ).toBe(headlessBefore);
  console.log(`resident.sessionIds=${asked!.sessionIds.length} headless=${asked!.headless.length}`);

  // Answer the permission card on the same client protocol a person uses.
  await expect(
    page.getByText(PERMISSION_TITLE, { exact: true }),
    'the resident ACP turn must reach the approval card',
  ).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: PERMISSION_ALLOW }).click();
  await expect(page.getByText(PERMISSION_TITLE, { exact: true })).toHaveCount(0, { timeout: 15_000 });

  // The transcript the user sees: the assistant text and the tool row.
  await expect(page.getByText('COMMAND_EXECUTED', { exact: false }).first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText('run_command', { exact: false }).first()).toBeVisible({
    timeout: 20_000,
  });
});
