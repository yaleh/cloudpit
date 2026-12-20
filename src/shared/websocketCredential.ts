/**
 * Which credential a browser WebSocket upgrade must present.
 *
 * Two modes authenticate a socket, and they select different credentials:
 *
 *  · Single-user — the legacy JWT rides in the query (`?token=…`), because a
 *    WebSocket handshake cannot carry an `Authorization` header. A page with no
 *    token must refuse to open a socket (the historical warning below).
 *  · Shared instance — the login mints no JWT at all. It sets an HttpOnly
 *    `cp_shared_session` cookie, which the browser attaches to this same-origin
 *    handshake by itself, plus a per-tab CSRF copy in sessionStorage. That copy
 *    is the one client-visible proof the cookie session exists, so its presence
 *    is the mode marker used here: no query credential is offered, and the
 *    single-user "no token" refusal must not fire.
 *
 * The chat and shell/voice URL builders share this one decision rather than each
 * re-deriving "do I have a token". It is a leaf: it imports only the CSRF reader
 * and the platform flag, so any socket consumer may reach it without closing a
 * module cycle.
 */
import { getSharedInstanceCsrfToken } from '@/shared/authToken';
import { IS_PLATFORM } from '@/shared/utils';

/**
 * Whether THIS tab holds a live shared-instance browser session.
 *
 * The cookie itself is never readable here; the CSRF copy is stored only when a
 * shared-instance login (or same-tab reload of one) succeeded. Unreachable
 * sessionStorage reads as "no cookie session", which keeps the single-user path.
 */
export const hasSharedInstanceCookieSession = (): boolean => getSharedInstanceCsrfToken() !== null;

/**
 * The chat `/ws` URL for the credential mode, or `null` when single-user has no
 * JWT to present.
 *
 * `cookieAuth` is the application assembly point's server-probed mode
 * (`AuthContext.sharedInstance`), so a page that knows it is on a shared instance
 * does not have to infer it from storage again. The token is carried verbatim on
 * the single-user path: the server, never the client clock, decides whether it is
 * still good.
 */
export const buildChatWebSocketUrl = (token: string | null, cookieAuth: boolean): string | null => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (IS_PLATFORM) return `${protocol}//${window.location.host}/ws`; // Platform mode: same domain as the page (goes through proxy)
  if (cookieAuth) return `${protocol}//${window.location.host}/ws`; // Shared instance: cookie-authenticated same-origin upgrade
  if (!token) return null;
  return `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`; // OSS mode: same host:port that served the page
};
