/**
 * Stateless browser sessions for shared-instance mode (GOAL-067 / MU-03).
 *
 * A session is a signed, HttpOnly, SameSite=Strict cookie carrying the user id, the
 * account's current `session_version` and a CSRF secret. The signature is an
 * HMAC-SHA256 over the base64url payload, so a client cannot mint or edit one.
 * Every resolution re-reads the account (status, version, role) through the account
 * service, which is what makes a logout / disable / downgrade take effect on the
 * next request without server-side session state.
 *
 * CSRF: the token is the `csrf` claim, returned to the client once at login and
 * required in `X-CSRF-Token` on unsafe methods. Only cookie-authenticated requests
 * need it; a CLI/MCP bearer token is not ambient and cannot be forged cross-site.
 *
 * The WebSocket upgrade authorizer lives here too: it is the same two proofs
 * (session cookie or bearer token) resolved before the upgrade, so a revoked
 * identity is refused at the handshake rather than after a frame.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { publicAccount } from './accounts.js';
import type { AccountService, PublicAccount } from './accounts.js';
import type { Principal } from './contract.js';
import type { TokenService } from './tokens.js';

const SESSION_COOKIE = 'cp_shared_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The cookie name every adapter must read. */
export const SHARED_SESSION_COOKIE = SESSION_COOKIE;

/** The header a browser write request must carry. */
export const SHARED_CSRF_HEADER = 'x-csrf-token';

/** The claims a session cookie carries. */
export type SessionClaims = {
  readonly userId: number;
  readonly version: number;
  readonly csrf: string;
  readonly iat: number;
  readonly exp: number;
};

/** A resolved browser session. */
export type ResolvedSession = {
  readonly principal: Principal;
  readonly account: PublicAccount;
  readonly claims: SessionClaims;
};

function encode(buffer: Buffer): string {
  return buffer.toString('base64url');
}

function signature(payload: string, secret: string): string {
  return encode(createHmac('sha256', secret).update(payload).digest());
}

/** Signs the claims into `<payload>.<hmac>`; the value is the HttpOnly cookie payload. */
export function signSession(claims: SessionClaims, secret: string): string {
  const payload = encode(Buffer.from(JSON.stringify(claims), 'utf8'));
  return `${payload}.${signature(payload, secret)}`;
}

/** Verifies the HMAC and expiry; any malformed or tampered value resolves to null. */
export function verifySession(raw: string | undefined, secret: string, now = Date.now()): SessionClaims | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const [payload, provided] = raw.split('.');
  if (payload === undefined || provided === undefined) return null;
  const expected = Buffer.from(signature(payload, secret), 'base64url');
  const given = Buffer.from(provided, 'base64url');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const record = parsed as Partial<SessionClaims>;
  if (
    typeof record.userId !== 'number'
    || typeof record.version !== 'number'
    || typeof record.csrf !== 'string'
    || typeof record.iat !== 'number'
    || typeof record.exp !== 'number'
    || record.exp <= now
  ) {
    return null;
  }
  return record as SessionClaims;
}

/** Parses a Cookie header into a name→value map (first occurrence wins). */
export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (name.length === 0 || name in cookies) continue;
    cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

/** Builds the Set-Cookie value; `Secure` is added only in production. */
export function buildSessionCookie(raw: string, options: { secure: boolean; maxAgeSeconds?: number }): string {
  const maxAge = options.maxAgeSeconds ?? Math.floor(SESSION_TTL_MS / 1000);
  const attributes = ['Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
  if (options.secure) attributes.push('Secure');
  return `${SESSION_COOKIE}=${raw}; ${attributes.join('; ')}`;
}

/** Builds the Set-Cookie value that clears the session. */
export function clearSessionCookie(options: { secure: boolean }): string {
  const attributes = ['Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (options.secure) attributes.push('Secure');
  return `${SESSION_COOKIE}=; ${attributes.join('; ')}`;
}

/** Constant-time string comparison; a length mismatch is still compared. */
export function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export type LoginResult = {
  readonly account: PublicAccount;
  readonly principal: Principal;
  readonly csrfToken: string;
  readonly cookie: string;
  readonly expiresAt: number;
};

/** The issuance half of the session service: re-signs a browser after any identity change. */
export type SessionIssuer = (
  account: PublicAccount,
  options: { secure: boolean; ttlMs?: number },
) => LoginResult;

export type SessionService = ReturnType<typeof createSessionService>;

/** Browser-session issuance and resolution over the account service. */
export function createSessionService(dependencies: {
  accounts: AccountService;
  secret: string;
  now?: () => number;
}) {
  const { accounts, secret } = dependencies;
  const now = dependencies.now ?? Date.now;

  function principalFor(account: PublicAccount): Principal {
    return { userId: String(account.id), role: account.role, authMethod: 'session' };
  }

  /**
   * Mints a session for an already-resolved account. Shared by login and by a
   * password change (which re-signs the current browser after the version bump).
   * `ttlMs` is the caller's lifetime override (the handoff exchange mints a shorter
   * ordinary cookie); omitted it is the shipped seven-day browser session.
   */
  function issue(account: PublicAccount, options: { secure: boolean; ttlMs?: number }): LoginResult {
    const issuedAt = now();
    const ttlMs = options.ttlMs ?? SESSION_TTL_MS;
    const claims: SessionClaims = {
      userId: account.id,
      version: account.sessionVersion,
      csrf: encode(randomBytes(32)),
      iat: issuedAt,
      exp: issuedAt + ttlMs,
    };
    return {
      account,
      principal: principalFor(account),
      csrfToken: claims.csrf,
      cookie: buildSessionCookie(signSession(claims, secret), {
        secure: options.secure,
        maxAgeSeconds: Math.floor(ttlMs / 1000),
      }),
      expiresAt: claims.exp,
    };
  }

  return {
    issue,

    /** Verifies credentials and mints a session; null is the single opaque login failure. */
    async login(username: unknown, password: unknown, options: { secure: boolean }): Promise<LoginResult | null> {
      const account = await accounts.authenticate(username, password);
      return account === null ? null : issue(publicAccount(account), options);
    },

    /** Resolves a cookie value against the LIVE account (status/version/role). */
    resolve(rawCookie: string | undefined): ResolvedSession | null {
      const claims = verifySession(rawCookie, secret, now());
      if (claims === null) return null;
      const account = accounts.getAccount(claims.userId);
      if (account === null || account.status !== 'active' || account.sessionVersion !== claims.version) return null;
      return { principal: principalFor(account), account, claims };
    },

    /** Invalidates every outstanding cookie for the session's user. */
    logout(rawCookie: string | undefined): boolean {
      const session = this.resolve(rawCookie);
      if (session !== null) accounts.revokeSessions(session.account.id);
      return true;
    },
  };
}

/** A WebSocket upgrade authorizer: the same two proofs, resolved before upgrade. */
export function createWebSocketAuthorizer(dependencies: {
  sessions: SessionService;
  tokens: TokenService;
}): (headers: { cookie?: string; authorization?: string }) => Principal | null {
  const { sessions, tokens } = dependencies;
  return (headers) => {
    const session = sessions.resolve(parseCookies(headers.cookie)[SHARED_SESSION_COOKIE]);
    if (session !== null) return session.principal;
    const header = headers.authorization;
    const raw = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : undefined;
    return tokens.resolve(raw)?.principal ?? null;
  };
}
