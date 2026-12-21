#!/usr/bin/env node
/**
 * Captures the documentation screenshots from a DETACHED worktree pinned to an exact commit.
 *
 * WHY PINNED. The capture pipeline needs `--candidate == worktree HEAD` (checked by
 * `acceptance-instance.mjs start`). While the quay driver keeps fast-forwarding `develop`, a
 * capture run against the live checkout races that check: HEAD drifts between the `git rev-parse`
 * that names the candidate and the build that reads HEAD. The fix is not to pause the driver but
 * to check out one immutable commit into a throwaway worktree, capture there, and copy the result
 * back. (`--pause-<driver>` as the alternative is documented in `docs/user/screenshots.md` and
 * `docs/development/docs.md`.)
 *
 * WHAT IT DOES. Creates `git worktree add --detach <clean-path> <sha>`, symlinks `node_modules`,
 * asserts the resolved HEAD is the requested candidate (both SHAs printed on mismatch), runs the
 * existing pipeline FROM THE PINNED WORKTREE — `docs-demo-seed` → `capture-state --prepare` →
 * `acceptance-instance start` → `capture-screenshots` — copies `docs/screenshots` (which carries
 * `manifest.json`) back to the destination, and removes the worktree on both the success and the
 * failure path.
 *
 * `--dry-run` replaces only the heavy browser pipeline with a stub capture that writes a marker
 * PNG + `manifest.json` into the pinned worktree, so the create→symlink→copy-back→cleanup chain
 * is exercisable in a temporary repository without a build or a browser.
 *
 * USAGE
 *   node scripts/release/capture-screenshots-pinned.mjs --sha <40-hex> [--candidate <40-hex>] \
 *     [--repo <abs>] [--clean-path <abs>] [--dest <abs>] [--settings-extra <abs>] \
 *     [--quay-cli <abs>] [--dry-run] [--keep] [--json]
 *
 *   --sha          commit to pin the capture worktree to (required)
 *   --candidate    expected candidate SHA (defaults to --sha); != worktree HEAD fails closed
 *   --repo         repository the worktree is carved from (defaults to this checkout)
 *   --clean-path   where to create the detached worktree (defaults to
 *                  $XDG_RUNTIME_DIR/cloudpit-capture-<sha>; must not be under the live tree)
 *   --dest         tree that receives docs/screenshots (defaults to --repo)
 *   --settings-extra  a ready 0600 settings-extra JSON to pass to `acceptance-instance start`
 *   --quay-cli     quay CLI path; synthesises the cockpit + quay settings-extra block
 *   --dry-run      stub the browser capture (proves the pinning chain only)
 *   --keep         leave the worktree/state behind for inspection (default: always clean up)
 *
 * EXIT CODES: 0 captured and copied back; 1 a pipeline step failed; 2 usage or SHA mismatch.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = path.resolve(SCRIPT_DIR, '..', '..');

/** A failure with a stable code, so `main` can map it to an exit status. */
export class PinnedCaptureError extends Error {
  /** @param {string} message @param {string} code */
  constructor(message, code) {
    super(message);
    this.name = 'PinnedCaptureError';
    this.code = code;
  }
}

/** @param {string} value @returns {boolean} */
function isSha(value) {
  return /^[0-9a-f]{40}$/.test(value);
}

/** @param {string[]} argv @returns {Record<string, any>} */
export function parseArgs(argv) {
  /** @type {Record<string, any>} */
  const options = {
    sha: null,
    candidate: null,
    repo: DEFAULT_REPO,
    cleanPath: null,
    dest: null,
    settingsExtra: null,
    quayCli: null,
    dryRun: false,
    keep: false,
    json: false,
  };
  const takesValue = new Set(['sha', 'candidate', 'repo', 'clean-path', 'dest', 'settings-extra', 'quay-cli']);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--keep') options.keep = true;
    else if (arg === '--json') options.json = true;
    else if (takesValue.has(arg.slice(2))) {
      const value = argv[(index += 1)];
      if (value === undefined) throw new PinnedCaptureError(`${arg} requires a value`, 'usage');
      if (arg === '--sha') options.sha = value;
      else if (arg === '--candidate') options.candidate = value;
      else if (arg === '--repo') options.repo = value;
      else if (arg === '--clean-path') options.cleanPath = value;
      else if (arg === '--dest') options.dest = value;
      else if (arg === '--settings-extra') options.settingsExtra = value;
      else if (arg === '--quay-cli') options.quayCli = value;
    } else throw new PinnedCaptureError(`unknown argument: ${arg}`, 'usage');
  }
  if (!isSha(options.sha ?? '')) throw new PinnedCaptureError('--sha must be a 40-character lowercase git SHA', 'usage');
  options.candidate = options.candidate ?? options.sha;
  if (!isSha(options.candidate)) throw new PinnedCaptureError('--candidate must be a 40-character lowercase git SHA', 'usage');
  options.repo = path.resolve(options.repo);
  options.dest = path.resolve(options.dest ?? options.repo);
  if (options.settingsExtra !== null) options.settingsExtra = path.resolve(options.settingsExtra);
  if (options.quayCli !== null) options.quayCli = path.resolve(options.quayCli);
  return options;
}

/** The runtime root a clean, non-`/tmp`, non-`/home` capture path belongs under. */
/** @param {Record<string, string | undefined>} env @returns {string} */
export function defaultRuntimeDir(env) {
  if (env.XDG_RUNTIME_DIR) return env.XDG_RUNTIME_DIR;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return `/run/user/${uid}`;
}

/** @param {{ sha: string, cleanPath?: string | null, env?: Record<string, string | undefined> }} input */
export function resolveCleanPath({ sha, cleanPath, env = process.env }) {
  if (cleanPath) return path.resolve(cleanPath);
  return path.join(defaultRuntimeDir(env), `cloudpit-capture-${sha}`);
}

/** Runs git synchronously and returns stdout or throws a coded error. */
/** @param {string} cwd @param {string[]} args @returns {string} */
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new PinnedCaptureError(`git ${args.join(' ')} failed (exit ${result.status}): ${result.stderr.trim()}`, 'git-failed');
  }
  return result.stdout.trim();
}

/** Fails closed unless the expected candidate is the pinned worktree's HEAD. */
/** @param {string} candidate @param {string} head @returns {void} */
export function assertCandidateMatchesHead(candidate, head) {
  if (candidate !== head) {
    throw new PinnedCaptureError(
      `candidate-mismatch: --candidate ${candidate} is not the pinned worktree HEAD ${head}`,
      'candidate-mismatch',
    );
  }
}

/** Creates a detached worktree at `sha` and returns its resolved HEAD. */
/** @param {{ repo: string, sha: string, cleanPath: string }} input */
export function createPinnedWorktree({ repo, sha, cleanPath }) {
  if (fs.existsSync(cleanPath)) {
    throw new PinnedCaptureError(`clean path already exists: ${cleanPath}`, 'clean-path-exists');
  }
  fs.mkdirSync(path.dirname(cleanPath), { recursive: true });
  git(repo, ['worktree', 'add', '--detach', cleanPath, sha]);
  const head = git(cleanPath, ['rev-parse', 'HEAD']);
  return { worktreePath: cleanPath, head };
}

/** Symlinks the source checkout's node_modules into the worktree (a no-op when absent). */
/** @param {{ repo: string, worktreePath: string }} input @returns {string | null} */
export function linkNodeModules({ repo, worktreePath }) {
  const source = path.join(repo, 'node_modules');
  const target = path.join(worktreePath, 'node_modules');
  if (!fs.existsSync(source)) return null;
  if (fs.existsSync(target) || fs.lstatSync(target, { throwIfNoEntry: false })) return target;
  fs.symlinkSync(source, target, 'dir');
  return target;
}

/** Copies the capture artifacts from the pinned worktree back into the destination tree. */
/** @param {{ worktreePath: string, destRoot: string, artifacts?: string[] }} input */
export function copyBackArtifacts({ worktreePath, destRoot, artifacts = ['docs/screenshots'] }) {
  /** @type {string[]} */
  const copied = [];
  for (const relative of artifacts) {
    const source = path.join(worktreePath, relative);
    if (!fs.existsSync(source)) continue;
    const target = path.join(destRoot, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true, force: true });
    copied.push(relative);
  }
  return copied;
}

/** Removes the worktree (dir + git registration) on any exit path. */
/** @param {{ repo: string, worktreePath: string }} input */
export function removePinnedWorktree({ repo, worktreePath }) {
  try {
    git(repo, ['worktree', 'remove', '--force', worktreePath]);
  } catch {
    // A partially created worktree may not be registered; fall through to the hard removal.
  }
  try {
    git(repo, ['worktree', 'prune']);
  } catch {
    // prune is best-effort; the directory removal below is the invariant that matters.
  }
  fs.rmSync(worktreePath, { recursive: true, force: true });
}

/** A 1×1 PNG, enough for the copy-back chain to carry a real file end to end. */
const STUB_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** Writes a marker PNG + manifest into the pinned worktree, replacing the browser capture. */
/** @param {{ worktreePath: string, sha: string }} input */
export function stubCapture({ worktreePath, sha }) {
  const outDir = path.join(worktreePath, 'docs', 'screenshots');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'pinned-stub.png'), STUB_PNG);
  const manifest = {
    schema: 'docs-screenshots/v1',
    mode: 'stub',
    sourceSha: sha,
    shots: [{ slug: 'pinned-stub', file: 'docs/screenshots/pinned-stub.png' }],
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Runs one pipeline step from inside the pinned worktree; a non-zero exit fails the run. */
/** @param {string} worktreePath @param {string} scriptRelative @param {string[]} args */
function runStep(worktreePath, scriptRelative, args) {
  const scriptPath = path.join(worktreePath, scriptRelative);
  const result = spawnSync(process.execPath, [scriptPath, ...args], { cwd: worktreePath, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new PinnedCaptureError(
      `step failed: ${scriptRelative} (exit ${result.status})\n${(result.stderr ?? '').trim()}`,
      'step-failed',
    );
  }
  return result.stdout ?? '';
}

/** Synthesises the cockpit + quay settings-extra block the full capture needs. */
/** @param {{ stateDir: string, worktreePath: string, quayCli: string }} input @returns {string} */
export function writeSettingsExtra({ stateDir, worktreePath, quayCli }) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const file = path.join(stateDir, 'server-settings.json');
  const settings = {
    cockpit: { enabled: true, fixtureCards: true },
    quay: { entrypoints: { [worktreePath]: quayCli } },
  };
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

/** @param {string} stateDir @returns {string} */
function readBaseUrl(stateDir) {
  const manifestPath = path.join(stateDir, 'instance.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Number.isInteger(manifest.port) || manifest.port <= 0) {
    throw new PinnedCaptureError(`acceptance instance reported no port (${manifestPath})`, 'no-port');
  }
  return `http://127.0.0.1:${manifest.port}`;
}

/**
 * Runs the whole pinned chain and always removes the worktree (and, unless --keep, the state).
 * @param {Record<string, any>} options parsed options
 * @returns {Promise<Record<string, any>>} the run reading
 */
export async function runPinnedCapture(options) {
  const cleanPath = resolveCleanPath({ sha: options.sha, cleanPath: options.cleanPath });
  const stateDir = `${cleanPath}-state`;
  /** @type {string | null} */
  let worktreePath = null;
  let started = false;
  try {
    const created = createPinnedWorktree({ repo: options.repo, sha: options.sha, cleanPath });
    worktreePath = created.worktreePath;
    assertCandidateMatchesHead(options.candidate, created.head);
    const nodeModules = linkNodeModules({ repo: options.repo, worktreePath });

    if (options.dryRun) {
      stubCapture({ worktreePath, sha: created.head });
    } else {
      runStep(worktreePath, 'scripts/docs-demo-seed.mjs', ['--state-dir', stateDir, '--json']);
      runStep(worktreePath, 'scripts/docs/capture-state.mjs', ['--state-dir', stateDir, '--prepare', '--json']);
      /** @type {string | null} */
      let settingsExtra = options.settingsExtra;
      if (!settingsExtra && options.quayCli) {
        settingsExtra = writeSettingsExtra({ stateDir, worktreePath, quayCli: options.quayCli });
      }
      const startArgs = ['start', '--worktree', worktreePath, '--state-dir', stateDir, '--candidate', created.head, '--json'];
      if (settingsExtra) startArgs.push('--settings-extra', settingsExtra);
      runStep(worktreePath, 'scripts/acceptance-instance.mjs', startArgs);
      started = true;
      const baseUrl = readBaseUrl(stateDir);
      runStep(worktreePath, 'scripts/docs/capture-screenshots.mjs', [
        '--base-url', baseUrl, '--state-dir', stateDir, '--source-sha', created.head, '--json',
      ]);
    }

    const copied = copyBackArtifacts({ worktreePath, destRoot: options.dest });
    return {
      ok: true,
      mode: options.dryRun ? 'dry-run' : 'capture',
      sha: options.sha,
      candidate: options.candidate,
      head: created.head,
      cleanPath,
      stateDir,
      dest: options.dest,
      nodeModules,
      copiedArtifacts: copied,
    };
  } finally {
    if (started && worktreePath) {
      try {
        runStep(worktreePath, 'scripts/acceptance-instance.mjs', ['stop', '--state-dir', stateDir, '--json']);
      } catch {
        // The instance may already be gone; cleanup of the worktree/tree still proceeds.
      }
    }
    if (worktreePath && !options.keep) removePinnedWorktree({ repo: options.repo, worktreePath });
    if (!options.keep) fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

/** Runs the CLI only when this file is the entry point; importing it (tests) stays inert. */
function invokedDirectly() {
  try {
    return process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const reading = await runPinnedCapture(options);
    process.stdout.write(options.json ? `${JSON.stringify(reading)}\n` : `${JSON.stringify(reading, null, 2)}\n`);
  } catch (error) {
    const known = error instanceof PinnedCaptureError ? error : null;
    process.stderr.write(`capture-screenshots-pinned: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = known?.code === 'usage' || known?.code === 'candidate-mismatch' ? 2 : 1;
  }
}

if (invokedDirectly()) {
  main();
}
