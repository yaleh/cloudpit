/**
 * The shared-instance GitHub identity routes (login start/callback, bind, link,
 * unlink) plus the Owner's OAuth configuration GET/PUT, mounted alongside the
 * existing shared-instance identity router.
 *
 * Access is per route, not per mount: the `/api/shared-instance` mount itself is
 * `public` in the gate inventory because its own middleware proves identity, so
 * each handler states its own guard:
 *
 *   · login start + callback are anonymous — start mints a one-time attempt,
 *     callback redeems it; the state is the CSRF proof for the anonymous step;
 *   · bind start, link query and unlink require a local session; bind start and
 *     unlink are unsafe and additionally require CSRF;
 *   · the configuration GET/PUT additionally require the Owner capability
 *     (`settings.manage`) through the ONE account gate, and never echo the secret;
 *   · unlink targets ONLY the caller's own account (there is no target parameter),
 *     so no role can rewrite another account's binding by editing the request.
 *
 * Every browser redirect lands on a fixed local SPA path (`/`) plus query flags —
 * never on a caller-supplied URL — and the only external redirect is the
 * config-derived GitHub authorize URL.
 */

import express from 'express';
import type { RequestHandler } from 'express';

import {
  GITHUB_BIND_PROOF_COOKIE,
  GITHUB_BIND_PROOF_MAX_AGE_SECONDS,
  buildGithubBindProofCookie,
  clearGithubBindProofCookie,
  signGithubBindProof,
  verifyGithubBindProof,
} from './github-bind-proof.js';
import type { GithubBindProof, GithubOAuthService } from './github-auth.js';
import type { GithubOAuthConfigSource } from './github-oauth-config.js';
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
  /** The Owner-authorized configuration reading/writing (never returns the secret). */
  oauthConfig: GithubOAuthConfigSource;
  /** The secret the Lax bind proof is signed with (the session secret). */
  bindProofSecret: string;
  /** `accounts.requireOwner`; the GitHub router does not re-derive a role judgment. */
  requireOwner: (actor: unknown, operation: string) => void;
};

/** Builds the GitHub identity + configuration router (paths are absolute under `/api`). */
export function createSharedInstanceGithubRouter(dependencies: GithubRouterDependencies): express.Router {
  const { github, sessions, auth, oauthConfig, bindProofSecret, requireOwner } = dependencies;
  const router = express.Router();
  const secure = process.env.NODE_ENV === 'production';

  const handle = (handler: (req: GithubRequest, res: express.Response) => Promise<unknown> | unknown): RequestHandler =>
    (req, res, next) => {
      Promise.resolve().then(() => handler(req as GithubRequest, res)).catch(next);
    };

  const userIdOf = (req: GithubRequest): number => Number(req.sharedInstancePrincipal?.userId);

  const setCookies = (res: express.Response, values: string[]): void => {
    if (values.length > 0) res.setHeader('Set-Cookie', values);
  };

  // Anonymous: begin a login. Unconfigured is a recoverable bounce, not a 500.
  router.get('/shared-instance/github/login/start', (_req, res) => {
    const url = github.startLogin();
    res.redirect(302, url ?? ERROR_REDIRECT('not_configured'));
  });

  // Anonymous: redeem one state. A bind also needs the SAME active local session,
  // or — when GitHub's consent page makes the return cross-site and the Strict
  // session cookie is absent — the scoped Lax bind proof minted at bind start.
  router.get('/shared-instance/github/callback', handle(async (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const session = sessions.resolve(cookies[SHARED_SESSION_COOKIE]);
    const hadProofCookie = typeof cookies[GITHUB_BIND_PROOF_COOKIE] === 'string';
    const claims = verifyGithubBindProof(cookies[GITHUB_BIND_PROOF_COOKIE], bindProofSecret);
    const bindProof: GithubBindProof | null = claims === null
      ? null
      : { userId: claims.userId, stateHash: claims.stateHash };
    const clear = hadProofCookie ? [clearGithubBindProofCookie({ secure })] : [];
    const outcome = await github.callback({
      code: req.query.code,
      state: req.query.state,
      sessionUserId: session === null ? null : session.account.id,
      bindProof,
    });
    if (outcome.kind === 'login') {
      setCookies(res, [sessions.issue(outcome.account, { secure }).cookie, ...clear]);
      res.redirect(302, SPA_ROOT);
      return;
    }
    if (outcome.kind === 'bind') {
      setCookies(res, clear);
      res.redirect(302, `${SPA_ROOT}?github=connected`);
      return;
    }
    setCookies(res, clear);
    res.redirect(302, ERROR_REDIRECT(outcome.reason));
  }));

  // Authenticated + CSRF: start binding the CALLER's account, and mint the Lax proof.
  router.post('/shared-instance/github/bind/start', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    const started = github.startBindAttempt(userIdOf(req));
    if (started === null) {
      res.status(503).json({ success: false, error: { code: 'SHARED_INSTANCE_GITHUB_NOT_CONFIGURED', message: 'GitHub login is not configured' } });
      return;
    }
    const proof = signGithubBindProof({
      userId: userIdOf(req),
      stateHash: started.stateHash,
      exp: Date.now() + GITHUB_BIND_PROOF_MAX_AGE_SECONDS * 1000,
    }, bindProofSecret);
    setCookies(res, [buildGithubBindProofCookie(proof, { secure })]);
    res.json({ success: true, authorizationUrl: started.authorizationUrl });
  }));

  // Authenticated: the caller's own binding state, plus whether the flow is configured.
  router.get('/shared-instance/github/link', auth.authenticate, handle((req, res) => {
    const reading = oauthConfig.read();
    res.json({
      success: true,
      ...github.linkStatus(userIdOf(req)),
      configured: reading.configured,
      publicOrigin: reading.publicOrigin,
    });
  }));

  // Authenticated + CSRF: remove the caller's own binding. No target id is read.
  router.post('/shared-instance/github/unlink', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    res.json({ success: github.unlink(userIdOf(req)) });
  }));

  // Owner-only: read the configuration. Never contains the client secret.
  router.get('/shared-instance/github/config', auth.authenticate, handle((req, res) => {
    requireOwner(req.sharedInstancePrincipal, 'settings.manage');
    res.json({ success: true, config: oauthConfig.read() });
  }));

  // Owner-only + CSRF: save the configuration; effective on the next OAuth start.
  router.put('/shared-instance/github/config', auth.authenticate, auth.requireCsrf, handle((req, res) => {
    requireOwner(req.sharedInstancePrincipal, 'settings.manage');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const config = oauthConfig.write({
      clientId: body.clientId,
      publicOrigin: body.publicOrigin,
      clientSecret: body.clientSecret,
      expectedVersion: body.expectedVersion,
    });
    res.json({ success: true, config });
  }));

  return router;
}
