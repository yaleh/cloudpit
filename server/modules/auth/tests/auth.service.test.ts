import assert from 'node:assert/strict';
import test from 'node:test';

import { AppError } from '@/shared/utils.js';

import { createAuthService } from '../auth.service.js';

type AuthDependencies = Parameters<typeof createAuthService>[0];

function createDependencies(overrides: Partial<AuthDependencies> = {}): AuthDependencies {
  return {
    users: {
      hasUsers: () => false,
      createUser: (username, passwordHash) => ({ id: 1, username, password_hash: passwordHash }),
      getUserByUsername: () => undefined,
      updateLastLogin: () => undefined,
      changePassword: () => ({ sessionVersion: 1 }),
    },
    transaction: {
      begin: () => undefined,
      commit: () => undefined,
      rollback: () => undefined,
    },
    hashPassword: async () => 'hashed-password',
    comparePassword: async () => false,
    generateToken: () => 'signed-token',
    ...overrides,
  };
}

test('register hashes credentials and commits through injected dependencies', async () => {
  const operations: string[] = [];
  const service = createAuthService(createDependencies({
    transaction: {
      begin: () => operations.push('begin'),
      commit: () => operations.push('commit'),
      rollback: () => operations.push('rollback'),
    },
    hashPassword: async (password) => {
      operations.push(`hash:${password}`);
      return 'hash';
    },
    users: {
      hasUsers: () => false,
      createUser: (username, passwordHash) => {
        operations.push(`create:${username}:${passwordHash}`);
        return { id: 1, username, password_hash: passwordHash };
      },
      getUserByUsername: () => undefined,
      updateLastLogin: (userId) => operations.push(`login:${userId}`),
      changePassword: (userId, passwordHash) => {
        operations.push(`password:${userId}:${passwordHash}`);
        return { sessionVersion: 1 };
      },
    },
  }));

  const result = await service.register('alice', 'secret12');

  assert.equal(result.token, 'signed-token');
  assert.deepEqual(operations, ['begin', 'hash:secret12', 'create:alice:hash', 'commit', 'login:1']);
});

test('login rejects an invalid password without issuing a token', async () => {
  let tokenIssued = false;
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => true,
      createUser: () => { throw new Error('unused'); },
      getUserByUsername: () => ({ id: 1, username: 'alice', password_hash: 'hash' }),
      updateLastLogin: () => undefined,
      changePassword: () => ({ sessionVersion: 1 }),
    },
    comparePassword: async () => false,
    generateToken: () => {
      tokenIssued = true;
      return 'token';
    },
  }));

  await assert.rejects(
    service.login('alice', 'wrong-password'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_INVALID_CREDENTIALS',
  );
  assert.equal(tokenIssued, false);
});

test('refreshSession issues a replacement token for the authenticated user', () => {
  let tokenUser: { id: number | bigint; username: string } | undefined;
  const service = createAuthService(createDependencies({
    generateToken: (user) => {
      tokenUser = user;
      return 'replacement-token';
    },
  }));

  const result = service.refreshSession({ id: 7, username: 'alice' });

  assert.deepEqual(result, { token: 'replacement-token' });
  assert.deepEqual(tokenUser, { id: 7, username: 'alice' });
});

test('single-user login accepts scrypt and legacy bcrypt rows, and register writes scrypt', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { createRequire } = await import('node:module');
  const os = await import('node:os');
  const path = await import('node:path');

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'auth-service-compat-'));
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  const { closeConnection, getConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
  await initializeDatabase();

  try {
    const { createPasswordVerifier, scryptPasswordHasher } = await import('../password/index.js');
    const require = createRequire(import.meta.url);
    const bcrypt = require('bcrypt') as {
      hash(password: string, saltRounds: number): Promise<string>;
      compare(password: string, stored: string): Promise<boolean>;
    };
    const verifier = createPasswordVerifier({
      legacy: { compare: (password, stored) => bcrypt.compare(password, stored) },
    });
    const service = createAuthService({
      users: {
        hasUsers: () => userDb.hasUsers(),
        createUser: (username, passwordHash) => userDb.createUser(username, passwordHash),
        getUserByUsername: (username) => userDb.getUserByUsername(username),
        updateLastLogin: (userId) => userDb.updateLastLogin(userId),
        changePassword: (userId, passwordHash) => userDb.changePassword(userId, passwordHash),
      },
      transaction: {
        begin: () => getConnection().prepare('BEGIN').run(),
        commit: () => getConnection().prepare('COMMIT').run(),
        rollback: () => getConnection().prepare('ROLLBACK').run(),
      },
      hashPassword: (password) => scryptPasswordHasher.hash(password),
      comparePassword: (password, passwordHash) => verifier.verify(password, passwordHash).then((result) => result.valid),
      generateToken: () => 'signed-token',
    });

    // register writes the scrypt format, and the row logs in through the composite verifier.
    const registered = await service.register('single-user', 'scrypt-password');
    assert.equal(registered.success, true);
    const scryptRow = getConnection()
      .prepare('SELECT password_hash FROM users WHERE username = ?')
      .get('single-user') as { password_hash: string };
    assert.match(scryptRow.password_hash, /^scrypt\$/, 'new registrations must store the scrypt format');

    const scryptLogin = await service.login('single-user', 'scrypt-password');
    assert.equal(scryptLogin.success, true);
    assert.equal(scryptLogin.user.username, 'single-user');

    // A pre-existing single-user bcrypt row keeps logging in after the change.
    const bcryptHash = await bcrypt.hash('bcrypt-password', 10);
    getConnection()
      .prepare("INSERT INTO users (username, password_hash, role, status, session_version) VALUES (?, ?, 'owner', 'active', 0)")
      .run('legacy-user', bcryptHash);
    const bcryptLogin = await service.login('legacy-user', 'bcrypt-password');
    assert.equal(bcryptLogin.success, true);
    assert.equal(bcryptLogin.user.username, 'legacy-user');
  } finally {
    closeConnection();
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
