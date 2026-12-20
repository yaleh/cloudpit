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

/** A grant is usable for at most fifteen minutes. */
export const BROWSER_SESSION_GRANT_TTL_MS = 15 * 60 * 1000;
/** The ordinary cookie an exchange mints lives fifteen minutes, not seven days. */
export const BROWSER_SESSION_COOKIE_TTL_MS = 15 * 60 * 1000;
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
 * Builds the handoff service over the shipped account/session services. `now`,
 * `grantTtlMs` and `sessionTtlMs` are seams so a criterion can drive expiry
 * without waiting; production omits them.
 */
export function createBrowserSessionHandoff(dependencies: {
  accounts: AccountService;
  sessions: SessionService;
  grants?: BrowserSessionGrantStore;
  now?: () => number;
  grantTtlMs?: number;
  sessionTtlMs?: number;
}) {
  const grants = dependencies.grants ?? sharedInstanceBrowserSessionGrantsDb;
  const now = dependencies.now ?? Date.now;
  const grantTtlMs = Math.min(dependencies.grantTtlMs ?? BROWSER_SESSION_GRANT_TTL_MS, BROWSER_SESSION_GRANT_TTL_MS);
  const sessionTtlMs = Math.min(dependencies.sessionTtlMs ?? BROWSER_SESSION_COOKIE_TTL_MS, BROWSER_SESSION_COOKIE_TTL_MS);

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
     * role cannot be named.
     */
    issue(principalValue: unknown): IssuedBrowserSessionGrant {
      const principal = requireAllowed(principalValue, 'browserSession.handoff-issue');
      const account = dependencies.accounts.getAccount(Number(principal.userId));
      if (account === null || account.status !== 'active') {
        throw new AppError('No active account for handoff', {
          code: 'SHARED_INSTANCE_UNAUTHENTICATED',
          statusCode: 401,
        });
      }
      const ticket = randomBytes(32).toString('base64url');
      const createdAt = now();
      const expiresAt = createdAt + grantTtlMs;
      const grantId = grants.insert({
        userId: account.id,
        tokenHash: hashBrowserSessionTicket(ticket),
        role: account.role,
        sessionVersion: account.sessionVersion,
        expiresAt,
        createdAt,
      });
      return { grantId, ticket, role: account.role, expiresAt };
    },

    /**
     * Exchanges a one-time ticket for a short-lived ordinary session. `null` is the
     * single opaque refusal: unknown, expired, replayed, revoked, disabled account,
     * or a role/session-version change since issue all look the same.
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
      return dependencies.sessions.issue(account, { secure: options.secure, ttlMs: sessionTtlMs });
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
