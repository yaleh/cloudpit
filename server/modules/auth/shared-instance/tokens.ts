/**
 * CLI/MCP token binding (GOAL-067 / MU-03).
 *
 * A CLI or MCP client proves identity with an opaque random token. Only its
 * SHA-256 hash is stored (the `access_tokens` table), so a database read cannot
 * replay it. Resolution reads the account LIVE, which is what makes a revocation
 * or downgrade take effect on the token's next use with no restart.
 *
 * Browser sessions live in `sessions.ts`; both resolve to the same `Principal`
 * the shared-instance gate consumes.
 */

import { createHash, randomBytes } from 'node:crypto';

import { AppError } from '@/shared/utils.js';

import type { AccountRole, AccountService, PublicAccount } from './accounts.js';
import type { Principal } from './contract.js';

const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/** A stored token row; `token_hash` is the only secret-shaped value and never leaves here. */
export type TokenRow = {
  id: number;
  user_id: number;
  kind: string;
  token_hash: string;
  token_prefix: string;
  name: string | null;
  grant_id: number | null;
  scopes: string;
  resource: string;
  expires_at: string;
  created_at: string | null;
  last_used: string | null;
  revoked_at: string | null;
};

/** The token persistence port (the `access_tokens` table). */
export type TokenStore = {
  insert(input: {
    userId: number;
    tokenHash: string;
    tokenPrefix: string;
    name: string | null;
    scopes: string;
    expiresAt: string;
    createdAt: string;
    kind?: string;
    resource?: string;
    grantId?: number | null;
  }): number;
  findById(id: number): TokenRow | undefined;
  findByHash(tokenHash: string): TokenRow | undefined;
  revoke(id: number, revokedAt: string): boolean;
  listByUser(userId: number, kind?: string): TokenRow[];
};

export type TokenKind = 'cli' | 'mcp';

export type IssuedToken = {
  readonly token: string;
  readonly tokenId: number;
  readonly userId: number;
  readonly role: AccountRole;
  readonly kind: TokenKind;
};

export type ResolvedToken = {
  readonly principal: Principal;
  readonly account: PublicAccount;
  readonly row: TokenRow;
};

export type PublicToken = Omit<TokenRow, 'token_hash'>;

/** The stored form of a CLI/MCP token: SHA-256 hex, never the raw secret. */
export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export type TokenService = ReturnType<typeof createTokenService>;

/** CLI/MCP token issuance, resolution and revocation. */
export function createTokenService(dependencies: {
  tokens: TokenStore;
  accounts: AccountService;
  now?: () => number;
}) {
  const { tokens, accounts } = dependencies;
  const now = dependencies.now ?? Date.now;

  function principalFor(account: PublicAccount, tokenId: number): Principal {
    return { userId: String(account.id), role: account.role, authMethod: 'token', tokenId: String(tokenId) };
  }

  return {
    /** Owner mints a token for an account; the raw secret is returned once. */
    issueToken(actor: unknown, input: { userId: number; kind: TokenKind }): IssuedToken {
      accounts.requireOwner(actor, 'accounts.create');
      if (input.kind !== 'cli' && input.kind !== 'mcp') {
        throw new AppError('kind must be cli or mcp', { code: 'SHARED_INSTANCE_TOKEN_KIND_INVALID', statusCode: 400 });
      }
      const account = accounts.getAccount(input.userId);
      if (account === null || account.status !== 'active') {
        throw new AppError('No active account for token', { code: 'SHARED_INSTANCE_ACCOUNT_NOT_FOUND', statusCode: 404 });
      }
      const raw = randomBytes(32).toString('base64url');
      const issuedAt = now();
      const tokenId = tokens.insert({
        userId: account.id,
        tokenHash: hashToken(raw),
        tokenPrefix: raw.slice(0, 12),
        name: input.kind,
        scopes: '',
        expiresAt: new Date(issuedAt + TOKEN_TTL_MS).toISOString(),
        createdAt: new Date(issuedAt).toISOString(),
        kind: input.kind,
      });
      return { token: raw, tokenId, userId: account.id, role: account.role, kind: input.kind };
    },

    /**
     * Resolves a raw token to a Principal against the live account. A revoked
     * token, an expired one, an unknown hash or a disabled account is null.
     */
    resolve(raw: unknown): ResolvedToken | null {
      if (typeof raw !== 'string' || raw.length === 0) return null;
      const row = tokens.findByHash(hashToken(raw));
      if (row === undefined || row.revoked_at !== null) return null;
      if (Date.parse(row.expires_at) <= now()) return null;
      const account = accounts.getAccount(row.user_id);
      if (account === null || account.status !== 'active') return null;
      return { principal: principalFor(account, row.id), account, row };
    },

    /** Owner revokes a token; a live connection bound to it is closed. */
    revokeToken(actor: unknown, tokenId: number): boolean {
      accounts.requireOwner(actor, 'accounts.revoke');
      const row = tokens.findById(tokenId);
      if (row === undefined) return false;
      const revoked = tokens.revoke(tokenId, new Date(now()).toISOString());
      if (revoked) accounts.notifyTokenRevoked(row.user_id);
      return revoked;
    },

    /** Owner lists an account's tokens (hash projected away). */
    listTokens(actor: unknown, userId: number): PublicToken[] {
      accounts.requireOwner(actor, 'accounts.list');
      return tokens.listByUser(userId).map((row) => {
        const { token_hash: _tokenHash, ...rest } = row;
        return rest;
      });
    },
  };
}
