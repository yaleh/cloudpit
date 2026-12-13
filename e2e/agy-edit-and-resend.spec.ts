import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { test as base, expect } from '@playwright/test';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';

/**
 * agy edit-and-resend, the real page on the real CLI.
 *
 * Phase 2's promise is that EVERY typed agy prompt can be replaced, and that
 * the replacement is a provider `session/fork` at the previous turn whose
 * retained prefix survives a reload. This criterion measures that promise in a
 * browser against the operator's installed `agy 1.5.30` (the isolated HOME's
 * gateway profile routes a real turn). A fixture cannot stand in for it: the
 * retained prefix only exists because the provider forked the real
 * conversation.
 *
 * The readings, in order:
 *   · three real turns (ALPHAONE / BETATWO / GAMMATHREE), then a reload shows
 *     every user bubble with "Edit and resend";
 *   · editing the SECOND prompt emits `chat.edit-send` (never `chat.send`),
 *     the server records a fork source + retires the old provider id, and the
 *     page after the replacement + after a reload shows the prefix and the new
 *     turn without the edited turn or anything after it;
 *   · editing the FIRST prompt detaches to a fresh conversation (an empty
 *     transcript), leaving only the replacement turn;
 *   · a negative control drives the checked-in ACP stand-in with fork disabled
 *     and reads that `initialize` advertises no `sessionCapabilities.fork`.
 *
 * The stand-in leg is deliberately NOT the browser: one server cannot run the
 * real CLI and the stand-in at once, so the no-fork capability is read from the
 * stand-in directly (the shipped `readAgyForkCapability` shape) rather than
 * pretending the real build lacks a facet it advertises.
 */

const AUTH_TOKEN_KEY = 'auth-token';
const PREFERENCES_MIRROR_KEY = 'user-preferences';
const USERNAME = 'e2eagyedituser';
const PASSWORD = 'agyedite2epassword';
const PROVIDER = 'agy';
/** The measured gateway profile + model the isolated HOME's copied profile offers. */
const GATEWAY_PROFILE = 'tokyo-alpha';
const GATEWAY_MODEL = 'v4.1flash';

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
    throw new Error(`${key} is unset — playwright.config.ts must publish it for the agy edit selection`);
  }
  return value;
};

const MODE = process.env.QUAY_E2E_AGY_EDIT_MODE ?? 'off';
const DATA_DIR = requiredEnv('QUAY_E2E_DATA_DIR');
const WORKSPACE = requiredEnv('QUAY_E2E_AGY_EDIT_WORKSPACE');
const FAKE_SOURCE = requiredEnv('QUAY_E2E_AGY_EDIT_FAKE_SOURCE');
const DATABASE_PATH = path.join(DATA_DIR, 'auth.db');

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
    await page.getByPlaceholder('John Doe').fill('E2E agy Edit User');
    await page.getByPlaceholder('john@example.com').fill('agy-edit-e2e@example.com');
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

/**
 * Installs the captured session, the stored provider, and the gateway model
 * selection before a navigation.
 *
 * The model chip's own reconciliation validates this pair against the fetched
 * catalog, which the isolated HOME's copied gateway profile populates — so the
 * first send states `v4.1flash` under `tokyo-alpha` and the real CLI routes
 * through the operator's gateway rather than the quota-limited OAuth default.
 */
const installSession = async (page: Page) => {
  await page.addInitScript(([key, token, mirrorKey, provider, modelKey, model, providerKey, profile]) => {
    try {
      window.localStorage.setItem(key, token);
      window.localStorage.setItem(mirrorKey!, JSON.stringify({ selectedProvider: provider }));
      window.localStorage.setItem(modelKey!, model!);
      window.localStorage.setItem(providerKey!, profile!);
    } catch {
      // about:blank has an opaque origin; the navigation below is what matters.
    }
  }, [
    AUTH_TOKEN_KEY,
    authToken,
    PREFERENCES_MIRROR_KEY,
    PROVIDER,
    'agy-model',
    GATEWAY_MODEL,
    'agy-model-provider',
    GATEWAY_PROFILE,
  ] as const);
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
 * The token is absent from every other answer, so the reading is "a new
 * assistant row exists", not "some assistant row exists".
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
  await expect(button).toBeVisible({ timeout: 20_000 });
  return button;
};

/**
 * Waits until every user row offers "Edit and resend" — i.e. the watcher has
 * indexed the real transcript and `fetchHistory` stamped its anchors. A live
 * turn draws from the stream; the anchor is a history fact, so a reload is what
 * puts it on screen.
 */
const reloadUntilAnchored = async (page: Page, expectedPrompts: number) => {
  const deadline = Date.now() + 90_000;
  let last = '';
  while (Date.now() < deadline) {
    await page.reload();
    try {
      await expect(page.locator(USER_ROW)).toHaveCount(expectedPrompts, { timeout: 30_000 });
      for (let index = 0; index < expectedPrompts; index += 1) {
        const row = page.locator(USER_ROW).nth(index);
        await row.hover();
        await expect(
          row.getByRole('button', { name: 'Edit and resend' }),
          `user prompt ${index} must offer Edit and resend after reload`,
        ).toBeVisible({ timeout: 15_000 });
      }
      return;
    } catch (error) {
      last = error instanceof Error ? error.message.split('\n')[0] : String(error);
      await sleep(3_000);
    }
  }
  throw new Error(`the transcript never anchored ${expectedPrompts} agy prompts: ${last}`);
};

type SentFrame = { type?: string; content?: string; anchorId?: string };

/**
 * Every chat frame the page sends. Attached in `beforeAll`, BEFORE the first
 * navigation: Playwright only reports websockets opened after the listener is
 * installed, and the chat socket is created with the first document.
 */
const sentFrames: SentFrame[] = [];

const attachFrameRecorder = (page: Page): void => {
  page.on('websocket', (socket) => {
    socket.on('framesent', (frame) => {
      if (typeof frame.payload !== 'string') return;
      try {
        const parsed = JSON.parse(frame.payload) as SentFrame;
        if (parsed && typeof parsed.type === 'string') sentFrames.push(parsed);
      } catch {
        // Not a JSON control frame; ignore.
      }
    });
  });
};

const readForkEvidence = (sessionId: string): {
  forkSource: { parentProviderSessionId: string; forkMessageId: string } | null;
  superseded: string[];
} => {
  const db = new Database(DATABASE_PATH, { readonly: true, fileMustExist: true });
  try {
    const source = db
      .prepare(
        `SELECT parent_provider_session_id AS parentProviderSessionId, fork_message_id AS forkMessageId
           FROM session_edit_fork_sources WHERE session_id = ?`,
      )
      .get(sessionId) as { parentProviderSessionId: string; forkMessageId: string } | undefined;
    const superseded = (
      db
        .prepare('SELECT provider_session_id AS id FROM superseded_provider_sessions WHERE session_id = ?')
        .all(sessionId) as Array<{ id: string }>
    ).map((row) => row.id);
    return { forkSource: source ?? null, superseded };
  } finally {
    db.close();
  }
};

/**
 * Drives the checked-in ACP stand-in with fork disabled and returns its
 * `initialize` capabilities.
 *
 * A spawn, not an import: the stand-in is an ACP server process, and the
 * capability it advertises is what the shipped version gate reads.
 */
const standInCapabilitiesWithoutFork = (): Record<string, unknown> => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-edit-neg-'));
  const readings = path.join(home, 'readings.json');
  const script = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, [${JSON.stringify(FAKE_SOURCE)}, 'acp'], {
      env: { ...process.env, HOME: ${JSON.stringify(home)}, AGY_FAKE_DISABLE_FORK: '1',
        QUAY_E2E_AGY_READINGS: ${JSON.stringify(readings)} },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let buffer = '';
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGTERM'); } catch {}
      process.stdout.write(JSON.stringify(value));
      process.exit(0);
    };
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        const message = JSON.parse(line);
        if (message.id === 1) done(message.result);
      }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\\n');
    setTimeout(() => done({ timeout: true }), 20000);
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    timeout: 30_000,
    env: process.env,
  });
  if (result.status !== 0 || !result.stdout.trim()) {
    throw new Error(`the stand-in did not answer initialize: ${result.stderr || result.stdout}`);
  }
  const caps = JSON.parse(result.stdout) as {
    agentCapabilities?: { sessionCapabilities?: Record<string, unknown> };
  };
  return caps.agentCapabilities?.sessionCapabilities ?? {};
};

let sharedContext: BrowserContext | undefined;
let sharedPage: Page | undefined;

const test = base.extend<{ page: Page }>({
  page: async ({ browser: _browser }, use) => {
    if (!sharedPage) {
      throw new Error('the file-shared page was never created — test.beforeAll must run before any case draws');
    }
    await use(sharedPage);
  },
});

test.describe.configure({ mode: 'serial' });
test.describe.configure({ timeout: 240_000 });

test.beforeAll(async ({ browser, request }) => {
  test.setTimeout(300_000);
  if (MODE !== 'real') {
    // concurrency: 1 — one server cannot carry both the real CLI and the sibling
    // criteria's stand-in; the named run is the one that measures the product.
    return;
  }
  sharedContext = await browser.newContext();
  sharedPage = await sharedContext.newPage();
  sharedPage.on('pageerror', (error) => console.log(`[agy-edit-and-resend] pageerror: ${error.message}`));
  sharedPage.on('console', (message) => {
    if (message.type() === 'error') console.log(`[agy-edit-and-resend] console.error: ${message.text()}`);
  });
  attachFrameRecorder(sharedPage);
  await bootstrapAuth(sharedPage);
  await prepareWorkspace(request);
  await installSession(sharedPage);
  await sharedPage.goto('/');
});

test.afterAll(async () => {
  await sharedContext?.close();
});

test('a real agy conversation forks the second prompt and detaches the first, surviving reloads', async ({ page }) => {
  test.skip(MODE !== 'real', 'the shared server carries the ACP stand-in in this run; the named run measures the real CLI');
  test.setTimeout(300_000);

  // Three user turns, each answered before the next is sent.
  await sendTurn(page, 'Reply with only the word ALPHAONE', 'ALPHAONE', 0);
  await sendTurn(page, 'Reply with only the word BETATWO', 'BETATWO', 1);
  await sendTurn(page, 'Reply with only the word GAMMATHREE', 'GAMMATHREE', 2);

  // History-backed rows carry the anchor; a reload is what reads the real
  // transcript and stamps every prompt.
  await reloadUntilAnchored(page, 3);
  await expect(page.locator(ASSISTANT_ROW).first().getByRole('button', { name: 'Edit and resend' })).toHaveCount(0);

  const frames = sentFrames;
  const sessionId = new URL(page.url()).pathname.split('/').pop() as string;

  // Edit the SECOND prompt: fork at the previous turn, replace BETA and drop GAMMA.
  const secondEdit = await editButtonFor(page, 1);
  await secondEdit.click();
  await expect(composer(page)).toHaveValue('Reply with only the word BETATWO', { timeout: 10_000 });
  await composer(page).fill('Reply with only the word DELTAFOUR');
  await page.locator(SEND_BUTTON).click();

  await expect.poll(
    () => frames.filter((frame) => frame.type === 'chat.edit-send').length,
    { timeout: 60_000 },
  ).toBeGreaterThan(0);
  const editFrames = frames.filter((frame) => frame.type === 'chat.edit-send');
  expect(editFrames.some((frame) => (frame.content ?? '').includes('DELTAFOUR'))).toBe(true);
  expect(
    frames.filter((frame) => frame.type === 'chat.send' && (frame.content ?? '').includes('DELTAFOUR')),
    'an anchored edit must never go out as a new message',
  ).toHaveLength(0);

  // Disk evidence: the fork source names the previous turn and the old provider
  // id is retired, in the same binding transaction.
  await expect.poll(() => readForkEvidence(sessionId).forkSource !== null, { timeout: 30_000 }).toBe(true);
  const evidence = readForkEvidence(sessionId);
  expect(evidence.forkSource?.forkMessageId).toBe('step-0');
  expect(evidence.superseded.length).toBeGreaterThan(0);
  console.log(`[agy-edit-and-resend] forkSource=${JSON.stringify(evidence)}`);

  // The page: prefix + replacement, without the edited turn or anything after it.
  await expect(page.locator(USER_ROW)).toHaveCount(2, { timeout: 90_000 });
  await expect(page.getByText('BETATWO', { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('GAMMATHREE', { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('ALPHAONE', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('DELTAFOUR', { exact: false }).first()).toBeVisible({ timeout: 60_000 });
  await expect(
    page.locator(ASSISTANT_ROW).filter({ hasText: 'DELTAFOUR' }).first(),
    'the replacement turn must be answered',
  ).toBeVisible({ timeout: 180_000 });

  // The cut is on disk, not only in the tab.
  await reloadUntilAnchored(page, 2);
  await expect(page.getByText('BETATWO', { exact: false })).toHaveCount(0);
  await expect(page.getByText('GAMMATHREE', { exact: false })).toHaveCount(0);
  await expect(page.getByText('ALPHAONE', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('DELTAFOUR', { exact: false }).first()).toBeVisible({ timeout: 30_000 });

  // Edit the FIRST prompt: a detach, not a fork — the replacement starts over.
  await page.reload();
  const firstEdit = await editButtonFor(page, 0);
  await firstEdit.click();
  await expect(composer(page)).toHaveValue('Reply with only the word ALPHAONE', { timeout: 10_000 });
  await composer(page).fill('Reply with only the word EPSILONFIVE');
  await page.locator(SEND_BUTTON).click();

  await expect.poll(
    () => frames.filter((frame) => frame.type === 'chat.edit-send').length,
    { timeout: 60_000 },
  ).toBeGreaterThan(1);
  expect(
    frames.filter((frame) => frame.type === 'chat.send' && (frame.content ?? '').includes('EPSILONFIVE')),
    'the first-prompt edit must never go out as a new message',
  ).toHaveLength(0);

  await expect(page.locator(USER_ROW)).toHaveCount(1, { timeout: 90_000 });
  await expect(page.getByText('ALPHAONE', { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('DELTAFOUR', { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('EPSILONFIVE', { exact: false }).first()).toBeVisible({ timeout: 60_000 });
  await expect(
    page.locator(ASSISTANT_ROW).filter({ hasText: 'EPSILONFIVE' }).first(),
    'the first-prompt replacement must be answered from a fresh conversation',
  ).toBeVisible({ timeout: 180_000 });

  // …and the fresh conversation is what a reload reads.
  await page.reload();
  await expect(page.locator(USER_ROW)).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByText('ALPHAONE', { exact: false })).toHaveCount(0);
  await expect(page.getByText('DELTAFOUR', { exact: false })).toHaveCount(0);

  // The wire: exactly the replacement frames, no plain send for either edit.
  console.log(`[agy-edit-and-resend] sent frame types: ${frames.map((frame) => frame.type).join(',')}`);
});

test('negative control: the fork-less ACP stand-in advertises no session/fork', () => {
  test.skip(MODE !== 'real', 'this run does not own the agy edit selection');
  const capabilities = standInCapabilitiesWithoutFork();
  expect(
    Object.prototype.hasOwnProperty.call(capabilities, 'fork'),
    'the stand-in must not advertise sessionCapabilities.fork — that is the version gate the UI falls back on',
  ).toBe(false);
});
