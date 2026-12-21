import express from 'express';
import type { RequestHandler } from 'express';

import { AUTH_CLIENT_CLOCK_LOCALS_KEY, normalizeAuthClientClock } from './auth-request-log.service.js';
import type { createAuthService } from './auth.service.js';
import type { createSharedInstanceAuth } from './auth.middleware.js';
import type { Principal } from './shared-instance/contract.js';
import type { createAccountService } from './shared-instance/accounts.js';
import type { PasswordChangeService } from './shared-instance/password-change.service.js';
import type { createSessionService } from './shared-instance/sessions.js';
import { buildSessionBootstrap } from './shared-instance/session-bootstrap.js';
import { SHARED_SESSION_COOKIE, clearSessionCookie, parseCookies } from './shared-instance/sessions.js';
import type { createTokenService } from './shared-instance/tokens.js';
import { createSharedInstanceBrowserSessionRouter } from './shared-instance-browser-session.routes.js';
import type { BrowserSessionHandoff } from './shared-instance/browser-session-handoff.js';
import type { BrowserSessionDeviceFlow } from './shared-instance/browser-session-device-flow.js';

type AuthenticatedRequest = express.Request & { user?: unknown };
type SharedInstanceRequest = express.Request & {
  sharedInstancePrincipal?: Principal;
  sharedInstanceCsrf?: string | null;
};

/**
 * The single-user password-change use case, injected by the composition root. It
 * is null in shared-instance mode, where the shared router owns password changes
 * and this route must not exist — the decision is NOT read from the environment
 * inside the handler.
 */
export type PasswordChangeHandler = (
  user: unknown,
  currentPassword: unknown,
  newPassword: unknown,
) => Promise<{ success: true; token: string }>;

/** How the legacy JWT router is mounted for the resolved instance mode. */
export type AuthRouterOptions = {
  /**
   * Whether the legacy JWT credential routes are mounted at all.
   *
   * ADR-008 §5 makes the legacy flow an escape hatch for `SHARED_INSTANCE=0` only:
   * in multi-user mode it must not exist as a second authorization path. The shared
   * composition therefore passes `false`, leaving only `/status` (a reading, never a
   * credential) mounted. Defaults to `true` so the single-user escape hatch keeps
   * today's routes byte-for-byte.
   */
  mountLegacyCredentialRoutes?: boolean;
};

/**
 * Creates the Auth transport adapter. Handlers only parse request data and
 * delegate authentication behavior to the injected application service.
 */
export function createAuthRouter(
  service: ReturnType<typeof createAuthService>,
  authenticateToken: RequestHandler,
  passwordChange: PasswordChangeHandler | null = null,
  options: AuthRouterOptions = {},
): express.Router {
  const router = express.Router();
  const mountLegacyCredentialRoutes = options.mountLegacyCredentialRoutes !== false;

  // `/status` answers counts/flags, never a credential, so it stays mounted in
  // both modes (the single-user client reads it to decide whether to show setup).
  router.get('/status', (_req, res, next) => {
    try {
      res.json(service.getStatus());
    } catch (error) {
      next(error);
    }
  });

  // Escape hatch only: in multi-user mode these paths are not registered at all,
  // so they answer 404 instead of being decided per request. This is the mount
  // decision, not a runtime environment read.
  if (mountLegacyCredentialRoutes) {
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

    // Mounted only when the composition root injects the use case: shared-instance
    // mode passes null, so this path is absent (404) rather than decided per request.
    if (passwordChange !== null) {
      router.post('/password', authenticateToken, async (req, res, next) => {
        try {
          const body = req.body as { currentPassword?: unknown; newPassword?: unknown };
          res.json(await passwordChange(
            (req as AuthenticatedRequest).user,
            body.currentPassword,
            body.newPassword,
          ));
        } catch (error) {
          next(error);
        }
      });
    }
  }

  return router;
}

/** The shared-instance composition the router needs; all are the testable services. */
type SharedInstanceRouterDependencies = {
  accounts: ReturnType<typeof createAccountService>;
  sessions: ReturnType<typeof createSessionService>;
  tokens: ReturnType<typeof createTokenService>;
  auth: ReturnType<typeof createSharedInstanceAuth>;
  /**
   * The short-lived browser-session handoff. Any authenticated role may issue a grant
   * for its OWN account; the exchange is the only route that proves identity by a
   * one-time ticket instead of a cookie/token. Injected by the shared-instance
   * composition; absent only in a bare identity-surface harness, which then has no
   * handoff routes at all rather than a differently-decided one.
   */
  browserSession?: BrowserSessionHandoff;
  /** The server-mediated device authorizer mounted beside the handoff when present. */
  browserSessionDeviceFlow?: BrowserSessionDeviceFlow;
  /**
   * Injected by the composition root; when absent the two password routes are not
   * mounted, so a test can build the older identity surface without them.
   */
  passwordChange?: PasswordChangeService;
  /**
   * The GitHub identity sub-router (login/bind/link/unlink), injected by the
   * composition root. Absent when GitHub OAuth is not configured, so the rest of
   * the identity surface is unaffected.
   */
  githubRoutes?: express.Router;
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
  const { accounts, sessions, tokens, auth, browserSession, browserSessionDeviceFlow, passwordChange, githubRoutes } = dependencies;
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
    const principal = req.sharedInstancePrincipal as Principal;
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildSessionBootstrap(principal, req.sharedInstanceCsrf ?? null, accounts.getAccount(Number(principal.userId))));
  }));

  // ── short-lived browser-session handoff (gap-shared-instance-headless-browser-session) ──
  // Mounted only when the composition injects the handoff; a bare identity-surface harness
  // has no handoff routes at all rather than a differently-decided one.
  if (browserSession !== undefined) {
    router.use(createSharedInstanceBrowserSessionRouter({ browserSession, deviceFlow: browserSessionDeviceFlow, auth, secure }));
  }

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

  if (passwordChange !== undefined) {
    // Any authenticated role (Reader included) may change its OWN password; the
    // use case authorizes an Owner reset through the same gate table.
    router.post('/shared-instance/password', auth.authenticate, auth.requireCsrf, handle(async (req, res) => {
      const body = req.body as { currentPassword?: unknown; newPassword?: unknown };
      const result = await passwordChange.changeOwn(
        req.sharedInstancePrincipal as Principal,
        body.currentPassword,
        body.newPassword,
        { secure },
      );
      res.setHeader('Set-Cookie', result.cookie);
      res.json({ success: true, user: result.account, role: result.role, csrfToken: result.csrfToken });
    }));

    router.post('/shared-instance/accounts/:userId/password', auth.authenticate, auth.requireCsrf, handle(async (req, res) => {
      const body = req.body as { newPassword?: unknown };
      const result = await passwordChange.resetByOwner(
        req.sharedInstancePrincipal as Principal,
        Number(req.params.userId),
        body.newPassword,
      );
      res.json({ success: true, changed: result.changed });
    }));
  }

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

  // The GitHub identity routes carry their own per-route guards.
  if (githubRoutes !== undefined) {
    router.use(githubRoutes);
  }

  return router;
}

