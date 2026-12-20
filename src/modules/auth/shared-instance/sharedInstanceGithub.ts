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
  /** Owner-only OAuth configuration (GET reading / PUT save). */
  config: '/api/shared-instance/github/config',
} as const;

export type GithubLinkStatus = {
  linked: boolean;
  username: string | null;
  /**
   * Whether the server has any usable OAuth configuration. A missing field (an older
   * server) is treated as configured so the button keeps its previous behaviour.
   */
  configured: boolean;
  /** The configured public origin; the browser must match it to start an OAuth flow. */
  publicOrigin: string | null;
};

/** Reads the caller's own binding. Null when the request failed or the body is malformed. */
export async function fetchGithubLink(csrfToken: string | null): Promise<GithubLinkStatus | null> {
  try {
    const response = await fetchSharedInstance(SHARED_INSTANCE_GITHUB_PATHS.link, { csrfToken });
    if (!response.ok) return null;
    const payload = await readSharedInstancePayload<{ linked?: unknown; username?: unknown; configured?: unknown; publicOrigin?: unknown }>(response);
    if (payload === null || typeof payload.linked !== 'boolean') return null;
    return {
      linked: payload.linked,
      username: typeof payload.username === 'string' ? payload.username : null,
      configured: payload.configured !== false,
      publicOrigin: typeof payload.publicOrigin === 'string' ? payload.publicOrigin : null,
    };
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

/** The safe configuration reading the Owner surface renders (never the secret). */
export type GithubOAuthConfigReading = {
  configured: boolean;
  source: 'settings' | 'environment' | 'none';
  clientId: string | null;
  publicOrigin: string | null;
  callbackUrl: string | null;
  secret: { set: boolean; masked: string };
  environmentConfigured: boolean;
  warnings: string[];
  corrupt: boolean;
  version: string;
};

export type GithubOAuthConfigSaveInput = {
  clientId: string;
  publicOrigin: string;
  /** Write-only: an empty/absent value keeps the stored secret. */
  clientSecret?: string;
  expectedVersion: string;
};

export type GithubOAuthConfigSaveResult =
  | { ok: true; reading: GithubOAuthConfigReading }
  | { ok: false; status: number; code: string | null };

/** Reads the Owner-editable OAuth configuration; null when refused or malformed. */
export async function fetchGithubConfig(csrfToken: string | null): Promise<GithubOAuthConfigReading | null> {
  try {
    const response = await fetchSharedInstance(SHARED_INSTANCE_GITHUB_PATHS.config, { csrfToken });
    if (!response.ok) return null;
    const payload = await readSharedInstancePayload<{ config?: unknown }>(response);
    const config = payload?.config as GithubOAuthConfigReading | undefined;
    return config !== undefined && typeof config.configured === 'boolean' ? config : null;
  } catch {
    return null;
  }
}

/** Saves the configuration; a blank secret is omitted so the stored one survives. */
export async function saveGithubConfig(
  csrfToken: string | null,
  input: GithubOAuthConfigSaveInput,
): Promise<GithubOAuthConfigSaveResult> {
  const body: Record<string, unknown> = {
    clientId: input.clientId,
    publicOrigin: input.publicOrigin,
    expectedVersion: input.expectedVersion,
  };
  if (typeof input.clientSecret === 'string' && input.clientSecret.trim() !== '') body.clientSecret = input.clientSecret;
  try {
    const response = await fetchSharedInstance(SHARED_INSTANCE_GITHUB_PATHS.config, {
      method: 'PUT',
      body,
      csrfToken,
    });
    const payload = await readSharedInstancePayload<{ config?: unknown; error?: { code?: unknown } }>(response);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        code: typeof payload?.error?.code === 'string' ? payload.error.code : null,
      };
    }
    const reading = payload?.config as GithubOAuthConfigReading | undefined;
    if (reading === undefined || typeof reading.configured !== 'boolean') {
      return { ok: false, status: response.status, code: null };
    }
    return { ok: true, reading };
  } catch {
    return { ok: false, status: 0, code: null };
  }
}

/** Leaves the app for the GitHub authorize page (injectable in tests). */
export function navigateToGithub(url: string): void {
  if (typeof window !== 'undefined') window.location.assign(url);
}
