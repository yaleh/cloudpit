import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * DSH home resolution and the profile check every read facet starts from.
 *
 * The measured rule (M0 proposal §5, read from `@deepseek-ai/dsh-home-paths`)
 * is: an explicit path wins, then a NON-EMPTY `$DSH_HOME`, then `<os home>/.dsh`.
 * A blank `$DSH_HOME` is treated as unset exactly like the CLI treats it, so a
 * shell that exports an empty value never resolves the home to the current
 * working directory.
 *
 * Every reader in this directory takes the resolved home as an input rather
 * than calling `os.homedir()` itself. That is what keeps one process's two
 * per-user roots isolated: a facet constructed for root A can never read a
 * credential, profile or session out of root B or the user's real `~/.dsh`.
 */

/** The environment variable the DSH CLI reads its per-user home from. */
export const DSH_HOME_ENV = 'DSH_HOME';

/** The per-user home the CLI uses when `$DSH_HOME` is unset. */
export const DSH_DEFAULT_HOME_DIRECTORY = '.dsh';

/** The profile M1's measured contract covers (`dsh --profile acp`). */
export const DSH_PROFILE_NAME = 'acp';

/** The profile-initialization sentinel the measured dump/ACP run creates. */
export const DSH_PROFILE_CONFIG_RELATIVE_PATH = ['profiles', 'acp', 'package.json'] as const;

/** Session journals live under `<DSH_HOME>/sessions/...` (M0 proposal §5). */
export const DSH_SESSIONS_DIRECTORY = 'sessions';

/** The DSH credential document, measured from `@deepseek-ai/dsh-credentials-local`. */
export const DSH_CREDENTIALS_FILE_NAME = '.credentials.yaml';

export type DshHomeSource = 'explicit' | 'env' | 'default';

export type DshHomeResolution = {
  /** Absolute, resolved per-user DSH_HOME. */
  home: string;
  /** Which precedence arm produced it. */
  source: DshHomeSource;
};

export type DshHomeOptions = {
  /** An explicit home supplied by the caller (tests, a per-user binding). */
  explicitHome?: string | null;
  /** The environment to read; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The OS home to build the default from; defaults to `os.homedir()`. */
  homeDir?: string;
};

/** The measured `DSH_HOME` precedence: explicit > non-empty env > `<home>/.dsh`. */
export const resolveDshHome = (options: DshHomeOptions = {}): DshHomeResolution => {
  const explicit = options.explicitHome?.trim();
  if (explicit) {
    return { home: path.resolve(explicit), source: 'explicit' };
  }

  const fromEnv = (options.env ?? process.env)[DSH_HOME_ENV]?.trim();
  if (fromEnv) {
    return { home: path.resolve(fromEnv), source: 'env' };
  }

  const homeDir = options.homeDir ?? os.homedir();
  return { home: path.join(homeDir, DSH_DEFAULT_HOME_DIRECTORY), source: 'default' };
};

/** `<DSH_HOME>/profiles/acp`. */
export const resolveDshProfileDirectory = (dshHome: string): string =>
  path.join(dshHome, ...DSH_PROFILE_CONFIG_RELATIVE_PATH.slice(0, -1));

/** The profile-initialization sentinel (`cordis`'s composed profile package). */
export const resolveDshProfileConfigPath = (dshHome: string): string =>
  path.join(dshHome, ...DSH_PROFILE_CONFIG_RELATIVE_PATH);

/** `<DSH_HOME>/sessions`. */
export const resolveDshSessionsRoot = (dshHome: string): string =>
  path.join(dshHome, DSH_SESSIONS_DIRECTORY);

/** `<DSH_HOME>/.credentials.yaml`. */
export const resolveDshCredentialsPath = (dshHome: string): string =>
  path.join(dshHome, DSH_CREDENTIALS_FILE_NAME);

export type DshProfileUnavailableReason =
  | 'home-missing'
  | 'home-not-directory'
  | 'profile-not-initialized'
  | 'malformed-profile-config'
  | 'unreadable-profile-config';

export type DshProfileConfigReading =
  | {
      available: true;
      home: string;
      profileDirectory: string;
      packagePath: string;
      package: Record<string, unknown>;
    }
  | {
      available: false;
      home: string;
      profileDirectory: string;
      reason: DshProfileUnavailableReason;
    };

export type DshConfigDependencies = {
  readTextFile?: (filePath: string) => Promise<string>;
  statPath?: (target: string) => Promise<{ isDirectory: () => boolean }>;
};

/**
 * Reads the per-user profile's initialization sentinel.
 *
 * This is the fail-closed gate every other facet consults BEFORE it touches
 * credentials or sessions: an unavailable or malformed profile means the CLI
 * has never composed its ACP profile under this home, so the reader answers a
 * typed `available:false` instead of inventing empty state. Nothing here can
 * start a process — the only I/O is `stat` and a read of a JSON file.
 *
 * `profiles/acp/package.json` is the measured sentinel (M0 proposal §5 lists it
 * among the `profiles/acp/` entries the CLI creates). It is parsed as JSON, so
 * a truncated or hand-edited file is detected here instead of surfacing later
 * as a half-understood session listing.
 */
export const readDshProfileConfig = async (
  options: DshHomeOptions & { dependencies?: DshConfigDependencies } = {},
): Promise<DshProfileConfigReading> => {
  const { home } = resolveDshHome(options);
  const profileDirectory = resolveDshProfileDirectory(home);
  const packagePath = resolveDshProfileConfigPath(home);

  const statPath = options.dependencies?.statPath ?? stat;
  const readTextFile = options.dependencies?.readTextFile ?? ((filePath) => readFile(filePath, 'utf8'));

  try {
    const homeStats = await statPath(home);
    if (!homeStats.isDirectory()) {
      return { available: false, home, profileDirectory, reason: 'home-not-directory' };
    }
  } catch (error) {
    return {
      available: false,
      home,
      profileDirectory,
      reason: (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'home-missing'
        : 'unreadable-profile-config',
    };
  }

  let content: string;
  try {
    content = await readTextFile(packagePath);
  } catch (error) {
    return {
      available: false,
      home,
      profileDirectory,
      reason: (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'profile-not-initialized'
        : 'unreadable-profile-config',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    return { available: false, home, profileDirectory, reason: 'malformed-profile-config' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { available: false, home, profileDirectory, reason: 'malformed-profile-config' };
  }

  return {
    available: true,
    home,
    profileDirectory,
    packagePath,
    package: parsed as Record<string, unknown>,
  };
};
