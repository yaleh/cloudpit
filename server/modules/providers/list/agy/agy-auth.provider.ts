import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { IProviderAuth } from '@/shared/interfaces.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { checkCliInstalled, readObjectRecord, readOptionalString } from '@/shared/utils.js';

/** Injection seams so a criterion runs without a real `agy` install. */
export type AgyProviderAuthDependencies = {
  checkInstalled?: (command: string) => boolean;
  homeDir?: () => string;
  readTextFile?: (filePath: string) => Promise<string>;
  env?: NodeJS.ProcessEnv;
};

type AgyCredentialsStatus = {
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error?: string;
};

/**
 * agy authentication reader.
 *
 * Measured credential surfaces (agy 1.5.25, `docs/proposals/agy-provider-integration.md`):
 *
 *  - `~/.gemini/antigravity-cli/antigravity-oauth-token` — a JSON object
 *    `{ token, auth_method, id_token_email }` written by `agy install` / the
 *    OAuth flow. Its presence with a non-empty `token` is the signed-in state.
 *  - `GEMINI_API_KEY` — the API-key auth method the ACP `initialize` advertises
 *    (`gemini-api-key`).
 *
 * Both are read-only; nothing here writes a credential.
 */
export class AgyProviderAuth implements IProviderAuth {
  private readonly checkInstalled: (command: string) => boolean;

  private readonly homeDir: () => string;

  private readonly readTextFile: (filePath: string) => Promise<string>;

  private readonly env: NodeJS.ProcessEnv;

  constructor(dependencies: AgyProviderAuthDependencies = {}) {
    this.checkInstalled = dependencies.checkInstalled ?? checkCliInstalled;
    this.homeDir = dependencies.homeDir ?? os.homedir;
    this.readTextFile = dependencies.readTextFile ?? ((filePath) => readFile(filePath, 'utf8'));
    this.env = dependencies.env ?? process.env;
  }

  async getStatus(): Promise<ProviderAuthStatus> {
    const installed = this.checkInstalled('agy');
    const credentials = await this.checkCredentials();

    return {
      installed,
      provider: 'agy',
      authenticated: credentials.authenticated,
      email: credentials.email,
      method: credentials.method,
      error: credentials.authenticated ? undefined : credentials.error || 'Not authenticated',
    };
  }

  private async checkCredentials(): Promise<AgyCredentialsStatus> {
    const oauth = await this.readOauthToken();
    if (oauth.authenticated) {
      return oauth;
    }

    if (readOptionalString(this.env.GEMINI_API_KEY)) {
      return { authenticated: true, email: 'API Key Auth', method: 'api_key' };
    }

    if (oauth.error) {
      return oauth;
    }

    return { authenticated: false, email: null, method: null, error: 'No agy credentials found' };
  }

  private async readOauthToken(): Promise<AgyCredentialsStatus> {
    const tokenPath = path.join(
      this.homeDir(),
      '.gemini',
      'antigravity-cli',
      'antigravity-oauth-token',
    );

    try {
      const content = await this.readTextFile(tokenPath);
      const token = readObjectRecord(JSON.parse(content)) ?? {};
      // agy 1.5.30 writes `token` as a nested OAuth credential object
      // (`{token:{access_token,...},auth_method,id_token_email}`); older builds
      // wrote the same field as a bare string. Accept both without weakening the
      // signed-in test: either form must carry a non-empty credential.
      const accessToken = readOptionalString(token.token)
        ?? readOptionalString(readObjectRecord(token.token)?.access_token);
      if (!accessToken) {
        return { authenticated: false, email: null, method: null, error: 'OAuth token is empty' };
      }

      return {
        authenticated: true,
        email: readOptionalString(token.id_token_email) ?? 'Authenticated',
        method: typeof token.auth_method === 'string' && token.auth_method.trim()
          ? token.auth_method.trim()
          : 'oauth',
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return {
        authenticated: false,
        email: null,
        method: null,
        error: code === 'ENOENT'
          ? 'Antigravity is not signed in'
          : error instanceof Error
            ? error.message
            : 'Failed to read agy credentials',
      };
    }
  }
}
