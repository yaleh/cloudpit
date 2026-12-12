/**
 * Reads the composer's token chip on a REAL agy session page.
 *
 * The session is served by an isolated instance (a copy of the live database),
 * so nothing here can disturb a running conversation. Every reading printed is a
 * value the page itself holds or a response the server actually sent.
 */
import fs from 'node:fs';
import path from 'node:path';

import { chromium } from 'playwright';

const baseUrl = process.argv[2];
const token = fs.readFileSync(process.argv[3], 'utf8').trim();
const sessionId = process.argv[4];
const outDir = process.argv[5] ?? 'tmp/agy-token-audit';

fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({
  baseURL: baseUrl,
  viewport: { width: 1440, height: 960 },
});
await context.addInitScript(({ token }) => {
  localStorage.setItem('auth-token', token);
  localStorage.setItem('userLanguage', 'en');
}, { token });

const page = await context.newPage();
const api = [];
page.on('response', async (response) => {
  const url = new URL(response.url());
  if (!url.pathname.includes('/api/providers/')) return;
  let body = null;
  try {
    body = await response.text();
  } catch {
    body = null;
  }
  api.push({
    method: response.request().method(),
    path: url.pathname + url.search,
    status: response.status(),
    body: body && body.length > 1200 ? `${body.slice(0, 1200)}…` : body,
  });
});
const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});

await page.goto(`/session/${sessionId}`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-slot="composer-clear-input"], textarea, [contenteditable="true"]', {
  timeout: 90_000,
});
await page.waitForTimeout(6000);

const reading = await page.evaluate(() => {
  const chip = document.querySelector('button[aria-label]');
  const all = [...document.querySelectorAll('button')];
  const tokenChip = all.find((button) => {
    const label = button.getAttribute('aria-label') ?? '';
    return /token/i.test(label);
  });
  const text = (element) => (element ? (element.textContent ?? '').replace(/\s+/g, ' ').trim() : null);
  return {
    url: location.href,
    title: document.title,
    chipCount: all.length,
    tokenChipText: text(tokenChip),
    tokenChipTitle: tokenChip?.getAttribute('title') ?? null,
    tokenChipAriaLabel: tokenChip?.getAttribute('aria-label') ?? null,
    /** Every <title> on the page that mentions a token count, for the tooltip reading. */
    tokenTitles: [...document.querySelectorAll('[title]')]
      .map((element) => element.getAttribute('title'))
      .filter((value) => value && /token/i.test(value)),
    bodySnippet: document.body.innerText.slice(0, 400),
  };
});

await page.screenshot({ path: path.join(outDir, '01-session-chip.png'), fullPage: false });

// The detailed panel the chip opens: the second surface that reports usage.
let costPanel = null;
const chip = page.locator('button[aria-label]:has-text("K")').first();
try {
  await chip.click({ timeout: 5000 });
  await page.waitForTimeout(3000);
  costPanel = await page.evaluate(() => ({
    dialogs: [...document.querySelectorAll('[role="dialog"]')].length,
    text: [...document.querySelectorAll('[role="dialog"]')]
      .map((element) => (element.innerText ?? '').replace(/\n{2,}/g, '\n').slice(0, 1500)),
  }));
  await page.screenshot({ path: path.join(outDir, '02-cost-panel.png'), fullPage: false });
} catch (error) {
  costPanel = { error: String(error).slice(0, 300) };
}

console.log(JSON.stringify({ reading, costPanel, api, consoleErrors }, null, 2));
await browser.close();
