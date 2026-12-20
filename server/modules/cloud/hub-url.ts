/**
 * The one Pitlane hub-address model (gap-remote-access-hub-url-config).
 *
 * Pitlane's connector contract fixes the API at the hub origin plus one fixed
 * connector path (`CONNECTOR_PATH`); self-hosting changes the origin, never the
 * path. So an
 * operator may type either an origin (`https://dev.cloudpit.dev`) or the full
 * connector base, and this module is the only place that turns one into the
 * other. Any other path is REJECTED rather than rewritten: a typo like
 * `/api/conector` must not silently become a working-looking address that then
 * 404s every device flow.
 *
 * Transport rules mirror the contract:
 *   - `https:` always; plain `http:` only for a loopback host, because a local
 *     Pitlane dev server has no certificate and the traffic never leaves the box.
 *   - no userinfo, query or hash (they are not part of a connector base and a
 *     credential in the URL would leak into logs).
 *   - bounded length, so a pasted document cannot become a persisted setting.
 *
 * `PITLANE_BASE_URL_ENV` / `DEFAULT_PITLANE_BASE_URL` live here because this is
 * the module that knows what a valid value is; `cloud-wiring.service.ts`
 * re-exports them so the existing root surface keeps reading the same
 * declaration.
 */
import type { ValidationSink } from '@/shared/settings/settings-file.js';

/** The fixed connector path on every Pitlane hub origin. */
export const CONNECTOR_PATH = '/api/connector';

/** The operator lock: when set, the effective hub URL is deployment-managed. */
export const PITLANE_BASE_URL_ENV = 'PITLANE_BASE_URL';

/** Where a deployment with no lock and no saved setting points. */
export const DEFAULT_PITLANE_BASE_URL = `https://hub.cloudpit.dev${CONNECTOR_PATH}`;

/** Anything longer is not a hub address an operator typed; refuse it. */
const MAX_HUB_URL_LENGTH = 2048;

/** The loopback hosts that may use plain `http:` for a local Pitlane dev server. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export type PitlaneHubUrl = {
  /** Canonical connector base: the origin plus `CONNECTOR_PATH`. */
  hubUrl: string;
  /** The origin alone (`https://dev.cloudpit.dev`); `/health` hangs off this. */
  hubOrigin: string;
};

/** A hub address the contract cannot accept; callers map it to a 400/CLI error. */
export class PitlaneHubUrlError extends Error {
  readonly code = 'INVALID_HUB_URL';

  constructor(message: string) {
    super(message);
    this.name = 'PitlaneHubUrlError';
  }
}

function isLoopback(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

/**
 * Normalize an operator-entered hub address to the canonical connector base.
 *
 * Accepts an origin (no path, or `/`) or a full URL whose path is exactly the
 * connector path (one trailing slash tolerated). Everything else is a
 * `PitlaneHubUrlError` naming the rule it broke.
 */
export function normalizePitlaneHubUrl(raw: string): PitlaneHubUrl {
  if (typeof raw !== 'string') {
    throw new PitlaneHubUrlError('The Pitlane hub URL must be a string.');
  }
  const value = raw.trim();
  if (value === '') {
    throw new PitlaneHubUrlError('The Pitlane hub URL is required.');
  }
  if (/\s/.test(value)) {
    throw new PitlaneHubUrlError('The Pitlane hub URL must not contain whitespace.');
  }
  if (value.length > MAX_HUB_URL_LENGTH) {
    throw new PitlaneHubUrlError(`The Pitlane hub URL must be at most ${MAX_HUB_URL_LENGTH} characters.`);
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PitlaneHubUrlError(`The Pitlane hub URL is not a valid URL: ${value}`);
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new PitlaneHubUrlError('The Pitlane hub URL must use https (http is allowed only for a loopback host).');
  }
  if (url.protocol === 'http:' && !isLoopback(url.hostname)) {
    throw new PitlaneHubUrlError('The Pitlane hub URL must use https; http is allowed only for 127.0.0.1, localhost or [::1].');
  }
  if (url.username !== '' || url.password !== '') {
    throw new PitlaneHubUrlError('The Pitlane hub URL must not contain a username or password.');
  }
  if (url.search !== '') {
    throw new PitlaneHubUrlError('The Pitlane hub URL must not contain a query string.');
  }
  if (url.hash !== '') {
    throw new PitlaneHubUrlError('The Pitlane hub URL must not contain a fragment.');
  }

  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname !== '' && pathname !== CONNECTOR_PATH) {
    throw new PitlaneHubUrlError(`The Pitlane hub URL path must be ${CONNECTOR_PATH} or empty (got "${url.pathname}").`);
  }

  const hubOrigin = url.origin;
  return { hubUrl: `${hubOrigin}${CONNECTOR_PATH}`, hubOrigin };
}

/**
 * Normalize without throwing: a malformed value yields `null` and names the
 * problem in `problems`. Settings readers use this so a bad saved value can
 * never stop the server.
 */
export function tryNormalizePitlaneHubUrl(
  raw: string,
  problems: ValidationSink,
): PitlaneHubUrl | null {
  try {
    return normalizePitlaneHubUrl(raw);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
    return null;
  }
}
