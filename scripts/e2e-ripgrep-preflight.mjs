#!/usr/bin/env node
/**
 * AC-207 preflight: make sure `@vscode/ripgrep`'s downloaded binary really exists before an e2e run
 * can search conversations.
 *
 * THE DEFECT THIS EXISTS FOR. `@vscode/ripgrep` does not ship `bin/rg` in its npm tarball: its own
 * `postinstall` (`node ./lib/postinstall.js`) downloads the platform build into `bin/`. A reinstall
 * that skipped lifecycle scripts — or a shared `node_modules` copied without them — leaves the
 * package directory intact but `bin/` absent. `rgPath` is still
 * `<...>/@vscode/ripgrep/bin/rg`, so the server's `spawn(rgPath, …)` fails with `ENOENT`, the search
 * route turns that into `event: error {"error":"Search failed"}`, and the sidebar renders
 * "No results found" — indistinguishable from a query that genuinely matched nothing. That is
 * exactly how AC-207 went red on 2026-11-27: the criterion's search step timed out waiting for a
 * result button while the real failure was a missing file, 30 seconds earlier and one process away.
 *
 * WHAT THIS MODULE DECIDES. Given a binary path, a readiness check, and a reinstall verb, it either
 * finds the binary already executable (printing one stable `[e2e] ripgrep:` line and installing
 * nothing) or performs at most ONE reinstall across every concurrent caller, re-checks, and prints
 * the same prefix. If the reinstall cannot produce an executable binary it throws an error naming
 * the binary path, the command and the exit code, so the run fails as "the toolchain lost its
 * binary" with the repair command in the message — not as a 30s "No results found" assertion.
 *
 * WHY A LOCK AND NOT JUST A PROMISE. `playwright.config.ts` is re-evaluated by every worker process,
 * and `npx playwright test` invocations can overlap. The in-process promise map makes concurrent
 * callers of this module share one attempt; the `mkdir`-based lock (under the shared
 * `node_modules/.cache/`, which every worktree reaches through the same symlink) makes two
 * *processes* queue behind one install instead of both running the downloader. `mkdir` is atomic on
 * every filesystem this repo runs on; there is no read-then-write window.
 *
 * WHAT IS NOT DONE. No network access on the normal path — a ready binary is only `access(X_OK)`.
 * No deleting an existing binary directory: when `bin/` exists but the file is missing, the
 * postinstall verb is called with `--force` instead of being trusted to notice. And no silent
 * fallback to "the search will probably work": a failed restore ends the run.
 *
 * The caller (`playwright.config.ts`, owner process only) invokes this file as a script, so its
 * failure surfaces while the config is evaluated, before any server or browser starts.
 */

import { execFile } from 'node:child_process';
import {
  constants as fsConstants,
  accessSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const requireFromHere = createRequire(import.meta.url);

/** The stable prefix every line this module prints starts with; a criterion greps for it. */
export const PREFLIGHT_PREFIX = '[e2e] ripgrep:';

/** The one command a human can run to rebuild the package (and therefore its binary). */
export const REPAIR_COMMAND = 'npm rebuild @vscode/ripgrep';

/** Overrides the binaries tried when the package's own downloader cannot run (offline fallback). */
export const OFFLINE_CANDIDATES_ENV = 'QUAY_E2E_RIPGREP_OFFLINE';

/**
 * @typedef {{ rgPath: string, postinstallPath: string, lockDir: string }} RipgrepInstall
 * @typedef {(rgPath: string) => boolean | Promise<boolean>} ReadinessCheck
 * @typedef {(context: { rgPath: string, postinstallPath: string }) => Promise<void>} Reinstall
 * @typedef {(line: string) => void} Log
 * @typedef {(ms: number) => Promise<void>} Sleep
 */

/**
 * The three paths this module acts on, resolved from the installed package rather than typed in.
 *
 * `rgPath` comes from the package's own entry point, so it is byte-identical to the path the server
 * spawns; `postinstallPath` is that package's script; and `lockDir` lives under the shared
 * `node_modules/.cache/`, which `dispatch-worktree-setup.sh`'s symlink makes one directory for every
 * worktree on the machine — the lock has to be shared for the single-flight claim to mean anything.
 *
 * @returns {RipgrepInstall}
 */
export function resolveRipgrepInstall() {
  /** @type {{ rgPath: string }} */
  const { rgPath } = requireFromHere('@vscode/ripgrep');
  const packageDir = path.dirname(path.dirname(rgPath));
  return {
    rgPath,
    postinstallPath: path.join(packageDir, 'lib', 'postinstall.js'),
    lockDir: path.join(packageDir, '..', '..', '.cache', 'e2e-ripgrep-preflight.lock'),
  };
}

/**
 * True only for a regular file the current user may execute — the property `spawn` needs.
 *
 * `access` alone would accept a directory on some platforms and a zero-byte file; the mode plus
 * `isFile()` are what make "exists" mean "runnable", which is the condition that was actually false.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
export function isExecutableFile(filePath) {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Executable `rg` copies to try when the package's downloader cannot produce one.
 *
 * The configured list comes first (`QUAY_E2E_RIPGREP_OFFLINE`, path-delimiter separated) and every
 * `rg` on `PATH` follows. This is the offline arm the task requires: a host with a vendored copy or
 * a distro `rg` can recover without network access. It is deliberately an explicit list rather than
 * a filesystem crawl — a recursive search of the machine is slow and can pick up anything.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function offlineRipgrepCandidates(env = process.env) {
  /** @type {string[]} */
  const configured = (env[OFFLINE_CANDIDATES_ENV] ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  /** @type {string[]} */
  const fromPath = [];
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (dir) fromPath.push(path.join(dir, 'rg'));
  }
  return [...configured, ...fromPath];
}

/**
 * The default reinstall verb: the package's own postinstall, then an offline copy.
 *
 * `--force` is passed when `bin/` already exists — the package's postinstall only checks the
 * DIRECTORY, so a directory left behind by an interrupted download would otherwise make it print
 * "bin/ folder already exists, exiting" and exit 0 without ever creating `rg`. That is the exact
 * shape of a half-installed package, and the one this module must not mistake for success.
 *
 * A downloader failure is not thrown immediately: an offline candidate may still satisfy the
 * readiness check, and only when none does is the downloader's error rethrown (with its command and
 * exit code preserved) so the caller can name the real failure.
 *
 * @param {{ rgPath: string, postinstallPath: string }} context
 * @returns {Promise<void>}
 */
async function defaultReinstall({ rgPath, postinstallPath }) {
  const binDir = path.dirname(rgPath);
  const args = [postinstallPath];
  if (existsSync(binDir)) args.push('--force');

  /** @type {any} */
  let postinstallError = null;
  try {
    await execFileAsync(process.execPath, args, { timeout: 120_000 });
  } catch (error) {
    postinstallError = error;
  }
  if (isExecutableFile(rgPath)) return;

  for (const candidate of offlineRipgrepCandidates()) {
    try {
      if (path.resolve(candidate) === path.resolve(rgPath)) continue;
      if (!isExecutableFile(candidate)) continue;
      mkdirSync(binDir, { recursive: true });
      copyFileSync(candidate, rgPath);
      chmodSync(rgPath, 0o755);
      if (isExecutableFile(rgPath)) return;
    } catch {
      // A candidate that cannot be copied or chmodded is simply not this run's fallback.
    }
  }

  if (postinstallError) {
    postinstallError.command = postinstallError.command ?? `${process.execPath} ${args.join(' ')}`;
    throw postinstallError;
  }
  const synthetic = /** @type {any} */ (
    new Error(`postinstall exited 0 but produced no executable ${rgPath}`)
  );
  synthetic.command = `${process.execPath} ${args.join(' ')}`;
  synthetic.code = 'no-binary';
  throw synthetic;
}

/**
 * Wrap whatever the reinstall threw into one actionable error.
 *
 * The three facts a reader needs are the binary path that is missing, the command that was supposed
 * to produce it, and how that command ended; `npm rebuild @vscode/ripgrep` is printed because it is
 * the repair a human can run without reading this file. `cause` preserves the original object for a
 * stack trace or `code` inspection.
 *
 * @param {unknown} error
 * @param {string} rgPath
 * @param {string} postinstallPath
 * @returns {Error}
 */
function actionableError(error, rgPath, postinstallPath) {
  const failure = /** @type {{ code?: unknown, command?: unknown, message?: unknown } | null | undefined} */ (error);
  const code = failure?.code ?? 'unknown';
  const command = typeof failure?.command === 'string'
    ? failure.command
    : `${process.execPath} ${postinstallPath}`;
  const detail = error instanceof Error && error.message ? ` ${error.message}` : '';
  return new Error(
    `${PREFLIGHT_PREFIX} cannot restore the ripgrep binary at ${rgPath}: `
    + `\`${command}\` exited ${String(code)}.${detail} `
    + `Repair manually with \`${REPAIR_COMMAND}\` (or \`node ${postinstallPath}\`), then re-run.`,
    { cause: error },
  );
}

/**
 * Remove a lock directory whose owner died mid-install.
 *
 * Without this, a killed process would wedge every later run behind a lock nothing removes. The
 * timeout is the same one the waiter uses, so a live slow install (a download under a proxy, say)
 * is not preempted while a dead one is cleared at the same boundary the waiter would give up on.
 *
 * @param {string} lockDir
 * @param {() => number} now
 * @param {number} lockTimeoutMs
 */
function clearStaleLock(lockDir, now, lockTimeoutMs) {
  try {
    if (now() - statSync(lockDir).mtimeMs > lockTimeoutMs) {
      rmSync(lockDir, { recursive: true, force: true });
    }
  } catch {
    // The owner released it between our EEXIST and this read: nothing to clear.
  }
}

/**
 * One in-process attempt per binary path, shared by every concurrent caller.
 *
 * @type {Map<string, Promise<{ rgPath: string, installed: boolean }>>}
 */
const inFlight = new Map();

/**
 * Ensure `rgPath` exists and is executable, reinstalling at most once.
 *
 * @param {Object} [options]
 * @param {string} [options.rgPath] The binary the server will spawn.
 * @param {string} [options.postinstallPath] The package's postinstall script.
 * @param {string} [options.lockDir] The cross-process single-flight lock directory.
 * @param {ReadinessCheck} [options.isReady] Readiness probe (injected by the unit test).
 * @param {Reinstall} [options.reinstall] Install verb (injected by the unit test).
 * @param {Log} [options.log] One-line sink; defaults to `console.log`.
 * @param {Sleep} [options.sleep] Lock-wait sleeper (injected by the unit test).
 * @param {() => number} [options.now] Clock for lock age and the wait ceiling.
 * @param {number} [options.lockPollMs] How often a waiter re-checks while another install holds the lock.
 * @param {number} [options.lockTimeoutMs] How long a waiter tolerates a held lock before declaring it stale.
 * @returns {Promise<{ rgPath: string, installed: boolean }>}
 */
export function ensureRipgrepBinary(options = {}) {
  const defaults = resolveRipgrepInstall();
  const rgPath = options.rgPath ?? defaults.rgPath;
  const existing = inFlight.get(rgPath);
  if (existing) return existing;

  /** @type {{
   *   rgPath: string,
   *   postinstallPath: string,
   *   lockDir: string,
   *   isReady: ReadinessCheck,
   *   reinstall: Reinstall,
   *   log: Log,
   *   sleep: Sleep,
   *   now: () => number,
   *   lockPollMs: number,
   *   lockTimeoutMs: number,
   * }} */
  const resolved = {
    rgPath,
    postinstallPath: options.postinstallPath ?? defaults.postinstallPath,
    lockDir: options.lockDir ?? defaults.lockDir,
    isReady: options.isReady ?? isExecutableFile,
    reinstall: options.reinstall ?? defaultReinstall,
    log: options.log ?? ((line) => console.log(line)),
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: options.now ?? Date.now,
    lockPollMs: options.lockPollMs ?? 50,
    lockTimeoutMs: options.lockTimeoutMs ?? 120_000,
  };

  const pending = runEnsure(resolved).finally(() => {
    inFlight.delete(rgPath);
  });
  inFlight.set(rgPath, pending);
  return pending;
}

/**
 * The body of {@link ensureRipgrepBinary}, split out so the promise map wraps it.
 *
 * @param {{
 *   rgPath: string,
 *   postinstallPath: string,
 *   lockDir: string,
 *   isReady: ReadinessCheck,
 *   reinstall: Reinstall,
 *   log: Log,
 *   sleep: Sleep,
 *   now: () => number,
 *   lockPollMs: number,
 *   lockTimeoutMs: number,
 * }} options
 * @returns {Promise<{ rgPath: string, installed: boolean }>}
 */
async function runEnsure(options) {
  const { rgPath, postinstallPath, lockDir, isReady, reinstall, log, sleep, now, lockPollMs, lockTimeoutMs } = options;

  if (await isReady(rgPath)) {
    log(`${PREFLIGHT_PREFIX} ready ${rgPath}`);
    return { rgPath, installed: false };
  }

  mkdirSync(path.dirname(lockDir), { recursive: true });
  const waitStartedAt = now();
  for (;;) {
    let acquired = false;
    try {
      mkdirSync(lockDir);
      acquired = true;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
    if (acquired) break;

    // Another process owns the install. If it has already produced the binary, there is nothing
    // left to do; otherwise wait — never start a second download beside it.
    if (await isReady(rgPath)) {
      log(`${PREFLIGHT_PREFIX} ready ${rgPath} (restored by a concurrent run)`);
      return { rgPath, installed: false };
    }
    clearStaleLock(lockDir, now, lockTimeoutMs);
    if (now() - waitStartedAt > lockTimeoutMs) {
      throw new Error(
        `${PREFLIGHT_PREFIX} timed out after ${lockTimeoutMs}ms waiting for ${lockDir} to clear`,
      );
    }
    await sleep(lockPollMs);
  }

  try {
    // Re-check under the lock: a process that held it a moment ago may have installed it.
    if (await isReady(rgPath)) {
      log(`${PREFLIGHT_PREFIX} ready ${rgPath}`);
      return { rgPath, installed: false };
    }
    try {
      await reinstall({ rgPath, postinstallPath });
    } catch (error) {
      throw actionableError(error, rgPath, postinstallPath);
    }
    if (!(await isReady(rgPath))) {
      throw actionableError({ code: 'no-binary' }, rgPath, postinstallPath);
    }
    log(`${PREFLIGHT_PREFIX} restored ${rgPath}`);
    return { rgPath, installed: true };
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

// Run as a script (how `playwright.config.ts` invokes it): exit non-zero with the actionable message.
const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  ensureRipgrepBinary().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
