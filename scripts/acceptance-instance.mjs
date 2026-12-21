#!/usr/bin/env node
/**
 * A FRESH-ONLY, OWNED acceptance instance for verification work.
 *
 * WHY THIS FILE EXISTS (and why it is not `scripts/isolated-instance.sh`).
 * The older script made a copy of the live `auth.db`, started a server as a background child of
 * the calling shell, and stopped it by pid. Two of those properties are exactly wrong for an
 * environment another process (and later a person) has to inspect:
 *
 *   - a COPIED database is production state. This entry point never copies one: the database is
 *     created empty by the isolated server itself, and the only user, project and transcript are
 *     the ones it generates (`provenance: generated`).
 *   - a background child dies with the shell (or with the `systemd-run --scope` wrapper). This
 *     entry point runs the server in its OWN transient systemd user service, with finite resource
 *     limits, whose InvocationID/MainPID/procStart are read back from systemd and written to an
 *     ownership manifest.
 *
 * The other isolation rules are mechanical too: HOME, CLOUDPIT_HOME, DATABASE_PATH,
 * SERVER_SETTINGS_PATH, CLAUDE_CONFIG_DIR, QUAY_FLEET_HOME, the XDG roots, TMPDIR and every other
 * mutable side path are re-pointed under the private state root; the child environment is rebuilt
 * from an EMPTY base (`env -i`) so nothing inherited from the caller (production API keys, a
 * production DATABASE_PATH, a shell `cd`) can leak into it; and `residentRestore` is forced off
 * before the server boots, with `CLAUDE_SESSION_SCOPE_SWEEP=off` so booting it never reaps a live
 * server's session scopes.
 *
 * USAGE
 *   node scripts/acceptance-instance.mjs start  --worktree <abs> --state-dir <abs> --candidate <40-hex> [--settings-extra <abs-0600-json>] [--json]
 *   node scripts/acceptance-instance.mjs status --state-dir <abs> [--json]
 *   node scripts/acceptance-instance.mjs stop   --state-dir <abs> [--json]
 *
 * FAILURE IS NAMED. A bad argument, a candidate that is not the worktree's HEAD, a dirty source
 * tree, an existing-but-unknown state directory, a state directory that is actually production
 * state, or an identity mismatch during stop all print `{ok:false, error:<code>, message:...}` and
 * exit non-zero. None of them guess a production configuration or signal a process they cannot
 * prove they own.
 *
 * TEST SEAMS. Binaries and build commands are resolved from environment entries
 * (`ACCEPTANCE_SYSTEMD_RUN_BIN`, `ACCEPTANCE_SYSTEMCTL_BIN`, `ACCEPTANCE_NODE_BIN`, ...,
 * `ACCEPTANCE_BUILD_SERVER_CMD`, `ACCEPTANCE_BUILD_CLIENT_CMD`) so a deterministic test can run
 * the whole lifecycle against stub systemd/build/server executables. Their defaults are the real
 * tools; the acceptance probe never sets them.
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const UNIT_PREFIX = 'cloudpit-acceptance';
export const MANIFEST_NAME = 'instance.json';
export const SNAPSHOT_MARKER = '.snapshot.json';
export const DEFAULT_MEMORY_MAX = '2G';
export const DEFAULT_MEMORY_SWAP_MAX = '0';
export const DEFAULT_CPU_QUOTA = '200%';
export const DEFAULT_TASKS_MAX = '512';
export const DEFAULT_START_TIMEOUT_MS = 120_000;

/** The mutable paths every acceptance server must keep inside its private state root. */
export const MUTABLE_ENV_KEYS = [
  'HOME',
  'CLOUDPIT_HOME',
  'DATABASE_PATH',
  'SERVER_SETTINGS_PATH',
  'CLAUDE_CONFIG_DIR',
  'QUAY_FLEET_HOME',
  'CODEX_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'TMPDIR',
  'VOICE_DATA_DIR',
  'VOICE_CAPTURE_DIR',
  'VOICE_REALTIME_SETTINGS_PATH',
  'CLAUDE_CODE_PLUGIN_CACHE_DIR',
  'DEBUG_AGENT_HOME',
  'QUAY_DEPLOY_STATE_FILE',
];


// ---------------------------- SMALL UTILITIES ----------------------------

/** @param {string} filePath @returns {string} */
export function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/** @param {any} text @returns {string} */
export function sha256Text(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

/** @param {string} filePath @param {any} [fallback] @returns {any} */
export function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Writes JSON atomically (tmp file in the same directory, rename over the target). */
/** @param {string} filePath @param {any} value */
export function atomicWriteJson(filePath, value) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, filePath);
}

/** Writes a private (0600) file atomically. */
/** @param {string} filePath @param {any} text @param {number} [mode] */
export function atomicWriteFile(filePath, text, mode = 0o600) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(temporary, text, { mode });
  fs.renameSync(temporary, filePath);
}

/** Runs a command without throwing; the caller reads status/stdout/stderr. */
/** @param {string} bin @param {string[]} args @param {any} [options] @returns {any} */
export function runCommand(bin, args, options = {}) {
  const startedAt = Date.now();
  const result = spawnSync(bin, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 600_000,
    maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
    input: options.input,
  });
  return {
    bin,
    args,
    status: typeof result.status === 'number' ? result.status : null,
    signal: result.signal ?? null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? result.error.message : null,
    durationMs: Date.now() - startedAt,
  };
}

/** Reads `KEY=value` lines printed by `systemctl show` into an object. */
/** @param {any} stdout @returns {Record<string,string>} */
export function parseSystemctlShow(stdout) {
  /** @type {Record<string,string>} */
  const fields = {};
  for (const line of String(stdout).split('\n')) {
    const index = line.indexOf('=');
    if (index <= 0) continue;
    fields[line.slice(0, index)] = line.slice(index + 1);
  }
  return fields;
}

/** Field 22 (start time in clock ticks) of `/proc/<pid>/stat`; '' when unreadable. */
/** @param {number} pid @returns {string} */
export function procStart(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[19] ?? '';
  } catch {
    return '';
  }
}

/** @param {any} pid @returns {boolean} */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/** True when `candidate` is equal to or inside `parent` (both absolute, normalized). */
/** @param {any} candidate @param {any} parent @returns {boolean} */
export function pathInside(candidate, parent) {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** A realpath that tolerates a path that does not exist yet (resolves its existing prefix). */
/** @param {any} target @returns {string} */
export function realpathLoose(target) {
  let current = path.resolve(target);
  const suffix = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...suffix);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** Picks a free loopback port by asking the OS. */
/** @returns {Promise<number>} */
export async function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

/** @param {any} url @param {any} [options] @returns {Promise<any>} */
export function fetchJson(url, options = {}) {
  return fetch(url, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
  });
}
// ---------------------------- RESOLVED BINARIES ----------------------------

/**
 * Absolute executable paths, resolved BEFORE any HOME override so a later `HOME=<state>` cannot
 * change which node/npm/git/systemctl the instance runs.
 */
export function resolveBinaries(env = process.env) {
  /** @param {string} name @param {string} fallback @returns {string} */
  const fromEnvOr = (name, fallback) => {
    const value = env[name];
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
  };
  /** @param {string} value @returns {string} */
  const absolute = (value) => {
    if (path.isAbsolute(value)) return value;
    const found = findOnPath(value, env.PATH ?? '');
    return found ?? value;
  };
  return {
    node: absolute(fromEnvOr('ACCEPTANCE_NODE_BIN', process.execPath)),
    npm: absolute(fromEnvOr('ACCEPTANCE_NPM_BIN', 'npm')),
    git: absolute(fromEnvOr('ACCEPTANCE_GIT_BIN', 'git')),
    curl: absolute(fromEnvOr('ACCEPTANCE_CURL_BIN', 'curl')),
    systemctl: absolute(fromEnvOr('ACCEPTANCE_SYSTEMCTL_BIN', 'systemctl')),
    systemdRun: absolute(fromEnvOr('ACCEPTANCE_SYSTEMD_RUN_BIN', 'systemd-run')),
    env: absolute(fromEnvOr('ACCEPTANCE_ENV_BIN', '/usr/bin/env')),
    bash: absolute(fromEnvOr('ACCEPTANCE_BASH_BIN', '/bin/bash')),
  };
}

/** @param {string} name @param {string} pathValue @returns {string|null} */
function findOnPath(name, pathValue) {
  if (name.includes('/')) return fs.existsSync(name) ? name : null;
  for (const directory of String(pathValue).split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // An unreadable PATH entry is simply not a candidate.
    }
  }
  return null;
}

/** A named, non-zero failure. `code` is the stable machine-readable name. */
export class AcceptanceError extends Error {
  /** @param {string} code @param {string} message @param {any} [details] */
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'AcceptanceError';
    this.code = code;
    this.details = details;
  }
}

/** @param {string} code @param {string} message @param {any} [details] @returns {never} */
function fail(code, message, details) {
  throw new AcceptanceError(code, message, details);
}

// ---------------------------- STATE DIRECTORY RULES ----------------------------

/** The real user's own state directories an acceptance state root must never be placed in. */
function realHomeStateRoots() {
  const home = os.homedir();
  return ['.cloudpit', '.cloudcli', '.claude', '.quay-fleet', '.config/cloudpit', '.config/claudecodeui', '.codex']
    .map((relative) => realpathLoose(path.join(home, relative)));
}

/**
 * Validates a state directory for `start`.
 *
 * The directory must be absolute, must not be the filesystem root, must not sit inside the
 * candidate worktree's `.git`, and must not BE or live under the real user's own product state.
 * The returned `stateRoot` is the resolved absolute path; `stateReal` is its realpath.
 */
/** @param {any} stateDirArg @param {any} [worktreeArg] @returns {{stateRoot:string, stateReal:string}} */
export function validateStateDirForStart(stateDirArg, worktreeArg) {
  if (typeof stateDirArg !== 'string' || stateDirArg.trim() === '') {
    fail('state-dir-required', '--state-dir is required');
  }
  if (!path.isAbsolute(stateDirArg)) {
    fail('state-dir-not-absolute', `--state-dir must be absolute: ${stateDirArg}`);
  }
  const stateRoot = path.resolve(stateDirArg);
  if (stateRoot === path.parse(stateRoot).root) {
    fail('state-dir-out-of-bounds', '--state-dir must not be the filesystem root');
  }
  if (worktreeArg) {
    const gitDir = realpathLoose(path.join(path.resolve(worktreeArg), '.git'));
    if (pathInside(realpathLoose(stateRoot), gitDir)) {
      fail('state-dir-out-of-bounds', `--state-dir must not live inside the worktree's .git: ${stateRoot}`);
    }
  }
  const resolved = realpathLoose(stateRoot);
  for (const forbidden of realHomeStateRoots()) {
    if (pathInside(resolved, forbidden)) {
      fail(
        'state-dir-is-production-state',
        `--state-dir resolves into real user state (${forbidden}); refusing to write production state: ${stateRoot}`,
      );
    }
  }
  return { stateRoot, stateReal: resolved };
}

/** Reads the ownership manifest for a state directory, or null when it is absent. */
/** @param {string} stateRoot @returns {any} */
export function readManifest(stateRoot) {
  return readJson(path.join(stateRoot, MANIFEST_NAME));
}

/**
 * Resolves a state directory for `status`/`stop`.
 *
 * An absent or empty directory is the honest "nothing here" state. A non-empty directory
 * without a manifest is an UNKNOWN state and is refused by name rather than guessed at.
 */
/** @param {any} stateDirArg @returns {{stateRoot:string, manifest:any, absent:boolean}} */
export function readStateForQuery(stateDirArg) {
  if (typeof stateDirArg !== 'string' || stateDirArg.trim() === '') {
    fail('state-dir-required', '--state-dir is required');
  }
  if (!path.isAbsolute(stateDirArg)) {
    fail('state-dir-not-absolute', `--state-dir must be absolute: ${stateDirArg}`);
  }
  const stateRoot = path.resolve(stateDirArg);
  const manifestPath = path.join(stateRoot, MANIFEST_NAME);
  if (fs.existsSync(manifestPath)) {
    const manifest = readJson(manifestPath);
    if (!manifest || manifest.stateRoot !== stateRoot || typeof manifest.nonce !== 'string') {
      fail('manifest-invalid', `the ownership manifest at ${manifestPath} is unreadable or belongs to another state root`);
    }
    return { stateRoot, manifest, absent: false };
  }
  if (!fs.existsSync(stateRoot)) {
    return { stateRoot, manifest: null, absent: true };
  }
  let entries = [];
  try {
    entries = fs.readdirSync(stateRoot);
  } catch {
    entries = [];
  }
  if (entries.length === 0) {
    return { stateRoot, manifest: null, absent: true };
  }
  fail(
    'unknown-state',
    `${stateRoot} is non-empty but carries no ownership manifest; refusing to guess what owns it`,
  );
}

// ---------------------------- CHILD ENVIRONMENT ----------------------------

/**
 * Builds the controlled environment for the isolated server.
 *
 * Everything mutable points inside the state root. The returned `entries` array is exactly what
 * `env -i` receives, so no ambient variable (a production `DATABASE_PATH`, `ANTHROPIC_API_KEY`,
 * a caller `HOME`) reaches the child. `mutable` is the auditable subset the evidence records.
 */
/** @param {any} args @returns {{mutable: Record<string,string>, env: Record<string,string>, entries: string[]}} */
export function buildIsolatedEnv({ stateRoot, port, jwtSecret, binaries, extra = {} }) {
  const home = path.join(stateRoot, 'home');
  const cloudpit = path.join(stateRoot, 'cloudpit');
  const mutable = {
    HOME: home,
    CLOUDPIT_HOME: cloudpit,
    DATABASE_PATH: path.join(cloudpit, 'auth.db'),
    SERVER_SETTINGS_PATH: path.join(home, '.config', 'cloudpit', 'server.settings.json'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    QUAY_FLEET_HOME: path.join(stateRoot, 'quay-fleet'),
    CODEX_HOME: path.join(home, '.codex'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    TMPDIR: path.join(stateRoot, 'tmp'),
    VOICE_DATA_DIR: path.join(cloudpit, 'voice-data'),
    VOICE_CAPTURE_DIR: path.join(cloudpit, 'voice-capture'),
    VOICE_REALTIME_SETTINGS_PATH: path.join(home, '.config', 'cloudpit', 'voice-realtime.settings.json'),
    CLAUDE_CODE_PLUGIN_CACHE_DIR: path.join(home, '.claude', 'plugins'),
    DEBUG_AGENT_HOME: path.join(stateRoot, 'debug-agent'),
    QUAY_DEPLOY_STATE_FILE: path.join(stateRoot, 'quay-deploy-state.json'),
  };
  const nodeDirectory = path.dirname(binaries.node);
  const fixed = {
    PATH: [nodeDirectory, '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
    JWT_SECRET: jwtSecret,
    // The acceptance fixtures register/login through the LEGACY routes, so this isolated
    // instance is the single-user escape hatch. Pin it explicitly: ADR-008 §1 flips the UNSET
    // default to multi-user, whose boot preflight would also refuse this unprovisioned DB.
    SHARED_INSTANCE: '0',
    ...extra,
  };
  const all = { ...mutable, ...fixed };
  return {
    mutable,
    env: all,
    entries: Object.entries(all).map(([key, value]) => `${key}=${value}`),
  };
}

// ---------------------------- BUILD SNAPSHOT ----------------------------

/** @param {string} name @param {string[]} fallback @returns {string[]} */
function buildCommandFromEnv(name, fallback) {
  const raw = process.env[name];
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((entry) => typeof entry === 'string')) {
        return parsed;
      }
    } catch {
      // Fall through to the default; a malformed override is not a silent behaviour change.
    }
  }
  return fallback;
}

/** @param {string} source @param {string} destination @returns {boolean} */
function copyIfPresent(source, destination) {
  if (!fs.existsSync(source)) return false;
  fs.cpSync(source, destination, { recursive: true, dereference: false });
  return true;
}

/**
 * Builds (or reuses) a versioned snapshot and returns its record.
 *
 * The build runs in the candidate worktree, and the OUTPUT is copied into the state root before
 * the server is started. A later rebuild therefore writes the worktree (or a second worktree)
 * without ever overwriting the tree a running instance is serving.
 *
 * `force` uses a new snapshot id (timestamped) instead of reusing the candidate's.
 */
/** @param {any} args @returns {any} */
export function buildSnapshot({ worktree, candidate, tree, stateRoot, force = true, binaries, log = (/** @type {string} */ _message) => {} }) {
  const snapshotsRoot = path.join(stateRoot, 'snapshots');
  const baseId = `${candidate.slice(0, 12)}-${tree.slice(0, 12)}`;
  const existing = fs.existsSync(snapshotsRoot)
    ? fs.readdirSync(snapshotsRoot).filter((entry) => entry === baseId || entry.startsWith(`${baseId}-r`)).sort()
    : [];
  if (!force && existing.length > 0) {
    const reusable = existing.filter((entry) => entry === baseId).pop();
    if (reusable) {
      const snapshotDir = path.join(snapshotsRoot, reusable);
      const marker = readJson(path.join(snapshotDir, SNAPSHOT_MARKER));
      if (marker && marker.candidateSha === candidate && marker.treeSha === tree) {
        return { ...marker, reused: true };
      }
    }
  }

  const snapshotId = force ? `${baseId}-r${Date.now()}` : baseId;
  const snapshotDir = path.join(snapshotsRoot, snapshotId);
  fs.rmSync(snapshotDir, { recursive: true, force: true });
  fs.mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });

  const buildRoot = stateRoot;
  const buildEnv = {
    ...process.env,
    HOME: path.join(stateRoot, 'home'),
    XDG_CACHE_HOME: path.join(stateRoot, 'home', '.cache'),
    npm_config_cache: path.join(stateRoot, 'home', '.npm'),
    ACCEPTANCE_SNAPSHOT_ID: snapshotId,
  };

  const serverCommand = buildCommandFromEnv('ACCEPTANCE_BUILD_SERVER_CMD', [binaries.npm, 'run', 'build:server']);
  const clientCommand = buildCommandFromEnv('ACCEPTANCE_BUILD_CLIENT_CMD', [binaries.npm, 'run', 'build:client']);
  const serverBuild = runCommand(serverCommand[0], serverCommand.slice(1), {
    cwd: worktree,
    env: buildEnv,
    timeoutMs: 15 * 60_000,
  });
  log(`build:server exit=${serverBuild.status} durationMs=${serverBuild.durationMs}`);
  const clientBuild = runCommand(clientCommand[0], clientCommand.slice(1), {
    cwd: worktree,
    env: buildEnv,
    timeoutMs: 15 * 60_000,
  });
  log(`build:client exit=${clientBuild.status} durationMs=${clientBuild.durationMs}`);

  const serverInfoPath = path.join(worktree, 'dist-server', 'build-info.json');
  const clientInfoPath = path.join(worktree, 'dist', 'build-info.json');
  const serverInfo = readJson(serverInfoPath);
  const clientInfo = readJson(clientInfoPath);
  const serverEntrySource = path.join(worktree, 'dist-server', 'server', 'index.js');
  const clientIndexSource = path.join(worktree, 'dist', 'index.html');

  const buildRecord = {
    command: serverCommand,
    exitCode: serverBuild.status,
    durationMs: serverBuild.durationMs,
    stderrTail: serverBuild.stderr.slice(-2000),
  };
  const clientRecord = {
    command: clientCommand,
    exitCode: clientBuild.status,
    durationMs: clientBuild.durationMs,
    stderrTail: clientBuild.stderr.slice(-2000),
  };

  if (serverBuild.status !== 0) {
    fail('build-server-failed', `build:server exited ${serverBuild.status}: ${serverBuild.stderr.slice(-800)}`, { build: buildRecord });
  }
  if (clientBuild.status !== 0) {
    fail('build-client-failed', `build:client exited ${clientBuild.status}: ${clientBuild.stderr.slice(-800)}`, { build: clientRecord });
  }
  if (!fs.existsSync(serverEntrySource) || !fs.existsSync(clientIndexSource)) {
    fail('build-artifact-missing', 'the build did not produce dist-server/server/index.js and dist/index.html');
  }
  if (!serverInfo || serverInfo.gitSha !== candidate) {
    fail(
      'build-info-sha-mismatch',
      `dist-server/build-info.json gitSha=${serverInfo ? serverInfo.gitSha : 'missing'} does not match candidate ${candidate}`,
    );
  }
  if (!clientInfo || clientInfo.gitSha !== candidate) {
    fail(
      'client-build-info-sha-mismatch',
      `dist/build-info.json gitSha=${clientInfo ? clientInfo.gitSha : 'missing'} does not match candidate ${candidate}`,
    );
  }

  copyIfPresent(path.join(worktree, 'dist-server'), path.join(snapshotDir, 'dist-server'));
  copyIfPresent(path.join(worktree, 'dist'), path.join(snapshotDir, 'dist'));
  copyIfPresent(path.join(worktree, 'public'), path.join(snapshotDir, 'public'));

  const record = {
    snapshotId,
    snapshotDir,
    candidateSha: candidate,
    treeSha: tree,
    worktree,
    buildRoot,
    reused: false,
    serverBuild: buildRecord,
    clientBuild: clientRecord,
    buildInfo: { server: serverInfo, client: clientInfo },
    artifacts: {
      serverEntry: { path: path.join(snapshotDir, 'dist-server', 'server', 'index.js'), sha256: sha256File(path.join(snapshotDir, 'dist-server', 'server', 'index.js')) },
      clientIndex: { path: path.join(snapshotDir, 'dist', 'index.html'), sha256: sha256File(path.join(snapshotDir, 'dist', 'index.html')) },
      serverBuildInfo: { path: path.join(snapshotDir, 'dist-server', 'build-info.json'), sha256: sha256File(path.join(snapshotDir, 'dist-server', 'build-info.json')) },
      clientBuildInfo: { path: path.join(snapshotDir, 'dist', 'build-info.json'), sha256: sha256File(path.join(snapshotDir, 'dist', 'build-info.json')) },
    },
    createdAt: new Date().toISOString(),
  };
  atomicWriteJson(path.join(snapshotDir, SNAPSHOT_MARKER), record);
  return record;
}
// ---------------------------- SYSTEMD UNIT OPERATIONS ----------------------------

const SHOW_FIELDS = [
  'LoadState',
  'ActiveState',
  'SubState',
  'MainPID',
  'InvocationID',
  'ControlGroup',
  'ExecMainStartTimestampMonotonic',
  'ActiveEnterTimestampMonotonic',
  'NRestarts',
  'MemoryMax',
  'MemorySwapMax',
  'CPUQuotaPerSecUSec',
  'TasksMax',
];

/** `systemctl --user show` for one unit, always as a parsed object. */
/** @param {any} binaries @param {string} unit @returns {any} */
export function showUnit(binaries, unit) {
  const args = ['--user', 'show', unit];
  for (const field of SHOW_FIELDS) args.push('-p', field);
  const result = runCommand(binaries.systemctl, args, { timeoutMs: 20_000 });
  return { result, fields: parseSystemctlShow(result.stdout) };
}

/** The identity + resource reading of one unit. */
/** @param {any} binaries @param {string} unit @returns {any} */
export function unitIdentity(binaries, unit) {
  const { result, fields } = showUnit(binaries, unit);
  const mainPid = Number.parseInt(fields.MainPID ?? '0', 10) || 0;
  const activeState = fields.ActiveState ?? 'unknown';
  return {
    unit,
    systemctlExit: result.status,
    loadState: fields.LoadState ?? 'unknown',
    activeState,
    subState: fields.SubState ?? 'unknown',
    mainPid,
    invocationId: fields.InvocationID ?? '',
    controlGroup: fields.ControlGroup ?? '',
    execMainStartMonotonic: fields.ExecMainStartTimestampMonotonic ?? '',
    activeEnterMonotonic: fields.ActiveEnterTimestampMonotonic ?? '',
    nRestarts: Number.parseInt(fields.NRestarts ?? '0', 10) || 0,
    procStart: mainPid > 0 ? procStart(mainPid) : '',
    startIdentity: '',
    active: activeState === 'active' && mainPid > 0,
    resources: {
      memoryMaxBytes: parseSize(fields.MemoryMax),
      memorySwapMaxBytes: parseSize(fields.MemorySwapMax),
      cpuQuotaPerSecUSec: parseTimespanToMicros(fields.CPUQuotaPerSecUSec),
      tasksMax: Number.parseInt(fields.TasksMax ?? '0', 10) || 0,
    },
  };
}

/** @param {any} value @returns {number|null} */
/** Parses systemd's human timespan (e.g. `2s`, `500ms`, `1min`, or a bare second count). */
/** @param {any} value @returns {number} */
function parseTimespanToMicros(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (value === 'infinity') return Infinity;
  if (/^\d+(?:\.\d+)?$/.test(String(value))) return Math.round(Number(value) * 1_000_000);
  const match = /^(\d+(?:\.\d+)?)(us|µs|ms|s|min|h|d)$/.exec(String(value));
  if (!match) return 0;
  const scale = { us: 1, 'µs': 1, ms: 1_000, s: 1_000_000, min: 60_000_000, h: 3_600_000_000, d: 86_400_000_000 };
  return Math.round(Number(match[1]) * /** @type {Record<string, number>} */ (scale)[match[2]]);
}

/** @param {any} value @returns {number|null} */
function parseSize(value) {
  if (value === undefined) return null;
  if (value === 'infinity') return Infinity;
  if (/^\d+$/.test(value)) return Number.parseInt(value, 10);
  return null;
}

/** Pids whose `/proc/<pid>/cgroup` belongs to `controlGroup` (or one of its child groups). */
/** @param {string} controlGroup @returns {number[]} */
export function processesInControlGroup(controlGroup) {
  if (!controlGroup) return [];
  const pids = [];
  let entries = [];
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number.parseInt(entry, 10);
    if (pid === process.pid) continue;
    let cgroups = '';
    try {
      cgroups = fs.readFileSync(`/proc/${entry}/cgroup`, 'utf8');
    } catch {
      continue;
    }
    const lines = cgroups.split('\n').map((line) => line.slice(line.indexOf(':') + 1).replace(/^[^:]*:/, ''));
    if (lines.some((line) => line === controlGroup || line.startsWith(`${controlGroup}/`))) {
      pids.push(pid);
    }
  }
  return pids;
}

/** Units this instance owns: only the exact prefix + nonce, never a host-wide sweep. */
/** @param {any} binaries @param {string} nonce @returns {string[]} */
export function listOwnedUnits(binaries, nonce) {
  const prefix = `${UNIT_PREFIX}-${nonce}`;
  const result = runCommand(
    binaries.systemctl,
    ['--user', 'list-units', `${prefix}*`, '--all', '--no-legend', '--plain'],
    { timeoutMs: 20_000 },
  );
  const units = [];
  for (const line of result.stdout.split('\n')) {
    const name = line.trim().split(/\s+/)[0] ?? '';
    if (new RegExp(`^${prefix}[^\\s/]*\\.service$`).test(name)) units.push(name);
  }
  return units;
}

/** Whether anything is listening on the loopback port. */
/** @param {number} port @param {number} [timeoutMs] @returns {Promise<boolean>} */
export function portIsServing(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port <= 0) return resolve(false);
    const socket = net.connect({ host: '127.0.0.1', port });
    const finish = (/** @type {any} */ value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.on('connect', () => finish(true));
    socket.on('error', () => finish(false));
  });
}

/** Waits until `predicate()` is true or the budget elapses; returns the last reading. */
/** @param {() => any} predicate @param {number} timeoutMs @param {number} [intervalMs] @returns {Promise<any>} */
export async function waitFor(predicate, timeoutMs, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = await predicate();
    if (last) return last;
    if (Date.now() >= deadline) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// ---------------------------- STATE LAYOUT AND FIXTURE ----------------------------

/** @param {string} stateRoot */
export function ensureStateLayout(stateRoot) {
  const directories = [
    stateRoot,
    path.join(stateRoot, 'home'),
    path.join(stateRoot, 'home', '.config', 'cloudpit'),
    path.join(stateRoot, 'home', '.claude', 'projects'),
    path.join(stateRoot, 'cloudpit'),
    path.join(stateRoot, 'tmp'),
    path.join(stateRoot, 'projects'),
    path.join(stateRoot, 'snapshots'),
    path.join(stateRoot, 'logs'),
  ];
  for (const directory of directories) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(directory, 0o700);
    } catch {
      // A filesystem without POSIX modes is not this script's failure.
    }
  }
}

function generateCredential() {
  return {
    username: `acceptance_${randomBytes(6).toString('hex')}`,
    password: randomBytes(24).toString('base64url'),
    createdAt: new Date().toISOString(),
  };
}

/** @param {string} stateRoot @param {{rotate?: boolean}} [options] @returns {any} */
function readOrCreateCredentials(stateRoot, { rotate = false } = {}) {
  const credentialsPath = path.join(stateRoot, 'credentials.json');
  if (!rotate && fs.existsSync(credentialsPath)) {
    const existing = readJson(credentialsPath);
    if (existing && typeof existing.username === 'string' && typeof existing.password === 'string') {
      return { credentialsPath, credentials: existing };
    }
  }
  const credentials = generateCredential();
  atomicWriteJson(credentialsPath, credentials);
  return { credentialsPath, credentials };
}

/** @param {string} stateRoot @returns {any} */
function readOrCreateJwtSecret(stateRoot) {
  const secretsPath = path.join(stateRoot, 'secrets.json');
  const existing = readJson(secretsPath);
  if (existing && typeof existing.jwtSecret === 'string' && existing.jwtSecret.length >= 32) {
    return { secretsPath, jwtSecret: existing.jwtSecret };
  }
  const jwtSecret = randomBytes(32).toString('hex');
  atomicWriteJson(secretsPath, { jwtSecret });
  return { secretsPath, jwtSecret };
}

export const FIXTURE_PROJECT_NAME = 'Acceptance Fixture Project';
export const FIXTURE_SESSION_PROMPT = 'Acceptance fixture conversation';
export const FIXTURE_SESSION_REPLY = 'The isolated acceptance environment is reachable.';
/**
 * The assistant row's model in the private fixture transcript. It is the fallback when
 * `--fixture-model` is not given; when it is, the same token is written to BOTH the transcript
 * and the session row so a discussion launch copies it instead of falling back to
 * `claude-opus-5-5`.
 */
export const FIXTURE_SESSION_MODEL = 'claude-sonnet-5-5';
/** A model name is a single opaque token — never a command, path or shell fragment. */
export const FIXTURE_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * The ONLY environment variables a private provider env file may inject into the isolated
 * instance. Endpoint + one of the two credential spellings is all a real Anthropic-compatible
 * gateway needs; anything else would widen the secret surface this feature exists to keep narrow.
 */
export const PROVIDER_ENV_ALLOWED_KEYS = Object.freeze([
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
]);

/**
 * Reads a 0600 `KEY=VALUE` file without ever returning or logging the secret values.
 *
 * The returned `env` is what `buildIsolatedEnv` receives as `extra`; `variables` + `endpoint`
 * are the only facts the ownership manifest may record. Fail-closed on every ambiguity:
 * a relative path, a non-file, a mode other than 0600, an unknown key, an empty/oversized value,
 * a malformed endpoint, or duplicate assignment.
 *
 * @param {string} filePath @returns {{env: Record<string,string>, variables: string[], endpoint: string|null}}
 */
export function loadProviderEnvFile(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    fail('provider-env-file-required', '--provider-env-file requires a path');
  }
  if (!path.isAbsolute(filePath)) {
    fail('provider-env-file-not-absolute', `--provider-env-file must be absolute: ${filePath}`);
  }
  const resolved = path.resolve(filePath);
  /** @type {import('node:fs').Stats|null} */
  let stats = null;
  try {
    stats = fs.statSync(resolved);
  } catch {
    fail('provider-env-file-missing', `no provider env file at ${resolved}`);
  }
  if (!stats || !stats.isFile()) fail('provider-env-file-not-file', `${resolved} is not a regular file`);
  if ((stats.mode & 0o777) !== 0o600) {
    fail('provider-env-file-mode', `${resolved} must be mode 0600 (found 0${(stats.mode & 0o777).toString(8)})`);
  }

  let raw = '';
  try {
    raw = fs.readFileSync(resolved, 'utf8');
  } catch {
    fail('provider-env-file-unreadable', `${resolved} could not be read`);
  }

  /** @type {Record<string,string>} */
  const env = {};
  const variables = [];
  let endpoint = null;
  for (const [index, line] of raw.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf('=');
    if (separator <= 0) {
      fail('provider-env-line-invalid', `line ${index + 1} is not KEY=VALUE`);
    }
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    if (!PROVIDER_ENV_ALLOWED_KEYS.includes(key)) {
      fail('provider-env-key-unknown', `line ${index + 1} sets an unsupported variable: ${key}`);
    }
    if (Object.prototype.hasOwnProperty.call(env, key)) {
      fail('provider-env-key-duplicate', `line ${index + 1} re-assigns ${key}`);
    }
    if (value === '' || /[\r\n]/.test(value) || value.length > 4096) {
      fail('provider-env-value-invalid', `${key} must be a single non-empty value of at most 4096 characters`);
    }
    env[key] = value;
    variables.push(key);
    if (key === 'ANTHROPIC_BASE_URL') {
      let parsed = null;
      try {
        parsed = new URL(value);
      } catch {
        fail('provider-env-url-invalid', 'ANTHROPIC_BASE_URL must be an absolute URL');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        fail('provider-env-url-invalid', 'ANTHROPIC_BASE_URL must use http or https');
      }
      if (parsed.username !== '' || parsed.password !== '') {
        fail('provider-env-url-credentials', 'ANTHROPIC_BASE_URL must not embed credentials');
      }
      endpoint = parsed.origin + (parsed.pathname === '/' ? '/' : parsed.pathname);
    }
  }
  if (variables.length === 0) {
    fail('provider-env-empty', `${resolved} declares no provider environment variables`);
  }
  return { env, variables, endpoint };
}

// ---------------------------- SETTINGS EXTRA ----------------------------

/** The upper bound on a `--settings-extra` document; a settings file is small by construction. */
export const SETTINGS_EXTRA_MAX_BYTES = 256 * 1024;

/**
 * A canonical JSON encoding: object keys sorted at every depth, no insignificant whitespace.
 *
 * The settings-extra hash must identify the DOCUMENT, not its formatting, so a file re-saved by
 * an editor (same settings, different key order or indentation) hashes identically. Arrays keep
 * their order: order is data there.
 *
 * @param {unknown} value @returns {string}
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(/** @type {Record<string, unknown>} */ (value)[key])}`);
    return `{${entries.join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  return encoded === undefined ? 'null' : encoded;
}

/**
 * Reads and validates a `--settings-extra` document.
 *
 * The file is the SAME shape the server's settings loader accepts: a JSON object whose top-level
 * keys are settings BLOCKS (objects). Semantic per-key fallback stays where it already lives —
 * `server-settings.ts` never throws on a malformed knob — so this loader refuses only what that
 * loader would read as "not a settings document at all": a missing/relative/non-file path, a
 * file that is not 0600, invalid JSON, a non-object document, or a top-level value that is not an
 * object. Underscore-prefixed keys are the template's annotation convention and are skipped, the
 * same way the server ignores unknown keys.
 *
 * The returned `sha256` is over {@link canonicalJson} of the parsed document (the normalized
 * hash recorded in `instance.json`); `keys` are the block names the merge will apply.
 *
 * @param {string} filePath
 * @returns {{path: string, settings: Record<string, unknown>, sha256: string, keys: string[]}}
 */
export function loadSettingsExtra(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    fail('settings-extra-required', '--settings-extra requires a path');
  }
  if (!path.isAbsolute(filePath)) {
    fail('settings-extra-not-absolute', `--settings-extra must be absolute: ${filePath}`);
  }
  const resolved = path.resolve(filePath);
  /** @type {import('node:fs').Stats|null} */
  let stats = null;
  try {
    stats = fs.statSync(resolved);
  } catch {
    fail('settings-extra-missing', `no settings-extra file at ${resolved}`);
  }
  if (!stats || !stats.isFile()) fail('settings-extra-not-file', `${resolved} is not a regular file`);
  if ((stats.mode & 0o777) !== 0o600) {
    fail('settings-extra-mode', `${resolved} must be mode 0600 (found 0${(stats.mode & 0o777).toString(8)})`);
  }
  if (stats.size > SETTINGS_EXTRA_MAX_BYTES) {
    fail('settings-extra-too-large', `${resolved} is larger than ${SETTINGS_EXTRA_MAX_BYTES} bytes`);
  }

  let raw = '';
  try {
    raw = fs.readFileSync(resolved, 'utf8');
  } catch {
    fail('settings-extra-unreadable', `${resolved} could not be read`);
  }

  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('settings-extra-invalid-json', `${resolved} is not valid JSON`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('settings-extra-not-object', `${resolved} must contain one JSON object of settings blocks`);
  }

  const settings = /** @type {Record<string, unknown>} */ (parsed);
  const keys = [];
  for (const [key, value] of Object.entries(settings)) {
    if (key.startsWith('_')) continue;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      fail('settings-extra-schema', `${resolved}: top-level key "${key}" must be a JSON object`);
    }
    keys.push(key);
  }
  if (keys.length === 0) {
    fail('settings-extra-empty', `${resolved} declares no settings block`);
  }
  return { path: resolved, settings, sha256: sha256Text(canonicalJson(settings)), keys: keys.sort() };
}

/**
 * Shallow-merges a validated settings-extra document over the isolation base.
 *
 * Every extra block REPLACES the base block of the same name, except for the one isolation
 * invariant this entry point exists to guarantee: `residentRestore.enabled` is re-forced to
 * `false` after the merge, so `--settings-extra` can add knobs (fixture cards, quay entrypoints)
 * but cannot switch the boot-time resident restore pass back on. Other `residentRestore` fields
 * supplied by the extra are kept.
 *
 * @param {Record<string, unknown>} base @param {Record<string, unknown>} extra
 * @returns {Record<string, unknown>}
 */
export function mergeSettingsExtra(base, extra) {
  const merged = { ...base, ...extra };
  const residentRestore = merged.residentRestore;
  merged.residentRestore = residentRestore !== null && typeof residentRestore === 'object' && !Array.isArray(residentRestore)
    ? { .../** @type {Record<string, unknown>} */ (residentRestore), enabled: false }
    : { enabled: false };
  return merged;
}

/**
 * Writes the private fixture transcript BEFORE the server boots, so the initial transcript scan
 * indexes it. Returns the ids and paths the manifest and the probe record.
 *
 * A transcript is left untouched when it exists: that is what makes a restart keep the SAME
 * private session instead of replacing it with a fresh one.
 */
/** @param {{stateRoot:string, sessionId:string, model?:string}} args @returns {any} */
export function ensureFixtureTranscript({ stateRoot, sessionId, model = FIXTURE_SESSION_MODEL }) {
  const projectDir = path.join(stateRoot, 'projects', 'acceptance-fixture-project');
  fs.mkdirSync(projectDir, { recursive: true, mode: 0o700 });
  const claudeHome = path.join(stateRoot, 'home', '.claude');
  const directoryName = `${projectDir.replace(/[^a-zA-Z0-9]/g, '-')}`;
  const transcriptDir = path.join(claudeHome, 'projects', directoryName);
  fs.mkdirSync(transcriptDir, { recursive: true, mode: 0o700 });
  const transcriptPath = path.join(transcriptDir, `${sessionId}.jsonl`);
  if (!fs.existsSync(transcriptPath)) {
    const timestamp = new Date().toISOString();
    const rows = [
      {
        type: 'user',
        uuid: randomUUID(),
        sessionId,
        cwd: projectDir,
        timestamp,
        message: { role: 'user', content: [{ type: 'text', text: FIXTURE_SESSION_PROMPT }] },
      },
      {
        type: 'assistant',
        uuid: randomUUID(),
        sessionId,
        cwd: projectDir,
        timestamp,
        message: {
          role: 'assistant',
          model,
          content: [{ type: 'text', text: FIXTURE_SESSION_REPLY }],
        },
      },
    ];
    atomicWriteFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 0o600);
  }
  return {
    projectDir,
    projectName: FIXTURE_PROJECT_NAME,
    sessionId,
    transcriptPath,
    prompt: FIXTURE_SESSION_PROMPT,
    reply: FIXTURE_SESSION_REPLY,
    model,
  };
}

/**
 * Writes the model onto the fixture SESSION ROW of the private database.
 *
 * The transcript alone is not enough: the discussion lane compiles `launch.model` from the
 * session row (`discussion.routes.ts` `resolveSourceSession` → `row.model`), so a row whose
 * `model` is NULL makes the provider fall back to `claude-opus-5-5` — which a local gateway
 * rejects as `Invalid model name`. This is a target-only UPDATE of the one fixture session; a
 * restart re-runs it and writes the same value. The model token is not a secret, but it is
 * still the only thing written here.
 *
 * @param {{stateRoot:string, sessionId:string, model:string}} args @returns {Promise<any>}
 */
export async function seedFixtureSessionModel({ stateRoot, sessionId, model }) {
  if (typeof model !== 'string' || !FIXTURE_MODEL_PATTERN.test(model)) {
    fail('fixture-model-invalid', `--fixture-model must be a single model token: ${String(model)}`);
  }
  const databasePath = path.join(stateRoot, 'cloudpit', 'auth.db');
  if (!fs.existsSync(databasePath)) {
    fail('fixture-database-missing', `the isolated database is not present at ${databasePath}`);
  }

  /** @type {any} */
  let Database = null;
  try {
    ({ default: Database } = await import('better-sqlite3'));
  } catch {
    fail('fixture-database-driver-missing', 'better-sqlite3 is not resolvable from the acceptance script');
  }

  /** @type {any} */
  let database = null;
  try {
    database = new Database(databasePath, { timeout: 5_000 });
    database.pragma('busy_timeout = 5000');
    const table = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get();
    if (!table) {
      fail('fixture-sessions-table-missing', `${databasePath} has no sessions table`);
    }
    const before = database.prepare('SELECT model FROM sessions WHERE session_id = ?').get(sessionId);
    if (!before) {
      fail('fixture-session-row-missing', `the fixture session ${sessionId} has no row in ${databasePath}`);
    }
    const result = database.prepare(
      'UPDATE sessions SET model = ?, updated_at = CURRENT_TIMESTAMP WHERE session_id = ?',
    ).run(model, sessionId);
    if (result.changes !== 1) {
      fail('fixture-session-row-missing', `the fixture session ${sessionId} could not be updated (changes=${result.changes})`);
    }
    return {
      databasePath,
      sessionId,
      model,
      previousModel: before.model ?? null,
      changes: result.changes,
    };
  } catch (error) {
    if (error instanceof AcceptanceError) throw error;
    fail(
      'fixture-database-error',
      `could not seed the fixture session row: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    try {
      database?.close();
    } catch {
      // Closing a connection that was never opened is not a failure of the seeding itself.
    }
  }
  return null;
}

// ---------------------------- API FIXTURE PROVISIONING ----------------------------

/** @param {string} baseUrl @param {string} pathname @param {any} [options] @returns {Promise<any>} */
async function apiCall(baseUrl, pathname, options = {}) {
  const response = await fetchJson(`${baseUrl}${pathname}`, options);
  /** @type {any} */
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, ok: response.ok, body };
}

/** @param {any} entry @returns {string|null} */
function sessionIdOf(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const candidate = entry.sessionId ?? entry.id ?? entry.session_id;
  return typeof candidate === 'string' ? candidate : null;
}

/** Logs in (or registers the first private user) and ensures the fixture project + session. */
/** @param {any} options @returns {Promise<any>} */
export async function ensureFixtureApi({ baseUrl, stateRoot, sessionId, forceAuthFailure = false, fixtureModel = null, timeoutMs = 30_000 }) {
  const { credentialsPath, credentials } = readOrCreateCredentials(stateRoot, { rotate: forceAuthFailure === false && false });

  if (forceAuthFailure) {
    const rejected = await apiCall(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: credentials.username, password: `wrong-${randomBytes(6).toString('hex')}` },
    });
    if (rejected.ok) {
      fail('fixture-auth-failure-not-observed', 'the injected invalid credential was accepted by the isolated server');
    }
    fail('fixture-auth-failed', `the injected credential was rejected as expected (HTTP ${rejected.status})`);
  }

  let login = await apiCall(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username: credentials.username, password: credentials.password },
  });
  let token = typeof login.body?.token === 'string' ? login.body.token : '';
  if (!token) {
    const registered = await apiCall(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: credentials.username, password: credentials.password },
    });
    token = typeof registered.body?.token === 'string' ? registered.body.token : '';
    if (!token) {
      fail(
        'fixture-register-failed',
        `could not register the private fixture user (login HTTP ${login.status}, register HTTP ${registered.status})`,
      );
    }
  }

  // A fresh user is forced through the first-run onboarding wizard, which would hide the app
  // (and therefore the project/session the browser leg must open). Completing the wizard is
  // fixture provisioning, not a login shortcut: the login above still went through the standard
  // credential endpoint, and the browser still fills the standard form below.
  const onboarding = await apiCall(baseUrl, '/api/user/complete-onboarding', { method: 'POST', token });
  if (!onboarding.ok) {
    fail('fixture-onboarding-failed', `could not complete the private user's onboarding (HTTP ${onboarding.status})`);
  }

  const projectsResponse = await apiCall(baseUrl, '/api/projects', { token });
  const projects = Array.isArray(projectsResponse.body)
    ? projectsResponse.body
    : Array.isArray(projectsResponse.body?.projects)
      ? projectsResponse.body.projects
      : [];
  const projectDir = path.join(stateRoot, 'projects', 'acceptance-fixture-project');
  let project = projects.find((/** @type {any} */ entry) => {
    const value = entry.path ?? entry.fullPath ?? entry.project_path;
    return typeof value === 'string' && path.resolve(value) === path.resolve(projectDir);
  });
  if (!project) {
    const created = await apiCall(baseUrl, '/api/projects/create-project', {
      method: 'POST',
      token,
      body: { path: projectDir, customName: FIXTURE_PROJECT_NAME },
    });
    if (!created.ok || !created.body?.project) {
      fail('fixture-project-create-failed', `could not create the private fixture project (HTTP ${created.status})`);
    }
    project = created.body.project;
  }
  const projectId = project.projectId ?? project.project_id ?? null;

  const observed = await waitFor(async () => {
    const reading = await apiCall(baseUrl, '/api/projects', { token, timeoutMs: 15_000 }).catch(() => null);
    const collection = Array.isArray(reading?.body)
      ? reading.body
      : Array.isArray(reading?.body?.projects)
        ? reading.body.projects
        : [];
    const foundProject = collection.find((/** @type {any} */ entry) => {
      const value = entry.path ?? entry.fullPath ?? entry.project_path;
      return typeof value === 'string' && path.resolve(value) === path.resolve(projectDir);
    });
    if (!foundProject) return null;
    const sessions = Array.isArray(foundProject.sessions) ? foundProject.sessions : [];
    if (!sessions.some((/** @type {any} */ entry) => sessionIdOf(entry) === sessionId)) return null;
    return { projectId: foundProject.projectId ?? projectId, sessionCount: sessions.length };
  }, timeoutMs, 500);
  if (!observed) {
    fail(
      'fixture-session-missing',
      `the fixture session ${sessionId} did not appear under the fixture project within ${timeoutMs}ms`,
    );
  }

  // The API has confirmed the row exists, so the scanner's INSERT has landed. Only now write the
  // model onto it: the lane reads the row, not the transcript, when it compiles launch.model.
  const seeded = fixtureModel === null || fixtureModel === undefined
    ? null
    : await seedFixtureSessionModel({ stateRoot, sessionId, model: String(fixtureModel) });

  return {
    credentialsPath,
    username: credentials.username,
    projectId: observed.projectId ?? projectId,
    projectDir,
    sessionId,
    tokenPresent: true,
    sessionModel: seeded?.model ?? null,
    previousSessionModel: seeded?.previousModel ?? null,
  };
}
// ---------------------------- GIT AND WORKTREE ---------------------------------

/** @param {any} binaries @param {string} worktree @returns {any} */
export function gitInfo(binaries, worktree) {
  const head = runCommand(binaries.git, ['-C', worktree, 'rev-parse', 'HEAD'], { timeoutMs: 20_000 });
  const tree = runCommand(binaries.git, ['-C', worktree, 'rev-parse', 'HEAD^{tree}'], { timeoutMs: 20_000 });
  // Tracked modifications only: untracked build outputs / evidence artifacts are not source edits.
  const status = runCommand(binaries.git, ['-C', worktree, 'status', '--porcelain', '--untracked-files=no'], { timeoutMs: 20_000 });
  return {
    head: head.status === 0 ? head.stdout.trim() : '',
    tree: tree.status === 0 ? tree.stdout.trim() : '',
    trackedDirty: status.status === 0 ? status.stdout.trim() !== '' : true,
    trackedChanges: status.status === 0 ? status.stdout.trim().split('\n').filter(Boolean) : [],
  };
}

/** @param {string} label @param {any} value @returns {string} */
function requireAbsolute(label, value) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${label}-required`, `--${label} is required`);
  if (!path.isAbsolute(value)) fail(`${label}-not-absolute`, `--${label} must be absolute: ${value}`);
  return path.resolve(value);
}

// ---------------------------- TEARDOWN AND RESIDUALS ----------------------------

/** Verifies a unit name is the one this manifest owns, then stops exactly that unit. */
/** @param {{binaries:any, manifest:any}} args @returns {any} */
function stopOwnedUnit({ binaries, manifest }) {
  const expected = `${UNIT_PREFIX}-${manifest.nonce}`;
  if (manifest.unit !== expected) {
    fail('unit-not-owned', `manifest unit ${manifest.unit} is not the unit this nonce owns (${expected})`);
  }
  const before = unitIdentity(binaries, manifest.unit);
  if (!before.active && before.loadState !== 'active') {
    // A transient unit that FAILED on its own (e.g. EADDRINUSE) stays listed as `loaded failed`
    // until its failed state is cleared. Clearing it is what makes "no owned unit remains" true;
    // it is not a signal to any process, because none is running.
    runCommand(binaries.systemctl, ['--user', 'reset-failed', manifest.unit], { timeoutMs: 20_000 });
    return { signaled: false, before };
  }
  runCommand(binaries.systemctl, ['--user', 'stop', manifest.unit], { timeoutMs: 30_000 });
  runCommand(binaries.systemctl, ['--user', 'reset-failed', manifest.unit], { timeoutMs: 20_000 });
  return { signaled: true, before };
}

/** Waits for the unit and its cgroup processes to disappear, then reports what is left. */
/** @param {{binaries:any, manifest:any, waitMs?:number}} args @returns {Promise<any>} */
async function readResiduals({ binaries, manifest, waitMs = 25_000 }) {
  const cgroup = manifest.controlGroup ?? '';
  await waitFor(() => {
    const identity = unitIdentity(binaries, manifest.unit);
    const pids = processesInControlGroup(cgroup);
    return !identity.active && pids.length === 0;
  }, waitMs, 250);
  const identity = unitIdentity(binaries, manifest.unit);
  const pids = processesInControlGroup(cgroup);
  if (pids.length === 0 && manifest.mainPid && isPidAlive(manifest.mainPid)) {
    if (!manifest.procStart || procStart(manifest.mainPid) === manifest.procStart) pids.push(manifest.mainPid);
  }
  const listening = await portIsServing(manifest.port);
  // A listener is OURS only while our unit or one of its processes is alive. A port that stays
  // occupied after our unit is gone belongs to someone else (the port-conflict arm's occupant),
  // and counting it as our residual would blame us for a process we must not touch.
  const ownedListener = listening && (identity.active || pids.length > 0);
  return {
    unitActive: identity.active,
    unitPresent: identity.loadState !== 'not-found',
    pids,
    ownedResidualProcesses: pids.length,
    ownedResidualScopes: identity.active ? 1 : 0,
    ownedResidualListeners: ownedListener ? 1 : 0,
    listenerPort: ownedListener ? manifest.port : null,
  };
}

/** @param {any} binaries @param {string} unit @param {number} [lines] @returns {string} */
function journalTail(binaries, unit, lines = 60) {
  const journalctl = findOnPath('journalctl', process.env.PATH ?? '') ?? 'journalctl';
  const result = runCommand(journalctl, ['--user', '-u', unit, '-n', String(lines), '--no-pager', '--output=cat'], {
    timeoutMs: 15_000,
  });
  return result.status === 0 ? result.stdout.slice(-8000) : '';
}

/** @param {any} args @returns {any} */
function manifestBase({
  stateRoot,
  worktree,
  candidate,
  tree,
  nonce,
  unit,
  port,
  snapshot,
  env,
  fixture,
  providerEnv,
  settingsExtra,
  credentialsPath,
  settingsPath,
  secretsPath,
  platform,
}) {
  return {
    schemaVersion: 1,
    task: 'gap-isolated-acceptance-environment',
    nonce,
    stateRoot,
    worktree,
    candidateSha: candidate,
    treeSha: tree,
    unit,
    port,
    url: `http://127.0.0.1:${port}`,
    snapshot,
    env: env.mutable,
    mutableEnvKeys: MUTABLE_ENV_KEYS,
    fixture: {
      username: fixture?.username ?? null,
      projectId: fixture?.projectId ?? null,
      projectDir: fixture?.projectDir ?? null,
      projectName: fixture?.projectName ?? FIXTURE_PROJECT_NAME,
      sessionId: fixture?.sessionId ?? null,
      transcriptPath: fixture?.transcriptPath ?? null,
      prompt: fixture?.prompt ?? FIXTURE_SESSION_PROMPT,
      reply: fixture?.reply ?? FIXTURE_SESSION_REPLY,
      model: fixture?.model ?? FIXTURE_SESSION_MODEL,
    },
    providerEnv: providerEnv ?? null,
    settingsExtra: settingsExtra ?? null,
    credentialsPath,
    settingsPath,
    secretsPath,
    platform,
    createdAt: new Date().toISOString(),
  };
}

// ---------------------------- START ----------------------------

/** @param {any} options @param {any} [deps] @returns {Promise<any>} */
export async function startInstance(options, deps = {}) {
  const binaries = deps.binaries ?? resolveBinaries();
  const log = deps.log ?? ((/** @type {string} */ message) => process.stderr.write(`[acceptance-instance] ${message}\n`));
  const worktree = requireAbsolute('worktree', options.worktree);
  const candidate = String(options.candidate ?? '');
  const stateDirArg = options.stateDir;

  if (!/^[0-9a-f]{40}$/.test(candidate)) {
    fail('candidate-invalid', '--candidate must be a full 40-character lowercase git SHA');
  }
  /** @type {import('node:fs').Stats|null} */
  let stats = null;
  try {
    stats = fs.statSync(worktree);
  } catch {
    fail('worktree-missing', `--worktree does not exist: ${worktree}`);
  }
  if (!stats || !stats.isDirectory()) fail('worktree-not-directory', `--worktree is not a directory: ${worktree}`);

  const git = gitInfo(binaries, worktree);
  if (git.head !== candidate) {
    fail('candidate-mismatch', `--candidate ${candidate} is not the worktree HEAD ${git.head || '(unknown)'}`);
  }
  if (git.trackedDirty) {
    fail('worktree-dirty', `the candidate worktree has tracked modifications: ${git.trackedChanges.slice(0, 5).join(', ')}`);
  }

  const { stateRoot } = validateStateDirForStart(stateDirArg, worktree);
  ensureStateLayout(stateRoot);
  const manifestPath = path.join(stateRoot, MANIFEST_NAME);
  let previous = readManifest(stateRoot);
  if (previous && previous.unit) {
    const identity = unitIdentity(binaries, previous.unit);
    if (identity.active) {
      fail('already-running', `an owned instance is already running (${previous.unit}, pid ${identity.mainPid}); run stop first`);
    }
  }

  // Read the private provider environment BEFORE anything boots. Only the variable names and
  // the non-sensitive endpoint are ever persisted; the credential values travel solely in the
  // `env -i` entry list of the owned unit.
  const providerEnv = options.providerEnvFile === undefined || options.providerEnvFile === null
    ? null
    : loadProviderEnvFile(String(options.providerEnvFile));
  const providerExtra = providerEnv?.env ?? {};
  const fixtureModel = options.fixtureModel === undefined || options.fixtureModel === null
    ? null
    : String(options.fixtureModel).trim();
  if (fixtureModel !== null && !FIXTURE_MODEL_PATTERN.test(fixtureModel)) {
    fail('fixture-model-invalid', `--fixture-model must be a single model token: ${String(options.fixtureModel)}`);
  }

  // Validate the extra settings BEFORE anything boots. The merge is written with the isolation
  // artifact below; the manifest records the extra document's normalized hash so an evidence
  // reader can prove which knobs the instance actually booted with.
  const settingsExtra = options.settingsExtra === undefined || options.settingsExtra === null
    ? null
    : loadSettingsExtra(String(options.settingsExtra));

  const envProbe = buildIsolatedEnv({
    stateRoot,
    port: 0,
    jwtSecret: 'probe',
    binaries,
    extra: providerExtra,
  });
  if (!previous && fs.existsSync(envProbe.mutable.DATABASE_PATH)) {
    fail(
      'state-not-fresh',
      `the state root already carries a database but no ownership manifest: ${envProbe.mutable.DATABASE_PATH}`,
    );
  }

  const nonce = previous?.nonce ?? randomBytes(8).toString('hex');
  const unit = `${UNIT_PREFIX}-${nonce}`;
  const sessionId = previous?.fixture?.sessionId ?? randomUUID();
  const { jwtSecret, secretsPath } = readOrCreateJwtSecret(stateRoot);
  const settingsPath = envProbe.mutable.SERVER_SETTINGS_PATH;

  // The isolation artifact, written before the server boots: there is no window in which the
  // server could read a different value. `--settings-extra` is shallow-merged over it (the
  // isolation invariant `residentRestore.enabled=false` survives every merge), so the documented
  // screenshot flow no longer needs a hand edit + `systemctl restart`.
  const settingsBase = { residentRestore: { enabled: false } };
  atomicWriteJson(
    settingsPath,
    settingsExtra === null ? settingsBase : mergeSettingsExtra(settingsBase, settingsExtra.settings),
  );
  const fixtureTranscript = ensureFixtureTranscript({ stateRoot, sessionId, model: fixtureModel ?? FIXTURE_SESSION_MODEL });
  const snapshot = buildSnapshot({
    worktree,
    candidate,
    tree: git.tree,
    stateRoot,
    force: Boolean(options.rebuild),
    binaries,
    log,
  });

  let port = options.port === undefined || options.port === null ? await pickFreePort() : Number(options.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('port-invalid', `invalid --port: ${options.port}`);
  const env = buildIsolatedEnv({ stateRoot, port, jwtSecret, binaries, extra: providerExtra });
  for (const value of Object.values(env.mutable)) {
    const directory = value.endsWith('.json') || value.endsWith('.db') ? path.dirname(value) : value;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  const platform = {
    node: binaries.node,
    npm: binaries.npm,
    git: binaries.git,
    systemctl: binaries.systemctl,
    systemdRun: binaries.systemdRun,
    env: binaries.env,
  };

  const unitArgs = [
    '--user',
    `--unit=${unit}.service`,
    `--description=Cloudpit acceptance instance ${nonce}`,
    `--working-directory=${snapshot.snapshotDir}`,
    `-p`, `MemoryMax=${process.env.ACCEPTANCE_MEMORY_MAX ?? DEFAULT_MEMORY_MAX}`,
    `-p`, `MemorySwapMax=${process.env.ACCEPTANCE_MEMORY_SWAP_MAX ?? DEFAULT_MEMORY_SWAP_MAX}`,
    `-p`, `CPUQuota=${process.env.ACCEPTANCE_CPU_QUOTA ?? DEFAULT_CPU_QUOTA}`,
    `-p`, `TasksMax=${process.env.ACCEPTANCE_TASKS_MAX ?? DEFAULT_TASKS_MAX}`,
    '--',
    binaries.env,
    '-i',
    ...env.entries,
    binaries.node,
    path.join(snapshot.snapshotDir, 'dist-server', 'server', 'index.js'),
  ];
  log(`starting ${unit}.service from snapshot ${snapshot.snapshotId} on 127.0.0.1:${port}`);

  const spawn = runCommand(binaries.systemdRun, unitArgs, { timeoutMs: 60_000 });
  if (spawn.status !== 0) {
    fail('unit-start-failed', `systemd-run exited ${spawn.status}: ${spawn.stderr.slice(-1200)}`);
  }

  /** @type {any} */
  let manifest = {
    ...manifestBase({
      stateRoot,
      worktree,
      candidate,
      tree: git.tree,
      nonce,
      unit,
      port,
      snapshot,
      env,
      fixture: { ...fixtureTranscript, username: null, projectId: null },
      providerEnv: providerEnv === null ? null : { variables: providerEnv.variables, endpoint: providerEnv.endpoint },
      settingsExtra: settingsExtra === null
        ? null
        : { path: settingsExtra.path, sha256: settingsExtra.sha256, keys: settingsExtra.keys },
      credentialsPath: path.join(stateRoot, 'credentials.json'),
      settingsPath,
      secretsPath,
      platform,
    }),
    phase: 'starting',
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(manifestPath, manifest);

  /** @param {any} error @returns {Promise<any>} */
  const failAfterSpawn = async (error) => {
    const identity = unitIdentity(binaries, unit);
    manifest = {
      ...manifest,
      // Record the identity systemd actually gave the unit before teardown, so the residual
      // reading can find the cgroup and the process it is supposed to be reaping.
      ...(identity.active
        ? {
            invocationId: identity.invocationId,
            mainPid: identity.mainPid,
            procStart: identity.procStart,
            controlGroup: identity.controlGroup,
          }
        : {}),
      phase: 'failed',
      lastError: { code: error.code ?? 'start-failed', message: error.message },
      journalTail: journalTail(binaries, unit),
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(manifestPath, manifest);
    try {
      stopOwnedUnit({ binaries, manifest });
    } catch {
      // A refusal here would replace the real failure with a secondary one; the manifest records it.
    }
    const residuals = await readResiduals({ binaries, manifest });
    atomicWriteJson(manifestPath, { ...manifest, residuals, updatedAt: new Date().toISOString() });
    return residuals;
  };

  try {
    if (options.fault === 'after-spawn') {
      fail('injected-after-spawn', 'injected fault arm: failing after the unit was spawned');
    }

    const health = await waitFor(async () => {
      const identity = unitIdentity(binaries, unit);
      if (!identity.active) return null;
      try {
        const response = await fetchJson(`http://127.0.0.1:${port}/health`, { timeoutMs: 3_000 });
        if (!response.ok) return null;
        const body = /** @type {any} */ (await response.json());
        if (body?.status !== 'ok') return null;
        return { identity, body };
      } catch {
        return null;
      }
    }, Number(process.env.ACCEPTANCE_START_TIMEOUT_MS ?? DEFAULT_START_TIMEOUT_MS), 300);

    if (!health) {
      fail('health-timeout', `the owned unit ${unit}.service never answered /health on 127.0.0.1:${port}`);
    }
    const identity = unitIdentity(binaries, unit);
    const buildSha = health.body?.buildSha;
    if (buildSha !== candidate) {
      fail(
        'health-build-mismatch',
        `the instance reports buildSha=${String(buildSha)} but the candidate is ${candidate}`,
      );
    }
    const startIdentity = `${identity.invocationId}@${identity.execMainStartMonotonic}`;
    manifest = {
      ...manifest,
      phase: 'running',
      invocationId: identity.invocationId,
      mainPid: identity.mainPid,
      procStart: identity.procStart,
      controlGroup: identity.controlGroup,
      execMainStartMonotonic: identity.execMainStartMonotonic,
      startIdentity,
      resources: identity.resources,
      health: { status: health.body.status, buildSha, builtAt: health.body.builtAt ?? null, checkedAt: new Date().toISOString() },
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(manifestPath, manifest);

    const fixture = await ensureFixtureApi({
      baseUrl: `http://127.0.0.1:${port}`,
      stateRoot,
      sessionId,
      forceAuthFailure: options.fault === 'auth-failure',
      fixtureModel,
    });
    manifest = {
      ...manifest,
      fixture: {
        ...manifest.fixture,
        username: fixture.username,
        projectId: fixture.projectId,
        projectDir: fixture.projectDir,
        sessionId: fixture.sessionId,
        model: fixture.sessionModel ?? manifest.fixture.model,
        previousModel: fixture.previousSessionModel,
      },
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(manifestPath, manifest);

    if (options.fault === 'after-auth') {
      fail('injected-after-auth', 'injected fault arm: failing after fixture authentication and project/session provisioning');
    }

    return {
      ok: true,
      state: 'running',
      unit,
      unitPath: `${unit}.service`,
      stateRoot,
      worktree,
      candidateSha: candidate,
      treeSha: git.tree,
      snapshotId: snapshot.snapshotId,
      snapshotDir: snapshot.snapshotDir,
      reusedSnapshot: Boolean(snapshot.reused),
      url: `http://127.0.0.1:${port}`,
      port,
      mainPid: identity.mainPid,
      procStart: identity.procStart,
      invocationId: identity.invocationId,
      controlGroup: identity.controlGroup,
      startIdentity,
      resources: identity.resources,
      buildSha,
      fixture: manifest.fixture,
      providerEnv: manifest.providerEnv,
      settingsExtra: manifest.settingsExtra,
      env: env.mutable,
      settingsPath,
      credentialsPath: fixture.credentialsPath,
      secretsPath,
      snapshot,
    };
  } catch (error) {
    const residuals = await failAfterSpawn(error);
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { residuals });
  }
}
// ---------------------------- STATUS ----------------------------

const ZERO_RESIDUALS = {
  unitActive: false,
  unitPresent: false,
  pids: [],
  ownedResidualProcesses: 0,
  ownedResidualScopes: 0,
  ownedResidualListeners: 0,
  listenerPort: null,
};

/** @param {any} options @param {any} [deps] @returns {Promise<any>} */
export async function statusInstance(options, deps = {}) {
  const binaries = deps.binaries ?? resolveBinaries();
  const { stateRoot, manifest, absent } = readStateForQuery(options.stateDir);
  if (absent) {
    return {
      ok: true,
      state: 'absent',
      running: false,
      healthy: false,
      stateRoot,
      residuals: { ...ZERO_RESIDUALS },
    };
  }

  const identity = unitIdentity(binaries, manifest.unit);
  const mismatch = [];
  if (identity.active) {
    if (manifest.invocationId && identity.invocationId !== manifest.invocationId) mismatch.push('invocationId');
    if (manifest.mainPid && identity.mainPid !== manifest.mainPid) mismatch.push('mainPid');
    if (manifest.procStart && identity.procStart && identity.procStart !== manifest.procStart) mismatch.push('procStart');
  }
  const identityMismatch = mismatch.length > 0;
  const running = identity.active && !identityMismatch;

  let healthy = false;
  let health = null;
  if (running) {
    try {
      const response = await fetchJson(`http://127.0.0.1:${manifest.port}/health`, { timeoutMs: 4_000 });
      if (response.ok) {
        health = /** @type {any} */ (await response.json());
        healthy = health?.status === 'ok';
      }
    } catch {
      healthy = false;
    }
  }
  const residuals = await readResiduals({ binaries, manifest, waitMs: 0 });
  const state = identityMismatch
    ? 'identity-mismatch'
    : running
      ? 'running'
      : identity.active
        ? 'running-unverified'
        : manifest.phase === 'failed'
          ? 'failed'
          : 'stopped';

  /** @type {any} */
  const result = {
    ok: !identityMismatch,
    state,
    running,
    healthy,
    identityMismatch,
    stateRoot,
    unit: manifest.unit,
    port: manifest.port,
    url: manifest.port ? `http://127.0.0.1:${manifest.port}` : null,
    mainPid: identity.mainPid || manifest.mainPid || null,
    procStart: identity.procStart || manifest.procStart || null,
    invocationId: identity.invocationId || manifest.invocationId || null,
    controlGroup: identity.controlGroup || manifest.controlGroup || null,
    candidateSha: manifest.candidateSha,
    buildSha: health?.buildSha ?? null,
    buildMatches: health?.buildSha === manifest.candidateSha,
    resources: identity.resources ?? manifest.resources ?? null,
    residuals,
    fixture: manifest.fixture ?? null,
  };
  if (identityMismatch) {
    result.error = 'identity-mismatch';
    result.message = `refusing to report the unit as this instance's: ${mismatch.join(', ')} changed since the manifest was written`;
  }
  return result;
}

// ---------------------------- STOP ----------------------------

/** @param {any} options @param {any} [deps] @returns {Promise<any>} */
export async function stopInstance(options, deps = {}) {
  const binaries = deps.binaries ?? resolveBinaries();
  const { stateRoot, manifest, absent } = readStateForQuery(options.stateDir);
  if (absent) {
    return {
      ok: true,
      state: 'absent',
      stopped: false,
      idempotent: true,
      stateRoot,
      residuals: { ...ZERO_RESIDUALS },
    };
  }

  if (manifest.phase === 'stopped') {
    const residuals = await readResiduals({ binaries, manifest, waitMs: 5_000 });
    return {
      ok: true,
      state: 'stopped',
      stopped: false,
      idempotent: true,
      stateRoot,
      unit: manifest.unit,
      residuals,
    };
  }

  const expectedUnit = `${UNIT_PREFIX}-${manifest.nonce}`;
  if (manifest.unit !== expectedUnit) {
    fail(
      'unit-not-owned',
      `refusing to stop ${String(manifest.unit)}: only ${expectedUnit} is owned by this state root's nonce`,
    );
  }

  const identity = unitIdentity(binaries, manifest.unit);
  if (!identity.active) {
    const residuals = await readResiduals({ binaries, manifest, waitMs: 5_000 });
    atomicWriteJson(path.join(stateRoot, MANIFEST_NAME), {
      ...manifest,
      phase: 'stopped',
      stoppedAt: new Date().toISOString(),
      residuals,
      updatedAt: new Date().toISOString(),
    });
    return {
      ok: true,
      state: 'stopped',
      stopped: false,
      idempotent: true,
      stateRoot,
      unit: manifest.unit,
      residuals,
    };
  }

  // The ownership proof is the UNIT NAME, not the process identity. The name embeds this state
  // root's nonce (validated above), so a `systemctl --user restart <unit>` — which keeps the name
  // but changes InvocationID/MainPID/procStart — is still the unit this state root owns. That is
  // exactly the hand-restart the documented screenshot flow performs after editing the settings
  // file; refusing it left the flow unable to stop the instance it started.
  //
  // A DIFFERENT unit name was refused above (`unit-not-owned`), and a manifest bound to another
  // state root was refused by `readStateForQuery` (`manifest-invalid`), both before any signal.
  // On same-unit drift, re-anchor the manifest to the CURRENT identity first, so the residual
  // reading below scans the process that is actually running rather than the one that is gone.
  const drift = [];
  if (manifest.invocationId && identity.invocationId !== manifest.invocationId) drift.push('invocationId');
  if (manifest.mainPid && identity.mainPid !== manifest.mainPid) drift.push('mainPid');
  if (manifest.procStart && identity.procStart && identity.procStart !== manifest.procStart) drift.push('procStart');
  let current = manifest;
  if (drift.length > 0) {
    current = {
      ...manifest,
      invocationId: identity.invocationId,
      mainPid: identity.mainPid,
      procStart: identity.procStart,
      controlGroup: identity.controlGroup,
      execMainStartMonotonic: identity.execMainStartMonotonic,
      startIdentity: `${identity.invocationId}@${identity.execMainStartMonotonic}`,
      restartObserved: {
        changed: drift,
        previous: {
          invocationId: manifest.invocationId ?? null,
          mainPid: manifest.mainPid ?? null,
          procStart: manifest.procStart ?? null,
        },
        current: {
          invocationId: identity.invocationId,
          mainPid: identity.mainPid,
          procStart: identity.procStart,
        },
        observedAt: new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(path.join(stateRoot, MANIFEST_NAME), current);
  }

  stopOwnedUnit({ binaries, manifest: current });
  const residuals = await readResiduals({ binaries, manifest: current, waitMs: 30_000 });
  const clean = residuals.ownedResidualProcesses === 0
    && residuals.ownedResidualScopes === 0
    && residuals.ownedResidualListeners === 0;
  const updated = {
    ...current,
    phase: 'stopped',
    stoppedAt: new Date().toISOString(),
    residuals,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(path.join(stateRoot, MANIFEST_NAME), updated);
  if (!clean) {
    fail('stop-residuals', `stop left residual resources: ${JSON.stringify(residuals)}`, { residuals });
  }
  return {
    ok: true,
    state: 'stopped',
    stopped: true,
    idempotent: false,
    stateRoot,
    unit: manifest.unit,
    residuals,
  };
}

// ---------------------------- CLI ----------------------------

export const USAGE = `usage:
  node scripts/acceptance-instance.mjs start  --worktree <abs> --state-dir <abs> --candidate <40-hex> [--settings-extra <abs-0600-json>] [--json]
  node scripts/acceptance-instance.mjs status --state-dir <abs> [--json]
  node scripts/acceptance-instance.mjs stop   --state-dir <abs> [--json]

start also accepts:
  --rebuild          force a NEW versioned snapshot instead of reusing the candidate's
  --port <n>         bind an explicit loopback port (an occupied port is a named failure)
  --fault <arm>      inject one owned-instance failure: after-spawn | after-auth | auth-failure
  --fixture-model <m> name the fixture transcript's assistant model AND write it onto the fixture
                     session row (the discussion's source model); omitted means the transcript
                     default and the row is left untouched
  --settings-extra <abs-0600-json>
                     shallow-merge an extra settings document over the isolation base
                     {residentRestore:{enabled:false}} BEFORE the server boots. The file must be
                     absolute, mode 0600, and a JSON object of settings blocks; its normalized
                     (key-sorted) SHA-256 is recorded in instance.json. residentRestore.enabled
                     stays false after the merge.
  --provider-env-file <abs-0600>
                     inject ANTHROPIC_BASE_URL / ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN into the
                     isolated unit's env -i list. The file must be absolute and mode 0600; only the
                     variable names and endpoint are recorded in instance.json, never the values.

Environment seams (tests only): ACCEPTANCE_SYSTEMD_RUN_BIN, ACCEPTANCE_SYSTEMCTL_BIN,
ACCEPTANCE_NODE_BIN, ACCEPTANCE_NPM_BIN, ACCEPTANCE_GIT_BIN, ACCEPTANCE_BUILD_SERVER_CMD,
ACCEPTANCE_BUILD_CLIENT_CMD.`;

/** @param {string[]} argv @returns {{command: string|null, options: Record<string, any>}} */
export function parseArgv(argv) {
  /** @type {Record<string, any>} */
  const options = {};
  /** @type {string[]} */
  const positional = [];
  const takesValue = new Set(['worktree', 'state-dir', 'candidate', 'port', 'fault', 'provider-env-file', 'fixture-model', 'settings-extra']);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const [rawName, inlineValue] = token.slice(2).split('=', 2);
    const name = rawName === 'help' ? 'help' : rawName.replace(/-([a-z])/g, (/** @type {string} */ _, /** @type {string} */ letter) => letter.toUpperCase());
    if (name === 'json') {
      options.json = true;
      continue;
    }
    if (name === 'help') {
      options.help = true;
      continue;
    }
    if (name === 'rebuild') {
      options.rebuild = true;
      continue;
    }
    if (!takesValue.has(rawName)) fail('usage', `unknown option --${rawName}`);
    const value = inlineValue === undefined ? argv[++index] : inlineValue;
    if (value === undefined) fail('usage', `--${rawName} requires a value`);
    options[name] = value;
  }
  return { command: positional[0] ?? null, options };
}

/** @param {any} value */
export function printJson(value) {
  // Exactly one JSON object on stdout; human diagnostics stay on stderr.
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** @param {string[]} [argv] @returns {Promise<number>} */
export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgv(argv);
  } catch (error) {
    if (error instanceof AcceptanceError) {
      printJson({ ok: false, error: error.code, message: error.message });
      return 2;
    }
    throw error;
  }
  if (parsed.options.help || parsed.command === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    if (parsed.command === 'start') {
      const summary = await startInstance(parsed.options);
      printJson(summary);
      return summary.ok ? 0 : 1;
    }
    if (parsed.command === 'status') {
      const summary = await statusInstance(parsed.options);
      printJson(summary);
      return summary.ok ? 0 : 1;
    }
    if (parsed.command === 'stop') {
      const summary = await stopInstance(parsed.options);
      printJson(summary);
      return summary.ok ? 0 : 1;
    }
    process.stderr.write(`${USAGE}\n`);
    printJson({ ok: false, error: 'usage', message: 'a command is required: start | status | stop' });
    return 2;
  } catch (error) {
    const named = error instanceof AcceptanceError;
    printJson({
      ok: false,
      error: named ? error.code : 'internal',
      message: error instanceof Error ? error.message : String(error),
      ...(named && error.details ? { details: error.details } : {}),
      ...(error && typeof error === 'object' && 'residuals' in error ? { residuals: error.residuals } : {}),
    });
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => {
    process.exitCode = code;
  });
}

