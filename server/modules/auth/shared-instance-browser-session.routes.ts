/**
 * The shared-instance browser-session handoff routes
 * (gap-shared-instance-headless-browser-session, gap-shared-instance-mcp-device-flow).
 *
 * Split from `auth.routes.ts` so that file stays inside its 260-line ceiling. The
 * routes are mounted by the shared-instance identity router (at `/api`) only when
 * the composition injects a handoff; see `shared-instance/browser-session-handoff.ts`
 * for the one-time-ticket rules.
 *
 * The device-authorization routes are the server-mediated replacement for the
 * loopback ticket intake: `authorize` + `token` + `revoke` carry no ambient
 * authority (the device code is the credential), while `lookup` + `decision` are
 * ordinary authenticated + CSRF-guarded same-origin calls whose identity and role
 * come ONLY from the resolved principal. No route logs a code, ticket or cookie,
 * and every answer is `Cache-Control: no-store`.
 */

import express from 'express';
import type { RequestHandler } from 'express';

import { AppError } from '@/shared/utils.js';

import type { createSharedInstanceAuth } from './auth.middleware.js';
import { BROWSER_SESSION_TICKET_HEADER } from './shared-instance/browser-session-handoff.js';
import type { BrowserSessionHandoff } from './shared-instance/browser-session-handoff.js';
import type { BrowserSessionDeviceFlow } from './shared-instance/browser-session-device-flow.js';
import type { Principal } from './shared-instance/contract.js';

type SharedInstanceRequest = express.Request & { sharedInstancePrincipal?: Principal };

export type BrowserSessionRouteDependencies = {
  readonly browserSession: BrowserSessionHandoff;
  /** Present in the shipped composition; absent in a bare handoff-only harness. */
  readonly deviceFlow?: BrowserSessionDeviceFlow;
  readonly auth: ReturnType<typeof createSharedInstanceAuth>;
  readonly secure: boolean;
};

/** The stable client error names a poll answer maps to (OAuth device-flow letter). */
const POLL_ERRORS = {
  pending: 'authorization_pending',
  slow_down: 'slow_down',
  access_denied: 'access_denied',
  expired_token: 'expired_token',
  invalid_grant: 'invalid_grant',
} as const;

/** Rate limits key on the source address: a device start carries no identity. */
function sourceKey(req: express.Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export function createSharedInstanceBrowserSessionRouter(
  dependencies: BrowserSessionRouteDependencies,
): express.Router {
  const { browserSession, deviceFlow, auth, secure } = dependencies;
  const router = express.Router();

  const handle = (
    handler: (req: SharedInstanceRequest, res: express.Response) => Promise<unknown> | unknown,
  ): RequestHandler => (req, res, next) => {
    Promise.resolve()
      .then(() => handler(req as SharedInstanceRequest, res))
      .catch(next);
  };

  // Step 1: the user's OWN authenticated session mints a one-time grant. The request
  // body is ignored: the account and role come from the resolved principal.
  router.post('/shared-instance/browser-session/grant', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    const issued = browserSession.issue(req.sharedInstancePrincipal);
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ success: true, ...issued });
  }));

  // Step 2: the one-time ticket becomes an ordinary short-lived session cookie. This
  // route carries no ambient authority: the ticket is the credential, so it is public in
  // the REST inventory for the same reason login is. Every refusal is the same 401.
  router.post('/shared-instance/browser-session/exchange', handle((req, res) => {
    const header = req.headers[BROWSER_SESSION_TICKET_HEADER];
    const result = browserSession.exchange(typeof header === 'string' ? header : undefined, { secure });
    res.setHeader('Cache-Control', 'no-store');
    if (result === null) {
      res.status(401).json({
        success: false,
        error: { code: 'SHARED_INSTANCE_BROWSER_SESSION_REFUSED', message: 'Browser session authorization refused' },
      });
      return;
    }
    res.setHeader('Set-Cookie', result.cookie);
    res.json({
      success: true,
      user: result.account,
      role: result.principal.role,
      csrfToken: result.csrfToken,
      expiresAt: result.expiresAt,
    });
  }));

  // Explicit withdrawal of one of the caller's own unused grants.
  router.delete('/shared-instance/browser-session/grants/:grantId', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    res.json({ success: browserSession.revoke(req.sharedInstancePrincipal, Number(req.params.grantId)) });
  }));

  if (deviceFlow !== undefined) {
    // The runner starts ONE request for an exact origin/session + declared read-only
    // policy. Codes travel in the JSON body, never a URL; the response carries them once.
    router.post('/shared-instance/device/authorize', handle((req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const started = deviceFlow.start(body, sourceKey(req));
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({ success: true, ...started });
    }));

    // The user's signed-in browser reads what it is being asked to approve. A request
    // whose recorded origin disagrees with the browser's Origin header is refused
    // BEFORE any decision, so a copied user code cannot be approved from elsewhere.
    const sameOrigin = (req: SharedInstanceRequest, recorded: string): void => {
      const header = req.headers.origin;
      if (typeof header === 'string' && header.length > 0 && header !== recorded) {
        throw new AppError('Device authorization origin mismatch', {
          code: 'SHARED_INSTANCE_DEVICE_ORIGIN_MISMATCH',
          statusCode: 403,
        });
      }
    };

    router.post('/shared-instance/device/lookup', auth.authenticate, auth.requireCsrf, handle((req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const view = deviceFlow.lookup(req.sharedInstancePrincipal, body.userCode, sourceKey(req));
      sameOrigin(req, view.origin);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, request: view });
    }));

    router.post('/shared-instance/device/decision', auth.authenticate, auth.requireCsrf, handle((req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      // Read first: it proves the same-origin binding before an approval is written.
      sameOrigin(req, deviceFlow.lookup(req.sharedInstancePrincipal, body.userCode, sourceKey(req)).origin);
      const view = deviceFlow.decide(req.sharedInstancePrincipal, body, sourceKey(req));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, request: view });
    }));

    // The runner polls for the outcome. 400 + a stable code is the OAuth letter; the
    // approved answer carries the one-time ticket exactly once.
    router.post('/shared-instance/device/token', handle((req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = deviceFlow.poll(body.deviceCode);
      res.setHeader('Cache-Control', 'no-store');
      if (result.status === 'approved') {
        res.json({ success: true, ...result });
        return;
      }
      res.status(400).json({
        success: false,
        error: { code: POLL_ERRORS[result.status] },
        ...(result.status === 'pending' || result.status === 'slow_down'
          ? { interval: Math.ceil(result.intervalMs / 1000) }
          : {}),
      });
    }));

    // Runner-side cancellation: a request it no longer needs stops being approvable.
    router.post('/shared-instance/device/revoke', handle((req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const revoked = deviceFlow.revoke(body.deviceCode);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: revoked });
    }));
  }

  return router;
}
