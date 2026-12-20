/**
 * GitHub OAuth login/bind for shared-instance accounts.
 *
 * Phase 1 maps GitHub ONLY onto an existing, active local account: a callback
 * never creates a user, changes a role, or merges by GitHub username/email. The
 * local `users.id` stays the single authorization subject and the existing
 * session cookie / CSRF / role gate applies unchanged.
 *
 * State + PKCE, one short-lived attempt per authorization (the store owns the
 * atomic single consumption). The GitHub access token lives only in memory across
 * the exchange + `/user` read and is never persisted. HTTP is an injected port.
 */
import { createHash, randomBytes } from 'node:crypto';

import type { AccountService, PublicAccount } from './accounts.js';
/** The only identity provider implemented in phase 1. */
export const GITHUB_PROVIDER = 'github';
/** The two attempt purposes; an attempt outside this set is refused as `purpose`. */
export type GithubAttemptPurpose = 'login' | 'bind';
/** The identity fields this service reads; the repository row is structurally compatible. */
export type GithubIdentityRow = {
  readonly provider_subject: string;
  readonly user_id: number;
  readonly provider_username: string;
};
/** State and PKCE verifier entropy, and how long an attempt stays redeemable. */
const STATE_BYTES = 32;
const VERIFIER_BYTES = 48;
const ATTEMPT_TTL_MS = 10 * 60 * 1000;

export type GithubOAuthConfig = {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Absolute callback URL derived from the trusted public origin, never a request Host. */
  readonly callbackUrl: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly apiBaseUrl: string;
};
/** The GitHub user identity the callback needs; `subject` is the numeric id. */
export type GithubUser = { readonly subject: string; readonly username: string };
/** Injected GitHub HTTP: exchange a code (PKCE) and read the current user. */
export type GithubUpstream = {
  exchangeCode(input: { code: string; redirectUri: string; codeVerifier: string }): Promise<string | null>;
  fetchUser(accessToken: string): Promise<GithubUser | null>;
};

/** The narrow persistence port this service needs; `githubIdentitiesDb` implements it. */
export type GithubIdentityStore = {
  findByIdentity(provider: string, providerSubject: string): GithubIdentityRow | undefined;
  findForUser(provider: string, userId: number): GithubIdentityRow | undefined;
  createIdentity(input: { provider: string; providerSubject: string; userId: number; providerUsername: string }): GithubIdentityRow | null;
  deleteForUser(provider: string, userId: number): boolean;
  createAttempt(input: { stateHash: string; purpose: GithubAttemptPurpose; userId: number | null; pkceVerifier: string; expiresAt: string }): void;
  consumeAttempt(stateHash: string, nowIso: string): { purpose: string; user_id: number | null; pkce_verifier: string } | null;
  purgeAttempts(nowIso: string): number;
};

export type GithubErrorReason =
  | 'not_configured'
  | 'invalid_state'
  | 'purpose'
  | 'session_required'
  | 'session_mismatch'
  | 'exchange_failed'
  | 'upstream_failed'
  | 'not_linked'
  | 'account_inactive'
  | 'conflict';

export type GithubCallbackOutcome =
  | { kind: 'login'; account: PublicAccount }
  | { kind: 'bind'; account: PublicAccount; username: string }
  | { kind: 'error'; reason: GithubErrorReason };

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
const sha256Base64Url = (value: string): string => createHash('sha256').update(value).digest('base64url');
const randomToken = (bytes: number): string => randomBytes(bytes).toString('base64url');

/** Reads the GitHub OAuth config from the environment; null when any required value is absent. */
export function resolveGithubOAuthConfig(env: NodeJS.ProcessEnv = process.env): GithubOAuthConfig | null {
  const clientId = env.SHARED_INSTANCE_GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.SHARED_INSTANCE_GITHUB_CLIENT_SECRET?.trim();
  const origin = env.SHARED_INSTANCE_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '');
  if (!clientId || !clientSecret || !origin) return null;
  return {
    clientId,
    clientSecret,
    callbackUrl: `${origin}/api/shared-instance/github/callback`,
    authorizeUrl: env.SHARED_INSTANCE_GITHUB_AUTHORIZE_URL?.trim() || 'https://github.com/login/oauth/authorize',
    tokenUrl: env.SHARED_INSTANCE_GITHUB_TOKEN_URL?.trim() || 'https://github.com/login/oauth/access_token',
    apiBaseUrl: (env.SHARED_INSTANCE_GITHUB_API_BASE_URL?.trim() || 'https://api.github.com').replace(/\/+$/, ''),
  };
}

/** The production GitHub HTTP client; a criterion injects a fake instead. */
export function createGithubUpstream(config: GithubOAuthConfig): GithubUpstream {
  return {
    async exchangeCode({ code, redirectUri, codeVerifier }) {
      try {
        const response = await fetch(config.tokenUrl, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            code,
            redirect_uri: redirectUri,
            code_verifier: codeVerifier,
          }),
        });
        const body = (await response.json()) as { access_token?: unknown };
        return typeof body.access_token === 'string' && body.access_token.length > 0 ? body.access_token : null;
      } catch {
        return null;
      }
    },
    async fetchUser(accessToken) {
      try {
        const response = await fetch(`${config.apiBaseUrl}/user`, {
          headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${accessToken}`, 'User-Agent': 'cloudpit' },
        });
        const body = (await response.json()) as { id?: unknown; login?: unknown };
        if (typeof body.id !== 'number' && typeof body.id !== 'string') return null;
        if (typeof body.login !== 'string' || body.login.length === 0) return null;
        return { subject: String(body.id), username: body.login };
      } catch {
        return null;
      }
    },
  };
}

export type GithubOAuthService = ReturnType<typeof createGithubOAuthService>;

/** The login/bind application service over the identity store and the injected upstream. */
export function createGithubOAuthService(dependencies: {
  identities: GithubIdentityStore;
  accounts: AccountService;
  upstream: GithubUpstream;
  config: GithubOAuthConfig | null;
  now?: () => number;
  ttlMs?: number;
}) {
  const { identities, accounts, upstream, config } = dependencies;
  const now = dependencies.now ?? Date.now;
  const ttlMs = dependencies.ttlMs ?? ATTEMPT_TTL_MS;

  function authorizeUrl(state: string, challenge: string): string {
    if (config === null) throw new Error('GitHub OAuth is not configured');
    const url = new URL(config.authorizeUrl);
    url.searchParams.set('client_id', config.clientId);
    url.searchParams.set('redirect_uri', config.callbackUrl);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('scope', 'read:user');
    return url.toString();
  }

  function start(purpose: GithubAttemptPurpose, userId: number | null): string | null {
    if (config === null) return null;
    const state = randomToken(STATE_BYTES);
    const verifier = randomToken(VERIFIER_BYTES);
    identities.createAttempt({
      stateHash: sha256Hex(state),
      purpose,
      userId,
      pkceVerifier: verifier,
      expiresAt: new Date(now() + ttlMs).toISOString(),
    });
    return authorizeUrl(state, sha256Base64Url(verifier));
  }

  return {
    isConfigured(): boolean {
      return config !== null;
    },

    /** Starts an anonymous GitHub login attempt; the URL to redirect the browser to. */
    startLogin(): string | null {
      return start('login', null);
    },

    /** Starts a bind attempt for the authenticated local account. */
    startBind(userId: number): string | null {
      return start('bind', userId);
    },

    /** The account's current GitHub binding, for the Account settings surface. */
    linkStatus(userId: number): { linked: boolean; username: string | null } {
      const identity = identities.findForUser(GITHUB_PROVIDER, userId);
      return identity === undefined
        ? { linked: false, username: null }
        : { linked: true, username: identity.provider_username };
    },

    /** Removes the account's own GitHub binding; the caller's id decides the target. */
    unlink(userId: number): boolean {
      return identities.deleteForUser(GITHUB_PROVIDER, userId);
    },

    /** Deletes expired/consumed attempts; returns the number removed. */
    purgeExpired(): number {
      return identities.purgeAttempts(new Date(now()).toISOString());
    },

    /**
     * Redeems one callback. `sessionUserId` is the currently resolved local session,
     * used only for a bind (whose attempt must belong to that same active account).
     * Every refusal is an `error` outcome; nothing here creates a user or a session.
     */
    async callback(input: { code: unknown; state: unknown; sessionUserId: number | null }): Promise<GithubCallbackOutcome> {
      if (typeof input.state !== 'string' || input.state.length === 0) return { kind: 'error', reason: 'invalid_state' };
      const attempt = identities.consumeAttempt(sha256Hex(input.state), new Date(now()).toISOString());
      if (attempt === null) return { kind: 'error', reason: 'invalid_state' };
      if (attempt.purpose !== 'login' && attempt.purpose !== 'bind') return { kind: 'error', reason: 'purpose' };
      if (attempt.purpose === 'bind') {
        if (attempt.user_id === null) return { kind: 'error', reason: 'purpose' };
        if (input.sessionUserId === null) return { kind: 'error', reason: 'session_required' };
        if (input.sessionUserId !== attempt.user_id) return { kind: 'error', reason: 'session_mismatch' };
      }
      if (config === null) return { kind: 'error', reason: 'not_configured' };
      if (typeof input.code !== 'string' || input.code.length === 0) return { kind: 'error', reason: 'exchange_failed' };
      const token = await upstream.exchangeCode({
        code: input.code,
        redirectUri: config.callbackUrl,
        codeVerifier: attempt.pkce_verifier,
      });
      if (token === null) return { kind: 'error', reason: 'exchange_failed' };
      const githubUser = await upstream.fetchUser(token);
      if (githubUser === null) return { kind: 'error', reason: 'upstream_failed' };

      const bound = identities.findByIdentity(GITHUB_PROVIDER, githubUser.subject);
      if (attempt.purpose === 'login') {
        if (bound === undefined) return { kind: 'error', reason: 'not_linked' };
        const account = accounts.getAccount(bound.user_id);
        if (account === null || account.status !== 'active') return { kind: 'error', reason: 'account_inactive' };
        return { kind: 'login', account };
      }

      // Bind: the attempt's account is the target; the subject must belong to it or nobody.
      const bindUserId = attempt.user_id;
      if (bindUserId === null) return { kind: 'error', reason: 'purpose' };
      if (bound !== undefined && bound.user_id !== bindUserId) return { kind: 'error', reason: 'conflict' };
      const account = accounts.getAccount(bindUserId);
      if (account === null || account.status !== 'active') return { kind: 'error', reason: 'account_inactive' };
      const existing = identities.findForUser(GITHUB_PROVIDER, bindUserId);
      if (existing !== undefined && existing.provider_subject !== githubUser.subject) return { kind: 'error', reason: 'conflict' };
      const created = identities.createIdentity({
        provider: GITHUB_PROVIDER,
        providerSubject: githubUser.subject,
        userId: bindUserId,
        providerUsername: githubUser.username,
      });
      if (created === null && bound === undefined) return { kind: 'error', reason: 'conflict' };
      return { kind: 'bind', account, username: githubUser.username };
    },
  };
}
