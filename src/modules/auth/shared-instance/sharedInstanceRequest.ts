/**
 * The shared-instance request surface (GOAL-067 / MU-07).
 *
 * The server (MU-03 router) authenticates a browser with an HttpOnly cookie and
 * requires a CSRF token on unsafe methods. Everything here is React-free so the
 * Owner screen and the session hook share ONE reading of that contract: the paths,
 * the header rule and the body reader.
 *
 * A `null` CSRF token deliberately sends no header — the server's `requireCsrf`
 * then answers 403, which is the refusal the UI must surface rather than forge.
 */

/** The shared-instance auth surface, mounted under `/api` (MU-03 router, MU-04 mount). */
export const SHARED_INSTANCE_PATHS = {
  session: '/api/shared-instance/session',
  login: '/api/shared-instance/login',
  logout: '/api/shared-instance/logout',
  accounts: '/api/shared-instance/accounts',
  /** Self-service password change (any authenticated role; CSRF-guarded). */
  password: '/api/shared-instance/password',
} as const;

const SHARED_INSTANCE_CSRF_HEADER = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The headers a shared-instance request carries; unsafe methods carry the CSRF token. */
export function buildSharedInstanceHeaders(
  method: string | undefined,
  csrfToken: string | null | undefined,
): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const verb = (method ?? 'GET').toUpperCase();
  if (!SAFE_METHODS.has(verb) && typeof csrfToken === 'string' && csrfToken.length > 0) {
    headers[SHARED_INSTANCE_CSRF_HEADER] = csrfToken;
  }
  return headers;
}

/**
 * One shared-instance request. The session cookie is HttpOnly and ambient, so the
 * call is same-origin and the only client-held proof an unsafe method needs is the
 * CSRF token issued at login.
 */
export async function fetchSharedInstance(
  path: string,
  options: { method?: string; body?: unknown; csrfToken?: string | null } = {},
): Promise<Response> {
  const headers = buildSharedInstanceHeaders(options.method, options.csrfToken);
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  return fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'same-origin',
  });
}

/** Reads a JSON body without throwing on an HTML/empty answer (SPA fallbacks, proxies). */
export async function readSharedInstancePayload<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}
