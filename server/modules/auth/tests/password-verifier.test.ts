/**
 * The composite password verifier (PW-01): bcrypt legacy + scrypt, read-only.
 *
 * The incident this pins: a single-user install stores a bcrypt (`$2b$`) row,
 * and switching it to `SHARED_INSTANCE=1` locked the Owner out because the
 * shared-instance verifier accepted ONLY `scrypt$...`. These arms pin the
 * dispatcher directly (bcrypt verifies and reports a rehash; scrypt verifies
 * without one; wrong passwords and unknown prefixes are never valid) and pin the
 * read-only property through a real account service over a write-counting store.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import { createAccountService } from '../shared-instance/accounts.js';
import type { AccountRecord, AccountStore } from '../shared-instance/accounts.js';
import { createPasswordVerifier, scryptPasswordHasher } from '../password/index.js';

const require = createRequire(import.meta.url);
const bcrypt = require('bcrypt') as {
  hash(password: string, saltRounds: number): Promise<string>;
  compare(password: string, passwordHash: string): Promise<boolean>;
};

const PASSWORD = 'correct horse battery staple';

function legacyPort() {
  return { compare: (password: string, stored: string) => bcrypt.compare(password, stored) };
}

test('a bcrypt $2b$ digest verifies and reports a legacy rehash', async () => {
  const stored = await bcrypt.hash(PASSWORD, 10);
  assert.match(stored, /^\$2[aby]\$/, 'precondition: bcrypt really produced a $2a/$2b/$2y digest');

  const verifier = createPasswordVerifier({ legacy: legacyPort() });
  assert.deepEqual(await verifier.verify(PASSWORD, stored), { valid: true, needsRehash: true });
});

test('a scrypt digest verifies without a rehash', async () => {
  const stored = await scryptPasswordHasher.hash(PASSWORD);
  assert.match(stored, /^scrypt\$/, 'precondition: the write path produces the scrypt format');

  const verifier = createPasswordVerifier({ legacy: legacyPort() });
  assert.deepEqual(await verifier.verify(PASSWORD, stored), { valid: true, needsRehash: false });
});

test('a wrong password is never valid, for either format', async () => {
  const verifier = createPasswordVerifier({ legacy: legacyPort() });
  const bcryptDigest = await bcrypt.hash(PASSWORD, 10);
  const scryptDigest = await scryptPasswordHasher.hash(PASSWORD);

  assert.equal((await verifier.verify('wrong password', bcryptDigest)).valid, false);
  assert.equal((await verifier.verify('wrong password', scryptDigest)).valid, false);
});

test('an unknown prefix is never valid, and a bcrypt digest with no legacy port fails closed', async () => {
  const noLegacy = createPasswordVerifier();
  assert.deepEqual(await noLegacy.verify(PASSWORD, 'argon2id$v=19$m=65536'), { valid: false, needsRehash: false });
  assert.deepEqual(await noLegacy.verify(PASSWORD, 'not-a-hash'), { valid: false, needsRehash: false });

  // No injected port means no bcrypt verification — the safe default, never `true`.
  assert.equal((await noLegacy.verify(PASSWORD, await bcrypt.hash(PASSWORD, 10))).valid, false);
});

test('authentication is read-only: a write-counting store sees zero writes', async () => {
  const record: AccountRecord = {
    id: 7,
    username: 'owner',
    password_hash: await bcrypt.hash(PASSWORD, 10),
    role: 'owner',
    status: 'active',
    session_version: 0,
  };
  const writes: string[] = [];
  const accounts: AccountStore = {
    findAccountByUsername: (username) => (username === record.username ? record : undefined),
    findAccountById: (id) => (id === record.id ? record : undefined),
    listAccounts: () => [record],
    createAccount: (input) => {
      writes.push('create');
      return { ...record, username: input.username, password_hash: input.passwordHash, role: input.role };
    },
    updateAccountRole: () => {
      writes.push('updateAccountRole');
      return true;
    },
    updateAccountStatus: () => {
      writes.push('updateAccountStatus');
      return true;
    },
    bumpSessionVersion: () => {
      writes.push('bumpSessionVersion');
      return 1;
    },
  };

  const service = createAccountService({ accounts, verifier: createPasswordVerifier({ legacy: legacyPort() }) });

  // A successful bcrypt login and a failed one must both leave the store untouched.
  const authenticated = await service.authenticate('owner', PASSWORD);
  assert.equal(authenticated?.id, 7);
  assert.equal(await service.authenticate('owner', 'wrong password'), null);
  assert.deepEqual(writes, [], 'verification must never write to the store (no rehash, no last-login bump)');
});
