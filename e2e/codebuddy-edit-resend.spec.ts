import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { test as base, expect } from '@playwright/test';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';

/**
 * CodeBuddy edit-and-resend, the real page.
 *
 * The criterion builds a real CodeBuddy resident conversation in the isolated
 * e2e instance and edits messages through the shipped UI. It is deliberately
 * NOT a fake-CLI criterion: the measured promise is that the user's own
 * `codebuddy --acp` reopens the conversation after a real rewind, so the
 * operator's signed-in credential is copied into the isolated HOME (never
 * written back) and the real CLI runs.
 *
 * What the readings prove:
 *   · each user bubble carries "Edit and resend" (the anchor reached the DOM);
 *   · editing the SECOND prompt removes that prompt and every later turn from
 *     the page and, after `page.reload()`, still does;
 *   · editing the FIRST prompt empties the conversation and the replacement
 *     answer arrives from a reopened host.
 *
 * A capability-only or control-plane-only implementation cannot pass this: the
 * old rows have to be gone from the transcript the page reloads.
 */

const AUTH_TOKEN_KEY = 'auth-token';
const PREFERENCES_MIRROR_KEY = 'user-preferences';
const USERNAME = 'e2ecodebuddyuser';
const PASSWORD = 'codebuddye2epassword';
const PROVIDER = 'codebuddy';

const COMPOSER = '[data-slot="prompt-input-textarea"]';

type ChatLocale = { input: { send: string } };
const enChat = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'src/modules/i18n/locales/en/chat.json'), 'utf8'),
) as ChatLocale;
const SEND_BUTTON = `button[aria-label="${enChat.input.send}"]`;
const USER_ROW = '.chat-message.user';
const ASSISTANT_ROW = '.chat-message.assistant';

const requiredEnv = (key: string): string => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`${key} is unset — playwright.config.ts must publish it for the run`);
  }
  return value;
};

const DATA_DIR = requiredEnv('QUAY_E2E_DATA_DIR');
const WORKSPACE = path.join(DATA_DIR, 'codebuddy-edit-resend-workspace');

/** The measured credential location under the server's isolated HOME. */
const CREDENTIAL_RELATIVE = path.join(
  '.local',
  'share',
  'CodeBuddyExtension',
  'Data',
  'Public',
  'auth',
  'Tencent-Cloud.coding-copilot.info',
);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let authToken = '';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** Signs in once for the whole file; the same onboarding walk as the sibling resident specs. */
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
    await page.getByPlaceholder('John Doe').fill('E2E CodeBuddy User');
    await page.getByPlaceholder('john@example.com').fill('codebuddy-e2e@example.com');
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
    throw new Error('onboarding completed but no auth token was stored — the legs cannot authenticate');
  }
};

const installSession = async (page: Page) => {
  await page.addInitScript(([key, token, mirrorKey, provider]) => {
    try {
      window.localStorage.setItem(key, token);
      window.localStorage.setItem(mirrorKey!, JSON.stringify({ selectedProvider: provider }));
    } catch {
      // about:blank has an opaque origin; the navigation below is what matters.
    }
  }, [AUTH_TOKEN_KEY, authToken, PREFERENCES_MIRROR_KEY, PROVIDER] as const);
};

const prepareWorkspace = async (request: APIRequestContext) => {
  fs.mkdirSync(WORKSPACE, { recursive: true });
  const created = await request.post('/api/projects/create-project', {
    headers: auth(authToken),
    data: { path: WORKSPACE, customName: path.basename(WORKSPACE) },
  });
  if (!created.ok() && created.status() !== 409) {
    const body = await created.text().catch(() => '');
    throw new Error(`create-project answered ${created.status()}: ${body.slice(0, 300)}`);
  }

  const written = await request.patch('/api/user/preferences', {
    headers: auth(authToken),
    data: { selectedProvider: PROVIDER },
  });
  expect(written.ok(), `PATCH /api/user/preferences answered ${written.status()}`).toBe(true);
};

/**
 * Copies the operator's signed-in CodeBuddy credential into the isolated HOME.
 *
 * The server's HOME is the run's data directory; the CLI child inherits it, so
 * one copy is enough for both the auth facet and every spawned `codebuddy`.
 */
const installCodebuddyCredential = () => {
  const source = path.join(os.homedir(), CREDENTIAL_RELATIVE);
  const destination = path.join(DATA_DIR, CREDENTIAL_RELATIVE);
  if (!fs.existsSync(source)) {
    throw new Error(
      `no signed-in CodeBuddy credential at ${source}; this criterion is an external-prerequisite run `
        + 'and cannot be faked (see the file header)',
    );
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
};

const composer = (page: Page) => page.locator(COMPOSER);
const projectRow = (page: Page) =>
  page.getByRole('heading', { name: path.basename(WORKSPACE) })
    .or(page.getByRole('button', { name: new RegExp(`^${path.basename(WORKSPACE)}`) }))
    .first();

const openComposer = async (page: Page) => {
  const textarea = composer(page);
  if (await textarea.isVisible().catch(() => false)) return;
  const row = projectRow(page);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click().catch(() => undefined);
  const newSession = page.getByRole('button', { name: 'New Session' }).first();
  if (await newSession.isVisible().catch(() => false)) {
    await newSession.click().catch(() => undefined);
  }
  await expect(textarea).toBeVisible({ timeout: 20_000 });
};

const waitForSessionUrl = async (page: Page): Promise<string> => {
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/session\/[^/]+$/);
  return new URL(page.url()).pathname.split('/').pop() as string;
};

/**
 * Waits for the model's answer to the prompt carrying `token`.
 *
 * The token is deliberately absent from every answer except the one this send
 * asked for, so the reading is "a new assistant row exists", not "some
 * assistant row exists" (the previous turns' answers are already on screen).
 */
const waitForAnswer = async (page: Page, token: string, assistantRowsBefore: number) => {
  await expect(
    page.locator(ASSISTANT_ROW).filter({ hasText: token }).first(),
    `the replacement answer must contain ${token}`,
  ).toBeVisible({ timeout: 180_000 });
  await expect(
    page.locator(ASSISTANT_ROW),
    'the turn must add an assistant row',
  ).not.toHaveCount(assistantRowsBefore, { timeout: 10_000 });
};

/** One user prompt and its terminal answer; the caller owns what to assert. */
const sendTurn = async (page: Page, text: string, token: string, previousUserRows: number) => {
  await openComposer(page);
  const assistantRowsBefore = await page.locator(ASSISTANT_ROW).count();
  await composer(page).fill(text);
  await page.locator(SEND_BUTTON).click();
  const sessionId = await waitForSessionUrl(page);
  await expect(page.locator(USER_ROW)).toHaveCount(previousUserRows + 1, { timeout: 30_000 });
  await waitForAnswer(page, token, assistantRowsBefore);
  return sessionId;
};

/** The edit control of the Nth user bubble (0-based), after revealing the hover bar. */
const editButtonFor = async (page: Page, index: number) => {
  const row = page.locator(USER_ROW).nth(index);
  await row.hover();
  const button = row.getByRole('button', { name: 'Edit and resend' });
  await expect(button).toBeVisible({ timeout: 10_000 });
  return button;
};

let sharedContext: BrowserContext | undefined;
let sharedPage: Page | undefined;

const test = base.extend<{ page: Page }>({
  page: async ({}, use) => {
    if (!sharedPage) {
      throw new Error('the file-shared page was never created — test.beforeAll must run before any case draws');
    }
    await use(sharedPage);
  },
});

test.describe.configure({ mode: 'serial' });
test.describe.configure({ timeout: 180_000 });

test.beforeAll(async ({ browser, request }) => {
  test.setTimeout(240_000);
  installCodebuddyCredential();
  sharedContext = await browser.newContext();
  sharedPage = await sharedContext.newPage();
  sharedPage.on('pageerror', (error) => console.log(`[codebuddy-edit-resend] pageerror: ${error.message}`));
  sharedPage.on('console', (message) => {
    if (message.type() === 'error') console.log(`[codebuddy-edit-resend] console.error: ${message.text()}`);
  });
  await bootstrapAuth(sharedPage);
  await prepareWorkspace(request);
  await installSession(sharedPage);
  await sharedPage.goto('/');
});

test.afterAll(async () => {
  await sharedContext?.close();
});

test('the third, second and first prompts can all be edited and the cut survives a reload', async ({ page }) => {
  test.setTimeout(300_000);

  // Three user turns, each answered before the next is sent.
  await sendTurn(page, 'Reply with only the word ALPHAONE', 'ALPHAONE', 0);
  await sendTurn(page, 'Reply with only the word BETATWO', 'BETATWO', 1);
  await sendTurn(page, 'Reply with only the word GAMMATHREE', 'GAMMATHREE', 2);

  // The live rows are drawn from the stream; the edit anchor is a transcript-row
  // fact, so a reload is what puts the history-backed rows on screen.
  await page.reload();
  await expect(page.locator(USER_ROW)).toHaveCount(3, { timeout: 30_000 });

  // Every user prompt is editable; the answers are not.

  for (let index = 0; index < 3; index += 1) {
    const row = page.locator(USER_ROW).nth(index);
    await row.hover();
    await expect(
      row.getByRole('button', { name: 'Edit and resend' }),
      `user prompt ${index} must offer Edit and resend`,
    ).toBeVisible({ timeout: 10_000 });
  }
  await expect(page.locator(ASSISTANT_ROW).first().getByRole('button', { name: 'Edit and resend' })).toHaveCount(0);

  // Edit the SECOND prompt: it and the third turn disappear; the replacement runs.
  const secondEdit = await editButtonFor(page, 1);
  await secondEdit.click();
  await expect(composer(page)).toHaveValue('Reply with only the word BETATWO', { timeout: 10_000 });
  await composer(page).fill('Reply with only the word DELTAFOUR');
  await page.locator(SEND_BUTTON).click();

  await expect(page.locator(USER_ROW)).toHaveCount(2, { timeout: 60_000 });
  await expect(page.getByText('BETATWO', { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('GAMMATHREE', { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('DELTAFOUR', { exact: false }).first(), 'the replacement prompt must render')
    .toBeVisible({ timeout: 60_000 });
  await expect(
    page.locator(ASSISTANT_ROW).filter({ hasText: 'DELTAFOUR' }).first(),
    'the replacement turn must be answered',
  ).toBeVisible({ timeout: 180_000 });

  // The cut is on disk, not only in the tab.
  await page.reload();
  await expect(page.locator(USER_ROW)).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByText('BETATWO', { exact: false })).toHaveCount(0);
  await expect(page.getByText('GAMMATHREE', { exact: false })).toHaveCount(0);
  await expect(page.getByText('DELTAFOUR', { exact: false }).first()).toBeVisible({ timeout: 30_000 });

  // Reload before the next edit: the replacement prompt's row is again
  // history-backed, and this is the reload the criterion reads anyway.
  await page.reload();
  await expect(page.locator(USER_ROW)).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByText('DELTAFOUR', { exact: false }).first()).toBeVisible({ timeout: 30_000 });

  // Edit the FIRST prompt: everything is replaced and a reopened host answers.
  const firstEdit = await editButtonFor(page, 0);
  await firstEdit.click();
  await expect(composer(page)).toHaveValue('Reply with only the word ALPHAONE', { timeout: 10_000 });
  await composer(page).fill('Reply with only the word EPSILONFIVE');
  await page.locator(SEND_BUTTON).click();

  await expect(page.locator(USER_ROW)).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByText('ALPHAONE', { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('DELTAFOUR', { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('EPSILONFIVE', { exact: false }).first()).toBeVisible({ timeout: 60_000 });
  await expect(
    page.locator(ASSISTANT_ROW).filter({ hasText: 'EPSILONFIVE' }).first(),
    'the first-prompt replacement must be answered from the reopened host',
  ).toBeVisible({ timeout: 180_000 });

  // The first-prompt cut is on disk too.
  await page.reload();
  await expect(page.locator(USER_ROW)).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByText('ALPHAONE', { exact: false })).toHaveCount(0);
  await expect(page.getByText('DELTAFOUR', { exact: false })).toHaveCount(0);

  // A normal send after the edit still works.
  await sendTurn(page, 'Reply with only the word ZETASIX', 'ZETASIX', 1);
  await expect(page.locator(USER_ROW)).toHaveCount(2, { timeout: 30_000 });

  // …and the whole truncated conversation is what a fresh load reads.
  await page.reload();
  await expect(page.locator(USER_ROW)).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByText('BETATWO', { exact: false })).toHaveCount(0);
  await expect(page.getByText('GAMMATHREE', { exact: false })).toHaveCount(0);
  await expect(page.getByText('ALPHAONE', { exact: false })).toHaveCount(0);
});
