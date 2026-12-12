import fs from 'node:fs';
import path from 'node:path';

import { test as base, expect } from '@playwright/test';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';

/**
 * agy's shell permission request, read the way a person meets it.
 *
 * The shipped `AgyHostDriver` runs against the deterministic ACP stand-in in
 * `e2e/support/agy-fake-acp.mjs` (chosen by the `AGY_BIN` seam the launch facts
 * already read). Nothing in the product is stubbed: the server's own permission
 * bridge arms the shared approval registry, the client's `chat.permission-
 * response` settles it, and the fake agent applies the decision to a
 * `run_command` tool call.
 *
 * The resident default is `bypassPermissions`: the ACP stand-in still asks for
 * every `run_command` (measured 1.5.29), and the broker answers without drawing
 * a card. `default` and `acceptEdits` still ask — accept-edits only exempts file
 * edits — so the attended legs state those modes through the composer.
 *
 * Three readings make the arms non-circular:
 *   · the DOM draws Allow/Deny and then withdraws the card;
 *   · the stand-in's own readings file says whether the command executed;
 *   · the transcript shows the branch the agent took (`COMMAND_EXECUTED` /
 *     `COMMAND_DENIED`).
 *
 * The unattended arm closes the browser before the stand-in asks, and then
 * reopens the session: the turn must have ended on a deny with no prompt left
 * waiting.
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

const requiredEnv = (key: string): string => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`${key} is unset — playwright.config.ts must publish it for the agy-permission selection`);
  }
  return value;
};

const READINGS_PATH = requiredEnv('QUAY_E2E_AGY_READINGS');
const WORKSPACE = requiredEnv('QUAY_E2E_AGY_WORKSPACE');

/** One reading of the stand-in's own log. */
type FakeReadings = {
  pid: number;
  sessionIds: string[];
  permissionRequests: Array<{
    rpcId: number;
    sessionId: string;
    toolCallId: string;
    toolName: string;
    title: string;
    options: Array<{ optionId: string; name: string; kind: string }>;
  }>;
  permissionReplies: Array<{ rpcId: number; optionId: string }>;
  toolCalls: Array<{ toolCallId: string; status: string; executed: boolean; output: string | null; mode?: string }>;
  prompts: Array<{
    sessionId: string;
    toolCallId: string;
    decision: string;
    stopReason: string;
    text: string;
    mode?: string;
  }>;
  /** Every `session/set_mode` the shipped driver sent, in arrival order. */
  modeChanges: Array<{ modeId: string; sessionId: string; at: string }>;
};

const readReadings = (): FakeReadings | null => {
  try {
    return JSON.parse(fs.readFileSync(READINGS_PATH, 'utf8')) as FakeReadings;
  } catch {
    return null;
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
    throw new Error('onboarding completed but no auth token was stored — the legs cannot authenticate');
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

const permissionCard = (page: Page) => page.getByText(PERMISSION_TITLE, { exact: true });
const allowButton = (page: Page) => page.getByRole('button', { name: 'Allow once', exact: true });
// Exact: a tool row whose command line contains DENY is also a button whose
// accessible name mentions it.
const denyButton = (page: Page) => page.getByRole('button', { name: 'Deny', exact: true });

/**
 * Switches the composer's permission mode through the real picker.
 *
 * This is the whole point of the criterion: the mode has to travel from the
 * composer (not an MCP reconfigure, not a launch flag) to the live ACP session.
 * `label` is the picker row's visible name.
 */
const selectPermissionMode = async (page: Page, label: string) => {
  // The heading names the provider's user-facing label ("Antigravity"), not
  // the wire id; the label is not what this criterion is about.
  const trigger = page.getByRole('button', { name: /How should .+ actions be approved\?/ }).first();
  await expect(trigger).toBeVisible({ timeout: 15_000 });
  await trigger.click();
  const row = page.getByRole('menuitemradio', { name: label, exact: false }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
};

/** The session id the send navigated to. */
const waitForSessionUrl = async (page: Page): Promise<string> => {
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/session\/[^/]+$/);
  return new URL(page.url()).pathname.split('/').pop() as string;
};

let sharedContext: BrowserContext | undefined;
let sharedPage: Page | undefined;

/** One context and one page for the two attended legs: the client's cold load is paid once. */
const test = base.extend<{ page: Page }>({
  page: async ({}, use) => {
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
    console.log(`[agy-permission] pageerror: ${error.message}`);
    console.log(String(error.stack ?? '').split('\n').slice(0, 12).join('\n'));
  });
  sharedPage.on('console', (message) => {
    if (message.type() === 'error') {
      console.log(`[agy-permission] console.error: ${message.text()}`);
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

/** One attended turn: send, answer the card, and return the readings row the decision produced. */
async function runAttendedLeg(
  page: Page,
  command: string,
  decide: 'allow' | 'deny',
  options: { newSession?: boolean } = {},
): Promise<{ toolCallId: string; executed: boolean }> {
  await openComposer(page);
  if (options.newSession) {
    if (!(await composer(page).isVisible().catch(() => false))) {
      await page.getByRole('button', { name: 'New Session' }).first().click().catch(() => undefined);
    }
    // agy is resident-only (A decision): a new session is resident by default,
    // and there is no per-run switch to arm.
    await expect(
      page.locator('[data-resident-enable="true"]'),
      'a resident-only provider must not draw the lifecycle switch',
    ).toHaveCount(0);
  }
  const beforeRequests = readReadings()?.permissionRequests.length ?? 0;

  // The resident default is Bypass Permissions, so an arm about asking has to
  // state Default through the composer — which is exactly the path this
  // criterion exercises.
  await selectPermissionMode(page, 'Default Mode');
  await composer(page).fill(`Run exactly this command: ${command}`);
  await page.locator(SEND_BUTTON).click();
  const sessionId = await waitForSessionUrl(page);
  console.log(`session.id=${sessionId} leg=${decide}`);

  await expect(permissionCard(page), 'the shell permission request must reach the approval banner').toBeVisible({
    timeout: 20_000,
  });
  const asked = await waitForReadings(
    (readings) => readings.permissionRequests.length > beforeRequests
      && readings.permissionRequests.at(-1)!.toolName === 'run_command',
    10_000,
  );
  const request = asked!.permissionRequests.at(-1)!;
  console.log(`permission.request toolCallId=${request.toolCallId} options=${request.options.map((o) => o.optionId).join(',')}`);
  expect(request.options.map((option) => option.optionId).sort(), 'the measured option pair').toEqual(['allow', 'deny']);

  if (decide === 'allow') {
    await allowButton(page).click();
  } else {
    await denyButton(page).click();
  }

  await expect(permissionCard(page), 'the answered card must be withdrawn').toHaveCount(0, { timeout: 15_000 });
  const settled = await waitForReadings(
    (readings) => (readings.toolCalls.at(-1)?.toolCallId ?? '') === request.toolCallId
      && readings.toolCalls.at(-1)?.status !== 'pending',
    20_000,
  );
  const toolCall = settled!.toolCalls.at(-1)!;
  console.log(
    `permission.decision=${decide} toolStatus=${toolCall.status} executed=${String(toolCall.executed)}`,
  );
  expect(toolCall.status, decide === 'allow' ? 'the allowed command must complete' : 'the denied command must fail')
    .toBe(decide === 'allow' ? 'completed' : 'failed');
  expect(toolCall.executed, 'the stand-in records whether the command actually ran').toBe(decide === 'allow');
  return { toolCallId: request.toolCallId, executed: toolCall.executed };
}

test('agy draws the shell permission request and Allow runs the command', async ({ page }) => {
  const outcome = await runAttendedLeg(page, 'echo AGY_E2E_ALLOW', 'allow', { newSession: true });

  await expect(page.getByText('COMMAND_EXECUTED', { exact: false }).first(), 'the transcript must show the allow branch')
    .toBeVisible({ timeout: 20_000 });
  console.log(`allow.toolCallId=${outcome.toolCallId} executed=${String(outcome.executed)}`);
  expect(outcome.executed, 'allowing must execute the command').toBe(true);
});

test('Deny refuses the command and the turn still ends', async ({ page }) => {
  const outcome = await runAttendedLeg(page, 'echo AGY_E2E_DENY', 'deny');

  await expect(page.getByText('COMMAND_DENIED', { exact: false }).first(), 'the transcript must show the deny branch')
    .toBeVisible({ timeout: 20_000 });
  console.log(`deny.toolCallId=${outcome.toolCallId} executed=${String(outcome.executed)}`);
  expect(outcome.executed, 'denying must not execute the command').toBe(false);
});

test('Accept Edits still asks for a command and runs it on allow', async ({ page }) => {
  await openComposer(page);
  const beforeRequests = readReadings()?.permissionRequests.length ?? 0;
  const beforeModes = readReadings()?.modeChanges.length ?? 0;

  await selectPermissionMode(page, 'Accept Edits');
  await composer(page).fill('Run exactly this command: echo AGY_E2E_ACCEPT_EDITS');
  await page.locator(SEND_BUTTON).click();
  const sessionId = await waitForSessionUrl(page);
  console.log(`acceptEdits.sessionId=${sessionId}`);

  // Measured 1.5.29: accept-edits auto-approves FILE EDITS only. A shell
  // command still draws a card; treating this as a zero-card mode would be the
  // exact defect the bypass task fixes.
  await expect(permissionCard(page), 'accept-edits must still ask for a shell command').toBeVisible({
    timeout: 20_000,
  });
  await allowButton(page).click();
  await expect(
    page.getByText('COMMAND_EXECUTED', { exact: false }).first(),
    'the transcript must show the executed branch',
  ).toBeVisible({ timeout: 20_000 });
  const settled = await waitForReadings(
    (readings) => readings.toolCalls.at(-1)?.mode === 'accept-edits'
      && readings.toolCalls.at(-1)?.status !== 'pending',
    20_000,
  );
  const toolCall = settled!.toolCalls.at(-1)!;
  console.log(`acceptEdits.mode=${String(toolCall.mode)} executed=${String(toolCall.executed)}`);
  expect(toolCall.executed, 'allowing in Accept Edits runs the command').toBe(true);
  expect(settled!.permissionRequests.length, 'Accept Edits must ask exactly once').toBe(beforeRequests + 1);
  expect(settled!.modeChanges.length, 'the mode must reach the live session').toBeGreaterThan(beforeModes);
  expect(settled!.modeChanges.at(-1)!.modeId).toBe('accept-edits');
});

test('the bypass resident default runs a command with no approval card', async ({ page }) => {
  await openComposer(page);
  // A new session opens in the capability default (bypassPermissions). The
  // stand-in still sends the ACP request; the broker answers it, so the card
  // never reaches the DOM.
  await page.getByRole('button', { name: 'New Session' }).first().click();
  await expect(composer(page)).toBeVisible({ timeout: 15_000 });

  await composer(page).fill('Run exactly this command: echo AGY_E2E_BYPASS_DEFAULT');
  await page.locator(SEND_BUTTON).click();
  const sessionId = await waitForSessionUrl(page);
  console.log(`bypass.sessionId=${sessionId}`);

  await expect(
    page.getByText('COMMAND_EXECUTED', { exact: false }).first(),
    'the bypass turn must execute',
  ).toBeVisible({ timeout: 20_000 });
  await expect(permissionCard(page), 'bypass must draw no approval card').toHaveCount(0);
  // A new agy host is a new stand-in process, and its readings file is that
  // process's own — so the count is this leg's, not the previous legs'.
  const settled = await waitForReadings(
    (readings) => readings.prompts.at(-1)?.text.includes('AGY_E2E_BYPASS_DEFAULT') === true
      && readings.toolCalls.at(-1)?.status === 'completed',
    20_000,
  );
  expect(settled!.permissionRequests.length, 'the ACP request still happens despite no card').toBe(1);
  expect(settled!.permissionReplies.at(-1)!.optionId, 'the broker answers allow').toBe('allow');
  expect(settled!.toolCalls.at(-1)!.executed).toBe(true);
});

test('Always allow grants the session and the next command draws no card', async ({ page }) => {
  await openComposer(page);
  await page.getByRole('button', { name: 'New Session' }).first().click();
  await expect(composer(page)).toBeVisible({ timeout: 15_000 });
  await selectPermissionMode(page, 'Default Mode');

  await composer(page).fill('Run exactly this command: echo AGY_E2E_GRANT_ONE');
  await page.locator(SEND_BUTTON).click();
  const sessionId = await waitForSessionUrl(page);
  console.log(`grant.sessionId=${sessionId}`);
  await expect(permissionCard(page)).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Always allow', exact: true }).click();
  await expect(
    page.getByText('COMMAND_EXECUTED', { exact: false }).first(),
  ).toBeVisible({ timeout: 20_000 });

  const beforeRequests = readReadings()?.permissionRequests.length ?? 0;
  await composer(page).fill('Run exactly this command: echo AGY_E2E_GRANT_TWO');
  await page.locator(SEND_BUTTON).click();
  await expect
    .poll(
      () => {
        const readings = readReadings();
        if (readings?.prompts.at(-1)?.text.includes('AGY_E2E_GRANT_TWO') !== true) return 'pending';
        return readings.toolCalls.at(-1)?.status ?? 'pending';
      },
      { timeout: 20_000 },
    )
    .toBe('completed');
  await expect(permissionCard(page), 'the grant answers the second request').toHaveCount(0);
  const settled = readReadings()!;
  expect(settled.permissionRequests.length, 'the second ACP request still happens').toBeGreaterThan(beforeRequests);
  expect(settled.permissionReplies.at(-1)!.optionId).toBe('allow');
  expect(settled.toolCalls.at(-1)!.executed).toBe(true);
});

test('Plan Mode does not execute the command and the turn still ends', async ({ page }) => {
  await openComposer(page);
  const beforeRequests = readReadings()?.permissionRequests.length ?? 0;
  const beforeModes = readReadings()?.modeChanges.length ?? 0;

  await selectPermissionMode(page, 'Plan Mode');
  await composer(page).fill('Run exactly this command: echo AGY_E2E_PLAN_ONLY');
  await page.locator(SEND_BUTTON).click();
  const sessionId = await waitForSessionUrl(page);
  console.log(`plan.sessionId=${sessionId}`);

  await expect(
    page.getByText('PLAN_ONLY', { exact: false }).first(),
    'the transcript must show the plan branch',
  ).toBeVisible({ timeout: 20_000 });
  const settled = await waitForReadings(
    (readings) => readings.toolCalls.at(-1)?.mode === 'plan'
      && readings.toolCalls.at(-1)?.status !== 'pending',
    20_000,
  );
  const toolCall = settled!.toolCalls.at(-1)!;
  const prompt = settled!.prompts.at(-1)!;
  console.log(`plan.mode=${String(toolCall.mode)} executed=${String(toolCall.executed)} stop=${prompt.stopReason}`);
  expect(toolCall.executed, 'Plan must not run the command').toBe(false);
  expect(prompt.stopReason, 'the turn must still end normally').toBe('end_turn');
  expect(settled!.permissionRequests.length, 'Plan must not ask for approval').toBe(beforeRequests);
  expect(settled!.modeChanges.at(-1)!.modeId).toBe('plan');
  await expect(permissionCard(page)).toHaveCount(0);
});

test('with the browser closed the request is refused and the turn does not hang', async ({ browser, page }) => {
  // The message carries the stand-in's delay marker: the fake waits before asking, so the browser
  // can really be gone (0 connected clients) when the bridge decides.
  await openComposer(page);
  // A fresh session: the grant leg above left a session-level allow on the
  // previously open conversation, and this arm is about a session that has none.
  await page.getByRole('button', { name: 'New Session' }).first().click();
  await expect(composer(page)).toBeVisible({ timeout: 15_000 });
  await selectPermissionMode(page, 'Default Mode');
  const before = readReadings()?.permissionRequests.length ?? 0;
  await composer(page).fill('Run exactly this command: echo AGY_E2E_UNATTENDED (AGY_E2E_DELAY)');
  await page.locator(SEND_BUTTON).click();
  const sessionId = await waitForSessionUrl(page);
  console.log(`unattended.sessionId=${sessionId}`);

  // Close the only browser before the stand-in asks for permission.
  await sharedContext?.close();
  sharedContext = undefined;
  sharedPage = undefined;
  await sleep(1_000);

  const settled = await waitForReadings(
    (readings) => {
      const last = readings.toolCalls.at(-1);
      return readings.permissionRequests.length > before && Boolean(last) && last!.status !== 'pending';
    },
    25_000,
  );
  const toolCall = settled?.toolCalls.at(-1);
  const prompt = settled?.prompts.at(-1);
  const reply = settled?.permissionReplies.at(-1);
  console.log(
    `unattended.toolStatus=${String(toolCall?.status)} executed=${String(toolCall?.executed)} `
      + `reply=${String(reply?.optionId)} stop=${String(prompt?.stopReason)}`,
  );
  expect(toolCall?.status, 'with nobody watching the request must be denied').toBe('failed');
  expect(toolCall?.executed, 'and the command must not have run').toBe(false);
  expect(reply?.optionId, 'the ACP reply on an unattended request is deny').toBe('deny');
  expect(prompt?.stopReason, 'the turn must still end instead of hanging on the card').toBe('end_turn');

  // Reopen the session: the live card must be gone and the session must still open normally.
  // (agy's history source is its on-disk transcript, which the stand-in deliberately does not
  // write, so this leg reads "no prompt waiting" from the UI and "the turn ended on a deny"
  // from the stand-in's own readings above — not from a replayed transcript.)
  const reopened = await browser.newContext({ baseURL: clientBaseURL() });
  try {
    const reopenedPage = await reopened.newPage();
    await installSession(reopenedPage);
    await reopenedPage.goto(`/session/${sessionId}`);
    // A cold SPA may land on `/` before its session list resolves; open the row the way a
    // person would instead of treating the redirect as a missing session.
    if (!new URL(reopenedPage.url()).pathname.startsWith(`/session/${sessionId}`)) {
      const link = reopenedPage.locator(`a[href="/session/${sessionId}"]`).first();
      for (let attempt = 0; attempt < 10; attempt += 1) {
        if (await link.isVisible().catch(() => false)) break;
        await projectRow(reopenedPage).click({ timeout: 3_000 }).catch(() => undefined);
        await sleep(300);
      }
      await link.click({ timeout: 5_000 }).catch(() => undefined);
    }
    await expect.poll(
      () => new URL(reopenedPage.url()).pathname,
      { timeout: 15_000, message: 'the reopened session must resolve its own route' },
    ).toBe(`/session/${sessionId}`);
    await expect(permissionCard(reopenedPage), 'no pending approval may survive the unattended refusal').toHaveCount(0);
    console.log(`unattended.reopened url=${reopenedPage.url()}`);
  } finally {
    await reopened.close();
  }
});
