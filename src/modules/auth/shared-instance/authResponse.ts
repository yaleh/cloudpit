/**
 * Auth response helpers shared by the classic and shared-instance login paths.
 *
 * Both paths parse a JSON body from a server that may answer an HTML interception
 * page or an empty body, and both map a structured `{ code, message }` envelope to
 * one string. Keeping the two readers here means the shared-instance plumbing does
 * not have to re-implement either, and `AuthContext` carries only the login flow.
 */

/** The signed-in account shape AuthContext holds; a username plus whatever the API returned. */
export type AuthUser = {
  id?: number | string;
  username: string;
  [key: string]: unknown;
};

/** What `login`/`register` answer to the form that asked. */
export type AuthActionResult = { success: true } | { success: false; error: string };

/** The classic `/api/auth/login|register` answer. */
export type AuthSessionPayload = {
  token?: string;
  user?: AuthUser;
  error?: string;
  message?: string;
};

/** The classic `/api/auth/status` answer. */
export type AuthStatusPayload = {
  needsSetup?: boolean;
};

/** The classic `/api/auth/user` answer. */
export type AuthUserPayload = {
  user?: AuthUser;
};

/** The onboarding-status answer both auth paths read after a session is established. */
export type OnboardingStatusPayload = {
  hasCompletedOnboarding?: boolean;
};

type ApiErrorPayload = {
  error?: string | { message?: unknown };
  message?: string;
};

/** Reads a JSON body without throwing on an HTML/empty answer (SPA fallbacks, proxies). */
export async function parseJsonSafely<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** Reads a string out of either envelope — `error: string` or `error: { code, message }`. */
export function resolveApiErrorMessage(payload: ApiErrorPayload | null, fallback: string): string {
  const structured = payload?.error;
  const message = typeof structured === 'string' ? structured : structured?.message;
  return (typeof message === 'string' && message) || payload?.message || fallback;
}
