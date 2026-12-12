import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';

/**
 * Device settings in the real app, read through two isolated browser contexts
 * signed in as the SAME account.
 *
 * What this spec is the only place to prove:
 *  - the three device settings (theme, send key, voice shortcuts) survive a
 *    reload of one browser and do not appear in the other;
 *  - each context can choose different values for all three at once;
 *  - a user-level preference (project sort order) still crosses between them
 *    through the server, while the device values do not.
 *
 * jsdom cannot give two independent storage partitions, so the unit suites pin
 * the store's semantics and this spec pins the browser boundary.
 */

const AUTH_TOKEN_KEY = 'auth-token';
const USERNAME = 'e2euser';
const PASSWORD = 'e2epassword';
/** The preference store debounces server writes by 400ms; this is the settle window. */
const PREFERENCE_WRITE_SETTLE_MS = 900;

type DeviceBlob = {
  theme?: string;
  sendByCtrlEnter?: boolean;
  voiceShortcuts?: { enabled?: boolean };
};

const ensureSignedIn = async (page: Page) => {
  await page.goto('/');
  const createAccount = page.getByRole('button', { name: 'Create Account' });
  const settings = page.getByRole('button', { name: 'Settings' }).first();
  await expect(createAccount.or(settings).or(page.locator('#username')).first()).toBeVisible();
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

const readDeviceBlob = (page: Page) =>
  page.evaluate((): DeviceBlob => {
    const raw = window.localStorage.getItem('device-settings');
    return raw === null ? {} : JSON.parse(raw) as DeviceBlob;
  });

const openThisDevice = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'This device' }).click();
  await expect(page.getByTestId('this-device-send-key')).toBeVisible({ timeout: 15_000 });
};

const openAppearance = async (page: Page) => {
  // The dialog may already be open on This device (switching tabs) or closed
  // (after a reload); only the closed case needs the sidebar entry.
  const tab = page.getByRole('button', { name: 'Appearance' });
  if (!(await tab.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  }
  await tab.click();
  await expect(page.locator('select:has(option[value="date"])')).toBeVisible({ timeout: 15_000 });
};

test('device settings are per browser; a user preference still follows the account', async ({ browser }) => {
  // One sign-in, replayed into both contexts. The contexts must share the
  // account but NOT their storage — that is what makes this a device test.
  const bootstrap = await browser.newContext();
  const bootstrapPage = await bootstrap.newPage();
  await ensureSignedIn(bootstrapPage);
  const authToken = (await bootstrapPage.evaluate((key) => window.localStorage.getItem(key), AUTH_TOKEN_KEY)) ?? '';
  await bootstrap.close();
  expect(authToken, 'onboarding must have stored an auth token').not.toBe('');

  const openAsToken = async (legacy?: Record<string, string>): Promise<{ context: BrowserContext; page: Page }> => {
    const context = await browser.newContext();
    await context.addInitScript(([key, token]) => {
      try {
        window.localStorage.setItem(key, token);
      } catch {
        // about:blank has an opaque origin; the real navigation below matters.
      }
    }, [AUTH_TOKEN_KEY, authToken] as const);
    if (legacy) {
      // The pre-upgrade local shapes: the preference mirror and the legacy
      // uiPreferences blob. Written before any app script runs, which is exactly
      // the state an existing install is in when this build first loads.
      await context.addInitScript((entries) => {
        try {
          for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value);
        } catch {
          // Same opaque-origin window as the token write above.
        }
      }, legacy);
    }
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Settings' }).first()).toBeVisible({ timeout: 15_000 });
    return { context, page };
  };

  const deviceA = await openAsToken();
  const deviceB = await openAsToken();
  let upgrade: { context: BrowserContext; page: Page } | null = null;

  try {
    // ── Device A chooses all three settings ──────────────────────────────────
    await openThisDevice(deviceA.page);

    const themeA = deviceA.page.getByTestId('this-device-theme').getByRole('switch');
    const sendA = deviceA.page.getByTestId('this-device-send-key').getByRole('switch');
    const voiceA = deviceA.page.getByTestId('this-device-voice-shortcuts').getByRole('switch', {
      name: 'Enable voice shortcuts',
    });

    expect(await themeA.getAttribute('aria-checked')).toBe('false');
    expect(await sendA.getAttribute('aria-checked')).toBe('false');
    expect(await voiceA.getAttribute('aria-checked')).toBe('false');

    await themeA.click();
    await sendA.click();
    await voiceA.click();

    await expect.poll(async () => (await readDeviceBlob(deviceA.page)).theme, { timeout: 10_000 }).toBe('dark');
    expect(await readDeviceBlob(deviceA.page)).toMatchObject({
      theme: 'dark',
      sendByCtrlEnter: true,
      voiceShortcuts: { enabled: true },
    });

    // ── Device A keeps them across a reload ──────────────────────────────────
    await deviceA.page.reload();
    await expect(deviceA.page.getByRole('button', { name: 'Settings' }).first()).toBeVisible({ timeout: 15_000 });
    await openThisDevice(deviceA.page);
    expect(await deviceA.page.getByTestId('this-device-theme').getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(await deviceA.page.getByTestId('this-device-send-key').getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(await deviceA.page.getByTestId('this-device-voice-shortcuts').getByRole('switch', {
      name: 'Enable voice shortcuts',
    }).getAttribute('aria-checked')).toBe('true');

    // ── Device B is untouched by A and chooses its own values ───────────────
    await openThisDevice(deviceB.page);
    expect(await deviceB.page.getByTestId('this-device-theme').getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(await deviceB.page.getByTestId('this-device-send-key').getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(await deviceB.page.getByTestId('this-device-voice-shortcuts').getByRole('switch', {
      name: 'Enable voice shortcuts',
    }).getAttribute('aria-checked')).toBe('false');
    expect(await readDeviceBlob(deviceB.page)).not.toMatchObject({ theme: 'dark' });

    const themeB = deviceB.page.getByTestId('this-device-theme').getByRole('switch');
    const sendB = deviceB.page.getByTestId('this-device-send-key').getByRole('switch');
    const voiceB = deviceB.page.getByTestId('this-device-voice-shortcuts').getByRole('switch', {
      name: 'Enable voice shortcuts',
    });

    // An explicit choice for each: select then deselect where A stored true,
    // so the two devices hold DIFFERENT values and "isolation" is meaningful.
    await themeB.click();
    await themeB.click();
    await sendB.click();
    await sendB.click();
    await voiceB.click();
    await voiceB.click();

    await expect.poll(async () => (await readDeviceBlob(deviceB.page)).theme, { timeout: 10_000 }).toBe('light');
    expect(await readDeviceBlob(deviceB.page)).toMatchObject({
      theme: 'light',
      sendByCtrlEnter: false,
      voiceShortcuts: { enabled: false },
    });

    // ── Each browser keeps its own after another reload ──────────────────────
    await deviceB.page.reload();
    await expect(deviceB.page.getByRole('button', { name: 'Settings' }).first()).toBeVisible({ timeout: 15_000 });
    await openThisDevice(deviceB.page);
    expect(await deviceB.page.getByTestId('this-device-theme').getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(await deviceB.page.getByTestId('this-device-send-key').getByRole('switch').getAttribute('aria-checked')).toBe('false');

    await deviceA.page.reload();
    await expect(deviceA.page.getByRole('button', { name: 'Settings' }).first()).toBeVisible({ timeout: 15_000 });
    await openThisDevice(deviceA.page);
    expect(await deviceA.page.getByTestId('this-device-theme').getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(await deviceA.page.getByTestId('this-device-send-key').getByRole('switch').getAttribute('aria-checked')).toBe('true');

    // ── A USER-level preference still crosses devices ───────────────────────
    await openAppearance(deviceA.page);
    const sortA = deviceA.page.locator('select:has(option[value="date"])');
    await sortA.selectOption('date');
    await deviceA.page.waitForTimeout(PREFERENCE_WRITE_SETTLE_MS);

    await deviceB.page.reload();
    await expect(deviceB.page.getByRole('button', { name: 'Settings' }).first()).toBeVisible({ timeout: 15_000 });
    // Wait for hydration to put the account's copy in the mirror before the
    // Settings controller reads it on open (it loads once when the dialog opens).
    await deviceB.page.waitForFunction(() => {
      try {
        const mirror = window.localStorage.getItem('user-preferences');
        if (mirror === null) return false;
        return (JSON.parse(mirror) as { projectSortOrder?: string }).projectSortOrder === 'date';
      } catch {
        return false;
      }
    }, undefined, { timeout: 15_000 });

    await openAppearance(deviceB.page);
    await expect(deviceB.page.locator('select:has(option[value="date"])')).toHaveValue('date', { timeout: 10_000 });

    // The user-level write must not have replaced B's device values.
    expect(await readDeviceBlob(deviceB.page)).toMatchObject({ theme: 'light', sendByCtrlEnter: false });

    // ── FIRST UPGRADE of a device that already has the old local values ─────
    // This context carries the pre-split shapes: a raw legacy theme, the send
    // key inside the legacy uiPreferences blob, and the voice bindings in the
    // preference mirror. It has never seen this build before.
    upgrade = await openAsToken({
      theme: 'dark',
      uiPreferences: JSON.stringify({ showThinking: true, sendByCtrlEnter: true }),
      'user-preferences': JSON.stringify({ voiceShortcuts: { enabled: true } }),
    });
    await openThisDevice(upgrade.page);
    expect(await upgrade.page.getByTestId('this-device-theme').getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(await upgrade.page.getByTestId('this-device-send-key').getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(await upgrade.page.getByTestId('this-device-voice-shortcuts').getByRole('switch', {
      name: 'Enable voice shortcuts',
    }).getAttribute('aria-checked')).toBe('true');
    // The marker is written when the account preferences finish hydrating.
    await upgrade.page.waitForFunction(
      () => window.localStorage.getItem('device-settings:migrated') === '1',
      undefined,
      { timeout: 15_000 },
    );
    expect(await readDeviceBlob(upgrade.page)).toMatchObject({
      theme: 'dark',
      sendByCtrlEnter: true,
      voiceShortcuts: { enabled: true },
    });
    expect(
      await upgrade.page.evaluate(() => window.localStorage.getItem('device-settings:migrated')),
      'the one-time migration marker must be persisted',
    ).toBe('1');

    // The migrated values survive the next launch, and the marker prevents a
    // second migration from the account copy.
    await upgrade.page.reload();
    await expect(upgrade.page.getByRole('button', { name: 'Settings' }).first()).toBeVisible({ timeout: 15_000 });
    await openThisDevice(upgrade.page);
    expect(await upgrade.page.getByTestId('this-device-theme').getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(await upgrade.page.getByTestId('this-device-send-key').getByRole('switch').getAttribute('aria-checked')).toBe('true');
  } finally {
    await deviceA.context.close();
    await deviceB.context.close();
    await upgrade?.context.close();
  }
});
