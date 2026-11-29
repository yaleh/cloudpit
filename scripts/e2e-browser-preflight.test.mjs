#!/usr/bin/env node
/**
 * The controls for `scripts/e2e-browser-preflight.mjs` — the provisioner that makes sure the
 * Playwright browser build the run launches is present, and that a missing build fails as itself.
 *
 * WHY THESE CASES EXIST. Every branch below decides whether a run either silently succeeds, runs an
 * installer, or reports the toolchain as the cause of a red. The defect being closed was a red whose
 * shape looked like a product assertion (`browserType.launch: Executable doesn't exist`), so each
 * branch is aimed at the reading that tells the two apart:
 *
 *   (a) ready browsers        — no install is triggered; exactly one `[e2e] browsers:` line is printed
 *   (b) missing build         — exactly one single-flight install runs, then the re-check passes
 *   (c) failed install        — the thrown error names the command, its exit code and the stderr tail
 *   (d) re-entrant caller     — an injected `exec` that re-enters does NOT start a second install
 *   (e) lock held elsewhere   — a caller waits out another process's lock and installs nothing itself
 *
 * NO REAL INSTALLS OR BROWSERS. `exec`, `executablePath`, `readBrowsersJson` and `isInstalledDir`
 * are all injected, so every case is a reading of this module's own decision logic against a
 * throwaway directory — not a network download and not the operator's browser cache.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  BROWSER_LOG_PREFIX,
  browsersRoot,
  ensurePlaywrightBrowsers,
  requiredBrowserDirs,
} from './e2e-browser-preflight.mjs';

/** A `browsers.json` with the three builds the preflight requires. */
const BROWSERS_JSON = {
  browsers: [
    { name: 'chromium', revision: '1243' },
    { name: 'chromium-headless-shell', revision: '1243' },
    { name: 'ffmpeg', revision: '1011' },
  ],
};

/** A throwaway browsers root; the caller removes it. */
/** @returns {string} */
function fixtureRoot() {
  return mkdtempSync(join(tmpdir(), 'e2e-browser-preflight-'));
}

/** `<root>/chromium-1243/chrome-linux64/chrome`, so `browsersRoot()` reads back `<root>`. */
/** @param {string} root @returns {string} */
function fakeExecutablePath(root) {
  return join(root, 'chromium-1243', 'chrome-linux64', 'chrome');
}

/** The directories the required browsers must populate under `root`. */
/** @param {string} root @returns {string[]} */
function installDirs(root) {
  return requiredBrowserDirs(BROWSERS_JSON, root).map((browser) => browser.dir);
}

/** Populates every required browser directory, as a successful install would. */
/** @param {string} root @returns {void} */
function markInstalled(root) {
  for (const dir of installDirs(root)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.installed'), '');
  }
}

/**
 * Options with every dependency injected, so no case touches the network or the real cache.
 *
 * @param {string} root
 * @param {Record<string, unknown>} [overrides]
 * @returns {Record<string, unknown>}
 */
function baseOptions(root, overrides = {}) {
  return {
    log: () => {},
    lockDir: join(root, 'node_modules', '.cache', 'e2e-browser-preflight.lock'),
    playwrightBin: join(root, 'node_modules', '.bin', 'playwright'),
    executablePath: () => fakeExecutablePath(root),
    readBrowsersJson: () => BROWSERS_JSON,
    isInstalledDir: (/** @type {string} */ dir) => {
      try {
        return readdirSync(dir).length > 0;
      } catch {
        return false;
      }
    },
    ...overrides,
  };
}

test('(a) ready browsers skip the install and log the stable prefix once', () => {
  const root = fixtureRoot();
  try {
    assert.equal(browsersRoot(fakeExecutablePath(root)), root, 'the fixture executable must derive back to the fixture root');
    markInstalled(root);
    let execCalls = 0;
    /** @type {string[]} */
    const lines = [];
    const result = ensurePlaywrightBrowsers(baseOptions(root, {
      log: (/** @type {string} */ line) => lines.push(line),
      exec: () => {
        execCalls += 1;
      },
    }));

    assert.equal(execCalls, 0, 'a ready cache must not trigger an install');
    assert.equal(result.installed, false);
    assert.equal(result.ready, true);
    assert.equal(lines.length, 1, 'exactly one provisioning line is printed');
    assert.ok(lines[0].startsWith(BROWSER_LOG_PREFIX), `line must carry the stable prefix: ${lines[0]}`);
    assert.match(lines[0], /ready/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('(b) a missing build triggers exactly one install and the re-check passes', () => {
  const root = fixtureRoot();
  try {
    /** @type {string[]} */
    const commands = [];
    const result = ensurePlaywrightBrowsers(baseOptions(root, {
      exec: (/** @type {string} */ file, /** @type {string[]} */ args) => {
        commands.push([file, ...args].join(' '));
        markInstalled(root);
      },
    }));

    assert.equal(commands.length, 1, 'exactly one single-flight install runs');
    assert.match(commands[0], /install chromium$/, `install command must be the pinned one: ${commands[0]}`);
    assert.equal(result.installed, true);
    assert.equal(result.ready, true);
    for (const dir of installDirs(root)) {
      assert.ok(readdirSync(dir).length > 0, `re-check must see ${dir} populated`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('(c) a failed install throws an actionable error with command, exit code and stderr tail', () => {
  const root = fixtureRoot();
  try {
    const failure = Object.assign(new Error('Command failed'), {
      status: 1,
      stderr: Buffer.from('prefix '.repeat(20) + 'FATAL: download failed\n'),
    });
    assert.throws(
      () => ensurePlaywrightBrowsers(baseOptions(root, {
        exec: () => {
          throw failure;
        },
      })),
      (error) => {
        const failureError = /** @type {Error & { cause?: unknown }} */ (error);
        assert.match(failureError.message, /install chromium/, 'error names the command');
        assert.match(failureError.message, /\b1\b/, 'error carries the exit code');
        assert.match(failureError.message, /FATAL: download failed/, 'error carries the stderr tail');
        assert.equal(failureError.cause, failure, 'the original failure is preserved as the cause');
        return true;
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('(d) a re-entrant caller never starts a second install', () => {
  const root = fixtureRoot();
  try {
    let execCalls = 0;
    /** @type {Record<string, unknown> | undefined} */
    let nested;
    /** @type {Record<string, unknown>} */
    let options;
    options = baseOptions(root, {
      exec: () => {
        execCalls += 1;
        // A concurrent caller inside the same process while this install holds the lock.
        nested = ensurePlaywrightBrowsers(options);
        markInstalled(root);
      },
    });

    const result = ensurePlaywrightBrowsers(options);

    assert.equal(execCalls, 1, 'the install runs exactly once even when a caller re-enters');
    assert.equal(nested?.skipped, 'in-progress', 'the re-entrant caller is told the install is in progress');
    assert.equal(nested?.installed, false);
    assert.equal(result.installed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('(e) a caller waits out another process lock and installs nothing itself', () => {
  const root = fixtureRoot();
  try {
    const lockDir = join(root, 'node_modules', '.cache', 'e2e-browser-preflight.lock');
    mkdirSync(lockDir, { recursive: true });

    let execCalls = 0;
    let clock = 0;
    const result = ensurePlaywrightBrowsers(baseOptions(root, {
      lockDir,
      now: () => (clock += 10),
      // The other process finishes its install and releases the lock between polls.
      sleep: () => {
        markInstalled(root);
        rmSync(lockDir, { recursive: true, force: true });
      },
      exec: () => {
        execCalls += 1;
      },
    }));

    assert.equal(execCalls, 0, 'the waiting caller must not install after the holder finished');
    assert.equal(result.installed, false);
    assert.equal(result.ready, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
