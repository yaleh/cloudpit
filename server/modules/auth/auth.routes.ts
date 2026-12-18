import express from 'express';
import type { RequestHandler } from 'express';

import { AUTH_CLIENT_CLOCK_LOCALS_KEY, normalizeAuthClientClock } from './auth-request-log.service.js';
import type { createAuthService } from './auth.service.js';
import type { createSharedInstanceAuth } from './auth.middleware.js';
import type { Principal } from './shared-instance/contract.js';
import type { createAccountService } from './shared-instance/accounts.js';
import type { createSessionService } from './shared-instance/sessions.js';
import { SHARED_SESSION_COOKIE, clearSessionCookie, parseCookies } from './shared-instance/sessions.js';
import type { createTokenService } from './shared-instance/tokens.js';

type AuthenticatedRequest = express.Request & { user?: unknown };
type SharedInstanceRequest = express.Request & {
  sharedInstancePrincipal?: Principal;
  sharedInstanceCsrf?: string | null;
};

/**
 * Creates the Auth transport adapter. Handlers only parse request data and
 * delegate authentication behavior to the injected application service.
 */
export function createAuthRouter(
  service: ReturnType<typeof createAuthService>,
  authenticateToken: RequestHandler,
): express.Router {
  const router = express.Router();

  router.get('/status', (_req, res, next) => {
    try {
      res.json(service.getStatus());
    } catch (error) {
      next(error);
    }
  });

  router.post('/register', async (req, res, next) => {
    try {
      const body = req.body as { username?: unknown; password?: unknown };
      res.json(await service.register(body.username, body.password));
    } catch (error) {
      next(error);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const body = req.body as { username?: unknown; password?: unknown; clientClock?: unknown };
      // The login is the one request that carries no credential, so it doubles as
      // the carrier for the client's account of why its last session ended. The
      // report is published for the request logger to print; it is NOT read by the
      // authentication decision, which stays username + password and nothing else.
      const clientClock = normalizeAuthClientClock(body.clientClock);
      if (clientClock) {
        res.locals[AUTH_CLIENT_CLOCK_LOCALS_KEY] = clientClock;
      }
      res.json(await service.login(body.username, body.password));
    } catch (error) {
      next(error);
    }
  });

  router.get('/user', authenticateToken, (req, res) => {
    res.json(service.getCurrentUser((req as AuthenticatedRequest).user));
  });

  router.post('/refresh', authenticateToken, (req, res) => {
    res.json(service.refreshSession((req as AuthenticatedRequest).user));
  });

  router.post('/logout', authenticateToken, (_req, res) => {
    res.json(service.logout());
  });

  return router;
}

/** The shared-instance composition the router needs; all are the testable services. */
type SharedInstanceRouterDependencies = {
  accounts: ReturnType<typeof createAccountService>;
  sessions: ReturnType<typeof createSessionService>;
  tokens: ReturnType<typeof createTokenService>;
  auth: ReturnType<typeof createSharedInstanceAuth>;
};

/**
 * Shared-instance auth/account routes (GOAL-067 / MU-03).
 *
 * Every mutating route sits behind `authenticate` + `requireCsrf`, so a cookie
 * request without the CSRF header is refused 403 before any account/token change.
 * These handlers are thin: the account and token services own the decisions, and a
 * thrown `AppError` reaches the app's existing error envelope.
 */
export function createSharedInstanceAuthRouter(dependencies: SharedInstanceRouterDependencies): express.Router {
  const { accounts, sessions, tokens, auth } = dependencies;
  const router = express.Router();
  const secure = process.env.NODE_ENV === 'production';

  /** Runs a handler and forwards a thrown AppError to the app error envelope. */
  const handle = (handler: (req: SharedInstanceRequest, res: express.Response) => Promise<unknown> | unknown): RequestHandler => {
    return (req, res, next) => {
      Promise.resolve()
        .then(() => handler(req as SharedInstanceRequest, res))
        .catch(next);
    };
  };

  router.post('/shared-instance/login', handle(async (req, res) => {
    const body = req.body as { username?: unknown; password?: unknown };
    const result = await sessions.login(body.username, body.password, { secure });
    if (result === null) {
      res.status(401).json({ success: false, error: { code: 'SHARED_INSTANCE_INVALID_CREDENTIALS', message: 'Invalid username or password' } });
      return;
    }
    res.setHeader('Set-Cookie', result.cookie);
    res.json({ success: true, user: result.account, role: result.principal.role, csrfToken: result.csrfToken });
  }));

  router.post('/shared-instance/logout', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    sessions.logout(parseCookies(req.headers.cookie)[SHARED_SESSION_COOKIE]);
    res.setHeader('Set-Cookie', clearSessionCookie({ secure }));
    res.json({ success: true });
  }));

  router.get('/shared-instance/session', auth.authenticate, handle((req, res) => {
    res.json({ success: true, principal: req.sharedInstancePrincipal });
  }));

  router.get('/shared-instance/accounts', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    res.json({ success: true, accounts: accounts.listAccounts(req.sharedInstancePrincipal) });
  }));

  router.post('/shared-instance/accounts', auth.authenticate, auth.requireCsrf, handle(async (req, res) => {
    const body = req.body as { username?: unknown; password?: unknown; role?: unknown };
    res.status(201).json({ success: true, account: await accounts.createAccount(req.sharedInstancePrincipal, body) });
  }));

  router.patch('/shared-instance/accounts/:userId/role', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    const changed = accounts.setRole(req.sharedInstancePrincipal, Number(req.params.userId), (req.body as { role?: unknown }).role);
    res.json({ success: changed });
  }));

  router.post('/shared-instance/accounts/:userId/status', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    const changed = accounts.setStatus(req.sharedInstancePrincipal, Number(req.params.userId), (req.body as { status?: unknown }).status);
    res.json({ success: changed });
  }));

  router.post('/shared-instance/tokens', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    const body = req.body as { userId?: unknown; kind?: unknown };
    const issued = tokens.issueToken(req.sharedInstancePrincipal, { userId: Number(body.userId), kind: body.kind as 'cli' | 'mcp' });
    res.status(201).json({ success: true, ...issued });
  }));

  router.get('/shared-instance/accounts/:userId/tokens', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    res.json({ success: true, tokens: tokens.listTokens(req.sharedInstancePrincipal, Number(req.params.userId)) });
  }));

  router.delete('/shared-instance/tokens/:tokenId', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    res.json({ success: tokens.revokeToken(req.sharedInstancePrincipal, Number(req.params.tokenId)) });
  }));

  return router;
}

