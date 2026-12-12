import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';

import {
  readDshProfileConfig,
  resolveDshCredentialsPath,
  resolveDshHome,
  type DshConfigDependencies,
  type DshHomeOptions,
  type DshProfileConfigReading,
} from '@/modules/providers/list/dsh/config.js';
import type { IProviderAuth } from '@/shared/interfaces.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { checkCliInstalled } from '@/shared/utils.js';

/**
 * The credential reference the pinned harness stores its DeepSeek API key
 * under (`@deepseek-ai/dsh-llm-deepseek-api-key`, M0 proposal §1: provider
 * `deepseek-official`).
 */
export const DSH_API_KEY_CREDENTIAL_REF = 'DEEPSEEK_API_KEY';

/** A stored account-grant record's key prefix (`@deepseek-ai/dsh-deepseek-account`). */
export const DSH_ACCOUNT_CREDENTIAL_PREFIX = 'deepseek-account-';

/**
 * Whether one key inside the credential document names a DeepSeek credential.
 *
 * The document stores two key spaces (references and records), both with the
 * same reference grammar. A key counts when it is the measured API-key
 * reference or when it is an account-scope record; the match is deliberately
 * name-based, because M1 reads the document's KEYS only and never a value.
 */
export const isDshDeepseekCredentialKey = (key: string): boolean => {
  const normalized = key.trim().toLowerCase();
  return normalized === DSH_API_KEY_CREDENTIAL_REF.toLowerCase()
    || normalized.startsWith(DSH_ACCOUNT_CREDENTIAL_PREFIX);
};

export type DshCredentialDocumentReading =
  | { status: 'ok'; refs: string[]; records: string[] }
  | { status: 'malformed'; reason: string };

const CREDENTIAL_VERSION = '1';

/**
 * Reads the credential document's version-1 layout for KEYS ONLY.
 *
 * WHY NOT A YAML PARSER: the document is a secret store, and the harness's own
 * reader (`@deepseek-ai/dsh-credentials-local`) never echoes a value in an
 * error path. The `yaml` package is not a direct dependency of this app, and a
 * general parser would also materialise every secret into memory for a facet
 * whose only question is "is a DeepSeek credential configured". This scanner
 * therefore walks the indentation the harness writes, keeps reference and
 * record KEY NAMES, and discards every value.
 *
 * It is fail-closed: a document without `version: 1`, an inline `refs:` /
 * `records:` value, or a 2-space line that is not a key is `malformed`. The
 * caller refuses to report a credential rather than guessing at a document it
 * does not understand.
 */
export const parseDshCredentialDocument = (text: string): DshCredentialDocumentReading => {
  const refs: string[] = [];
  const records: string[] = [];
  let versionSeen = false;
  let section: 'refs' | 'records' | null = null;

  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      continue;
    }

    // A top-level line starts in column 0. Keys here are the document's
    // version and its two key spaces; the harness ignores other top-level keys,
    // and so does this reader (they resolve nothing).
    if (!/^\s/.test(line)) {
      const topLevel = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(line);
      if (!topLevel) {
        return { status: 'malformed', reason: 'invalid-top-level-line' };
      }
      const key = topLevel[1];
      const value = (topLevel[2] ?? '').trim();

      if (key === 'version') {
        if (value !== CREDENTIAL_VERSION) {
          return { status: 'malformed', reason: 'unsupported-version' };
        }
        versionSeen = true;
        section = null;
        continue;
      }

      if (key === 'refs' || key === 'records') {
        if (value !== '' && value !== '{}') {
          return { status: 'malformed', reason: `inline-${key}-section` };
        }
        section = key;
        continue;
      }

      section = null;
      continue;
    }

    if (section === null) {
      // Indented content belongs to a top-level key this reader does not read.
      // It never becomes a credential key, and it is not malformed: the harness
      // keeps foreign keys on disk.
      continue;
    }

    const entry = /^\s{2}([A-Za-z_][A-Za-z0-9_./-]*):(?:\s|$)/.exec(line);
    if (!entry) {
      // A nested field of the previous record starts deeper than two spaces
      // and is part of the record's value, not a new key.
      if (/^\s{2}\S/.test(line)) {
        return { status: 'malformed', reason: `invalid-${section}-entry` };
      }
      continue;
    }

    (section === 'refs' ? refs : records).push(entry[1]);
  }

  if (!versionSeen) {
    return { status: 'malformed', reason: 'missing-version' };
  }
  return { status: 'ok', refs, records };
};

export type DshProviderAuthDependencies = DshConfigDependencies & {
  checkInstalled?: (command: string) => boolean;
  /** The OS home used when no explicit/env DSH_HOME is stated. */
  homeDir?: () => string;
  /** The environment carrying `$DSH_HOME`; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** A caller-supplied per-user root; wins over the environment. */
  explicitHome?: string | null;
  statPath?: (target: string) => Promise<{ isDirectory: () => boolean; mode: number }>;
};

type DshCredentialStatus = {
  authenticated: boolean;
  method: string | null;
  error?: string;
};

const NO_CREDENTIAL = 'DSH has no stored credential in this DSH_HOME';

/**
 * DSH authentication reader.
 *
 * The measured contract (M0 proposal §2) says ACP `initialize` advertises
 * `authMethods: []`: there is no interactive login the app could drive. What
 * DSH does have is the per-user file-backed credential store
 * `<DSH_HOME>/.credentials.yaml`, whose two key spaces are read here by name.
 *
 * Consequently:
 *   • signed in ⇔ the profile is initialized AND the credential document
 *     parses AND it names a DeepSeek API key or account grant;
 *   • the reader never returns, logs or snapshots a secret value — only the
 *     boolean and the key names it matched;
 *   • an unavailable/malformed profile or document fails closed, and no DSH
 *     process is ever started: this facet has no spawn seam at all.
 *
 * Limitation stated rather than hidden: M1 verifies PRESENCE, not freshness.
 * No real DeepSeek credential was available in M0, so expiry/refresh stays
 * not-evaluated (proposal §6); the status reports method `stored-credentials`
 * and no account identity (`email: null`), because the document records none.
 */
export class DshProviderAuth implements IProviderAuth {
  private readonly checkInstalled: (command: string) => boolean;

  private readonly homeDir: () => string;

  private readonly env: NodeJS.ProcessEnv;

  private readonly explicitHome: string | null;

  private readonly dependencies: {
    readTextFile: (filePath: string) => Promise<string>;
    statPath: (target: string) => Promise<{ isDirectory: () => boolean; mode: number }>;
  };

  constructor(dependencies: DshProviderAuthDependencies = {}) {
    this.checkInstalled = dependencies.checkInstalled ?? checkCliInstalled;
    this.homeDir = dependencies.homeDir ?? os.homedir;
    this.env = dependencies.env ?? process.env;
    this.explicitHome = dependencies.explicitHome ?? null;
    this.dependencies = {
      readTextFile: dependencies.readTextFile ?? ((filePath) => readFile(filePath, 'utf8')),
      statPath: dependencies.statPath ?? stat,
    };
  }

  private homeOptions(): DshHomeOptions {
    return {
      explicitHome: this.explicitHome,
      env: this.env,
      homeDir: this.homeDir(),
    };
  }

  async getStatus(): Promise<ProviderAuthStatus> {
    const installed = this.checkInstalled('dsh');
    const profile = await readDshProfileConfig({
      ...this.homeOptions(),
      dependencies: this.dependencies,
    });

    if (!profile.available) {
      return this.status(installed, {
        authenticated: false,
        method: null,
        error: `DSH profile is unavailable (${profile.reason}); no process was started`,
      });
    }

    const credentials = await this.readCredentials(profile);
    return this.status(installed, credentials);
  }

  private status(installed: boolean, credentials: DshCredentialStatus): ProviderAuthStatus {
    return {
      installed,
      provider: 'dsh',
      authenticated: credentials.authenticated,
      email: null,
      method: credentials.method,
      error: credentials.authenticated ? undefined : credentials.error ?? NO_CREDENTIAL,
    };
  }

  private async readCredentials(profile: DshProfileConfigReading & { available: true }): Promise<DshCredentialStatus> {
    const credentialsPath = resolveDshCredentialsPath(profile.home);

    let mode: number;
    try {
      mode = (await this.dependencies.statPath(credentialsPath)).mode;
    } catch (error) {
      return {
        authenticated: false,
        method: null,
        error: (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? NO_CREDENTIAL
          : 'DSH credential document is unreadable',
      };
    }

    // The harness refuses a document other OS users can read; so does this
    // reader, and it refuses BEFORE reading the contents.
    if ((mode & 0o077) !== 0) {
      return {
        authenticated: false,
        method: null,
        error: 'DSH credential document is readable beyond its owner; no values were read',
      };
    }

    let content: string;
    try {
      content = await this.dependencies.readTextFile(credentialsPath);
    } catch {
      return { authenticated: false, method: null, error: 'DSH credential document is unreadable' };
    }

    const document = parseDshCredentialDocument(content);
    if (document.status === 'malformed') {
      return {
        authenticated: false,
        method: null,
        error: `DSH credential document is malformed (${document.reason}); no process was started`,
      };
    }

    const keys = [...document.refs, ...document.records];
    if (!keys.some(isDshDeepseekCredentialKey)) {
      return {
        authenticated: false,
        method: null,
        error: 'DSH credential document stores no DeepSeek credential',
      };
    }

    return { authenticated: true, method: 'stored-credentials' };
  }
}
