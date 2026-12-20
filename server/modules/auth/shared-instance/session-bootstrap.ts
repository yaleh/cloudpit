/**
 * The cookie-session bootstrap answer for `GET /api/shared-instance/session`
 * (gap-shared-instance-session-bootstrap-on-live-cookie).
 *
 * The session cookie is a stateless seven-day HMAC: nothing on the server expires it
 * on idle, so it stays valid when a tab loses the per-tab copies the client keeps in
 * `sessionStorage` (a second tab, a mobile tab evicted under memory pressure, a
 * reload). This reader turns the already-resolved principal into the SAME public
 * account and role the login answer carries, plus the CSRF token THIS session was
 * signed with, so a tab holding only the HttpOnly cookie can adopt the session
 * without asking for the password again.
 *
 * SAFETY. The token is attached only to a COOKIE session (`authMethod === 'session'`).
 * A bearer (CLI/MCP) caller gets the identity but never a CSRF secret: it needs none,
 * and handing one out would grant a token it is not entitled to. The cookie is
 * HttpOnly + SameSite=Strict, so a cross-site request cannot present it and a
 * cross-origin script cannot read this body; the CSRF token is not the credential an
 * XSS would lack (it already holds the same-origin cookie).
 */
import type { PublicAccount } from './accounts.js';
import type { Principal } from './contract.js';

/** The public answer a live cookie session bootstraps from. */
export type SessionBootstrap = {
  readonly success: true;
  readonly principal: Principal;
  readonly user: PublicAccount | null;
  readonly role: Principal['role'];
  /** Present only for a cookie session; absent for a bearer (CLI/MCP) caller. */
  readonly csrfToken?: string;
};

/**
 * Builds the bootstrap body from the resolved principal and the CSRF claim the
 * session cookie carries. A bearer caller passes `csrf = null`, so no token appears.
 */
export function buildSessionBootstrap(
  principal: Principal,
  csrf: string | null,
  account: PublicAccount | null,
): SessionBootstrap {
  const response: SessionBootstrap = { success: true, principal, user: account, role: principal.role };
  if (principal.authMethod !== 'session' || typeof csrf !== 'string' || csrf.length === 0) {
    return response;
  }
  return { ...response, csrfToken: csrf };
}
