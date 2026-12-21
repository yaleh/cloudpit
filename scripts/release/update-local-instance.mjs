#!/usr/bin/env node
/**
 * Upgrade the local Cloudpit instance end to end, mechanically.
 *
 * WHY THIS EXISTS. Updating the local :3001 instance was a manual pull → `npm ci` → build →
 * `systemctl --user restart` → `curl /health` loop, and the restart step was interrupted twice in
 * one day. Interrupting it in the middle leaves nothing to read afterwards: the old process may or
 * may not have been replaced, and the only evidence was a `curl` someone forgot to re-run.
 *
 * This script makes each step a named reading and refuses to report success until the RUNNING
 * process answers `/health` with the version in `package.json` and the `buildSha` in
 * `dist-server/build-info.json`:
 *
 *   1. `git status --porcelain` — list every dirty path; refuse unless `--allow-dirty`.
 *   2. `git pull --ff-only` — never create a merge commit in a shared checkout.
 *   3. `npm ci` — only when the pull moved `package-lock.json`.
 *   4. `npm run build` — both bundles, through the normal build entry points.
 *   5. `systemctl --user restart <unit>`.
 *   6. poll `/health` until `version` and `buildSha` match the fresh build; on timeout print the
 *      last reading and exit non-zero.
 *
 * USAGE
 *   npm run release:update-local
 *   node scripts/release/update-local-instance.mjs [options]
 *
 *   --allow-dirty            continue even though the working tree has changes
 *   --root <dir>             checkout to update (default: this script's repository)
 *   --service <unit>         systemd user unit (default: cloudpit-server.service)
 *   --health-url <url>       health endpoint (default: http://127.0.0.1:3001/health)
 *   --timeout-ms <n>         health poll budget in milliseconds (default: 120000)
 *   --poll-interval-ms <n>   delay between health probes in milliseconds (default: 2000)
 *   --help
 *
 * EXIT CODES
 *   0  the running process reports the new version and build sha
 *   1  a step failed; the step and its reading are printed
 *   2  usage error
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..', '..');

export const DEFAULT_SERVICE = 'cloudpit-server.service';
export const DEFAULT_HEALTH_URL = 'http://127.0.0.1:3001/health';
export const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_POLL_INTERVAL_MS = 2_000;
export const LOCKFILE = 'package-lock.json';
export const BUILD_INFO_PATH = path.join('dist-server', 'build-info.json');
export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

/** @typedef {{ status: number | null, stdout: string, stderr: string }} CommandResult */
/** @typedef {{ version?: unknown, buildSha?: unknown, [key: string]: unknown }} HealthReading */
/** @typedef {(command: string, args: string[], options: { cwd: string }) => CommandResult} CommandRunner */
/** @typedef {(url: string) => Promise<HealthReading>} HealthFetcher */
/** @typedef {(milliseconds: number) => Promise<void>} Sleeper */
/** @typedef {(line: string) => void} Logger */

/**
 * @typedef {object} UpdateOptions
 * @property {string} [root]
 * @property {boolean} [allowDirty]
 * @property {string} [service]
 * @property {string} [healthUrl]
 * @property {number} [timeoutMs]
 * @property {number} [pollIntervalMs]
 * @property {CommandRunner} [run]
 * @property {HealthFetcher} [fetchHealth]
 * @property {Sleeper} [sleep]
 * @property {Logger} [log]
 */

/**
 * @typedef {object} UpdateResult
 * @property {number} exitCode
 * @property {string} step
 * @property {string | null} reason
 * @property {string[]} dirtyFiles
 * @property {string[]} commands
 * @property {HealthReading | null} lastReading
 * @property {string | null} expectedVersion
 * @property {string | null} expectedBuildSha
 */

/**
 * Reads a JSON object, returning a reading instead of throwing.
 *
 * @param {string} file
 * @returns {{ ok: true, value: Record<string, unknown> } | { ok: false, reason: string }}
 */
function readJsonObject(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: `${file} is not a JSON object` };
    }
    return { ok: true, value: /** @type {Record<string, unknown>} */ (parsed) };
  } catch (error) {
    return { ok: false, reason: `cannot read ${file}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string }} options
 * @returns {CommandResult}
 */
function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  };
}

/** @type {HealthFetcher} */
async function fetchHealthReading(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new Error(`GET ${url} returned ${response.status}`);
  }
  return /** @type {HealthReading} */ (await response.json());
}

/** @type {Sleeper} */
function sleepReal(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Runs the upgrade. Every side effect is injectable so the test path exercises the same control
 * flow the production path runs.
 *
 * @param {UpdateOptions} [options]
 * @returns {Promise<UpdateResult>}
 */
export async function runUpdate(options = {}) {
  const root = path.resolve(options.root ?? DEFAULT_ROOT);
  const allowDirty = options.allowDirty === true;
  const service = options.service ?? DEFAULT_SERVICE;
  const healthUrl = options.healthUrl ?? DEFAULT_HEALTH_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const run = options.run ?? runCommand;
  const fetchHealth = options.fetchHealth ?? fetchHealthReading;
  const sleep = options.sleep ?? sleepReal;
  const log = options.log ?? ((line) => console.log(line));

  /** @type {string[]} */
  const commands = [];
  /** @type {string[]} */
  const dirtyFiles = [];
  /** @type {HealthReading | null} */
  let lastReading = null;
  /** @type {string | null} */
  let expectedVersion = null;
  /** @type {string | null} */
  let expectedBuildSha = null;

  /**
   * @param {string} command
   * @param {string[]} args
   * @returns {CommandResult}
   */
  const exec = (command, args) => {
    commands.push([command, ...args].join(' '));
    return run(command, args, { cwd: root });
  };

  /**
   * @param {string} step
   * @param {string} reason
   * @returns {UpdateResult}
   */
  const fail = (step, reason) => {
    log(`update-local-instance: ${step} failed — ${reason}`);
    return { exitCode: EXIT_FAILED, step, reason, dirtyFiles, commands, lastReading, expectedVersion, expectedBuildSha };
  };

  // 1. Dirty check. A shared checkout with unrelated WIP must not be pulled/built under the
  //    operator's feet; `--allow-dirty` is the explicit override.
  const status = exec('git', ['status', '--porcelain']);
  if (status.status !== 0) {
    return fail('git-status', status.stderr.trim() || 'git status exited non-zero');
  }
  dirtyFiles.push(
    ...status.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== ''),
  );
  if (dirtyFiles.length > 0) {
    if (!allowDirty) {
      log(`working tree is dirty (${dirtyFiles.length} path(s)); refusing to update:`);
      for (const file of dirtyFiles) {
        log(`  ${file}`);
      }
      log('re-run with --allow-dirty to continue anyway');
      return fail('dirty-check', `${dirtyFiles.length} dirty path(s) and --allow-dirty was not set`);
    }
    log(`working tree is dirty (${dirtyFiles.length} path(s)); continuing because --allow-dirty`);
  }

  // 2. Fast-forward only. A merge commit in a shared checkout is not an upgrade.
  const before = exec('git', ['rev-parse', 'HEAD']);
  const pull = exec('git', ['pull', '--ff-only']);
  if (pull.status !== 0) {
    return fail('git-pull', pull.stderr.trim() || 'git pull --ff-only exited non-zero');
  }
  log('git pull --ff-only: ok');

  // 3. Reinstall only when the pull moved the lockfile.
  let lockfileChanged = true;
  if (before.status === 0) {
    const beforeSha = before.stdout.trim();
    const diff = exec('git', ['diff', '--name-only', beforeSha, 'HEAD', '--', LOCKFILE]);
    if (diff.status !== 0) {
      return fail('lockfile-diff', diff.stderr.trim() || 'git diff exited non-zero');
    }
    lockfileChanged = diff.stdout
      .split('\n')
      .some((line) => line.trim() === LOCKFILE);
  } else {
    log('no HEAD before the pull; running npm ci to be safe');
  }
  if (lockfileChanged) {
    log(`${LOCKFILE} changed; running npm ci`);
    const ci = exec('npm', ['ci']);
    if (ci.status !== 0) {
      return fail('npm-ci', ci.stderr.trim() || 'npm ci exited non-zero');
    }
  } else {
    log(`${LOCKFILE} unchanged; skipping npm ci`);
  }

  // 4. Build both halves through the normal entry points.
  log('running npm run build');
  const build = exec('npm', ['run', 'build']);
  if (build.status !== 0) {
    return fail('npm-build', build.stderr.trim() || 'npm run build exited non-zero');
  }

  // 5. Read what the fresh build says the running process should report.
  const packageJson = readJsonObject(path.join(root, 'package.json'));
  if (!packageJson.ok) {
    return fail('read-package-json', packageJson.reason);
  }
  if (typeof packageJson.value.version !== 'string' || packageJson.value.version === '') {
    return fail('read-package-json', 'package.json has no non-empty string version');
  }
  expectedVersion = packageJson.value.version;

  const buildInfo = readJsonObject(path.join(root, BUILD_INFO_PATH));
  if (!buildInfo.ok) {
    return fail('read-build-info', buildInfo.reason);
  }
  if (typeof buildInfo.value.gitSha !== 'string' || buildInfo.value.gitSha === '') {
    return fail('read-build-info', `${BUILD_INFO_PATH} has no non-empty string gitSha`);
  }
  expectedBuildSha = buildInfo.value.gitSha;

  // 6. Restart onto the build, then prove the running process changed.
  log(`restarting systemctl --user ${service}`);
  const restart = exec('systemctl', ['--user', 'restart', service]);
  if (restart.status !== 0) {
    return fail('systemctl-restart', restart.stderr.trim() || `systemctl --user restart ${service} exited non-zero`);
  }

  const deadline = Date.now() + timeoutMs;
  log(
    `polling ${healthUrl} until version=${expectedVersion} and buildSha=${expectedBuildSha} (timeout ${timeoutMs}ms)`,
  );
  for (;;) {
    try {
      lastReading = await fetchHealth(healthUrl);
    } catch (error) {
      lastReading = null;
      log(`health probe failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (
      lastReading !== null &&
      String(lastReading.version) === expectedVersion &&
      String(lastReading.buildSha) === expectedBuildSha
    ) {
      log(`health matches: version=${expectedVersion} buildSha=${expectedBuildSha}`);
      return {
        exitCode: EXIT_OK,
        step: 'health-poll',
        reason: null,
        dirtyFiles,
        commands,
        lastReading,
        expectedVersion,
        expectedBuildSha,
      };
    }
    if (Date.now() >= deadline) {
      if (lastReading === null) {
        log(`health did not answer within ${timeoutMs}ms`);
      } else {
        log(`health did not match within ${timeoutMs}ms; last reading: ${JSON.stringify(lastReading)}`);
      }
      return fail('health-poll', `timed out after ${timeoutMs}ms`);
    }
    await sleep(pollIntervalMs);
  }
}

/**
 * Parses CLI arguments.
 *
 * @param {string[]} argv
 * @returns {{ ok: true, options: UpdateOptions } | { ok: false, reason: string }}
 */
export function parseArgs(argv) {
  /** @type {UpdateOptions} */
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--allow-dirty') {
      options.allowDirty = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      return { ok: false, reason: 'help' };
    }
    if (arg !== '--root' && arg !== '--service' && arg !== '--health-url' && arg !== '--timeout-ms' && arg !== '--poll-interval-ms') {
      return { ok: false, reason: `unknown argument: ${arg}` };
    }
    const value = argv[index + 1];
    if (value === undefined) {
      return { ok: false, reason: `${arg} needs a value` };
    }
    index += 1;
    if (arg === '--root') {
      options.root = value;
    } else if (arg === '--service') {
      options.service = value;
    } else if (arg === '--health-url') {
      options.healthUrl = value;
    } else {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return { ok: false, reason: `${arg} needs a non-negative number, got ${value}` };
      }
      if (arg === '--timeout-ms') {
        options.timeoutMs = parsed;
      } else {
        options.pollIntervalMs = parsed;
      }
    }
  }
  return { ok: true, options };
}

function usage() {
  return [
    'usage: node scripts/release/update-local-instance.mjs [--allow-dirty] [--root <dir>]',
    '       [--service <unit>] [--health-url <url>] [--timeout-ms <n>] [--poll-interval-ms <n>]',
  ].join('\n');
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
async function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    if (parsed.reason === 'help') {
      console.log(usage());
      return EXIT_OK;
    }
    console.error(`update-local-instance: ${parsed.reason}`);
    console.error(usage());
    return EXIT_USAGE;
  }
  const result = await runUpdate(parsed.options);
  return result.exitCode;
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH;
if (invokedDirectly) {
  main(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
