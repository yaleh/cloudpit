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
 *
 * CONFIG IS RE-READ PER CALL. A caller passes either a static `config`/`upstream`
 * pair (the original test seam) or a `configSource`/`upstreamFactory` pair (the
 * Owner-editable document): the latter is consulted on every start/callback, so a
 * save in the Web UI is effective on the NEXT authorization without a restart.
 */

import { createHash, randomBytes } from 'node:crypto';

import type { AccountService, PublicAccount } from './accounts.js';
import type { GithubOAuthConfig, GithubUpstream } from './github-oauth-config.js';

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

export type { GithubOAuthConfig, GithubUpstream, GithubUser } from './github-oauth-config.js';
export { createGithubUpstream, resolveGithubOAuthConfig } from './github-oauth-config.js';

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

/** A bind proof the callback may accept when the Strict session cookie is absent. */
export type GithubBindProof = { readonly userId: number; readonly stateHash: string };

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
const sha256Base64Url = (value: string): string => createHash('sha256').update(value).digest('base64url');
const randomToken = (bytes: number): string => randomBytes(bytes).toString('base64url');
const STUB_UPSTREAM: GithubUpstream = { exchangeCode: async () => null, fetchUser: async () => null };

export type GithubOAuthService = ReturnType<typeof createGithubOAuthService>;

/** The login/bind application service over the identity store and the injected upstream. */
export function createGithubOAuthService(dependencies: {
  identities: GithubIdentityStore;
  accounts: AccountService;
  /** Static seam: used when no `configSource` is supplied. */
  upstream?: GithubUpstream;
  config?: GithubOAuthConfig | null;
  /** Re-read seam: consulted on every start/callback so a save is effective immediately. */
  configSource?: () => GithubOAuthConfig | null;
  upstreamFactory?: (config: GithubOAuthConfig) => GithubUpstream;
  now?: () => number;
  ttlMs?: number;
}) {
  const { identities, accounts } = dependencies;
  const now = dependencies.now ?? Date.now;
  const ttlMs = dependencies.ttlMs ?? ATTEMPT_TTL_MS;

  const currentConfig = (): GithubOAuthConfig | null =>
    dependencies.configSource !== undefined ? dependencies.configSource() : dependencies.config ?? null;
  const currentUpstream = (config: GithubOAuthConfig): GithubUpstream =>
    dependencies.upstreamFactory !== undefined
      ? dependencies.upstreamFactory(config)
      : dependencies.upstream ?? STUB_UPSTREAM;

  function authorizeUrl(config: GithubOAuthConfig, state: string, challenge: string): string {
    const url = new URL(config.authorizeUrl);
    url.searchParams.set('client_id', config.clientId);
    url.searchParams.set('redirect_uri', config.callbackUrl);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('scope', 'read:user');
    return url.toString();
  }

  function start(purpose: GithubAttemptPurpose, userId: number | null): { authorizationUrl: string; stateHash: string } | null {
    const config = currentConfig();
    if (config === null) return null;
    const state = randomToken(STATE_BYTES);
    const verifier = randomToken(VERIFIER_BYTES);
    const stateHash = sha256Hex(state);
    identities.createAttempt({
      stateHash,
      purpose,
      userId,
      pkceVerifier: verifier,
      expiresAt: new Date(now() + ttlMs).toISOString(),
    });
    return { authorizationUrl: authorizeUrl(config, state, sha256Base64Url(verifier)), stateHash };
  }

  return {
    /** The current effective configuration is complete. */
    isConfigured(): boolean {
      return currentConfig() !== null;
    },

    /** Starts an anonymous GitHub login attempt; the URL to redirect the browser to. */
    startLogin(): string | null {
      return start('login', null)?.authorizationUrl ?? null;
    },

    /** Starts a bind attempt for the authenticated local account. */
    startBind(userId: number): string | null {
      return start('bind', userId)?.authorizationUrl ?? null;
    },

    /** Bind start plus the state hash the proof cookie must carry. */
    startBindAttempt(userId: number): { authorizationUrl: string; stateHash: string } | null {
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
     * Redeems one callback. `sessionUserId` is the currently resolved local session;
     * `bindProof` is the Lax proof cookie redeemed only when that session is absent
     * (GitHub's own consent page makes the return navigation cross-site). Every
     * refusal is an `error` outcome; nothing here creates a user or a session.
     */
    async callback(input: {
      code: unknown;
      state: unknown;
      sessionUserId: number | null;
      bindProof?: GithubBindProof | null;
    }): Promise<GithubCallbackOutcome> {
      if (typeof input.state !== 'string' || input.state.length === 0) return { kind: 'error', reason: 'invalid_state' };
      const stateHash = sha256Hex(input.state);
      const attempt = identities.consumeAttempt(stateHash, new Date(now()).toISOString());
      if (attempt === null) return { kind: 'error', reason: 'invalid_state' };
      if (attempt.purpose !== 'login' && attempt.purpose !== 'bind') return { kind: 'error', reason: 'purpose' };
      if (attempt.purpose === 'bind') {
        if (attempt.user_id === null) return { kind: 'error', reason: 'purpose' };
        if (input.sessionUserId !== null) {
          if (input.sessionUserId !== attempt.user_id) return { kind: 'error', reason: 'session_mismatch' };
        } else {
          const proof = input.bindProof;
          if (proof === undefined || proof === null) return { kind: 'error', reason: 'session_required' };
          if (proof.userId !== attempt.user_id || proof.stateHash !== stateHash) {
            return { kind: 'error', reason: 'session_mismatch' };
          }
        }
      }
      const config = currentConfig();
      if (config === null) return { kind: 'error', reason: 'not_configured' };
      if (typeof input.code !== 'string' || input.code.length === 0) return { kind: 'error', reason: 'exchange_failed' };
      const token = await currentUpstream(config).exchangeCode({
        code: input.code,
        redirectUri: config.callbackUrl,
        codeVerifier: attempt.pkce_verifier,
      });
      if (token === null) return { kind: 'error', reason: 'exchange_failed' };
      const githubUser = await currentUpstream(config).fetchUser(token);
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
