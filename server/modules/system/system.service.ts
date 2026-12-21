import fs from 'node:fs';
import path from 'node:path';

type SystemUpdateCommandResult = {
  exitCode: number | null;
  output: string;
  errorOutput: string;
};

type SystemUpdateDependencies = {
  appRoot: string;
  homeDirectory: string;
  installMode: 'git' | 'npm';
  isPlatform: boolean;
  environment: NodeJS.ProcessEnv;
  runShellCommand(
    command: string,
    workingDirectory: string,
    environment: NodeJS.ProcessEnv,
    onOutput: (output: string) => void,
    onErrorOutput: (errorOutput: string) => void,
  ): Promise<SystemUpdateCommandResult>;
  logInfo(message: string, detail?: string): void;
  logError(message: string, detail?: string): void;
};

/**
 * The native addons a `@yalehwang/cloudpit` install must be able to load at run time. npm 11.5+
 * skips dependency install scripts by default, so these are the packages whose build scripts
 * produce the `.node` bindings the server needs (terminal, database, password hashing).
 */
export const NATIVE_MODULES = ['node-pty', 'better-sqlite3', 'bcrypt'] as const;

const ALLOW_SCRIPTS_MIN_MAJOR = 11;
const ALLOW_SCRIPTS_MIN_MINOR = 5;

/** Passed to npm 11.5+, which accepts the comma-separated package list as one flag value. */
export const ALLOW_SCRIPTS_FLAG = `--allow-scripts=${NATIVE_MODULES.join(',')}`;

/** The named failure the update endpoint returns when an install reported success but a native addon did not load. */
export const NATIVE_MODULE_VERIFICATION_FAILED = 'native-module-verification-failed';

export type NpmVersion = { major: number; minor: number };

/** Parses `npm --version` output; anything that is not a dotted version is unknown (null). */
export function parseNpmVersion(raw: string): NpmVersion | null {
  const match = raw.trim().match(/^(\d+)\.(\d+)(?:\.\d+)?/);
  if (match === null) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return Number.isFinite(major) && Number.isFinite(minor) ? { major, minor } : null;
}

/**
 * True only for npm versions that know `--allow-scripts`. An unknown version (an unreadable
 * probe) keeps the older command, so an old npm never receives an option it would reject.
 */
export function supportsAllowScripts(version: NpmVersion | null): boolean {
  if (version === null) {
    return false;
  }
  return version.major > ALLOW_SCRIPTS_MIN_MAJOR
    || (version.major === ALLOW_SCRIPTS_MIN_MAJOR && version.minor >= ALLOW_SCRIPTS_MIN_MINOR);
}

/** The global install command, carrying `--allow-scripts` only where npm supports it. */
export function buildNpmInstallCommand(version: NpmVersion | null): string {
  const base = 'npm install -g @yalehwang/cloudpit@latest';
  return supportsAllowScripts(version) ? `${base} ${ALLOW_SCRIPTS_FLAG}` : base;
}

/**
 * Loads every native addon from the global npm root after an install. `npm install` can exit 0
 * while the addon build scripts were skipped, so this turns that silent state into a named
 * failure instead of a terminal/database/hash backend that only fails later at use.
 */
export function nativeModuleSmokeCommand(): string {
  const names = NATIVE_MODULES.map((name) => `'${name}'`).join(',');
  return `NODE_PATH="$(npm root -g)" node -e "for (const name of [${names}]) require(name)"`;
}

/**
 * Creates the update workflow used by the system module and its focused tests.
 * Runtime-specific process spawning stays behind the injected command adapter.
 */
export function createSystemUpdateService(dependencies: SystemUpdateDependencies) {
  const runCommand = (
    command: string,
    workingDirectory: string,
    onOutput: (output: string) => void = (output) => dependencies.logInfo('Update output:', output),
    onErrorOutput: (errorOutput: string) => void = (errorOutput) => dependencies.logError('Update error:', errorOutput),
  ) => dependencies.runShellCommand(
    command,
    workingDirectory,
    dependencies.environment,
    onOutput,
    onErrorOutput,
  );

  /** Reads the npm version; an unavailable or unparseable probe resolves to null (old command). */
  const readNpmVersion = async (): Promise<NpmVersion | null> => {
    try {
      const result = await runCommand(
        'npm --version',
        dependencies.homeDirectory,
        () => undefined,
        () => undefined,
      );
      return result.exitCode === 0 ? parseNpmVersion(result.output) : null;
    } catch {
      return null;
    }
  };

  const updateCommandFor = async (): Promise<string> => {
    if (dependencies.isPlatform) {
      return 'npm run update:platform';
    }
    if (dependencies.installMode === 'git') {
      return 'git checkout main && git pull && npm install';
    }
    return buildNpmInstallCommand(await readNpmVersion());
  };

  /** Never throws: a spawn error becomes a failed result so the named failure still fires. */
  const verifyNativeModules = async (workingDirectory: string): Promise<SystemUpdateCommandResult> => {
    try {
      return await runCommand(
        nativeModuleSmokeCommand(),
        workingDirectory,
        (output) => dependencies.logInfo('Native module output:', output),
        (errorOutput) => dependencies.logError('Native module error:', errorOutput),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { exitCode: null, output: '', errorOutput: message };
    }
  };

  return {
    /** Selects and executes the correct update workflow for this installation. */
    async updateSystem() {
      const workingDirectory = dependencies.isPlatform || dependencies.installMode === 'git'
        ? dependencies.appRoot
        : dependencies.homeDirectory;
      const needsNativeSmoke = !dependencies.isPlatform && dependencies.installMode === 'npm';

      dependencies.logInfo('Starting system update from directory:', workingDirectory);

      try {
        const updateCommand = await updateCommandFor();
        const result = await runCommand(updateCommand, workingDirectory);

        if (result.exitCode !== 0) {
          return {
            success: false as const,
            error: 'Update command failed',
            output: result.output,
            errorOutput: result.errorOutput,
          };
        }

        if (needsNativeSmoke) {
          const smoke = await verifyNativeModules(workingDirectory);
          if (smoke.exitCode !== 0) {
            const detail = smoke.errorOutput || smoke.output;
            dependencies.logError('Native module verification failed:', detail);
            return {
              success: false as const,
              error: 'Native module verification failed after the update: node-pty, better-sqlite3 or bcrypt could not be loaded',
              errorCode: NATIVE_MODULE_VERIFICATION_FAILED,
              output: result.output,
              errorOutput: detail || result.errorOutput,
            };
          }
        }

        return {
          success: true as const,
          output: result.output || 'Update completed successfully',
          message: 'Update completed. Please restart the server to apply changes.',
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        dependencies.logError('Update process error:', message);
        return {
          success: false as const,
          error: message,
        };
      }
    },
  };
}

/**
 * Reads the build record (`dist-server/build-info.json`) that `scripts/write-build-info.mjs`
 * writes during `npm run build:server`. Consumed by the server entrypoint's `/health` route
 * (server/index.ts), which captures it once at startup so a long-lived process keeps reporting
 * the commit it was built from, and by this module's focused tests.
 *
 * A missing, unreadable, or malformed record is an expected state, not a startup error: a `tsx`
 * development instance never produces the file, and an installation built before this record
 * existed has none either. Both resolve to `{ gitSha: null, builtAt: null }` rather than throwing,
 * so `/health` can report `buildSha: null` and a caller can distinguish "not built here" from
 * "built from a known commit".
 */
export function readBuildInfo(appRoot: string): { gitSha: string | null; builtAt: string | null } {
  try {
    const parsed: unknown = JSON.parse(
      fs.readFileSync(path.join(appRoot, 'dist-server', 'build-info.json'), 'utf8'),
    );
    if (typeof parsed !== 'object' || parsed === null) {
      return { gitSha: null, builtAt: null };
    }
    const record = parsed as { gitSha?: unknown; builtAt?: unknown };
    return {
      gitSha: typeof record.gitSha === 'string' ? record.gitSha : null,
      builtAt: typeof record.builtAt === 'string' ? record.builtAt : null,
    };
  } catch {
    return { gitSha: null, builtAt: null };
  }
}
