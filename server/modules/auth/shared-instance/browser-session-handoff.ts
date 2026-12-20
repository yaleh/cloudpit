/**
 * Short-lived browser-session handoff for isolated headless MCP browsers
 * (gap-shared-instance-headless-browser-session).
 *
 * A user authors a grant from their own authenticated shared-instance session:
 * `issue()` derives the target account and role from the RESOLVED principal — the
 * request cannot name a user or a role — then stores only the ticket's SHA-256
 * hash. `exchange()` is the other half: a one-time ticket becomes an ordinary
 * shared-instance session cookie, minted by the SAME session service every login
 * uses, so REST and WebSocket resolution keep re-reading the live account
 * (status, session version, role) exactly as a normal cookie does. It is not a
 * second authorization path and cannot bypass the gate.
 *
 * FAIL CLOSED: a missing/expired/consumed/revoked ticket, an account that was
 * disabled, or a role/session-version change since issue all answer `null`. The
 * row is consumed with one conditional UPDATE, so a replay — including two
 * racing exchanges — can never mint a second cookie.
 *
 * Secrets: the plaintext ticket is returned once and never logged; no method here
 * writes a cookie or ticket value to a log.
 */

import { createHash, randomBytes } from 'node:crypto';

import { AppError } from '@/shared/utils.js';

import type { AccountService, PublicAccount } from './accounts.js';
import {
  sharedInstanceBrowserSessionGrantsDb,
  type BrowserSessionGrantStore,
} from './browser-session-grants.store.js';
import type { Principal } from './contract.js';
import { authorize } from './gate.js';
import type { LoginResult, SessionService } from './sessions.js';

/** A grant (the one-time ticket) is usable for at most fifteen minutes. */
export const BROWSER_SESSION_GRANT_TTL_MS = 15 * 60 * 1000;
/** The default cookie an exchange mints lives fifteen minutes: one observation run. */
export const BROWSER_SESSION_STANDARD_TTL_MS = 15 * 60 * 1000;
/**
 * The longest a remembered MCP browser session lives: seven days, the same
 * ordinary login lifetime. It is granted only when the approving user explicitly
 * ticks "remember this browser" on the device-authorization page.
 */
export const BROWSER_SESSION_REMEMBERED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The two lifetimes an approval may grant. No caller supplies milliseconds. */
export type BrowserSessionLifetime = 'standard' | 'remembered';

/** Maps a lifetime name to its fixed TTL; nothing outside this table sizes a session. */
export function browserSessionTtlMs(lifetime: BrowserSessionLifetime): number {
  return lifetime === 'remembered' ? BROWSER_SESSION_REMEMBERED_TTL_MS : BROWSER_SESSION_STANDARD_TTL_MS;
}
/**
 * The one-time ticket travels in this request header, never a URL query, argv or a
 * general environment variable: an intermediary access log cannot capture a header
 * the app never logs, while a query string leaks into every proxy log.
 */
export const BROWSER_SESSION_TICKET_HEADER = 'x-browser-session-ticket';

/** The one plaintext ticket a user writes to a private file and never re-displays. */
export type IssuedBrowserSessionGrant = {
  readonly grantId: number;
  readonly ticket: string;
  readonly role: PublicAccount['role'];
  readonly expiresAt: number;
};

export type BrowserSessionHandoff = ReturnType<typeof createBrowserSessionHandoff>;

/** The stored form: a ticket is never persisted, only its hash. */
export function hashBrowserSessionTicket(ticket: string): string {
  return createHash('sha256').update(ticket).digest('hex');
}

/**
 * Builds the handoff service over the shipped account/session services. `now`
 * and `grantTtlMs` are seams so a criterion can drive the one-time ticket's
 * expiry without waiting; production omits them. The exchanged session lifetime
 * is a named tier, never millisecond input, so no caller can size a cookie
 * outside the standard/remembered pair.
 */
export function createBrowserSessionHandoff(dependencies: {
  accounts: AccountService;
  sessions: SessionService;
  grants?: BrowserSessionGrantStore;
  now?: () => number;
  grantTtlMs?: number;
}) {
  const grants = dependencies.grants ?? sharedInstanceBrowserSessionGrantsDb;
  const now = dependencies.now ?? Date.now;
  const grantTtlMs = Math.min(dependencies.grantTtlMs ?? BROWSER_SESSION_GRANT_TTL_MS, BROWSER_SESSION_GRANT_TTL_MS);

  function requireAllowed(principal: unknown, operation: string): Principal {
    const decision = authorize(principal, { operation });
    if (!decision.allowed) {
      throw new AppError('Shared-instance handoff not allowed', {
        code: 'SHARED_INSTANCE_FORBIDDEN',
        statusCode: 403,
        details: { reason: decision.reason },
      });
    }
    return principal as Principal;
  }

  return {
    /**
     * Issues a grant for the caller's OWN account. Any request body is ignored: the
     * userId and role come from the live principal, so another account or a higher
     * role cannot be named. `lifetime` is the approving user's explicit choice and
     * is persisted on the grant row; the exchange below reads it from there.
     */
    issue(principalValue: unknown, options: { lifetime?: BrowserSessionLifetime } = {}): IssuedBrowserSessionGrant {
      const principal = requireAllowed(principalValue, 'browserSession.handoff-issue');
      const account = dependencies.accounts.getAccount(Number(principal.userId));
      if (account === null || account.status !== 'active') {
        throw new AppError('No active account for handoff', {
          code: 'SHARED_INSTANCE_UNAUTHENTICATED',
          statusCode: 401,
        });
      }
      const lifetime = options.lifetime ?? 'standard';
      const ticket = randomBytes(32).toString('base64url');
      const createdAt = now();
      const expiresAt = createdAt + grantTtlMs;
      const grantId = grants.insert({
        userId: account.id,
        tokenHash: hashBrowserSessionTicket(ticket),
        role: account.role,
        sessionVersion: account.sessionVersion,
        sessionTtlMs: browserSessionTtlMs(lifetime),
        expiresAt,
        createdAt,
      });
      return { grantId, ticket, role: account.role, expiresAt };
    },

    /**
     * Exchanges a one-time ticket for an ordinary session whose lifetime was fixed
     * when the approving principal issued the grant. `null` is the single opaque
     * refusal: unknown, expired, replayed, revoked, disabled account, or a
     * role/session-version change since issue all look the same.
     */
    exchange(ticketValue: unknown, options: { secure: boolean }): LoginResult | null {
      if (typeof ticketValue !== 'string' || ticketValue.length === 0) return null;
      const row = grants.findByHash(hashBrowserSessionTicket(ticketValue));
      if (row === undefined) return null;
      if (row.revoked_at !== null || row.consumed_at !== null) return null;
      if (row.expires_at <= now()) return null;
      const account = dependencies.accounts.getAccount(row.user_id);
      if (account === null || account.status !== 'active') return null;
      if (account.role !== row.role || account.sessionVersion !== row.session_version) return null;
      // Single-use is decided by the database: only the winning UPDATE gets `true`.
      if (!grants.consume(row.id, now())) return null;
      // The stored value is read as one of exactly two tiers; a legacy or corrupt
      // row can never widen the cookie beyond the remembered ceiling.
      const ttlMs = row.session_ttl_ms === BROWSER_SESSION_REMEMBERED_TTL_MS
        ? BROWSER_SESSION_REMEMBERED_TTL_MS
        : BROWSER_SESSION_STANDARD_TTL_MS;
      return dependencies.sessions.issue(account, { secure: options.secure, ttlMs });
    },

    /** Revokes one of the caller's OWN grants; another user's id answers `false`. */
    revoke(principalValue: unknown, grantId: number): boolean {
      const principal = requireAllowed(principalValue, 'browserSession.handoff-revoke');
      if (!Number.isInteger(grantId) || grantId <= 0) return false;
      const row = grants.findById(grantId);
      if (row === undefined || row.user_id !== Number(principal.userId)) return false;
      return grants.revoke(grantId, now());
    },

    /** The row id's live state, for a criterion/audit; null when unknown. */
    inspect(grantId: number) {
      return grants.findById(grantId) ?? null;
    },
  };
}
