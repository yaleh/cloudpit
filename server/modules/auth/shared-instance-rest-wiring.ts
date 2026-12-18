/**
 * Production composition for the shared-instance REST surface (GOAL-067 / MU-04).
 *
 * Shared-instance mode is opt-in (`shared-instance/mode.ts`): when it is off this
 * function mounts nothing and the single-user app keeps its existing JWT
 * middleware untouched. When it is on, it builds the account/session/token
 * services over the shipped SQLite stores and mounts, at `/api`:
 *
 *   · the shared-instance identity router (login/logout/session + Owner account
 *     management, which authorizes through the same gate), and
 *   · the REST authorization middleware, whose inventory and decisions live in
 *     `shared-instance/rest-gate.ts` / `rest-inventory.ts`.
 *
 * The identity router runs first: its own paths are the only `public` rows the
 * gate hands over, and every other `/api` request reaches the gate. The wiring
 * returns the services it built so a criterion can create the bootstrap accounts
 * without a second production instance.
 */

import type { Express } from 'express';

import { accessTokensDb, userDb } from '@/modules/database/index.js';

import { createSharedInstanceAuth, JWT_SECRET } from './auth.middleware.js';
import { createSharedInstanceAuthRouter } from './auth.routes.js';
import { createAccountService } from './shared-instance/accounts.js';
import { isSharedInstanceEnabled } from './shared-instance/mode.js';
import { createRestGate } from './shared-instance/rest-gate.js';
import { createSessionService } from './shared-instance/sessions.js';
import { createTokenService } from './shared-instance/tokens.js';

/** The services the mounted surface runs on. */
export type SharedInstanceRestWiring = {
  readonly accounts: ReturnType<typeof createAccountService>;
  readonly sessions: ReturnType<typeof createSessionService>;
  readonly tokens: ReturnType<typeof createTokenService>;
};

/**
 * Mounts the shared-instance REST surface when the mode is enabled.
 *
 * @returns the wiring, or null when the install is single-user (nothing mounted).
 */
export function mountSharedInstanceRestGate(app: Express): SharedInstanceRestWiring | null {
  if (!isSharedInstanceEnabled()) return null;

  const accounts = createAccountService({ accounts: userDb });
  const sessions = createSessionService({
    accounts,
    secret: process.env.SHARED_INSTANCE_SESSION_SECRET ?? JWT_SECRET,
  });
  const tokens = createTokenService({ tokens: accessTokensDb, accounts });
  const auth = createSharedInstanceAuth({ sessions, tokens });

  app.use(
    '/api',
    createSharedInstanceAuthRouter({ accounts, sessions, tokens, auth }),
    createRestGate({ auth }),
  );

  return { accounts, sessions, tokens };
}
