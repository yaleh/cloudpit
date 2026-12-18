/**
 * AC (MU-03, GOAL-067 / AC-532): CLI and MCP tokens bind to a concrete Principal.
 *
 * A token is an opaque random secret whose only stored form is a SHA-256 hash. This
 * criterion pins that binding against a real `access_tokens` table:
 *
 *   · a CLI token and an MCP token each resolve to the issuing account's id and
 *     role, with `authMethod: 'token'` and the row id as `tokenId`;
 *   · the raw secret is never stored (only its hash and a display prefix);
 *   · a missing, empty or forged token resolves to null;
 *   · a revoked token, a disabled account and a role change are read LIVE, so the
 *     next resolution reflects them;
 *   · only an Owner may mint or revoke a token.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-token-binding-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { accessTokensDb, closeConnection, getConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { createAccountService } = await import('../shared-instance/accounts.js');
const { createTokenService, hashToken } = await import('../shared-instance/tokens.js');

const accountService = createAccountService({ accounts: userDb });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });

const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };

let writerId = 0;
let readerId = 0;

after(async () => {
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

test('setup: owner, writer and reader accounts exist', async () => {
  await accountService.createAccount(OWNER, { username: 'owner', password: 'owner-password', role: 'owner' });
  writerId = (await accountService.createAccount(OWNER, { username: 'writer', password: 'writer-password', role: 'writer' })).id;
  readerId = (await accountService.createAccount(OWNER, { username: 'reader', password: 'reader-password', role: 'reader' })).id;
  assert.ok(writerId > 0);
  assert.ok(readerId > 0);
});

test('a CLI token resolves to the issuing account id and role', () => {
  const issued = tokenService.issueToken(OWNER, { userId: writerId, kind: 'cli' });
  const resolved = tokenService.resolve(issued.token);
  assert.notEqual(resolved, null);
  assert.deepEqual(resolved?.principal, {
    userId: String(writerId),
    role: 'writer',
    authMethod: 'token',
    tokenId: String(issued.tokenId),
  });
});

test('an MCP token resolves to the same account identity', () => {
  const issued = tokenService.issueToken(OWNER, { userId: readerId, kind: 'mcp' });
  const resolved = tokenService.resolve(issued.token);
  assert.equal(resolved?.principal.userId, String(readerId));
  assert.equal(resolved?.principal.role, 'reader');
  assert.equal(resolved?.principal.authMethod, 'token');
  assert.equal(resolved?.row.kind, 'mcp');
});

test('only the token hash is stored, never the raw secret', () => {
  const issued = tokenService.issueToken(OWNER, { userId: readerId, kind: 'cli' });
  const row = getConnection()
    .prepare('SELECT token_hash, token_prefix, kind FROM access_tokens WHERE id = ?')
    .get(issued.tokenId) as { token_hash: string; token_prefix: string; kind: string };
  assert.notEqual(row.token_hash, issued.token);
  assert.equal(row.token_hash, hashToken(issued.token));
  assert.equal(row.kind, 'cli');
  assert.ok(issued.token.startsWith(row.token_prefix));
});

test('missing and forged tokens are refused', () => {
  assert.equal(tokenService.resolve(undefined), null);
  assert.equal(tokenService.resolve(''), null);
  assert.equal(tokenService.resolve('forged-token-that-was-never-issued'), null);
});

test('a revoked token is refused on its next use', () => {
  const issued = tokenService.issueToken(OWNER, { userId: readerId, kind: 'cli' });
  assert.notEqual(tokenService.resolve(issued.token), null);
  assert.equal(tokenService.revokeToken(OWNER, issued.tokenId), true);
  assert.equal(tokenService.resolve(issued.token), null);
});

test('role changes and disabling are read live by the token', () => {
  const issued = tokenService.issueToken(OWNER, { userId: writerId, kind: 'mcp' });
  assert.equal(tokenService.resolve(issued.token)?.principal.role, 'writer');

  accountService.setRole(OWNER, writerId, 'reader');
  assert.equal(tokenService.resolve(issued.token)?.principal.role, 'reader', 'a downgrade applies immediately');

  accountService.setStatus(OWNER, writerId, 'disabled');
  assert.equal(tokenService.resolve(issued.token), null, 'a disabled account denies its token');

  accountService.setStatus(OWNER, writerId, 'active');
  assert.notEqual(tokenService.resolve(issued.token), null, 're-enabling restores the still-valid token');
});

test('a non-owner cannot mint or revoke tokens', () => {
  const writerPrincipal = { userId: String(writerId), role: 'writer' as const, authMethod: 'session' as const };
  assert.throws(
    () => tokenService.issueToken(writerPrincipal, { userId: writerId, kind: 'cli' }),
    /Owner role required/,
  );
  const issued = tokenService.issueToken(OWNER, { userId: readerId, kind: 'cli' });
  assert.throws(() => tokenService.revokeToken(writerPrincipal, issued.tokenId), /Owner role required/);
});
