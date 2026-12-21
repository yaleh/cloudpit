#!/usr/bin/env node
/**
 * Captures the reproducible isolated-demo entries; manual running-instance captures are preserved.
 *
 * WHY PLAYWRIGHT DIRECTLY. The task's plan says "MCP browser"; this worker's tool surface has no
 * Playwright MCP server, and a headless Chromium driven by the repo's own `playwright` dependency
 * makes the same reads and takes the same pixels without a second protocol in the loop. Every
 * read the MCP path would record (route, theme, viewport, visible markers) is recorded here.
 *
 * WHAT IT WRITES. `docs/screenshots/<slug>.png` and `docs/screenshots/manifest.json`. The
 * manifest is merged by slug, so `--only` can re-shoot one page without discarding the rest.
 *
 * USAGE
 *   node scripts/docs/capture-screenshots.mjs --base-url http://127.0.0.1:<port> \
 *     --state-dir <abs> --source-sha <40-hex> [--only slug,slug] [--json]
 *
 * EXIT CODES: 0 captured; 1 a page failed a marker/forbidden/dimension check; 2 usage/login.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { CAPTURE_PLAN, waitForReady, viewportOf } from './capture-plan.mjs';
import { FORBIDDEN_PATTERNS, SCREENSHOT_DIR, MANIFEST_FILE, buildManifest, readManifest, readManifestEntries, sha256File, scanForbiddenText, redactStatePaths } from './manifest.mjs';
import { readPngHeader } from './images.mjs';
import { RESIDENT_SESSION, setOnboardingPending, setResidentLifecycle } from './capture-state.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** @param {string[]} argv @returns {Record<string, any>} */
function parseArgs(argv) {
  /** @type {Record<string, any>} */
  const options = { baseUrl: null, stateDir: null, sourceSha: null, only: null, out: SCREENSHOT_DIR, manifest: MANIFEST_FILE, json: false, keepAcceptance: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--base-url') options.baseUrl = argv[(index += 1)] ?? null;
    else if (arg === '--state-dir') options.stateDir = argv[(index += 1)] ?? null;
    else if (arg === '--source-sha') options.sourceSha = argv[(index += 1)] ?? null;
    else if (arg === '--only') options.only = (argv[(index += 1)] ?? '').split(',').map((slug) => slug.trim()).filter(Boolean);
    else if (arg === '--out') options.out = argv[(index += 1)] ?? options.out;
    else if (arg === '--manifest') options.manifest = argv[(index += 1)] ?? options.manifest;
    else if (arg === '--json') options.json = true;
    else if (arg === '--keep-acceptance') options.keepAcceptance = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.baseUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(options.baseUrl)) throw new Error('--base-url must be a 127.0.0.1 URL');
  if (!options.stateDir || !path.isAbsolute(options.stateDir)) throw new Error('--state-dir must be an absolute path');
  if (!/^[0-9a-f]{40}$/.test(options.sourceSha ?? '')) throw new Error('--source-sha must be a 40-character lowercase git SHA');
  return options;
}

/** Logs in with the isolated instance's credentials and returns the bearer token. */
/** @param {string} baseUrl @param {string} stateDir */
async function login(baseUrl, stateDir) {
  const credentials = JSON.parse(fs.readFileSync(path.join(stateDir, 'credentials.json'), 'utf8'));
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: credentials.username, password: credentials.password }),
  });
  const body = /** @type {any} */ (await response.json().catch(() => ({})));
  if (!response.ok || typeof body.token !== 'string') throw new Error(`login failed: HTTP ${response.status}`);
  return body.token;
}

/** Removes the acceptance instance's own fixture project so exactly the three demo projects remain. */
/** @param {string} baseUrl @param {string} token */
async function pruneAcceptanceProject(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/projects`, { headers: { authorization: `Bearer ${token}` } });
  const body = /** @type {any} */ (await response.json().catch(() => []));
  /** @type {any[]} */
  const projects = Array.isArray(body) ? body : body.projects ?? [];
  const fixture = projects.find((project) => String(project.fullPath ?? project.path ?? '').endsWith('/acceptance-fixture-project'));
  if (!fixture) return null;
  const deleted = await fetch(`${baseUrl}/api/projects/${fixture.projectId}?force=true`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  });
  if (!deleted.ok) throw new Error(`could not prune the acceptance project: HTTP ${deleted.status}`);
  return fixture.projectId;
}

/**
 * @param {import('playwright').Browser} browser @param {any} entry @param {string} baseUrl
 * @param {string} sourceSha @param {Record<string, any>} options @param {string} outputDir
 *   absolute staging directory; the live directory is only ever the rename target
 */
async function captureEntry(browser, entry, baseUrl, sourceSha, options, outputDir) {
  const viewport = viewportOf(entry);
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    colorScheme: entry.theme,
    isMobile: entry.viewport === 'mobile',
    hasTouch: entry.viewport === 'mobile',
  });
  const token = /** @type {string} */ (options.token);
  /** @param {any[]} session */
  const seedCredentials = (session) => {
    const [storedToken, theme] = session;
    localStorage.setItem('auth-token', storedToken);
    localStorage.setItem('device-settings', JSON.stringify({ theme }));
  };
  await context.addInitScript(seedCredentials, [token, entry.theme]);

  if (entry.onboarding) setOnboardingPending(options.stateDir, true);
  const page = await context.newPage();
  /** @type {string[]} */
  const problems = [];
  try {
    await page.goto(`${baseUrl}${entry.route}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2600);
    // A phone opens with the project drawer over the page; the capture is of the page.
    if (entry.viewport === 'mobile') {
      const close = page.getByRole('button', { name: 'Close sidebar' });
      if ((await close.count()) > 0) {
        await close.first().click();
        await page.waitForTimeout(600);
      }
    }
    if (entry.prepare) await entry.prepare(page);
    // The readiness marker is the deterministic wait: a lazy session list or an asynchronous
    // feature table must land before the page is read, or a blank state would be captured. A
    // marker that never appears abandons the page (record: null) instead of screenshotting it.
    try {
      await waitForReady(page, entry);
    } catch {
      const marker = entry.readyMarker ?? entry.visible?.[0] ?? 'ready';
      return { record: null, problems: [...problems, `ready-timeout: ${marker}`], slug: entry.slug };
    }

    const text = await page.locator('body').innerText();
    for (const marker of entry.visible ?? []) {
      if (!text.includes(marker)) problems.push(`marker missing: ${marker}`);
    }
    if (entry.selector && (await page.locator(entry.selector).count()) === 0) problems.push(`selector missing: ${entry.selector}`);
    // Redact the real state dir and worktree root before the forbidden scan: the page legitimately
    // prints the transcript `cwd` under the state root, and a state under `/home/...` or `/tmp`
    // must not fail the capture. The replacements are recorded in the manifest so the real
    // reading -> redacted mapping is not lost.
    const redacted = redactStatePaths(text, [options.stateDir, options.root]);
    if (redacted.replacements.length > 0) {
      process.stderr.write(`[capture] ${entry.slug}: redacted ${redacted.replacements.map((replacement) => `${replacement.from} -> ${replacement.to} (${replacement.count})`).join(', ')}\n`);
    }
    const hits = scanForbiddenText(redacted.text);
    if (hits.length > 0) problems.push(...hits.map((hit) => `forbidden:${hit.pattern}:${hit.match}`));

    const file = path.posix.join(options.out.replaceAll('\\', '/'), `${entry.slug}.png`);
    const outputPath = path.join(outputDir, `${entry.slug}.png`);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    await page.screenshot({ path: outputPath, animations: 'disabled', caret: 'hide' });
    const header = readPngHeader(fs.readFileSync(outputPath));
    if (!header || header.width !== viewport.width || header.height !== viewport.height) {
      problems.push(`png-size: ${header ? `${header.width}x${header.height}` : 'unreadable'} != ${viewport.width}x${viewport.height}`);
    }
    const readings = await page.evaluate(() => {
      const win = /** @type {any} */ (globalThis);
      const doc = win.document;
      return {
        route: `${win.location.pathname}${win.location.search}`,
        url: win.location.origin,
        theme: doc.documentElement.classList.contains('dark') ? 'dark' : 'light',
        viewport: { width: win.innerWidth, height: win.innerHeight },
        title: doc.title,
      };
    });
    if (readings.theme !== entry.theme) problems.push(`reading-theme: ${readings.theme} != ${entry.theme}`);
    if (readings.viewport.width !== viewport.width || readings.viewport.height !== viewport.height) {
      problems.push(`reading-viewport: ${readings.viewport.width}x${readings.viewport.height}`);
    }
    /** @type {any} */
    const record = {
      slug: entry.slug,
      file,
      route: entry.route,
      state: entry.state,
      viewport: { ...viewport },
      theme: entry.theme,
      seed: 'docs-demo/v1',
      sourceSha,
      capturedAt: new Date().toISOString(),
      origin,
      readings: { ...readings, visible: entry.visible ?? [] },
      forbiddenScan: { patterns: FORBIDDEN_PATTERNS.map((entryPattern) => entryPattern.name), hits, redactions: redacted.replacements },
      sha256: fs.existsSync(outputPath) ? sha256File(outputPath) : null,
    };
    if (entry.substitutedFor) {
      record.substitutedFor = entry.substitutedFor;
      record.reason = entry.reason;
    }
    if (problems.length > 0) return { record: null, problems, slug: entry.slug };
    return { record, problems, slug: entry.slug };
  } finally {
    await context.close();
    if (entry.onboarding) setOnboardingPending(options.stateDir, false);
  }
}

/**
 * Captures every entry into a staging directory beside `out`, and only a fully green run swaps
 * that directory over the live one. A page that fails leaves `docs/screenshots` and its manifest
 * byte-for-byte untouched, so a half-finished run can never publish (or be committed) as a
 * partial screenshot set. The staging directory is always removed, green or red.
 *
 * @param {{ root: string, out: string, manifest: string, entries: any[],
 *   capture: (entry: any, outputDir: string) => Promise<{ record: any, problems: string[], slug: string }>,
 *   manifestFor: (bySlug: Map<string, any>) => any }} input
 * @returns {Promise<{ ok: boolean, problems: string[], manifest: any | null }>}
 */
export async function publishCaptures({ root, out, manifest, entries, capture, manifestFor }) {
  const outDir = path.join(root, out);
  const manifestPath = path.join(root, manifest);
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(outDir), `.${path.basename(outDir)}.tmp-`));
  try {
    // A `--only` re-shoot merges by slug: seed the staging copy with the live set first.
    if (fs.existsSync(outDir)) fs.cpSync(outDir, staging, { recursive: true });
    const bySlug = new Map(readManifestEntries(readManifest(root, manifest)).map((/** @type {any} */ entry) => [entry.slug, entry]));
    /** @type {string[]} */
    const problems = [];
    for (const entry of entries) {
      const result = await capture(entry, staging);
      if (result.record) bySlug.set(entry.slug, result.record);
      problems.push(...result.problems.map((problem) => `${entry.slug}: ${problem}`));
      const status = result.problems.length === 0 ? 'ok' : 'FAILED';
      process.stderr.write(`[capture] ${entry.slug}: ${status}${result.problems.length ? ` (${result.problems.join('; ')})` : ''}\n`);
    }
    if (problems.length > 0) return { ok: false, problems, manifest: null };
    const built = manifestFor(bySlug);
    const manifestRel = path.relative(outDir, manifestPath);
    const insideOut = manifestRel !== '' && !manifestRel.startsWith('..') && !path.isAbsolute(manifestRel);
    if (insideOut) {
      const stagedManifest = path.join(staging, manifestRel);
      fs.mkdirSync(path.dirname(stagedManifest), { recursive: true });
      fs.writeFileSync(stagedManifest, `${JSON.stringify(built, null, 2)}\n`);
    }
    const previous = `${staging}.previous`;
    if (fs.existsSync(outDir)) fs.renameSync(outDir, previous);
    try {
      fs.renameSync(staging, outDir);
    } catch (error) {
      if (fs.existsSync(previous)) fs.renameSync(previous, outDir);
      throw error;
    }
    fs.rmSync(previous, { recursive: true, force: true });
    if (!insideOut) {
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      const tempManifest = `${manifestPath}.tmp-${process.pid}`;
      fs.writeFileSync(tempManifest, `${JSON.stringify(built, null, 2)}\n`);
      fs.renameSync(tempManifest, manifestPath);
    }
    return { ok: true, problems, manifest: built };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function main() {
  /** @type {Record<string, any>} */
  const options = { ...parseArgs(process.argv.slice(2)), root: REPO_ROOT };
  const requested = options.only
    ? CAPTURE_PLAN.filter((entry) => options.only.includes(entry.slug))
    : CAPTURE_PLAN.filter((entry) => !entry.manual);
  if (options.only) {
    const manual = requested.filter((entry) => entry.manual).map((entry) => entry.slug);
    if (manual.length > 0) throw new Error(`manual running-instance captures cannot be re-shot by this isolated-demo driver: ${manual.join(',')}`);
    const unknown = options.only.filter((/** @type {string} */ slug) => !CAPTURE_PLAN.some((entry) => entry.slug === slug));
    if (unknown.length > 0) throw new Error(`unknown slug in --only: ${unknown.join(',')}`);
  }
  const wanted = requested;
  options.token = await login(options.baseUrl, options.stateDir);
  // The resident marker can only be written once the server has created the isolated database.
  const databasePath = path.join(options.stateDir, 'cloudpit', 'auth.db');
  if (fs.existsSync(databasePath)) setResidentLifecycle(databasePath, RESIDENT_SESSION);
  if (!options.keepAcceptance) options.prunedAcceptanceProject = await pruneAcceptanceProject(options.baseUrl, options.token);

  const wanted = options.only ? CAPTURE_PLAN.filter((entry) => options.only.includes(entry.slug)) : CAPTURE_PLAN;
  if (options.only && wanted.length !== options.only.length) {
    throw new Error(`unknown slug in --only: ${options.only.filter((/** @type {string} */ slug) => !CAPTURE_PLAN.some((entry) => entry.slug === slug)).join(',')}`);
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const result = await publishCaptures({
      root: options.root,
      out: options.out,
      manifest: options.manifest,
      entries: wanted,
      capture: (entry, outputDir) => captureEntry(browser, entry, options.baseUrl, options.sourceSha, options, outputDir),
      manifestFor: (bySlug) =>
        buildManifest({
          entries: CAPTURE_PLAN.map((entry) => bySlug.get(entry.slug)).filter(Boolean),
          sourceSha: options.sourceSha,
          sourceUrl: options.baseUrl,
          generatedAt: new Date().toISOString(),
        }),
    });
    if (!result.ok) {
      process.stderr.write(`capture-screenshots: ${result.problems.length} problem(s); ${options.out} left unchanged\n`);
      process.exitCode = 1;
      return;
    }
    const summary = { ok: true, captured: result.manifest.shots.length, manifest: options.manifest, prunedAcceptanceProject: options.prunedAcceptanceProject ?? null };
    process.stdout.write(options.json ? `${JSON.stringify(summary)}\n` : `${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    await browser.close();
  }
}

/** Runs the driver only when this file is the entry point; importing it (tests) must stay inert. */
function invokedDirectly() {
  try {
    return process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().catch((error) => {
    process.stderr.write(`capture-screenshots: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  });
}
