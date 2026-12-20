/**
 * The shared-instance browser-session handoff routes
 * (gap-shared-instance-headless-browser-session).
 *
 * Split from `auth.routes.ts` so that file stays inside its 260-line ceiling. The
 * routes are mounted by the shared-instance identity router (at `/api`) only when
 * the composition injects a handoff; see `shared-instance/browser-session-handoff.ts`
 * for the one-time-ticket rules.
 */

import express from 'express';
import type { RequestHandler } from 'express';

import type { createSharedInstanceAuth } from './auth.middleware.js';
import { BROWSER_SESSION_TICKET_HEADER } from './shared-instance/browser-session-handoff.js';
import type { BrowserSessionHandoff } from './shared-instance/browser-session-handoff.js';
import type { Principal } from './shared-instance/contract.js';

type SharedInstanceRequest = express.Request & { sharedInstancePrincipal?: Principal };

export type BrowserSessionRouteDependencies = {
  readonly browserSession: BrowserSessionHandoff;
  readonly auth: ReturnType<typeof createSharedInstanceAuth>;
  readonly secure: boolean;
};

export function createSharedInstanceBrowserSessionRouter(
  dependencies: BrowserSessionRouteDependencies,
): express.Router {
  const { browserSession, auth, secure } = dependencies;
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

  return router;
}
