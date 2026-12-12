/**
 * Makes the Playwright browser build `playwright test` needs present before a run launches one, and
 * turns "the toolchain is missing" into an error that says so instead of a product assertion going red.
 *
 * WHY THIS EXISTS. `playwright.config.ts` is evaluated by the process that owns the run — the one that
 * will spawn every webServer and launch the browser — and that is the only process that can decide to
 * provision anything: a worker re-evaluates the config with `QUAY_E2E_DATA_DIR` already set, so the
 * owner predicate is false there and this module is never reached from a worker.
 *
 * THE DEFECT THIS CLOSES. `package.json` carried `"@playwright/test": "^1.63.0"`, so a plain
 * `npm install` in any worktree — every worktree's `node_modules` is a symlink to the main checkout's
 * (see `dispatch-worktree-setup.sh`) — could resolve 1.65.1 and its `playwright-core/browsers.json`
 * asks for `chromium_headless_shell-1255` while the host cache holds 1243. The criterion then dies in
 * `browserType.launch: Executable doesn't exist at …/chromium_headless_shell-1255/…`, a shape
 * indistinguishable from "the product's follow behaviour broke". Two independent things now prevent
 * that: `package.json`/`package-lock.json` pin `1.63.0` exactly (so an ordinary install resolves the
 * build the cache already has), and this preflight (so a cached build that is still absent — a fresh
 * host, a cleaned cache — is installed once, up front, with an error naming the command if it cannot
 * be).
 *
 * SINGLE FLIGHT. Playwright may run several selections at once on one host, and the browser cache is
 * machine-wide. An atomic `mkdir` lock under the shared `node_modules/.cache/` makes exactly one
 * process run the install; the others wait for it and then observe the browser it installed. A
 * re-entrant caller *inside* the same process (only reachable through the injected `exec` in tests)
 * sees the lock it already holds and returns without starting a second install.
 *
 * COST AND NETWORK. When the cache is already complete — the normal path on this host — the install
 * is never run: readiness is a directory read, and the run pays one `[e2e] browsers:` line. When the
 * build is absent the install downloads it; there is no network access on the ready path.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** The stable prefix every line this module prints carries, so a criterion can assert provisioning ran. */
export const BROWSER_LOG_PREFIX = '[e2e] browsers:';

/**
 * The browsers `playwright install chromium` provisions and `playwright test` therefore needs.
 *
 * `chromium-headless-shell` is the executable a headless `browserName: 'chromium'` actually launches
 * (the drift that reddened AC-108 was *this* one at revision 1255); `ffmpeg` is installed alongside it
 * and read back so a partial cache is reported rather than discovered mid-case.
 */
export const REQUIRED_BROWSERS = ['chromium', 'chromium-headless-shell', 'ffmpeg'];

/** How long one install may run before it is abandoned (it is a download, not a test). */
export const INSTALL_TIMEOUT_MS = 120_000;

/** How long a caller waits for another process's install before giving up. */
export const LOCK_TIMEOUT_MS = 120_000;

/** How often a waiting caller re-checks the lock. */
export const LOCK_POLL_MS = 100;

/** A lock older than this is treated as left behind by a crashed installer and reclaimed. */
export const LOCK_STALE_MS = 300_000;

/** How much of the installer's stderr the thrown error keeps. */
const STDERR_TAIL_CHARS = 2_000;

/** @typedef {{ name: string, revision: string, dir: string }} RequiredBrowser */
/** @typedef {{ browsers?: Array<{ name?: string, revision?: string | number }> }} BrowsersJson */

/**
 * @typedef {object} EnsureOptions
 * @property {(line: string) => void} [log] Receives the one `[e2e] browsers:` line.
 * @property {string} [lockDir] The single-flight lock directory (shared across worktrees).
 * @property {string} [playwrightBin] The `playwright` executable to run.
 * @property {() => string} [executablePath] Resolves `playwright-core`'s chromium executable.
 * @property {() => BrowsersJson} [readBrowsersJson] Reads `playwright-core/browsers.json`.
 * @property {(dir: string) => boolean} [isInstalledDir] Whether an installed browser directory is non-empty.
 * @property {(file: string, args: string[], options: object) => unknown} [exec] The installer runner.
 * @property {(ms: number) => void} [sleep] Synchronous wait used while polling the lock.
 * @property {() => number} [now] Clock used for stale/timeout arithmetic.
 * @property {number} [installTimeoutMs] Override for `INSTALL_TIMEOUT_MS`.
 * @property {number} [lockTimeoutMs] Override for `LOCK_TIMEOUT_MS`.
 * @property {number} [lockPollMs] Override for `LOCK_POLL_MS`.
 * @property {number} [lockStaleMs] Override for `LOCK_STALE_MS`.
 */

/** @typedef {{ installed: boolean, ready: boolean, skipped?: string, root: string, required: RequiredBrowser[] }} EnsureResult */

/** Lock directories this process currently holds, so a re-entrant caller cannot start a second install. */
const heldLocks = new Set();

/** Blocks the current thread; `Atomics.wait` on a buffer nobody writes parks it for the whole duration. */
/** @param {number} ms */
function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The repository's own `playwright` binary, beside the `node_modules` this module is reached through. */
function defaultPlaywrightBin() {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.bin', 'playwright');
}

/** The shared lock directory: under `node_modules/.cache/` so every worktree sees the same one. */
function defaultLockDir() {
  return path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'node_modules',
    '.cache',
    'e2e-browser-preflight.lock',
  );
}

/** `playwright-core`'s chromium executable path — `<root>/<browserDir>/<platformDir>/<exe>`. */
function defaultExecutablePath() {
  return require('playwright-core').chromium.executablePath();
}

/** `playwright-core/browsers.json`, read from the installed package rather than restated. */
function defaultReadBrowsersJson() {
  const packageDir = path.dirname(require.resolve('playwright-core/package.json'));
  return JSON.parse(fs.readFileSync(path.join(packageDir, 'browsers.json'), 'utf8'));
}

/** An installed browser directory is non-empty; a missing directory is "not installed". */
/** @param {string} dir @returns {boolean} */
function defaultIsInstalledDir(dir) {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * The browsers root, derived from an executable path rather than read from an env var.
 *
 * `chromium.executablePath()` is `<root>/<browserDir>/<platformDir>/<exe>`, so three `dirname` calls
 * land on the cache root whatever `PLAYWRIGHT_BROWSERS_PATH` a host chose.
 *
 * @param {string} executablePath
 * @returns {string}
 */
export function browsersRoot(executablePath) {
  return path.dirname(path.dirname(path.dirname(executablePath)));
}

/**
 * The cache directories the required browsers must populate.
 *
 * The directory name is Playwright's own rule (`<name with dashes as underscores>-<revision>`), read
 * from `playwright-core/browsers.json` so a version bump moves the expected directories with it.
 *
 * @param {BrowsersJson} browsersJson
 * @param {string} root
 * @returns {RequiredBrowser[]}
 */
export function requiredBrowserDirs(browsersJson, root) {
  const wanted = new Set(REQUIRED_BROWSERS);
  /** @type {Map<string, RequiredBrowser>} */
  const found = new Map();
  for (const browser of browsersJson?.browsers ?? []) {
    if (typeof browser?.name !== 'string' || !wanted.has(browser.name)) continue;
    const revision = String(browser.revision);
    found.set(browser.name, {
      name: browser.name,
      revision,
      dir: path.join(root, `${browser.name.replace(/-/g, '_')}-${revision}`),
    });
  }
  const missingMetadata = REQUIRED_BROWSERS.filter((name) => !found.has(name));
  if (missingMetadata.length > 0) {
    throw new Error(
      `${BROWSER_LOG_PREFIX} playwright-core/browsers.json no longer lists ${missingMetadata.join(', ')}; `
        + 'the preflight cannot tell which build to require. Reconcile REQUIRED_BROWSERS with the installed version.',
    );
  }
  return REQUIRED_BROWSERS.map((name) => /** @type {RequiredBrowser} */ (found.get(name)));
}

/**
 * The required browsers whose directory is absent (or empty).
 *
 * @param {RequiredBrowser[]} required
 * @param {(dir: string) => boolean} isInstalledDir
 * @returns {RequiredBrowser[]}
 */
export function missingBrowsers(required, isInstalledDir) {
  return required.filter((browser) => !isInstalledDir(browser.dir));
}

/**
 * Wraps an installer failure in an error that names the command, its exit code and the stderr tail.
 *
 * The point is legibility: "browser build missing" must arrive as this sentence, not as a later
 * `browserType.launch` inside a case that was measuring something else.
 *
 * @param {unknown} error
 * @param {string} command
 * @returns {Error}
 */
export function browserInstallError(error, command) {
  const detail = /** @type {{ status?: number | string, code?: string, stderr?: Buffer | string, message?: string }} */ (error);
  const status = detail?.status ?? detail?.code ?? 'unknown';
  const stderr = String(detail?.stderr ?? detail?.message ?? '').trim();
  const tail = stderr.length > STDERR_TAIL_CHARS ? `…${stderr.slice(-STDERR_TAIL_CHARS)}` : stderr;
  const message =
    `${BROWSER_LOG_PREFIX} install failed — command \`${command}\` exited with ${String(status)}.`
    + (tail ? `\nstderr tail:\n${tail}` : '\nstderr was empty.');
  return Object.assign(new Error(message), {
    cause: error instanceof Error ? error : undefined,
    command,
    status,
  });
}

/**
 * Acquires the single-flight lock, waiting (bounded) for another process to release it.
 *
 * `mkdir` is the atomic primitive: it succeeds for exactly one caller and throws `EEXIST` for the
 * rest. A lock whose mtime is older than `lockStaleMs` is reclaimed so a crashed installer cannot
 * wedge every later run.
 *
 * @param {string} lockDir
 * @param {{ now: () => number, sleep: (ms: number) => void, lockTimeoutMs: number, lockPollMs: number, lockStaleMs: number }} deps
 * @returns {void}
 */
function acquireLockSync(lockDir, { now, sleep, lockTimeoutMs, lockPollMs, lockStaleMs }) {
  const startedAt = now();
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      return;
    } catch (error) {
      if (/** @type {{ code?: string }} */ (error)?.code !== 'EEXIST') throw error;
    }
    let stale = false;
    try {
      stale = now() - fs.statSync(lockDir).mtimeMs > lockStaleMs;
    } catch {
      // The holder released it between `mkdir` and `stat`; try the lock again.
      continue;
    }
    if (stale) {
      try {
        fs.rmSync(lockDir, { recursive: true, force: true });
      } catch {
        // Another waiter reclaimed it first; the next `mkdir` decides the holder.
      }
      continue;
    }
    if (now() - startedAt > lockTimeoutMs) {
      throw new Error(
        `${BROWSER_LOG_PREFIX} timed out after ${lockTimeoutMs}ms waiting for the install lock at ${lockDir}; `
          + 'another e2e run is installing browsers. Remove the lock directory if no such run is alive.',
      );
    }
    sleep(lockPollMs);
  }
}

/**
 * Ensures `playwright test`'s browser build is installed, installing it once if it is not.
 *
 * @param {EnsureOptions} [options]
 * @returns {EnsureResult}
 */
export function ensurePlaywrightBrowsers(options = {}) {
  const {
    log = () => {},
    lockDir = defaultLockDir(),
    playwrightBin = defaultPlaywrightBin(),
    executablePath = defaultExecutablePath,
    readBrowsersJson = defaultReadBrowsersJson,
    isInstalledDir = defaultIsInstalledDir,
    exec = (file, args, execOptions) => execFileSync(file, args, execOptions),
    sleep = sleepSync,
    now = Date.now,
    installTimeoutMs = INSTALL_TIMEOUT_MS,
    lockTimeoutMs = LOCK_TIMEOUT_MS,
    lockPollMs = LOCK_POLL_MS,
    lockStaleMs = LOCK_STALE_MS,
  } = options;

  const root = browsersRoot(executablePath());
  const required = requiredBrowserDirs(readBrowsersJson(), root);
  const command = `${playwrightBin} install chromium`;
  const describe = () => required.map((browser) => `${browser.name}@${browser.revision}`).join(', ');

  if (missingBrowsers(required, isInstalledDir).length === 0) {
    log(`${BROWSER_LOG_PREFIX} ready — ${describe()} present in ${root}`);
    return { installed: false, ready: true, root, required };
  }

  // Re-entrant caller inside this process: the lock belongs to the install running on the stack
  // below, so returning "in progress" is the only correct answer — never a second install.
  if (heldLocks.has(lockDir)) {
    return { installed: false, ready: false, skipped: 'in-progress', root, required };
  }

  fs.mkdirSync(path.dirname(lockDir), { recursive: true });
  acquireLockSync(lockDir, { now, sleep, lockTimeoutMs, lockPollMs, lockStaleMs });
  heldLocks.add(lockDir);
  try {
    // Double-checked: another process may have installed while this one waited for the lock.
    if (missingBrowsers(required, isInstalledDir).length === 0) {
      log(`${BROWSER_LOG_PREFIX} ready — ${describe()} present in ${root} (installed by a concurrent run)`);
      return { installed: false, ready: true, root, required };
    }

    const startedAt = now();
    try {
      exec(playwrightBin, ['install', 'chromium'], {
        encoding: 'utf8',
        timeout: installTimeoutMs,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      throw browserInstallError(error, command);
    }

    const stillMissing = missingBrowsers(required, isInstalledDir);
    if (stillMissing.length > 0) {
      throw new Error(
        `${BROWSER_LOG_PREFIX} install finished but ${stillMissing.map((browser) => browser.dir).join(', ')} `
          + `still missing after \`${command}\`; the browser build does not match playwright-core's browsers.json.`,
      );
    }

    log(`${BROWSER_LOG_PREFIX} installed — ${describe()} in ${root} (elapsed-ms=${now() - startedAt})`);
    return { installed: true, ready: true, root, required };
  } finally {
    heldLocks.delete(lockDir);
    try {
      fs.rmSync(lockDir, { recursive: true, force: true });
    } catch {
      // Best effort: a lock left behind is reclaimed by the stale-lock path on the next run.
    }
  }
}
