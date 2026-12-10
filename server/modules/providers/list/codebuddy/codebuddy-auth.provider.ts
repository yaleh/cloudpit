import { readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { IProviderAuth } from '@/shared/interfaces.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { checkCliInstalled, readObjectRecord, readOptionalString } from '@/shared/utils.js';

/**
 * The process-spawn seam a criterion injects to prove this read path never
 * starts a CLI. M1 has no process to start, so this is deliberately never
 * invoked; M2's ACP transport is the module that will call it.
 */
export type CodebuddyProcessSpawn = (command: string, args?: readonly string[]) => unknown;

/** Injection seams so a criterion runs without a real `codebuddy` install. */
export type CodebuddyProviderAuthDependencies = {
  checkInstalled?: (command: string) => boolean;
  homeDir?: () => string;
  readTextFile?: (filePath: string) => Promise<string>;
  readDir?: (directory: string) => Promise<string[]>;
  now?: () => Date;
  /** Held as the spawn seam; the read-only auth path must never call it. */
  spawn?: CodebuddyProcessSpawn;
};

type CodebuddyCredentialsStatus = {
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error?: string;
};

/**
 * The measured credential directory (proposal §1.1).
 *
 * `~/.local/share/CodeBuddyExtension/Data/Public/auth/<product>.info`, on
 * Linux. The CLI's bundle declares this same directory as
 * `productCredentials.paths`; macOS and Windows use their platform Application
 * Support / AppData roots, which this task does not mount.
 */
export const CODEBUDDY_AUTH_DIRECTORY = [
  '.local',
  'share',
  'CodeBuddyExtension',
  'Data',
  'Public',
  'auth',
] as const;

/** The product id the CLI writes its `.info` credential file under. */
export const CODEBUDDY_AUTH_FILE_NAME = 'Tencent-Cloud.coding-copilot.info';

export const resolveCodebuddyAuthDirectory = (homeDir: string): string =>
  path.join(homeDir, ...CODEBUDDY_AUTH_DIRECTORY);

/**
 * Reads `expiresAt`, which the measured credential file stores as an epoch
 * millisecond integer. A numeric value below 1e12 is read as epoch seconds so a
 * fixture may use either unit; an ISO string is parsed as a date.
 */
export const readCodebuddyExpiryMs = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
};

/**
 * CodeBuddy authentication reader.
 *
 * The measured rule (proposal §1.1) is deliberately file-based: the ACP
 * `initialize` handshake succeeds and still advertises `loadSession:true` while
 * the account is signed out, so a handshake is not availability evidence. The
 * CLI is not started here — `getStatus()` reads the credential file and uses
 * executable discovery only for the `installed` flag.
 *
 * Signed in ⇔ `auth.accessToken` is non-empty AND `auth.expiresAt` is in the
 * future. `method` is `oauth` and `email` is `account.nickname`.
 */
export class CodebuddyProviderAuth implements IProviderAuth {
  private readonly checkInstalled: (command: string) => boolean;

  private readonly homeDir: () => string;

  private readonly readTextFile: (filePath: string) => Promise<string>;

  private readonly readDir: (directory: string) => Promise<string[]>;

  private readonly now: () => Date;

  /**
   * The injected process-spawn recorder. Kept on the instance as the single
   * spawn seam; the read-only facet never calls it.
   */
  readonly processSpawn?: CodebuddyProcessSpawn;

  constructor(dependencies: CodebuddyProviderAuthDependencies = {}) {
    this.checkInstalled = dependencies.checkInstalled ?? checkCliInstalled;
    this.homeDir = dependencies.homeDir ?? os.homedir;
    this.readTextFile = dependencies.readTextFile ?? ((filePath) => readFile(filePath, 'utf8'));
    this.readDir = dependencies.readDir ?? ((directory) => readdir(directory));
    this.now = dependencies.now ?? (() => new Date());
    this.processSpawn = dependencies.spawn;
  }

  async getStatus(): Promise<ProviderAuthStatus> {
    const installed = this.checkInstalled('codebuddy');
    const credentials = await this.checkCredentials();

    return {
      installed,
      provider: 'codebuddy',
      authenticated: credentials.authenticated,
      email: credentials.email,
      method: credentials.method,
      error: credentials.authenticated ? undefined : credentials.error || 'Not authenticated',
    };
  }

  private async checkCredentials(): Promise<CodebuddyCredentialsStatus> {
    const authDirectory = resolveCodebuddyAuthDirectory(this.homeDir());
    const credentialPath = await this.resolveCredentialFile(authDirectory);
    if (!credentialPath) {
      return {
        authenticated: false,
        email: null,
        method: null,
        error: 'CodeBuddy is not signed in',
      };
    }

    try {
      const content = await this.readTextFile(credentialPath);
      const parsed = readObjectRecord(JSON.parse(content)) ?? {};
      const auth = readObjectRecord(parsed.auth) ?? {};
      const account = readObjectRecord(parsed.account) ?? {};

      const accessToken = readOptionalString(auth.accessToken);
      if (!accessToken) {
        return {
          authenticated: false,
          email: null,
          method: null,
          error: 'CodeBuddy access token is empty',
        };
      }

      const expiresAt = readCodebuddyExpiryMs(auth.expiresAt);
      if (expiresAt === null) {
        return {
          authenticated: false,
          email: null,
          method: null,
          error: 'CodeBuddy credential has no readable expiry',
        };
      }
      if (expiresAt <= this.now().getTime()) {
        return {
          authenticated: false,
          email: null,
          method: null,
          error: 'CodeBuddy credential has expired',
        };
      }

      return {
        authenticated: true,
        email: readOptionalString(account.nickname) ?? 'Authenticated',
        method: 'oauth',
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return {
        authenticated: false,
        email: null,
        method: null,
        error: code === 'ENOENT'
          ? 'CodeBuddy is not signed in'
          : error instanceof Error
            ? error.message
            : 'Failed to read CodeBuddy credentials',
      };
    }
  }

  /**
   * Resolves the product `.info` file under the auth directory.
   *
   * The measured file name is read first; any other `*.info` is a fallback so a
   * renamed product file still resolves instead of reading as signed out.
   */
  private async resolveCredentialFile(authDirectory: string): Promise<string | null> {
    const primary = path.join(authDirectory, CODEBUDDY_AUTH_FILE_NAME);
    try {
      await this.readTextFile(primary);
      return primary;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return primary;
      }
    }

    try {
      const entries = await this.readDir(authDirectory);
      const info = entries.find((entry) => entry.endsWith('.info'));
      return info ? path.join(authDirectory, info) : null;
    } catch {
      return null;
    }
  }
}
