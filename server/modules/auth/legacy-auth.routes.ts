/**
 * Legacy JWT credential routes — the single-user escape hatch (ADR-008 §5).
 *
 * Split out of `auth.routes.ts` so that file stays inside its 260-line ceiling. In
 * multi-user mode the composition never calls {@link mountLegacyAuthCredentialRoutes},
 * so register/login/refresh/user/logout/password are not registered at all and answer
 * 404 rather than being decided per request. `SHARED_INSTANCE=0` keeps today's routes
 * byte-for-byte.
 */
import type express from 'express';
import type { RequestHandler } from 'express';

import { AUTH_CLIENT_CLOCK_LOCALS_KEY, normalizeAuthClientClock } from './auth-request-log.service.js';
import type { createAuthService } from './auth.service.js';

type AuthenticatedRequest = express.Request & { user?: unknown };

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

/**
 * Mounts the legacy JWT credential routes on `router`. Called only for the
 * single-user escape hatch; multi-user mode mounts `/status` alone, so these paths
 * answer 404 instead of being decided per request.
 */
export function mountLegacyAuthCredentialRoutes(
  router: express.Router,
  service: ReturnType<typeof createAuthService>,
  authenticateToken: RequestHandler,
  passwordChange: PasswordChangeHandler | null,
): void {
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
