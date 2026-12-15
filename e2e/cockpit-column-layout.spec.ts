import fs from 'node:fs';
import path from 'node:path';

import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';

import {
  awaitClientMounted,
  navigateClientBounded,
  warmClientStartup,
} from './support/client-startup-warmup';
import type { ClientStartupEvidence } from './support/client-startup-warmup';

/**
 * The PC cockpit column's page geometry, read from a real browser.
 *
 * THE THREE READINGS THIS FILE EXISTS FOR — none of them visible to jsdom:
 *
 *   1. SQUEEZE (≥1280): the expanded column runs from the top of the page to the bottom
 *      (`top ≤ 1`, `height ≥ viewport − 1`) and the session header ENDS where the column begins
 *      (`header.right ≤ column.left + 1`). Both follow from the column being a sibling of the whole
 *      session area (header + views + composer) rather than a child of the content row. Collapsing
 *      it returns the header to exactly the right edge it had before expanding.
 *   2. OVERLAY (900–1279): the column still covers the full page height, and the chat's
 *      input-outline handle yields while it does — the handle is anchored to the session area's
 *      right edge, which the overlay paints over. Collapsing the column brings the handle back.
 *
 * THE FIXTURE. A debug-agent scenario arms one real session in a workspace under the run's fixture
 * home, exactly like `workspace-tabs-fit.spec.ts`; the cockpit itself is switched on by the run's
 * server-settings file, which `playwright.config.ts` writes because this file is named in
 * `COCKPIT_SPEC_FILES`.
 */

const USERNAME = 'cockpit-column-layout-e2e';
const PASSWORD = 'cockpit-column-layout-e2e-pass';
const FIXTURE_WORKSPACE = 'cockpit-column-layout-workspace';

/** Tags console evidence so a failing gate's tail names the leg that produced it. */
const TAG = '[cockpit-column-layout]';

/** The two viewports the criterion names. */
const SQUEEZE_VIEWPORT = { width: 1440, height: 900 } as const;
const OVERLAY_VIEWPORT = { width: 1100, height: 800 } as const;
/**
 * The phone-width workspace the column does not exist in. A 780 px window leaves ~491 px after
 * the sidebar, under the controller's 600 px floor — the reading the proposal took at 780×900.
 */
const HIDDEN_VIEWPORT = { width: 780, height: 900 } as const;

/** Where the DoD's readings and screenshots land; the criterion reads them after the run. */
const EVIDENCE_DIR = path.join(process.cwd(), 'docs/evidence/cockpit-key-ownership');

/**
 * A long assistant answer, written by the scenario's own `row` step.
 *
 * THE TRANSCRIPT HAS TO OVERFLOW for `scrollTop` to be a reading at all. The armed session seeds
 * one user row; without this answer the pane has nothing to scroll and "ArrowDown moved it" would
 * be unmeasurable rather than true.
 */
const LONG_ANSWER_MARKER = 'cockpit-key-ownership-answer';
const LONG_ANSWER_LINES = 160;
const LONG_ANSWER = Array.from(
  { length: LONG_ANSWER_LINES },
  (_, index) => `Line ${index + 1}: ${LONG_ANSWER_MARKER} — the transcript must be taller than the viewport.`,
).join('\n');

/** Where the DoD's screenshots land; `tmp/` is git-ignored. */
const SHOT_DIR = path.join(process.cwd(), 'tmp');

let baseURL = '';
let token = '';
let sessionId = '';

/** Page/console/request evidence, so a mount failure names the run that produced it. */
const startupEvidence: ClientStartupEvidence = {
  pageErrors: [],
  consoleErrors: [],
  requestFailures: [],
  warmup: null,
};

/** One DOM box, in viewport pixels. */
type Box = { top: number; left: number; right: number; bottom: number; width: number; height: number };

type LayoutReading = {
  viewport: { width: number; height: number };
  column: Box | null;
  header: Box | null;
  /** The input-outline handle's box, or null when it is not rendered at all. */
  outlineHandle: Box | null;
};

/* ── the fixture and the session ────────────────────────────────────────────── */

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

/**
 * Arms one debug-agent scenario in `projectPath` and answers the session id it was indexed under.
 *
 * The seed writes one user row; the run's own first step writes the long assistant answer. The
 * walk is driven by the debug-agent clock endpoint in `beforeAll` (opening a session page drives
 * no turn of its own), so the answer is on disk before the first page is opened.
 */
async function armScenario(
  api: APIRequestContext,
  projectPath: string,
  userText: string,
  mustContain: string,
): Promise<string> {
  const scenario = {
    version: 1,
    dialect: 'claude',
    home: 'gate',
    transcript: { mode: 'per-row-jsonl' },
    seed: { title: 'Cockpit column layout', userText },
    steps: [
      { at: 0, op: 'row', role: 'assistant', text: LONG_ANSWER },
      { at: 0, op: 'wait' },
    ],
    expect: { rows: { delta: 1 }, content: { mustContain: [mustContain, LONG_ANSWER_MARKER] } },
  };
  const response = await api.post('/api/debug-agent/scenarios', { data: { projectPath, scenario } });
  const body = await response.json().catch(() => null);
  if (!response.ok()) {
    throw new Error(`arming failed (${response.status()}): ${JSON.stringify(body)}`);
  }
  const id = body?.data?.sessionId;
  if (typeof id !== 'string') {
    throw new Error(`arming returned no sessionId: ${JSON.stringify(body)}`);
  }
  return id;
}

/**
 * Drives the armed scenario's clock to completion.
 *
 * Opening a session page starts no turn, so a walk's `row` steps would never run on their own;
 * `/api/debug-agent/clock` is the seam that says "walk this fixture now". It returns after the
 * walk, so every row the scenario states is on disk before the first page opens.
 */
async function walkClock(api: APIRequestContext, sessionId_: string): Promise<void> {
  const response = await api.post('/api/debug-agent/clock', { data: { sessionId: sessionId_ } });
  const body = await response.json().catch(() => null);
  if (!response.ok() || body?.success !== true) {
    throw new Error(`the fixture clock walk failed (${response.status()}): ${JSON.stringify(body)}`);
  }
}

/**
 * Waits until the run's long answer is ON SCREEN and on record.
 *
 * The second half matters for the legs after the first: each opens its own context, and a
 * transcript read before the watcher indexed the appended row would render the seed alone — a
 * pane with nothing to scroll, which would make "the key did not scroll it" true for the wrong
 * reason.
 */
async function awaitLongAnswer(page: Page): Promise<void> {
  await expect(
    page.locator('.chat-messages-pane'),
    'the armed scenario writes a full answer so the transcript overflows the viewport',
  ).toContainText(LONG_ANSWER_MARKER, { timeout: 45_000 });
  await expect
    .poll(
      async () => {
        const response = await fetch(
          `${baseURL}/api/providers/sessions/${encodeURIComponent(sessionId)}/messages`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (!response.ok) return false;
        return (await response.text()).includes(LONG_ANSWER_MARKER);
      },
      { timeout: 20_000, message: 'the long answer must be persisted, not only streamed' },
    )
    .toBe(true);
  // Let the full row paint before a scroll reading is taken from it.
  await page.waitForTimeout(300);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  baseURL = test.info().project.use.baseURL ?? '';
  if (baseURL === '') throw new Error('playwright.config.ts must give this project a baseURL');

  const fixtureHome = process.env.QUAY_E2E_DEBUG_AGENT_HOME;
  if (!fixtureHome) {
    throw new Error(
      'playwright.config.ts must publish QUAY_E2E_DEBUG_AGENT_HOME for this selection '
        + '(cockpit-column-layout.spec.ts is listed in DEBUG_AGENT_SPEC_FILES)',
    );
  }
  const dataDir = process.env.QUAY_E2E_DATA_DIR;
  if (!dataDir) throw new Error('playwright.config.ts must publish QUAY_E2E_DATA_DIR');

  const workspace = path.join(fixtureHome, FIXTURE_WORKSPACE);
  fs.mkdirSync(workspace, { recursive: true });

  const bootstrap = await request.newContext({ baseURL });
  token = await createAccount(bootstrap);
  await bootstrap.dispose();

  const api = await request.newContext({
    baseURL,
    extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  });
  sessionId = await armScenario(
    api,
    workspace,
    'Please review the cockpit column layout on this session page.',
    'cockpit column layout',
  );
  await walkClock(api, sessionId);
  // The walk's frames had no client attached, so the transcript FILE is the source the first page
  // will read. Wait for the watcher to index the answer before opening it — a page that loaded
  // the seed alone would have nothing to scroll, and every later reading would be vacuous.
  await expect
    .poll(
      async () => {
        const response = await api.get(
          `/api/providers/sessions/${encodeURIComponent(sessionId)}/messages`,
        );
        if (!response.ok) return false;
        return (await response.text()).includes(LONG_ANSWER_MARKER);
      },
      { timeout: 30_000, message: 'the walked long answer must be indexed before the first page opens' },
    )
    .toBe(true);
  await api.dispose();

  // Take the run's first dependency optimization out of the measurement window before any page
  // exists; the same guard `workspace-tabs-fit.spec.ts` uses, so a replaced document cannot read
  // as a layout red.
  startupEvidence.warmup = await warmClientStartup(baseURL, dataDir);

  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  console.log(`${TAG} session=${sessionId}`);
  console.log(`${TAG} warmup=${startupEvidence.warmup.elapsedMs}ms`);
  console.log(`${TAG} evidence=${EVIDENCE_DIR}`);
});

/* ── opening a page and reading the boxes ──────────────────────────────────── */

async function openSessionPage(
  browser: Browser,
  viewport: { width: number; height: number },
  options: { seedExpanded?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL, viewport });
  await context.addInitScript(
    ({ authToken, seedExpanded }: { authToken: string; seedExpanded: boolean }) => {
      window.localStorage.setItem('auth-token', authToken);
      window.localStorage.setItem('userLanguage', 'en');
      if (seedExpanded) {
        // The expand INTENT, restored before the controller is built. At a width whose layout is
        // `hidden` this must still draw nothing — that is how the hidden leg tells "collapsed"
        // apart from "the workspace has nowhere to put the column".
        window.localStorage.setItem('cockpit.column.v1', JSON.stringify({ expanded: true }));
      }
    },
    { authToken: token, seedExpanded: options.seedExpanded ?? false },
  );
  const page = await context.newPage();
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

  await navigateClientBounded(page, `/session/${sessionId}`, 'header[data-app-header]', startupEvidence);
  await expect(
    page.getByTestId('cockpit-header-button'),
    'the cockpit is enabled for this run, so the session header offers its entry point',
  ).toBeVisible({ timeout: 20_000 });
  await awaitClientMounted(page, '[role="tablist"]', 30_000, startupEvidence);
  return { context, page };
}

/** One structured reading of the boxes this criterion is about, in a single round trip. */
const readLayout = (page: Page): Promise<LayoutReading> =>
  page.evaluate(() => {
    const boxOf = (element: Element | null): Box | null => {
      if (!(element instanceof HTMLElement)) return null;
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        left: rect.left,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      column: boxOf(document.querySelector('[data-testid="cockpit-column"]')),
      header: boxOf(document.querySelector('header[data-app-header]')),
      outlineHandle: boxOf(document.querySelector('[data-input-outline-handle]')),
    };
  });

/* ── the keyboard-ownership readings ────────────────────────────────────────── */

/** One key's reading: the pane's own offsets plus the press's bubble-stage verdict. */
type KeyReading = {
  key: string;
  defaultPrevented: boolean;
  scrollTopBefore: number;
  scrollTopAfter: number;
  /** The pane's offset the probe read at the keydown itself (before the default action). */
  scrollTopAtBubble: number | null;
  /** The offsets read over the settle window, oldest first. */
  samples: number[];
  /** The focused element the press landed on, as a test id, class or tag. */
  focus: string | null;
};

type ProbeRecord = {
  key: string;
  defaultPrevented: boolean;
  scrollTop: number | null;
  focus: string | null;
};

/**
 * Installs the window BUBBLE probe.
 *
 * It is registered AFTER the app has mounted its own window listener, so `defaultPrevented` is
 * what the app decided. A capture-phase probe would read `false` for every press — the reading
 * the defect report itself used to show the event reaching the bubble stage prevented.
 */
async function installKeyProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const sink = window as unknown as { __cockpitKeyReadings: ProbeRecord[] };
    sink.__cockpitKeyReadings = [];
    window.addEventListener('keydown', (event) => {
      const pane = document.querySelector<HTMLElement>('.chat-messages-pane');
      const focus = document.activeElement;
      sink.__cockpitKeyReadings.push({
        key: event.key,
        defaultPrevented: event.defaultPrevented,
        scrollTop: pane?.scrollTop ?? null,
        focus:
          focus instanceof HTMLElement
            ? focus.getAttribute('data-testid') ?? focus.className ?? focus.tagName
            : null,
      });
    });
  });
}

async function readProbe(page: Page): Promise<ProbeRecord[]> {
  return page.evaluate(
    () => (window as unknown as { __cockpitKeyReadings: ProbeRecord[] }).__cockpitKeyReadings ?? [],
  );
}

async function transcriptScrollTop(page: Page): Promise<number> {
  return page.evaluate(
    () => document.querySelector<HTMLElement>('.chat-messages-pane')?.scrollTop ?? -1,
  );
}

/** Focuses the transcript and parks it at a measurable offset, clearing the probe for one press. */
async function placeTranscript(page: Page, where: 'top' | 'middle'): Promise<number> {
  return page.evaluate((at) => {
    const pane = document.querySelector<HTMLElement>('.chat-messages-pane');
    if (pane === null) throw new Error('the transcript pane is not on screen');
    // The stylesheet asks for smooth scrolling; a key's native scroll would then animate, and a
    // reading taken mid-animation (or a programmatic offset assigned while it runs) is not the
    // position the key produced. Auto makes both the assignment and the default action land at
    // once, so before/after are the two states the press is being judged on.
    pane.style.scrollBehavior = 'auto';
    pane.focus();
    const max = pane.scrollHeight - pane.clientHeight;
    pane.scrollTop = at === 'top' ? 0 : Math.floor(max / 2);
    (window as unknown as { __cockpitKeyReadings: ProbeRecord[] }).__cockpitKeyReadings = [];
    return pane.scrollTop;
  }, where);
}

/**
 * Presses one key on the focused transcript and reads both halves of the criterion: the pane's
 * offset moved (native scrolling happened) and no window listener prevented the press.
 *
 * `page.keyboard.press` is a TRUSTED input, which is what makes the browser perform its native
 * default action; a synthetic `dispatchEvent` would prove only that a listener stayed silent.
 */
async function pressOnTranscript(
  page: Page,
  key: string,
  where: 'top' | 'middle',
): Promise<KeyReading> {
  const before = await placeTranscript(page, where);
  await page.keyboard.press(key);
  // Sample until the pane's offset is stable, so a scroll-anchoring pass or a lazy mount that
  // lands a frame later is included in the reading rather than freezing a mid-flight number.
  const samples: number[] = [];
  for (const delay of [80, 120, 200, 300]) {
    await page.waitForTimeout(delay);
    samples.push(await transcriptScrollTop(page));
  }
  const after = samples[samples.length - 1] ?? before;
  const record = (await readProbe(page)).find((entry) => entry.key === key);
  return {
    key,
    defaultPrevented: record?.defaultPrevented ?? false,
    // The offset AT THE KEYDOWN is the honest "before": an in-flight smooth scroll from an
    // earlier placement can move the pane between the assignment and the key.
    scrollTopBefore: record?.scrollTop ?? before,
    scrollTopAfter: after,
    focus: record?.focus ?? null,
    scrollTopAtBubble: record?.scrollTop ?? null,
    samples,
  };
}

async function selectedCardId(page: Page): Promise<string | null> {
  return page
    .locator('[data-cockpit-card-id][data-selected="true"]')
    .first()
    .getAttribute('data-cockpit-card-id')
    .catch(() => null);
}

/** Focuses a control inside the column's frame and presses one card key. */
async function pressOnColumn(
  page: Page,
  key: string,
): Promise<{ before: string | null; after: string | null; reading: ProbeRecord | null }> {
  await page.getByTestId('cockpit-column-collapse').focus();
  await page.evaluate(() => {
    (window as unknown as { __cockpitKeyReadings: ProbeRecord[] }).__cockpitKeyReadings = [];
  });
  const before = await selectedCardId(page);
  await page.keyboard.press(key);
  await page.waitForTimeout(150);
  const after = await selectedCardId(page);
  const reading = (await readProbe(page)).find((entry) => entry.key === key) ?? null;
  return { before, after, reading };
}

/** Merges one leg's readings into `readings.json`, so the DoD has one file to read. */
function writeReadings(leg: string, reading: unknown): void {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const file = path.join(EVIDENCE_DIR, 'readings.json');
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    existing = {};
  }
  existing[leg] = reading;
  fs.writeFileSync(file, `${JSON.stringify(existing, null, 2)}\n`);
}

test('1440×900: the squeeze column runs head-to-foot and the session header ends at its left edge', async ({
  browser,
}) => {
  const { context, page } = await openSessionPage(browser, SQUEEZE_VIEWPORT);
  try {
    await awaitLongAnswer(page);
    const before = await readLayout(page);
    expect(before.header, 'the session header is measured before expanding').not.toBeNull();

    await page.getByTestId('cockpit-header-button').click();
    const column = page.getByTestId('cockpit-column');
    await expect(column).toBeVisible();
    await expect(column).toHaveAttribute('data-cockpit-column-layout', 'squeeze');

    const open = await readLayout(page);
    await page.screenshot({ path: path.join(SHOT_DIR, 'cockpit-pc-column-1440-open.png'), fullPage: true });
    console.log(`${TAG} squeeze-open ${JSON.stringify(open)}`);

    expect(open.column, 'the expanded column is on the page').not.toBeNull();
    expect(open.header, 'the session header still renders beside the column').not.toBeNull();
    // Head to foot: the column starts at the page top and is as tall as the viewport.
    expect(open.column!.top, JSON.stringify(open)).toBeLessThanOrEqual(1);
    expect(open.column!.height, JSON.stringify(open)).toBeGreaterThanOrEqual(open.viewport.height - 1);
    // The header gives up exactly the column's width: it ends where the column begins.
    expect(open.header!.right, JSON.stringify(open)).toBeLessThanOrEqual(open.column!.left + 1);

    // Collapse from the column's OWN title row, then read the header's restored width.
    await page.getByTestId('cockpit-column-collapse').click();
    await expect(page.getByTestId('cockpit-column')).toHaveCount(0);
    const after = await readLayout(page);
    await page.screenshot({ path: path.join(SHOT_DIR, 'cockpit-pc-column-1440-closed.png'), fullPage: true });
    console.log(`${TAG} squeeze-closed ${JSON.stringify(after)}`);

    expect(after.header, 'the header renders after collapsing').not.toBeNull();
    expect(
      Math.abs(after.header!.right - before.header!.right),
      `header right before=${before.header!.right} after=${after.header!.right} (reading ${JSON.stringify({ before, after })})`,
    ).toBeLessThanOrEqual(1);
  } finally {
    await context.close();
  }
});

test('1100×800: the overlay column is full height and the input-outline handle yields while it is open', async ({
  browser,
}) => {
  const { context, page } = await openSessionPage(browser, OVERLAY_VIEWPORT);
  try {
    await awaitLongAnswer(page);
    // Closed: the handle is the session's own edge control and is on screen.
    await expect(page.locator('[data-input-outline-handle]')).toHaveCount(1);
    const before = await readLayout(page);
    expect(before.column).toBeNull();

    await page.getByTestId('cockpit-header-button').click();
    const column = page.getByTestId('cockpit-column');
    await expect(column).toBeVisible();
    await expect(column).toHaveAttribute('data-cockpit-column-layout', 'overlay');

    const open = await readLayout(page);
    await page.screenshot({ path: path.join(SHOT_DIR, 'cockpit-pc-column-1100-open.png'), fullPage: true });
    console.log(`${TAG} overlay-open ${JSON.stringify(open)}`);

    // Full-height coverage, from the page top.
    expect(open.column).not.toBeNull();
    expect(open.column!.top, JSON.stringify(open)).toBeLessThanOrEqual(1);
    expect(open.column!.height, JSON.stringify(open)).toBeGreaterThanOrEqual(open.viewport.height - 1);
    // The handle must not sit on the cards: not rendered, so nothing intersects.
    expect(open.outlineHandle, JSON.stringify(open)).toBeNull();
    await expect(page.locator('[data-input-outline-handle]')).toHaveCount(0);

    // Closing the column gives the session its edge handle back.
    await page.getByTestId('cockpit-column-collapse').click();
    await expect(page.getByTestId('cockpit-column')).toHaveCount(0);
    await expect(page.locator('[data-input-outline-handle]')).toHaveCount(1);
    const after = await readLayout(page);
    await page.screenshot({ path: path.join(SHOT_DIR, 'cockpit-pc-column-1100-closed.png'), fullPage: true });
    console.log(`${TAG} overlay-closed ${JSON.stringify(after)}`);
    expect(after.outlineHandle, JSON.stringify(after)).not.toBeNull();
  } finally {
    await context.close();
  }
});

test('1440×900 expanded: the focused transcript keeps the arrows, the column keeps only its own frame', async ({
  browser,
}) => {
  const { context, page } = await openSessionPage(browser, SQUEEZE_VIEWPORT);
  try {
    await awaitLongAnswer(page);
    await page.getByTestId('cockpit-header-button').click();
    const column = page.getByTestId('cockpit-column');
    await expect(column).toBeVisible();
    await expect(column).toHaveAttribute('data-cockpit-column-layout', 'squeeze');
    // `playwright.config.ts` turns the fixture card source on for this file, so the column has a
    // selection to move in the second half of this case.
    await expect(page.locator('[data-cockpit-card-id]').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-cockpit-card-id][data-selected="true"]').first()).toBeVisible();

    await installKeyProbe(page);

    // (i) The transcript is focused and the column is expanded. All four native scroll keys must
    // move the pane and arrive at the bubble stage unprevented.
    const transcriptKeys = [
      await pressOnTranscript(page, 'ArrowDown', 'top'),
      await pressOnTranscript(page, 'ArrowUp', 'middle'),
      await pressOnTranscript(page, 'PageDown', 'top'),
      await pressOnTranscript(page, 'PageUp', 'middle'),
    ];
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, '1440-expanded-transcript-focused.png'),
      fullPage: true,
    });
    console.log(`${TAG} transcript-keys ${JSON.stringify(transcriptKeys)}`);

    for (const reading of transcriptKeys) {
      const direction = reading.key === 'ArrowDown' || reading.key === 'PageDown' ? 1 : -1;
      expect(
        reading.defaultPrevented,
        `${reading.key} was consumed while the transcript owned the focus: ${JSON.stringify(reading)}`,
      ).toBe(false);
      expect(
        (reading.scrollTopAfter - reading.scrollTopBefore) * direction,
        `${reading.key} did not scroll the transcript natively: ${JSON.stringify(reading)}`,
      ).toBeGreaterThan(0);
    }

    // (ii) Focus inside the column's frame: the same arrows navigate cards and ARE consumed.
    const down = await pressOnColumn(page, 'ArrowDown');
    const up = await pressOnColumn(page, 'ArrowUp');
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, '1440-expanded-column-focused.png'),
      fullPage: true,
    });
    console.log(`${TAG} column-keys ${JSON.stringify({ down, up })}`);

    expect(down.before, 'a card is selected before the first press').not.toBeNull();
    expect(down.reading?.defaultPrevented, JSON.stringify(down)).toBe(true);
    expect(down.after, `ArrowDown must move the selection: ${JSON.stringify(down)}`).not.toBe(down.before);
    expect(up.reading?.defaultPrevented, JSON.stringify(up)).toBe(true);
    expect(up.after, `ArrowUp must move the selection back: ${JSON.stringify(up)}`).toBe(down.before);

    writeReadings('1440-expanded', { transcriptKeys, columnKeys: { down, up } });
  } finally {
    await context.close();
  }
});

test('1440×900 collapsed: the transcript stays native and the collapsed column consumes nothing', async ({
  browser,
}) => {
  const { context, page } = await openSessionPage(browser, SQUEEZE_VIEWPORT);
  try {
    await awaitLongAnswer(page);
    // Open and collapse through the column's own control, so the case covers the stored intent
    // and the controller's `expanded=false` early return together.
    await page.getByTestId('cockpit-header-button').click();
    await expect(page.getByTestId('cockpit-column')).toBeVisible();
    await page.getByTestId('cockpit-column-collapse').click();
    await expect(page.getByTestId('cockpit-column')).toHaveCount(0);
    await expect(page.locator('[data-cockpit-column-root]')).toHaveCount(0);

    await installKeyProbe(page);
    const transcriptKeys = [
      await pressOnTranscript(page, 'ArrowDown', 'top'),
      await pressOnTranscript(page, 'ArrowUp', 'middle'),
    ];
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, '1440-collapsed-transcript-focused.png'),
      fullPage: true,
    });
    console.log(`${TAG} collapsed-transcript-keys ${JSON.stringify(transcriptKeys)}`);

    for (const reading of transcriptKeys) {
      const direction = reading.key === 'ArrowDown' ? 1 : -1;
      expect(reading.defaultPrevented, JSON.stringify(reading)).toBe(false);
      expect(
        (reading.scrollTopAfter - reading.scrollTopBefore) * direction,
        JSON.stringify(reading),
      ).toBeGreaterThan(0);
    }

    // No focus owner at all: the collapsed column still must not take the arrow.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      (window as unknown as { __cockpitKeyReadings: ProbeRecord[] }).__cockpitKeyReadings = [];
    });
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(150);
    const bodyPress = (await readProbe(page)).find((entry) => entry.key === 'ArrowDown') ?? null;
    console.log(`${TAG} collapsed-body-press ${JSON.stringify(bodyPress)}`);
    expect(bodyPress?.defaultPrevented, JSON.stringify(bodyPress)).toBe(false);

    writeReadings('1440-collapsed', { transcriptKeys, bodyPress });
  } finally {
    await context.close();
  }
});

test('780×900: the layout is hidden — no column DOM — and all four scroll keys stay native', async ({
  browser,
}) => {
  // The expand intent is stored BEFORE boot: the workspace-floor layout still wins, which is
  // what tells "hidden" apart from "the person left the column collapsed".
  const { context, page } = await openSessionPage(browser, HIDDEN_VIEWPORT, { seedExpanded: true });
  try {
    await awaitLongAnswer(page);
    const stored = await page.evaluate(() => window.localStorage.getItem('cockpit.column.v1'));
    expect(stored, 'the expand intent is restored before the controller is built').toContain(
      '"expanded":true',
    );
    await expect(page.getByTestId('cockpit-column')).toHaveCount(0);
    expect(await page.locator('[data-cockpit-column-root]').count()).toBe(0);

    await installKeyProbe(page);
    const transcriptKeys = [
      await pressOnTranscript(page, 'ArrowDown', 'top'),
      await pressOnTranscript(page, 'ArrowUp', 'middle'),
      await pressOnTranscript(page, 'PageDown', 'top'),
      await pressOnTranscript(page, 'PageUp', 'middle'),
    ];
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, '780-hidden-transcript-focused.png'),
      fullPage: true,
    });
    console.log(`${TAG} hidden-transcript-keys ${JSON.stringify(transcriptKeys)}`);

    for (const reading of transcriptKeys) {
      const direction = reading.key === 'ArrowDown' || reading.key === 'PageDown' ? 1 : -1;
      expect(reading.defaultPrevented, JSON.stringify(reading)).toBe(false);
      expect(
        (reading.scrollTopAfter - reading.scrollTopBefore) * direction,
        JSON.stringify(reading),
      ).toBeGreaterThan(0);
    }

    writeReadings('780-hidden', { stored, transcriptKeys });
  } finally {
    await context.close();
  }
});
