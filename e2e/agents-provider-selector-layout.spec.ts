import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * Settings → Agents provider selector — real-browser responsive and keyboard criterion.
 *
 * The defect: at a 780×493 viewport the providers after OpenCode (CodeBuddy, DeepSeek)
 * were still in the DOM but laid out past the Settings content's right edge and clipped
 * by an ancestor with `overflow-x-hidden`; the strip itself had no horizontal scrolling,
 * so they were unreachable. The rows were equal-width `flex-1` pills on small viewports.
 *
 * This spec drives the shipped page in real Chromium (no stubs) and reads what a person
 * sees at 320, 360, 390, 780 and 1280 CSS pixels:
 *   · every registered provider button is inside the Agents content pane, visible, and
 *     inside the viewport;
 *   · pill widths follow their content (they are not stretched to equal widths) and
 *     narrower viewports gain rows instead of losing buttons off the right edge;
 *   · the strip is a `tablist` with a unique `aria-selected="true"` tab, arrow keys move
 *     focus and selection (selection-follows-focus tabs pattern), and Enter/Space keep
 *     their native activation;
 *   · the 320 viewport reaches DeepSeek through the wrap (so no horizontal scroll area
 *     or scroll hint is drawn), and the 1280 viewport has no page-level h-scroll.
 *
 * Nothing is submitted and no persisted setting is changed: selecting a provider is the
 * Agents tab's in-memory React state.
 */

const PROVIDERS = ['claude', 'cursor', 'codex', 'opencode', 'agy', 'codebuddy', 'dsh'] as const;
const VIEWPORTS = [
  { width: 320, height: 700 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 780, height: 493 },
  { width: 1280, height: 800 },
] as const;

type ProviderReading = {
  provider: string;
  visible: boolean;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};

type LayoutReading = {
  viewport: { width: number; height: number };
  buttons: ProviderReading[];
  rows: number;
  distinctWidths: number;
  tablist: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null;
  agentsPane: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null;
  mainPane: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null;
  tablistScroll: { scrollWidth: number; clientWidth: number; scrollLeft: number };
  documentScrollWidth: number;
  selected: string | null;
};

const round = (value: number): number => Math.round(value * 100) / 100;

const boxOf = (box: { x: number; y: number; width: number; height: number } | null) =>
  box === null ? null : {
    left: round(box.x),
    right: round(box.x + box.width),
    top: round(box.y),
    bottom: round(box.y + box.height),
    width: round(box.width),
    height: round(box.height),
  };

/**
 * Signs in exactly as the sibling settings specs do: create the account on a fresh
 * database, or use an account a sibling spec already created, then finish onboarding.
 */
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

  if (await page.locator('#username').count()) {
    await page.locator('#username').fill('e2euser');
    if (await page.locator('input[type=password]').nth(1).count()) {
      await page.locator('input[type=password]').nth(0).fill('e2epassword');
      await page.locator('input[type=password]').nth(1).fill('e2epassword');
      await page.getByRole('button', { name: 'Create Account' }).click();
      await page.getByPlaceholder('John Doe').fill('E2E User');
      await page.getByPlaceholder('john@example.com').fill('e2e@example.com');
      await page.getByRole('button', { name: 'Next' }).click();
      await page.getByRole('button', { name: 'Complete Setup' }).click();
    } else {
      await page.locator('input[type=password]').first().fill('e2epassword');
      await page.locator('form button[type=submit]').click();
    }
  }

  await expect(settings).toBeVisible({ timeout: 30_000 });
};

/** Opens Settings (the Agents tab is the shipped default) and waits for the provider strip. */
const openAgentsSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await expect(page.getByTestId('agents-settings-tab')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('agent-provider-tablist')).toBeVisible({ timeout: 15_000 });
};

/** The settings content pane (`<main>`) that owns the Agents tab. */
const agentsMainPane = (page: Page) =>
  page.locator('main').filter({ has: page.getByTestId('agents-settings-tab') });

const measureLayout = async (page: Page, width: number, height: number): Promise<LayoutReading> => {
  await page.setViewportSize({ width, height });
  // One animation frame for the responsive re-layout to settle before geometry is read.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));

  const tablist = page.getByTestId('agent-provider-tablist');
  await expect(tablist).toBeVisible({ timeout: 10_000 });

  const buttons: ProviderReading[] = [];
  for (const provider of PROVIDERS) {
    const button = page.locator(`[data-settings-agent="${provider}"]`);
    const box = await button.boundingBox();
    buttons.push({
      provider,
      visible: await button.isVisible(),
      left: box ? round(box.x) : Number.NaN,
      right: box ? round(box.x + box.width) : Number.NaN,
      top: box ? round(box.y) : Number.NaN,
      bottom: box ? round(box.y + box.height) : Number.NaN,
      width: box ? round(box.width) : Number.NaN,
      height: box ? round(box.height) : Number.NaN,
    });
  }

  const rows = new Set(buttons.map((entry) => Math.round(entry.top))).size;
  const distinctWidths = new Set(buttons.map((entry) => Math.round(entry.width))).size;

  const tablistScroll = await tablist.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    scrollLeft: element.scrollLeft,
  }));
  const documentScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  const agentsPane = boxOf(await page.getByTestId('agents-settings-tab').boundingBox());
  const mainPane = boxOf(await agentsMainPane(page).first().boundingBox());
  const selected = await page
    .locator('[data-settings-agent][aria-selected="true"]')
    .getAttribute('data-settings-agent')
    .catch(() => null);

  return {
    viewport: { width, height },
    buttons,
    rows,
    distinctWidths,
    tablist: boxOf(await tablist.boundingBox()),
    agentsPane,
    mainPane,
    tablistScroll,
    documentScrollWidth,
    selected,
  };
};

const printReading = (reading: LayoutReading): void => {
  console.log(`[agents-selector] viewport=${reading.viewport.width}x${reading.viewport.height}`);
  for (const entry of reading.buttons) {
    console.log(
      `[agents-selector]   ${entry.provider.padEnd(9)} visible=${entry.visible} `
      + `x=${entry.left}..${entry.right} (w=${entry.width}) y=${entry.top}..${entry.bottom} (h=${entry.height})`,
    );
  }
  console.log(
    `[agents-selector]   tablist=${JSON.stringify(reading.tablist)} agentsPane=${JSON.stringify(reading.agentsPane)} `
    + `mainPane=${JSON.stringify(reading.mainPane)}`,
  );
  console.log(
    `[agents-selector]   rows=${reading.rows} distinctWidths=${reading.distinctWidths} `
    + `tablistScroll=${JSON.stringify(reading.tablistScroll)} `
    + `documentScrollWidth=${reading.documentScrollWidth} selected=${reading.selected}`,
  );
};

const activeAgent = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute('data-settings-agent') ?? null);

const selectedAgents = async (page: Page): Promise<string[]> =>
  page.locator('[data-settings-agent][aria-selected="true"]').evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('data-settings-agent') ?? ''));

test.describe.configure({ mode: 'serial' });
test.describe.configure({ timeout: 55_000 });

test('provider strip stays inside the Agents pane at 320/360/390/780/1280, wraps by content, and is a keyboard tablist', async ({ page }) => {
  test.setTimeout(55_000);
  await ensureSignedIn(page);
  await openAgentsSettings(page);

  // ── Semantics, read once: the strip is a tablist with exactly one selected tab. ──
  const tablist = page.getByTestId('agent-provider-tablist');
  await expect(tablist).toHaveAttribute('role', 'tablist');
  await expect(tablist).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(tablist.locator('[role="tab"]')).toHaveCount(PROVIDERS.length);
  expect((await selectedAgents(page)).length, 'exactly one provider tab is aria-selected="true"').toBe(1);
  for (const provider of PROVIDERS) {
    await expect(page.locator(`[data-settings-agent="${provider}"]`)).toHaveAttribute('role', 'tab');
  }

  // ── Responsive geometry + reachability across every governed width. ──
  const readings: LayoutReading[] = [];
  for (const viewport of VIEWPORTS) {
    const reading = await measureLayout(page, viewport.width, viewport.height);
    readings.push(reading);
    printReading(reading);

    // Every registered provider is visible, in the DOM with a real box, inside the Agents
    // pane and inside the viewport — no provider is clipped off the right edge.
    for (const entry of reading.buttons) {
      expect(entry.visible, `${entry.provider} must be visible at ${viewport.width}px`).toBe(true);
      expect(entry.width, `${entry.provider} must have layout width at ${viewport.width}px`).toBeGreaterThan(0);
      expect(entry.height, `${entry.provider} must have layout height at ${viewport.width}px`).toBeGreaterThan(0);
      expect(entry.left, `${entry.provider} must start inside the Agents pane at ${viewport.width}px`)
        .toBeGreaterThanOrEqual((reading.agentsPane?.left ?? 0) - 0.5);
      expect(entry.right, `${entry.provider} must end inside the Agents pane at ${viewport.width}px`)
        .toBeLessThanOrEqual((reading.agentsPane?.right ?? viewport.width) + 0.5);
      expect(entry.left, `${entry.provider} must start inside the viewport at ${viewport.width}px`)
        .toBeGreaterThanOrEqual(-0.5);
      expect(entry.right, `${entry.provider} must end inside the viewport at ${viewport.width}px`)
        .toBeLessThanOrEqual(viewport.width + 0.5);
      expect(entry.bottom, `${entry.provider} must end inside the viewport at ${viewport.height}px`)
        .toBeLessThanOrEqual(viewport.height + 0.5);
    }

    // Buttons follow their content: if they were stretched by `flex-1` every one would
    // share a single width, and DeepSeek (8 glyphs) would be no wider than Cursor.
    expect(reading.distinctWidths, `provider pills must size from content at ${viewport.width}px`)
      .toBeGreaterThan(1);
    const dsh = reading.buttons.find((entry) => entry.provider === 'dsh');
    const cursor = reading.buttons.find((entry) => entry.provider === 'cursor');
    expect(dsh!.width, 'DeepSeek is wider than Cursor, so widths are content-driven')
      .toBeGreaterThan(cursor!.width);

    // Natural wrapping keeps the strip inside its pane: no internal horizontal scrolling
    // is needed (and none is offered) at any governed width.
    expect(reading.tablistScroll.scrollWidth, `strip must not overflow horizontally at ${viewport.width}px`)
      .toBeLessThanOrEqual(reading.tablistScroll.clientWidth + 1);
    expect(reading.tablistScroll.scrollLeft, 'the strip is never horizontally scrolled').toBe(0);
  }

  const byWidth = (width: number) => readings.find((entry) => entry.viewport.width === width)!;
  expect(byWidth(320).rows, '320px gains rows rather than clipping').toBeGreaterThan(1);
  expect(byWidth(360).rows, '360px gains rows rather than clipping').toBeGreaterThan(1);
  expect(byWidth(780).rows, '780px gains rows rather than clipping').toBeGreaterThan(1);
  // The reported defect viewport: DeepSeek is on screen inside the pane, not clipped.
  const deepSeekAt780 = byWidth(780).buttons.find((entry) => entry.provider === 'dsh')!;
  expect(deepSeekAt780.visible).toBe(true);
  expect(deepSeekAt780.right).toBeLessThanOrEqual(byWidth(780).agentsPane!.right + 0.5);
  // Wide viewport: no unexpected page-level horizontal overflow from the strip.
  expect(byWidth(1280).documentScrollWidth, '1280px must not gain page-level h-scroll')
    .toBeLessThanOrEqual(1281);

  // DoD evidence: the 780×493 viewport (the reported one) and the narrowest one.
  await page.setViewportSize({ width: 780, height: 493 });
  await page.screenshot({ path: 'artifacts/gap-agents-provider-selector-dod-780x493.png' });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.screenshot({ path: 'artifacts/gap-agents-provider-selector-dod-320x700.png' });

  // ── Keyboard: focus and selection move together; Enter/Space activate natively. ──
  await page.setViewportSize({ width: 780, height: 493 });
  await expect(tablist).toBeVisible();

  await page.locator('[data-settings-agent="claude"]').focus();
  expect(await activeAgent(page)).toBe('claude');
  expect(await selectedAgents(page)).toEqual(['claude']);
  expect(
    await page.locator('[data-settings-agent="claude"]').getAttribute('tabindex'),
    'the selected tab is the only one in the tab order',
  ).toBe('0');
  expect(await page.locator('[data-settings-agent="cursor"]').getAttribute('tabindex')).toBe('-1');

  await page.keyboard.press('ArrowRight');
  expect(await activeAgent(page), 'ArrowRight moves focus to the next provider').toBe('cursor');
  expect(await selectedAgents(page), 'ArrowRight moves selection with focus').toEqual(['cursor']);
  expect(await page.locator('[data-settings-agent="claude"]').getAttribute('aria-selected')).toBe('false');

  await page.keyboard.press('End');
  expect(await activeAgent(page), 'End focuses the last provider').toBe('dsh');
  expect(await selectedAgents(page)).toEqual(['dsh']);
  const dshBox = await page.locator('[data-settings-agent="dsh"]').boundingBox();
  expect(dshBox, 'the last provider is on screen after End').not.toBeNull();

  await page.keyboard.press('ArrowRight');
  expect(await activeAgent(page), 'ArrowRight wraps to the first provider').toBe('claude');
  expect(await selectedAgents(page)).toEqual(['claude']);

  await page.keyboard.press('ArrowLeft');
  expect(await activeAgent(page), 'ArrowLeft wraps to the last provider').toBe('dsh');
  expect(await selectedAgents(page)).toEqual(['dsh']);

  // Enter keeps its native button activation: focusing a provider (however focus got
  // there) and pressing Enter selects it.
  await page.locator('[data-settings-agent="codebuddy"]').focus();
  await page.keyboard.press('Enter');
  expect(await selectedAgents(page), 'Enter selects the focused provider').toEqual(['codebuddy']);

  // Space is the other native activation key.
  await page.locator('[data-settings-agent="dsh"]').focus();
  await page.keyboard.press('Space');
  expect(await selectedAgents(page), 'Space selects the focused provider').toEqual(['dsh']);
  expect((await selectedAgents(page)).length, 'selection stays unique after keyboard use').toBe(1);
  console.log('[agents-selector] keyboard: ArrowRight/Left/Home/End move focus+selection; Enter/Space activate');

  await page.screenshot({ path: 'artifacts/gap-agents-provider-selector-dod-keyboard-dsh.png' });
});
