/**
 * The shared-instance session probe as ONE React-free leaf (GOAL-067 / MU-07).
 *
 * Two moments ask the same server question:
 *  · mount discovery classifies the install (shared instance vs single-user);
 *  · recovery revalidation asks whether the cookie session is STILL accepted
 *    before a closed or half-open socket is reopened.
 *
 * Keeping the fetch and the status rule together states "only 401 ends a
 * session; a 403 denial or a 5xx/transport failure does not" once, so the mount
 * path, the recovery path and the focused test cannot drift apart.
 */

import type { AuthUser } from '@/modules/auth/shared-instance/authResponse';
import { SHARED_INSTANCE_PATHS, readSharedInstancePayload } from '@/modules/auth/shared-instance/sharedInstanceRequest';

/** What a recovery revalidation concluded. Only `lapsed` ends the session. */
export type SharedSessionProbeVerdict = 'valid' | 'lapsed' | 'denied' | 'unavailable';

/** The public account + role the server bootstraps a live cookie session with. */
export type SharedSessionBootstrap = {
  readonly user: AuthUser;
  readonly role: 'reader' | 'writer' | 'owner';
  readonly csrfToken: string;
};

/** What the mount probe concluded about this install. */
export type SharedInstanceProbeResult =
  | { readonly kind: 'single-user' }
  | { readonly kind: 'unauthenticated' }
  | { readonly kind: 'authenticated'; readonly bootstrap: SharedSessionBootstrap | null };

type SessionPayload = {
  success?: boolean;
  principal?: { userId?: string; role?: string; authMethod?: string };
  user?: AuthUser;
  role?: string;
  csrfToken?: string;
};

const SHARED_ROLES = ['reader', 'writer', 'owner'] as const;

/** @returns true when the server named one of the three shared-instance roles. */
function isSharedRole(value: unknown): value is SharedSessionBootstrap['role'] {
  return typeof value === 'string' && (SHARED_ROLES as readonly string[]).includes(value);
}

/**
 * Reads the server's cookie-session bootstrap (account + role + the CSRF token this
 * session was signed with). `null` when the answer predates the bootstrap or omits
 * the token, so the mount falls back to this tab's own stored copies.
 */
export function readSharedSessionBootstrap(payload: unknown): SharedSessionBootstrap | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { user, role, csrfToken } = payload as Partial<SessionPayload>;
  if (typeof user !== 'object' || user === null || typeof user.username !== 'string') return null;
  if (!isSharedRole(role) || typeof csrfToken !== 'string' || csrfToken.length === 0) return null;
  return { user, role, csrfToken };
}

/**
 * Classifies one answer. Only a 401 is evidence the credential is gone; a 4xx
 * authorization denial (403) and a 5xx are NOT a lapse and must keep the session.
 */
export function classifySharedSessionProbe(status: number): SharedSessionProbeVerdict {
  if (status >= 200 && status < 300) return 'valid';
  if (status === 401) return 'lapsed';
  if (status >= 400 && status < 500) return 'denied';
  return 'unavailable';
}

/** The mounted session endpoint with the HttpOnly cookie the browser attaches. */
function fetchSession(): Promise<Response> {
  return fetch(SHARED_INSTANCE_PATHS.session, {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
  });
}

/**
 * Mount discovery. A 404 (or an HTML SPA fallback) keeps the single-user install
 * on its JWT path; a 401 is a shared instance with no live cookie; a 200 with a
 * principal is a live session. `bootstrap` carries the account/role/CSRF the
 * server re-issued for THIS cookie, or `null` from a server that predates it.
 * An unreachable probe never invents a login wall.
 */
export async function detectSharedInstanceSession(): Promise<SharedInstanceProbeResult> {
  try {
    const response = await fetchSession();
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (!response.ok) return { kind: 'single-user' };
    const payload = await readSharedInstancePayload<SessionPayload>(response);
    return payload?.principal && isSharedRole(payload.principal.role)
      ? { kind: 'authenticated', bootstrap: readSharedSessionBootstrap(payload) }
      : { kind: 'single-user' };
  } catch {
    return { kind: 'single-user' };
  }
}

/** Recovery revalidation: only a server 401 means the cookie session is gone. */
export async function probeSharedInstanceSession(): Promise<SharedSessionProbeVerdict> {
  try {
    const response = await fetchSession();
    return classifySharedSessionProbe(response.status);
  } catch {
    return 'unavailable';
  }
}
