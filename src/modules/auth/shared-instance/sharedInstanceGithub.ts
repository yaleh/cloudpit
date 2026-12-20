/**
 * Shared-instance GitHub link plumbing (gap-shared-instance-github-account-auth).
 *
 * React-free, so the login form and the Account tab share ONE reading of the
 * server contract: the paths, the request/CSRF rule (via `fetchSharedInstance`)
 * and the response shapes. A `null` CSRF token sends no header, so an unsafe
 * request is refused 403 by the server rather than forged here.
 *
 * The bind start returns the GitHub authorize URL; `navigateToGithub` is the only
 * place the browser leaves the app, kept separate so a test can inject a spy
 * instead of assigning jsdom's location.
 */

import { fetchSharedInstance, readSharedInstancePayload } from '@/modules/auth/shared-instance/sharedInstanceRequest';

/** The shared-instance GitHub routes, all under the `/api` mount. */
export const SHARED_INSTANCE_GITHUB_PATHS = {
  loginStart: '/api/shared-instance/github/login/start',
  bindStart: '/api/shared-instance/github/bind/start',
  link: '/api/shared-instance/github/link',
  unlink: '/api/shared-instance/github/unlink',
} as const;

export type GithubLinkStatus = { linked: boolean; username: string | null };

/** Reads the caller's own binding. Null when the request failed or the body is malformed. */
export async function fetchGithubLink(csrfToken: string | null): Promise<GithubLinkStatus | null> {
  try {
    const response = await fetchSharedInstance(SHARED_INSTANCE_GITHUB_PATHS.link, { csrfToken });
    if (!response.ok) return null;
    const payload = await readSharedInstancePayload<{ linked?: unknown; username?: unknown }>(response);
    if (payload === null || typeof payload.linked !== 'boolean') return null;
    return { linked: payload.linked, username: typeof payload.username === 'string' ? payload.username : null };
  } catch {
    return null;
  }
}

/** Starts a bind for the signed-in account; returns the GitHub authorize URL or null. */
export async function startGithubBind(csrfToken: string | null): Promise<string | null> {
  try {
    const response = await fetchSharedInstance(SHARED_INSTANCE_GITHUB_PATHS.bindStart, {
      method: 'POST',
      body: {},
      csrfToken,
    });
    if (!response.ok) return null;
    const payload = await readSharedInstancePayload<{ authorizationUrl?: unknown }>(response);
    return typeof payload?.authorizationUrl === 'string' && payload.authorizationUrl.length > 0
      ? payload.authorizationUrl
      : null;
  } catch {
    return null;
  }
}

/** Removes the signed-in account's own binding. */
export async function unlinkGithub(csrfToken: string | null): Promise<boolean> {
  try {
    const response = await fetchSharedInstance(SHARED_INSTANCE_GITHUB_PATHS.unlink, {
      method: 'POST',
      body: {},
      csrfToken,
    });
    if (!response.ok) return false;
    const payload = await readSharedInstancePayload<{ success?: unknown }>(response);
    return payload?.success === true;
  } catch {
    return false;
  }
}

/** Leaves the app for the GitHub authorize page (injectable in tests). */
export function navigateToGithub(url: string): void {
  if (typeof window !== 'undefined') window.location.assign(url);
}
