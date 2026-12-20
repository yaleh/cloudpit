/**
 * The shared-instance GitHub identity routes (login start/callback, bind, link,
 * unlink), mounted alongside the existing shared-instance identity router.
 *
 * Access is per route, not per mount: the `/api/shared-instance` mount itself is
 * `public` in the gate inventory because its own middleware proves identity, so
 * each handler states its own guard:
 *
 *   · login start + callback are anonymous — start mints a one-time attempt,
 *     callback redeems it; the state is the CSRF proof for the anonymous step;
 *   · bind start, link query and unlink require a local session; bind start and
 *     unlink are unsafe and additionally require CSRF;
 *   · unlink targets ONLY the caller's own account (there is no target parameter),
 *     so no role can rewrite another account's binding by editing the request.
 *
 * Every browser redirect lands on a fixed local SPA path (`/`) plus query flags —
 * never on a caller-supplied URL — and the only external redirect is the
 * config-derived GitHub authorize URL.
 */

import express from 'express';
import type { RequestHandler } from 'express';

import type { GithubOAuthService } from './github-auth.js';
import { SHARED_SESSION_COOKIE, parseCookies } from './sessions.js';
import type { createSessionService } from './sessions.js';

type GithubRequest = express.Request & { sharedInstancePrincipal?: { userId: string } };

/** The two session guards the identity router already owns; typed structurally so this
 * child directory never imports its parent (`auth.middleware.ts`) and closes a cycle. */
type AuthGuards = { authenticate: RequestHandler; requireCsrf: RequestHandler };

const SPA_ROOT = '/';
const ERROR_REDIRECT = (reason: string): string => `${SPA_ROOT}?github=error&reason=${encodeURIComponent(reason)}`;

export type GithubRouterDependencies = {
  github: GithubOAuthService;
  sessions: ReturnType<typeof createSessionService>;
  auth: AuthGuards;
};

/** Builds the GitHub identity router (paths are absolute under the `/api` mount). */
export function createSharedInstanceGithubRouter(dependencies: GithubRouterDependencies): express.Router {
  const { github, sessions, auth } = dependencies;
  const router = express.Router();
  const secure = process.env.NODE_ENV === 'production';

  const handle = (handler: (req: GithubRequest, res: express.Response) => Promise<unknown> | unknown): RequestHandler =>
    (req, res, next) => {
      Promise.resolve().then(() => handler(req as GithubRequest, res)).catch(next);
    };

  const userIdOf = (req: GithubRequest): number => Number(req.sharedInstancePrincipal?.userId);

  // Anonymous: begin a login. Unconfigured is a recoverable bounce, not a 500.
  router.get('/shared-instance/github/login/start', (_req, res) => {
    const url = github.startLogin();
    res.redirect(302, url ?? ERROR_REDIRECT('not_configured'));
  });

  // Anonymous: redeem one state. A bind also needs the SAME active local session.
  router.get('/shared-instance/github/callback', handle(async (req, res) => {
    const session = sessions.resolve(parseCookies(req.headers.cookie)[SHARED_SESSION_COOKIE]);
    const outcome = await github.callback({
      code: req.query.code,
      state: req.query.state,
      sessionUserId: session === null ? null : session.account.id,
    });
    if (outcome.kind === 'login') {
      res.setHeader('Set-Cookie', sessions.issue(outcome.account, { secure }).cookie);
      res.redirect(302, SPA_ROOT);
      return;
    }
    if (outcome.kind === 'bind') {
      res.redirect(302, `${SPA_ROOT}?github=connected`);
      return;
    }
    res.redirect(302, ERROR_REDIRECT(outcome.reason));
  }));

  // Authenticated + CSRF: start binding the CALLER's account.
  router.post('/shared-instance/github/bind/start', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    const url = github.startBind(userIdOf(req));
    if (url === null) {
      res.status(503).json({ success: false, error: { code: 'SHARED_INSTANCE_GITHUB_NOT_CONFIGURED', message: 'GitHub login is not configured' } });
      return;
    }
    res.json({ success: true, authorizationUrl: url });
  }));

  // Authenticated: the caller's own binding state.
  router.get('/shared-instance/github/link', auth.authenticate, handle((req, res) => {
    res.json({ success: true, ...github.linkStatus(userIdOf(req)) });
  }));

  // Authenticated + CSRF: remove the caller's own binding. No target id is read.
  router.post('/shared-instance/github/unlink', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    res.json({ success: github.unlink(userIdOf(req)) });
  }));

  return router;
}
