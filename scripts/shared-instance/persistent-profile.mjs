#!/usr/bin/env node
/**
 * persistent-profile.mjs — write a shared-instance session cookie into a caller-named
 * persistent Playwright profile (gap-shared-instance-mcp-persistent-profile-remembered-session).
 *
 * A seven-day device authorization is useless to the MCP server's persistent profile
 * unless something writes the exchanged cookie into it. This leaf module owns exactly
 * that one write path: launch the profile as a persistent Chromium context, hand the
 * cookie to `addCookies`, read it back to prove the attributes/expiry, then close the
 * context so the cookie is flushed to disk.
 *
 * The cookie value exists only in process memory: it is received from the exchange
 * response and handed straight to Playwright. It is never logged, never returned, and
 * never written to argv, the environment or an evidence artifact. A profile currently
 * held by a running browser is refused with the stable `PROFILE_IN_USE` code instead of
 * being corrupted (no lock file is deleted or rewritten here).
 *
 * Leaf module: depends only on Node builtins and the `playwright` browser package.
 */
import { existsSync, lstatSync, readlinkSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Stable refusal code for a profile held by a live browser. */
export const PROFILE_IN_USE = 'PROFILE_IN_USE';

/** Chromium writes these beside the profile root; a live one means "in use". */
export const SINGLETON_FILES = Object.freeze(['SingletonLock', 'SingletonCookie', 'SingletonSocket']);

/** The profile is held by a running browser; nothing was written or removed. */
export class ProfileInUseError extends Error {
  /** @param {string} profileDir @param {string} lockFile */
  constructor(profileDir, lockFile) {
    super(
      `The persistent MCP profile at ${profileDir} is in use by a running browser (${lockFile}). `
      + 'Close the MCP browser or stop the MCP server, then rerun.',
    );
    this.name = 'ProfileInUseError';
    this.code = PROFILE_IN_USE;
    this.lockFile = lockFile;
  }
}

/** @param {number} pid */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    return existsSync(`/proc/${pid}`);
  } catch {
    return false;
  }
}

/**
 * Returns the name of a lock file a LIVE browser currently holds, or null when the
 * profile is free (or only carries a stale lock — a dead pid — which Chromium reclaims).
 *
 * Chromium writes `SingletonLock` as a symlink whose *target text* is `<hostname>-<pid>`,
 * not a real path, so a plain `existsSync` follows the (usually dangling) link and reports
 * the lock as absent; the leftover `SingletonSocket`/`SingletonCookie` then look present.
 * "In use" is therefore decided from the lock entry itself with a non-following `lstat`
 * and its parsed pid's liveness — never from whether a socket/cookie leftover exists.
 * Those leftovers are stale exactly when the lock is, and Chromium reclaims them itself.
 * @param {string} profileDir
 * @returns {string | null}
 */
export function profileLockIsLive(profileDir) {
  const lock = path.join(profileDir, 'SingletonLock');
  let entry;
  try {
    // `throwIfNoEntry: false` makes an absent lock return undefined instead of
    // throwing, so the non-following probe never conflates "absent" with "unreadable".
    entry = lstatSync(lock, { throwIfNoEntry: false });
  } catch {
    return 'SingletonLock'; // cannot inspect the entry ⇒ conservative refusal
  }
  if (entry === undefined) return null; // no lock at all ⇒ free
  let target = null;
  try {
    target = entry.isSymbolicLink() ? readlinkSync(lock) : null;
  } catch {
    target = null;
  }
  // Only a same-host live pid proves the profile is held. An unparseable lock, a
  // regular file, or a foreign host is refused conservatively; a dead pid is stale.
  const match = typeof target === 'string' ? /^(.+)-(\d+)$/.exec(target) : null;
  if (match === null || match[1] !== os.hostname()) return 'SingletonLock';
  return pidAlive(Number(match[2])) ? 'SingletonLock' : null;
}

/**
 * Injects one shared-instance session cookie into a persistent profile and closes the
 * context so it is flushed to disk. Reads the cookie back to prove its attributes and
 * expiry. Returns only non-secret facts (never the value).
 * @param {object} options
 * @param {string} options.profileDir        the caller-named persistent profile directory
 * @param {string} options.origin            the selected `https://host[:port]` origin
 * @param {string} options.cookieName        e.g. `cp_shared_session`
 * @param {string} options.cookieValue       the exchanged HttpOnly cookie value (memory only)
 * @param {number} options.expiresAt         Unix epoch milliseconds (from the exchange response)
 * @param {string} [options.executablePath]  a Chromium build to drive (full chrome keeps its lock)
 * @param {() => number} [options.now]        clock seam for tests
 * @returns {Promise<{expiresAt: number, maxAgeSeconds: number}>}
 */
export async function injectSessionCookie(options) {
  const { profileDir, origin, cookieName, cookieValue, expiresAt, executablePath, now = Date.now } = options;
  if (typeof profileDir !== 'string' || profileDir.length === 0) throw new Error('profileDir must be a non-empty string');
  const dir = path.resolve(profileDir);
  if (!existsSync(dir)) throw new Error(`profile directory does not exist: ${dir}`);
  if (!statSync(dir).isDirectory()) throw new Error(`profile path is not a directory: ${dir}`);

  const lock = profileLockIsLive(dir);
  if (lock !== null) throw new ProfileInUseError(dir, lock);

  if (typeof cookieName !== 'string' || cookieName.length === 0) throw new Error('cookieName must be a non-empty string');
  if (typeof cookieValue !== 'string' || cookieValue.length === 0) throw new Error('cookieValue must be a non-empty string');
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new Error(`origin is not a URL: ${origin}`);
  }
  if (originUrl.protocol !== 'https:') throw new Error(`origin must use https (saw ${originUrl.protocol})`);
  if (!Number.isFinite(expiresAt) || expiresAt <= now()) {
    throw new Error('expiresAt must be a future epoch-milliseconds timestamp');
  }
  const expiresSeconds = Math.floor(expiresAt / 1000);
  const maxAgeSeconds = Math.round((expiresAt - now()) / 1000);

  const { chromium } = await import('playwright');
  const context = await chromium.launchPersistentContext(dir, {
    headless: true,
    ...(typeof executablePath === 'string' && executablePath.length > 0 ? { executablePath } : {}),
  });
  try {
    await context.addCookies([{
      name: cookieName,
      value: cookieValue,
      url: originUrl.origin,
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      expires: expiresSeconds,
    }]);
    const stored = (await context.cookies(originUrl.origin)).find((cookie) => cookie.name === cookieName);
    if (stored === undefined) throw new Error('the injected cookie did not read back from the profile');
    const ok = stored.value === cookieValue
      && stored.httpOnly === true
      && stored.secure === true
      && stored.sameSite === 'Strict'
      && stored.expires === expiresSeconds;
    if (!ok) throw new Error('the injected cookie read back with unexpected attributes');
  } finally {
    await context.close();
  }
  return { expiresAt: expiresSeconds, maxAgeSeconds };
}
