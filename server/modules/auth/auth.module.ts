import { createRequire } from 'node:module';

import { getConnection, userDb } from '@/modules/database/index.js';

import { authenticateToken, generateToken } from './auth.middleware.js';
import { createAuthRouter } from './auth.routes.js';
import { createAuthService } from './auth.service.js';
import { createCredentialVerifier } from './credential-verifier.js';
import { createPasswordVerifier, scryptPasswordHasher } from './password/index.js';
import { isSharedInstanceEnabled } from './shared-instance/mode.js';

/** The narrow slice of the CJS `bcrypt` surface the composition root injects as the legacy port. */
export type BcryptAdapter = {
  compare(password: string, passwordHash: string): Promise<boolean>;
};

// bcrypt does not ship TypeScript declarations in this project, so the
// composition root narrows its CommonJS runtime surface before injecting it.
const require = createRequire(import.meta.url);
const bcrypt = require('bcrypt') as BcryptAdapter;
const databaseConnection = getConnection();

// ONE composite verifier: new registrations write scrypt, and login accepts a
// pre-existing bcrypt row through the legacy port (no auto-upgrade — verify is
// read-only). The shared-instance composition builds the same verifier.
const passwordVerifier = createPasswordVerifier({
  legacy: { compare: (password, passwordHash) => bcrypt.compare(password, passwordHash) },
});

const authService = createAuthService({
  users: {
    hasUsers: () => userDb.hasUsers(),
    createUser: (username, passwordHash) => userDb.createUser(username, passwordHash),
    getUserByUsername: (username) => userDb.getUserByUsername(username),
    updateLastLogin: (userId) => userDb.updateLastLogin(userId),
    changePassword: (userId, passwordHash) => userDb.changePassword(userId, passwordHash),
  },
  transaction: {
    begin: () => databaseConnection.prepare('BEGIN').run(),
    commit: () => databaseConnection.prepare('COMMIT').run(),
    rollback: () => databaseConnection.prepare('ROLLBACK').run(),
  },
  hashPassword: (password) => scryptPasswordHasher.hash(password),
  comparePassword: (password, passwordHash) => passwordVerifier.verify(password, passwordHash).then((result) => result.valid),
  generateToken,
});

/**
 * Auth router assembled for the server entrypoint.
 *
 * In shared-instance mode the shared router owns password changes and this
 * single-user route must not exist, so the composition root injects `null`
 * instead of letting the handler decide from the environment.
 */
export const authRoutes = createAuthRouter(
  authService,
  authenticateToken,
  isSharedInstanceEnabled()
    ? null
    : (user, currentPassword, newPassword) => authService.changePassword(user, currentPassword, newPassword),
);

/**
 * The non-throwing credential check over THIS module's `authService`. Consumers:
 * `server/index.ts`, which injects it into the OAuth consent mount (AC-268) so
 * the consent page's password POST verifies through the same
 * `authService.login` path every other login uses.
 */
export const credentialVerifier = createCredentialVerifier(authService);
