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
 * returns the services it built so the ONE account/session/token view can also
 * back the WebSocket gate (GOAL-067 / MU-05) — and so a criterion can create the
 * bootstrap accounts without a second production instance.
 */

import { createRequire } from 'node:module';

import type { Express } from 'express';

import { accessTokensDb, githubIdentitiesDb, userDb } from '@/modules/database/index.js';

import { createSharedInstanceAuth } from './auth.middleware.js';
import { createSharedInstanceAuthRouter } from './auth.routes.js';
import type { BcryptAdapter } from './auth.module.js';
import { createPasswordVerifier } from './password/index.js';
import { createAccountService } from './shared-instance/accounts.js';
import { createBrowserSessionHandoff } from './shared-instance/browser-session-handoff.js';
import { createBrowserSessionDeviceFlow } from './shared-instance/browser-session-device-flow.js';
import { createAccountCredentials } from './shared-instance/credentials.js';
import { createGithubOAuthService, createGithubUpstream } from './shared-instance/github-auth.js';
import { createGithubOAuthConfigSource } from './shared-instance/github-oauth-config.js';
import { createSharedInstanceGithubRouter } from './shared-instance/github-routes.js';
import { isSharedInstanceEnabled } from './shared-instance/mode.js';
import { createPasswordChangeService } from './shared-instance/password-change.service.js';
import { provisionOwnerCommand } from './shared-instance/preflight.js';
import { createRestGate } from './shared-instance/rest-gate.js';
import { createSessionService } from './shared-instance/sessions.js';
import { createTokenService } from './shared-instance/tokens.js';

// bcrypt ships no TypeScript declarations here; the composition root narrows the
// same CJS surface `auth.module.ts` injects as the legacy verifier port.
const require = createRequire(import.meta.url);
const bcrypt = require('bcrypt') as BcryptAdapter;

/**
 * The composite password verifier production runs on: new writes stay scrypt,
 * and a pre-existing bcrypt row (a single-user install switched to shared mode)
 * keeps logging in. Verification is read-only — no automatic rehash.
 */
function createProductionPasswordVerifier() {
  return createPasswordVerifier({
    legacy: { compare: (password, passwordHash) => bcrypt.compare(password, passwordHash) },
  });
}

/** The services the mounted surface runs on. */
export type SharedInstanceRestWiring = {
  readonly accounts: ReturnType<typeof createAccountService>;
  readonly sessions: ReturnType<typeof createSessionService>;
  readonly tokens: ReturnType<typeof createTokenService>;
  readonly passwordChange: ReturnType<typeof createPasswordChangeService>;
  readonly github: ReturnType<typeof createGithubOAuthService>;
  /** The one-time browser-session grant issuer/exchanger the MCP handoff drives. */
  readonly browserSession: ReturnType<typeof createBrowserSessionHandoff>;
  /** The server-mediated device authorizer the runner polls; same grant issuer. */
  readonly browserSessionDeviceFlow: ReturnType<typeof createBrowserSessionDeviceFlow>;
  readonly githubOAuthConfig: ReturnType<typeof createGithubOAuthConfigSource>;
  /** The secret the Lax bind proof is signed with (shared with the session service). */
  readonly sessionSecret: string;
};

/**
 * The stable code a boot without an explicit shared-instance secret carries.
 *
 * The token is present in the operator-facing message (not only as an error
 * property) so a spawned server's stderr and an in-process assertion read the
 * same thing.
 */
export const SHARED_INSTANCE_SESSION_SECRET_MISSING = 'SHARED_INSTANCE_SESSION_SECRET_MISSING';

/**
 * Resolves the multi-user secret from its explicit variable only.
 *
 * ADR-008 §3: the cookie/browser-session key must be independent of the legacy
 * single-user JWT key, so a leaked JWT cannot forge shared sessions and turning
 * multi-user off cannot rotate the shared secret out from under anything. Only
 * `SHARED_INSTANCE_SESSION_SECRET` is read; there is no JWT fallback.
 *
 * A secret alone cannot boot an unprovisioned instance, so the refusal names the
 * Owner-provisioning command as well: the two preconditions are reported as one
 * remedy. Throwing here (composition time) is what keeps the port from binding.
 *
 * @throws an Error whose `code` and message both carry
 *   {@link SHARED_INSTANCE_SESSION_SECRET_MISSING} when the variable is unset or
 *   whitespace-only.
 */
export function resolveSharedInstanceSessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.SHARED_INSTANCE_SESSION_SECRET;
  if (typeof secret === 'string' && secret.trim() !== '') return secret;

  const error = new Error(
    `[ERROR] ${SHARED_INSTANCE_SESSION_SECRET_MISSING}: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.\n`
    + 'The legacy JWT key is never a fallback for the multi-user cookie/browser-session key (ADR-008 §3),\n'
    + 'so this process will neither build its session services nor bind its port without one. Generate it,\n'
    + 'set it in the server environment, and start again:\n'
    + '  openssl rand -hex 32\n'
    + '  SHARED_INSTANCE_SESSION_SECRET=<the 64-hex output from the previous command>\n'
    + 'A secret alone cannot boot an unprovisioned instance: the database also needs at least one active\n'
    + 'Owner account, created out of band with:\n'
    + `  ${provisionOwnerCommand()}\n`
    + 'A single-user install that does not want multi-user mode can start with SHARED_INSTANCE=0.',
  );
  (error as Error & { code?: string }).code = SHARED_INSTANCE_SESSION_SECRET_MISSING;
  throw error;
}

/**
 * Builds the account/session/token services for shared-instance mode.
 *
 * The composition root calls this ONCE and hands the same wiring to the REST
 * mount and the WebSocket composition (GOAL-067 / MU-05). One instance matters:
 * `accounts` holds the live-connection registry a revocation closes, so a second
 * account view built for the socket would leave an Owner's disable/revoke
 * reaching only the HTTP side.
 *
 * @returns the wiring, or null when the install is single-user.
 */
export function createSharedInstanceServices(): SharedInstanceRestWiring | null {
  if (!isSharedInstanceEnabled()) return null;

  const verifier = createProductionPasswordVerifier();
  const accounts = createAccountService({ accounts: userDb, verifier });
  const credentials = createAccountCredentials({ accounts, store: userDb, verifier });
  const sessionSecret = resolveSharedInstanceSessionSecret();
  const sessions = createSessionService({ accounts, secret: sessionSecret });
  const tokens = createTokenService({ tokens: accessTokensDb, accounts });
  const passwordChange = createPasswordChangeService({ credentials, sessions, accounts });
  const browserSession = createBrowserSessionHandoff({ accounts, sessions });
  const browserSessionDeviceFlow = createBrowserSessionDeviceFlow({ accounts, handoff: browserSession });
  // The Owner-editable document (settings → env → none) is re-read on every OAuth
  // start/callback, so a Web save is effective in this process without a restart.
  const githubOAuthConfig = createGithubOAuthConfigSource();
  const github = createGithubOAuthService({
    identities: githubIdentitiesDb,
    accounts,
    configSource: () => githubOAuthConfig.effective(),
    upstreamFactory: createGithubUpstream,
  });
  return {
    accounts,
    sessions,
    tokens,
    passwordChange,
    github,
    browserSession,
    browserSessionDeviceFlow,
    githubOAuthConfig,
    sessionSecret,
  };
}

/**
 * Mounts the shared-instance REST surface when the mode is enabled.
 *
 * The wiring is RETURNED (not just built) because the composition root hands the
 * same services to the WebSocket composition: `accounts` owns the live-connection
 * registry a disable/revoke closes, so a second account view would leave an
 * Owner's action reaching only the HTTP side.
 *
 * @returns the wiring, or null when the install is single-user (nothing mounted).
 */
export function mountSharedInstanceRestGate(app: Express): SharedInstanceRestWiring | null {
  const resolved = createSharedInstanceServices();
  if (resolved === null) return null;

  const auth = createSharedInstanceAuth({ sessions: resolved.sessions, tokens: resolved.tokens });
  const { accounts, sessions, tokens, passwordChange, github, browserSession, browserSessionDeviceFlow, githubOAuthConfig, sessionSecret } = resolved;
  const githubRoutes = createSharedInstanceGithubRouter({
    github,
    sessions,
    auth,
    oauthConfig: githubOAuthConfig,
    bindProofSecret: sessionSecret,
    requireOwner: accounts.requireOwner,
  });

  app.use(
    '/api',
    createSharedInstanceAuthRouter({ accounts, sessions, tokens, auth, passwordChange, browserSession, browserSessionDeviceFlow, githubRoutes }),
    createRestGate({ auth }),
  );

  return resolved;
}
