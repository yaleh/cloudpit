/**
 * The GitHub OAuth configuration source for shared-instance mode.
 *
 * Two inputs, one precedence: a complete Owner-saved document (clientId +
 * publicOrigin + secret) is used; otherwise a COMPLETE environment triple is used;
 * otherwise the flow reads `none`. Fields are never combined across the two, so a
 * half-migrated deployment cannot build a callback from one source and a secret
 * from the other.
 *
 * The reading a route returns carries only `{ set, masked }` for the secret. The
 * `effective()` reading — which does carry the secret — is used only inside the
 * OAuth service, and is re-read on every start/callback so a save takes effect in
 * the running process without a restart.
 */

import {
  GITHUB_OAUTH_SECRET_MASK,
  readGithubOAuthConfig,
  resolveGithubOAuthConfigPaths,
  writeGithubOAuthConfig,
  type GithubOAuthConfigPaths,
  type GithubOAuthConfigWrite,
} from './github-oauth-config.store.js';

/** The absolute callback path every derived URL ends with. */
export const GITHUB_CALLBACK_PATH = '/api/shared-instance/github/callback';
/** The GitHub user identity the callback needs; `subject` is the numeric id. */
export type GithubUser = { readonly subject: string; readonly username: string };
export type GithubOAuthConfig = {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Absolute callback URL derived from the trusted public origin, never a request Host. */
  readonly callbackUrl: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly apiBaseUrl: string;
};
/** Injected GitHub HTTP: exchange a code (PKCE) and read the current user. */
export type GithubUpstream = {
  exchangeCode(input: { code: string; redirectUri: string; codeVerifier: string }): Promise<string | null>;
  fetchUser(accessToken: string): Promise<GithubUser | null>;
};

function upstreamUrls(env: Record<string, string | undefined>) {
  return {
    authorizeUrl: env.SHARED_INSTANCE_GITHUB_AUTHORIZE_URL?.trim() || 'https://github.com/login/oauth/authorize',
    tokenUrl: env.SHARED_INSTANCE_GITHUB_TOKEN_URL?.trim() || 'https://github.com/login/oauth/access_token',
    apiBaseUrl: (env.SHARED_INSTANCE_GITHUB_API_BASE_URL?.trim() || 'https://api.github.com').replace(/\/+$/, ''),
  };
}

/** Reads the environment triple as ONE unit; null when any required value is absent. */
export function resolveGithubOAuthConfig(env: Record<string, string | undefined> = process.env): GithubOAuthConfig | null {
  const clientId = env.SHARED_INSTANCE_GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.SHARED_INSTANCE_GITHUB_CLIENT_SECRET?.trim();
  const publicOrigin = env.SHARED_INSTANCE_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '');
  if (!clientId || !clientSecret || !publicOrigin) return null;
  return { clientId, clientSecret, callbackUrl: `${publicOrigin}${GITHUB_CALLBACK_PATH}`, ...upstreamUrls(env) };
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

/** The safe reading a route may return: no secret value, only whether one is set. */
export type GithubOAuthConfigReading = {
  configured: boolean;
  source: 'settings' | 'environment' | 'none';
  clientId: string | null;
  publicOrigin: string | null;
  callbackUrl: string | null;
  secret: { set: boolean; masked: string };
  environmentConfigured: boolean;
  warnings: string[];
  corrupt: boolean;
  version: string;
};

export type GithubOAuthConfigSource = ReturnType<typeof createGithubOAuthConfigSource>;

/** The runtime + safe readings over one document/secret pair and the environment. */
export function createGithubOAuthConfigSource(options: {
  configPath?: string | null;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  paths?: GithubOAuthConfigPaths;
} = {}) {
  const env = options.env ?? process.env;
  const paths = options.paths ?? resolveGithubOAuthConfigPaths(options);

  function read(): GithubOAuthConfigReading {
    const settings = readGithubOAuthConfig(paths);
    const envConfig = resolveGithubOAuthConfig(env);
    const base = { warnings: settings.warnings, corrupt: settings.corrupt, version: settings.version, environmentConfigured: envConfig !== null };
    if (settings.clientId !== null && settings.publicOrigin !== null && settings.secret !== null) {
      return {
        ...base,
        configured: true,
        source: 'settings',
        clientId: settings.clientId,
        publicOrigin: settings.publicOrigin,
        callbackUrl: `${settings.publicOrigin}${GITHUB_CALLBACK_PATH}`,
        secret: { set: true, masked: GITHUB_OAUTH_SECRET_MASK },
      };
    }
    if (envConfig !== null) {
      return {
        ...base,
        configured: true,
        source: 'environment',
        clientId: envConfig.clientId,
        publicOrigin: envConfig.callbackUrl.slice(0, -GITHUB_CALLBACK_PATH.length),
        callbackUrl: envConfig.callbackUrl,
        secret: { set: true, masked: GITHUB_OAUTH_SECRET_MASK },
      };
    }
    return { ...base, configured: false, source: 'none', clientId: null, publicOrigin: null, callbackUrl: null, secret: { set: false, masked: '' } };
  }

  return {
    paths,
    read,
    /** The runtime config including the secret; never crosses a route boundary. */
    effective(): GithubOAuthConfig | null {
      const settings = readGithubOAuthConfig(paths);
      if (settings.clientId !== null && settings.publicOrigin !== null && settings.secret !== null) {
        return {
          clientId: settings.clientId,
          clientSecret: settings.secret,
          callbackUrl: `${settings.publicOrigin}${GITHUB_CALLBACK_PATH}`,
          ...upstreamUrls(env),
        };
      }
      return resolveGithubOAuthConfig(env);
    },
    write(input: GithubOAuthConfigWrite): GithubOAuthConfigReading {
      writeGithubOAuthConfig(paths, input);
      return read();
    },
  };
}
