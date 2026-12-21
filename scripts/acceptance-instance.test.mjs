/**
 * Criterion for `scripts/acceptance-instance.mjs`.
 *
 * WHAT THIS FILE IS THE READING OF. The entry point promises a FRESH-ONLY, OWNED, SYSTEMD-BACKED
 * acceptance instance. A source-literal check would prove none of that, so every claim below is
 * read by RUNNING the real script against a tiny fixture git worktree, a stub `systemd-run`, a
 * stub `systemctl` and a stub build/server that speaks the same `/health` and `/api` contract the
 * product does. The mechanism under test — argument validation, snapshot identity, the ownership
 * manifest, identity-checked stop, fault cleanup, and the env isolation table — is the script's,
 * not the product's.
 *
 * The old script's own criterion (`scripts/isolated-instance.test.mjs`) is deliberately NOT
 * rewritten: its restore-off / started>0-reaped / foreign-scope-untouched arms still run as they
 * were, and AC1 runs both files explicitly.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import Database from 'better-sqlite3';

import {
  FIXTURE_MODEL_PATTERN,
  FIXTURE_SESSION_MODEL,
  buildIsolatedEnv,
  canonicalJson,
  loadProviderEnvFile,
  loadSettingsExtra,
  mergeSettingsExtra,
  seedFixtureSessionModel,
} from './acceptance-instance.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'acceptance-instance.mjs');

// ---------------------------- STUB SERVER (runs inside the unit) ----------------------------

const STUB_SERVER_SOURCE = String.raw`
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const snapshotRoot = path.resolve(here, '..', '..');
const buildInfo = JSON.parse(fs.readFileSync(path.join(snapshotRoot, 'dist-server', 'build-info.json'), 'utf8'));
const stateRoot = path.dirname(process.env.HOME);
const projectDir = path.join(stateRoot, 'projects', 'acceptance-fixture-project');
const claudeProjects = path.join(process.env.HOME, '.claude', 'projects');
let sessionId = null;
let transcriptPath = null;
try {
  const directory = fs.readdirSync(claudeProjects)[0];
  const file = fs.readdirSync(path.join(claudeProjects, directory)).find((entry) => entry.endsWith('.jsonl'));
  sessionId = file ? file.replace(/\.jsonl$/, '') : null;
  transcriptPath = file ? path.join(claudeProjects, directory, file) : null;
} catch { sessionId = null; }

// The provider-env injection is observed from INSIDE the unit: the two credential spellings are
// reduced to a presence flag and a SHA-256, so a leak check elsewhere can still read the file.
try {
  fs.writeFileSync(path.join(stateRoot, 'provider-env-dump.json'), JSON.stringify({
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? null,
    hasApiKey: Boolean(process.env.ANTHROPIC_API_KEY),
    hasAuthToken: Boolean(process.env.ANTHROPIC_AUTH_TOKEN),
    authTokenSha256: process.env.ANTHROPIC_AUTH_TOKEN
      ? crypto.createHash('sha256').update(process.env.ANTHROPIC_AUTH_TOKEN).digest('hex')
      : null,
  }));
} catch { /* the observation is best-effort; the ownership manifest is the primary reading */ }

// The SERVER SETTINGS read is observed from INSIDE the unit: the file the launcher wrote before
// boot (SERVER_SETTINGS_PATH) is dumped verbatim, so the criterion reads what the isolated server
// itself would have read, not the launcher's own copy of the value it meant to write.
try {
  fs.writeFileSync(path.join(stateRoot, 'settings-dump.json'), JSON.stringify({
    path: process.env.SERVER_SETTINGS_PATH ?? null,
    settings: JSON.parse(fs.readFileSync(process.env.SERVER_SETTINGS_PATH, 'utf8')),
  }));
} catch { /* the ownership manifest + settings file remain the primary reading */ }

// The product's scanner INSERTs the session row before the API exposes it. This stub reproduces
// that shape with the real driver (resolved from the repository, not the snapshot — a snapshot
// carries no node_modules), so the script's model seeding is exercised against a real SQLite row.
try {
  const requireRepoModule = createRequire(path.join(${JSON.stringify(REPO_ROOT)}, 'package.json'));
  const Database = requireRepoModule('better-sqlite3');
  const cloudpit = path.join(stateRoot, 'cloudpit');
  fs.mkdirSync(cloudpit, { recursive: true, mode: 0o700 });
  const database = new Database(path.join(cloudpit, 'auth.db'), { timeout: 5000 });
  database.exec([
    'CREATE TABLE IF NOT EXISTS sessions (',
    '  session_id TEXT NOT NULL PRIMARY KEY,',
    "  provider TEXT NOT NULL DEFAULT 'claude',",
    '  provider_session_id TEXT,',
    '  project_path TEXT,',
    '  jsonl_path TEXT,',
    '  model TEXT,',
    '  effort TEXT,',
    '  model_provider_id TEXT,',
    '  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP',
    ')',
  ].join('\n'));
  if (sessionId) {
    database.prepare(
      'INSERT OR IGNORE INTO sessions (session_id, provider, provider_session_id, project_path, jsonl_path, model) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(sessionId, 'claude', sessionId, projectDir, transcriptPath, null);
  }
  database.close();
} catch { /* the database fixture is best-effort; the API still answers from the transcript */ }

let registered = null;
const port = Number(process.env.SERVER_PORT);
const health = () => ({
  status: 'ok',
  timestamp: new Date().toISOString(),
  installMode: 'git',
  version: 'fixture',
  buildSha: buildInfo.gitSha,
  builtAt: buildInfo.builtAt,
});

function send(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

const server = http.createServer((request, response) => {
  if (request.url === '/health') return send(response, 200, health());
  if (request.url === '/api/auth/login' || request.url === '/api/auth/register') {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      const body = JSON.parse(raw || '{}');
      if (request.url.endsWith('/register')) {
        if (registered) return send(response, 403, { error: 'exists' });
        registered = { username: body.username, password: body.password };
        return send(response, 200, { success: true, user: { id: '1', username: body.username }, token: 'stub-token' });
      }
      if (!registered || body.username !== registered.username || body.password !== registered.password) {
        return send(response, 401, { error: 'bad credentials' });
      }
      return send(response, 200, { success: true, user: { id: '1', username: registered.username }, token: 'stub-token' });
    });
    return;
  }
  if (request.url === '/api/user/complete-onboarding') {
    return send(response, 200, { success: true });
  }
  if (request.url === '/api/projects' || request.url.startsWith('/api/projects?')) {
    return send(response, 200, [{
      projectId: 'fixture-project',
      path: projectDir,
      fullPath: projectDir,
      displayName: 'Acceptance Fixture Project',
      sessions: sessionId ? [{ sessionId, name: 'Acceptance fixture conversation' }] : [],
      sessionMeta: { hasMore: false, total: sessionId ? 1 : 0 },
    }]);
  }
  if (request.url === '/api/projects/create-project') {
    return send(response, 200, {
      success: true,
      project: { projectId: 'fixture-project', path: projectDir, fullPath: projectDir, displayName: 'Acceptance Fixture Project', sessions: [] },
    });
  }
  send(response, 404, { error: 'not found' });
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

// ---------------------------- STUB BUILD ----------------------------

const STUB_BUILD_SERVER_SOURCE = String.raw`
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd() }).toString().trim();
const builtAt = new Date().toISOString();
fs.mkdirSync(path.join('dist-server', 'server'), { recursive: true });
fs.copyFileSync(process.env.STUB_SERVER_SOURCE, path.join('dist-server', 'server', 'index.js'));
fs.writeFileSync(path.join('dist-server', 'build-info.json'), JSON.stringify({ gitSha: sha, builtAt }));
`;

const STUB_BUILD_CLIENT_SOURCE = String.raw`
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd() }).toString().trim();
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync(path.join('dist', 'index.html'), '<!doctype html><title>fixture</title>');
fs.writeFileSync(path.join('dist', 'build-info.json'), JSON.stringify({ gitSha: sha, builtAt: new Date().toISOString() }));
`;

// ---------------------------- STUB SYSTEMD-USER TOOLS ----------------------------

const STUB_SYSTEMD_RUN_SOURCE = String.raw`#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
let unit = '';
let workingDirectory = process.cwd();
const separators = argv.indexOf('--');
const command = separators >= 0 ? argv.slice(separators + 1) : [];
for (let index = 0; index < (separators >= 0 ? separators : argv.length); index += 1) {
  const token = argv[index];
  if (token.startsWith('--unit=')) unit = token.slice('--unit='.length);
  if (token.startsWith('--working-directory=')) workingDirectory = token.slice('--working-directory='.length);
}
if (!unit || command.length === 0) {
  console.error('stub systemd-run: missing --unit or command');
  process.exit(2);
}
const stubRoot = process.env.STUB_SYSTEMD_ROOT;
if (!stubRoot) {
  console.error('stub systemd-run: STUB_SYSTEMD_ROOT is required');
  process.exit(2);
}
fs.mkdirSync(path.join(stubRoot, 'units'), { recursive: true });
const child = spawn(command[0], command.slice(1), {
  cwd: workingDirectory,
  env: process.env,
  detached: true,
  stdio: 'ignore',
});
child.unref();
fs.writeFileSync(
  path.join(stubRoot, 'units', unit + '.json'),
  JSON.stringify({
    unit,
    invocationId: randomBytes(16).toString('hex'),
    mainPid: child.pid,
    controlGroup: '/stub.slice/' + unit,
    execMainStartMonotonic: String(Date.now() * 1000),
    state: 'active',
    // Recorded so the stub systemctl restart can re-run the SAME unit like systemd does.
    command,
    workingDirectory,
  }),
);
process.exit(0);
`;

const STUB_SYSTEMCTL_SOURCE = String.raw`#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const stubRoot = process.env.STUB_SYSTEMD_ROOT;
const log = process.env.STUB_SYSTEMCTL_LOG;
if (log) fs.appendFileSync(log, argv.join(' ') + '\n');
if (!stubRoot) process.exit(2);
const unitDirectory = path.join(stubRoot, 'units');
const readUnit = (unit) => {
  try { return JSON.parse(fs.readFileSync(path.join(unitDirectory, unit + '.json'), 'utf8')); }
  catch { return null; }
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const args = argv[0] === '--user' ? argv.slice(1) : argv;
const normalizeUnit = (unit) => (unit.endsWith('.service') ? unit : unit + '.service');

if (args[0] === 'show') {
  const unit = normalizeUnit(args[1]);
  const record = readUnit(unit);
  if (!record) {
    process.stdout.write('LoadState=not-found\nActiveState=inactive\nSubState=dead\nMainPID=0\nInvocationID=\nControlGroup=\n');
    process.exit(0);
  }
  const active = record.state === 'active' && alive(record.mainPid);
  const fields = {
    LoadState: 'loaded',
    ActiveState: active ? 'active' : 'inactive',
    SubState: active ? 'running' : 'dead',
    MainPID: active ? String(record.mainPid) : '0',
    InvocationID: record.invocationId,
    ControlGroup: record.controlGroup,
    ExecMainStartTimestampMonotonic: record.execMainStartMonotonic,
    ActiveEnterTimestampMonotonic: record.execMainStartMonotonic,
    NRestarts: '0',
    MemoryMax: '2147483648',
    MemorySwapMax: '0',
    CPUQuotaPerSecUSec: '2s',
    TasksMax: '512',
  };
  process.stdout.write(Object.entries(fields).map(([key, value]) => key + '=' + value).join('\n') + '\n');
  process.exit(0);
}

if (args[0] === 'stop') {
  const unit = normalizeUnit(args[1]);
  const record = readUnit(unit);
  if (record && record.state === 'active') {
    try { process.kill(record.mainPid, 'SIGTERM'); } catch {}
    const deadline = Date.now() + 5000;
    while (alive(record.mainPid) && Date.now() < deadline) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
    if (alive(record.mainPid)) { try { process.kill(record.mainPid, 'SIGKILL'); } catch {} }
    fs.writeFileSync(path.join(unitDirectory, unit + '.json'), JSON.stringify({ ...record, state: 'stopped' }));
  }
  process.exit(0);
}

if (args[0] === 'is-active') {
  const unit = normalizeUnit(args[1]);
  const record = readUnit(unit);
  if (record && record.state === 'active' && alive(record.mainPid)) {
    process.stdout.write('active\n');
    process.exit(0);
  }
  process.stdout.write('inactive\n');
  process.exit(3);
}

if (args[0] === 'restart') {
  const unit = normalizeUnit(args[1]);
  const record = readUnit(unit);
  if (!record || !Array.isArray(record.command) || record.command.length === 0) {
    console.error('stub systemctl restart: no such unit ' + unit);
    process.exit(5);
  }
  if (alive(record.mainPid)) {
    try { process.kill(record.mainPid, 'SIGTERM'); } catch {}
    const deadline = Date.now() + 5000;
    while (alive(record.mainPid) && Date.now() < deadline) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
    if (alive(record.mainPid)) { try { process.kill(record.mainPid, 'SIGKILL'); } catch {} }
  }
  const child = spawn(record.command[0], record.command.slice(1), {
    cwd: record.workingDirectory,
    env: process.env,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  fs.writeFileSync(path.join(unitDirectory, unit + '.json'), JSON.stringify({
    ...record,
    invocationId: randomBytes(16).toString('hex'),
    mainPid: child.pid,
    execMainStartMonotonic: String(Date.now() * 1000),
    state: 'active',
  }));
  process.exit(0);
}

if (args[0] === 'list-units') {
  const prefix = (args[1] || '').replace(/\*$/, '');
  if (fs.existsSync(unitDirectory)) {
    for (const entry of fs.readdirSync(unitDirectory)) {
      if (!entry.startsWith(prefix) || !entry.endsWith('.service.json')) continue;
      const record = readUnit(entry.slice(0, -'.json'.length));
      if (record && record.state === 'active' && alive(record.mainPid)) {
        process.stdout.write(record.unit + ' loaded active running fixture unit\n');
      }
    }
  }
  process.exit(0);
}

process.exit(0);
`;

// ---------------------------- FIXTURE ----------------------------

/** @param {string} filePath @param {string} source */
function writeExecutable(filePath, source) {
  fs.writeFileSync(filePath, source, 'utf8');
  fs.chmodSync(filePath, 0o755);
}

/** @param {string} repo @param {string[]} args @returns {string} */
function git(repo, args) {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

/**
 * A tiny candidate worktree plus stubs. The worktree is a real git repository so the script's
 * candidate/clean checks are read for real; everything the product would supply is a stub.
 */
/** @param {any} [options] @returns {any} */
function makeFixture(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-instance-criterion-'));
  const worktree = path.join(dir, 'candidate');
  fs.mkdirSync(worktree, { recursive: true });
  git(worktree, ['init', '-q']);
  git(worktree, ['config', 'user.name', 'Acceptance Test']);
  git(worktree, ['config', 'user.email', 'acceptance@example.invalid']);
  fs.writeFileSync(path.join(worktree, 'package.json'), JSON.stringify({ name: 'fixture', version: '0.0.0' }));
  fs.writeFileSync(path.join(worktree, 'README.md'), 'fixture\n');
  git(worktree, ['add', '.']);
  git(worktree, ['commit', '-q', '-m', 'fixture candidate']);
  const candidate = git(worktree, ['rev-parse', 'HEAD']);
  const tree = git(worktree, ['rev-parse', 'HEAD^{tree}']);

  const stubs = path.join(dir, 'stubs');
  fs.mkdirSync(stubs, { recursive: true });
  const systemdRoot = path.join(dir, 'systemd');
  fs.mkdirSync(systemdRoot, { recursive: true });
  const systemctlLog = path.join(dir, 'systemctl.log');
  fs.writeFileSync(systemctlLog, '');

  const serverSource = path.join(stubs, 'stub-server.mjs');
  fs.writeFileSync(serverSource, STUB_SERVER_SOURCE, 'utf8');
  const buildServer = path.join(stubs, 'build-server.mjs');
  fs.writeFileSync(buildServer, STUB_BUILD_SERVER_SOURCE, 'utf8');
  const buildClient = path.join(stubs, 'build-client.mjs');
  fs.writeFileSync(buildClient, STUB_BUILD_CLIENT_SOURCE, 'utf8');
  const systemdRun = path.join(stubs, 'systemd-run.mjs');
  writeExecutable(systemdRun, STUB_SYSTEMD_RUN_SOURCE);
  const systemctl = path.join(stubs, 'systemctl.mjs');
  writeExecutable(systemctl, STUB_SYSTEMCTL_SOURCE);

  const stateDir = path.join(dir, 'state');
  const env = {
    ...process.env,
    ACCEPTANCE_NODE_BIN: process.execPath,
    ACCEPTANCE_SYSTEMD_RUN_BIN: systemdRun,
    ACCEPTANCE_SYSTEMCTL_BIN: systemctl,
    ACCEPTANCE_BUILD_SERVER_CMD: JSON.stringify([process.execPath, buildServer]),
    ACCEPTANCE_BUILD_CLIENT_CMD: JSON.stringify([process.execPath, buildClient]),
    ACCEPTANCE_START_TIMEOUT_MS: '20000',
    STUB_SYSTEMD_ROOT: systemdRoot,
    STUB_SYSTEMCTL_LOG: systemctlLog,
    STUB_SERVER_SOURCE: serverSource,
    ...(options.env ?? {}),
  };

  return { dir, worktree, candidate, tree, stateDir, stubs, systemdRoot, systemctlLog, env, serverSource };
}

/** @param {any} fixture @param {string[]} args @param {any} [options] @returns {any} */
function runScript(fixture, args, options = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    env: { ...fixture.env, ...(options.env ?? {}) },
    encoding: 'utf8',
    timeout: 120_000,
  });
}

/** @param {any} stdout @returns {any} */
function parseJson(stdout) {
  const lines = String(stdout).trim().split('\n').filter((line) => line.startsWith('{'));
  assert.ok(lines.length > 0, `the script must print a JSON object on stdout; got: ${stdout}`);
  return JSON.parse(lines[lines.length - 1]);
}

/** @param {any} pid @returns {boolean} */
function pidAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return error instanceof Error && /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/** @param {any} fixture @param {string[]} [extra] @returns {string[]} */
function startArgs(fixture, extra = []) {
  return ['start', '--worktree', fixture.worktree, '--state-dir', fixture.stateDir, '--candidate', fixture.candidate, '--json', ...extra];
}
// ---------------------------- TESTS ----------------------------

test('start/status/stop runs a fresh, owned, unit-backed instance and stop is idempotent', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const started = runScript(fixture, startArgs(fixture));
  assert.equal(started.status, 0, `start must succeed\nstdout=${started.stdout}\nstderr=${started.stderr}`);
  const summary = parseJson(started.stdout);
  assert.equal(summary.ok, true);
  assert.match(summary.unit, /^cloudpit-acceptance-[0-9a-f]{16}$/);
  assert.equal(summary.candidateSha, fixture.candidate);
  assert.equal(summary.treeSha, fixture.tree);
  assert.equal(summary.buildSha, fixture.candidate);
  assert.equal(summary.url, `http://127.0.0.1:${summary.port}`);
  assert.equal(pidAlive(summary.mainPid), true, 'the unit server must be alive after start');
  assert.ok(summary.procStart, 'the manifest must carry a /proc start tick');

  // Fresh-only: every mutable env path is under the private state root.
  for (const [key, value] of Object.entries(summary.env)) {
    assert.ok(
      String(value).startsWith(summary.stateRoot),
      `${key}=${value} must live under the private state root ${summary.stateRoot}`,
    );
  }
  assert.equal(summary.env.HOME, path.join(summary.stateRoot, 'home'));
  assert.equal(summary.env.CLAUDE_CONFIG_DIR, path.join(summary.stateRoot, 'home', '.claude'));
  assert.equal(summary.env.DATABASE_PATH, path.join(summary.stateRoot, 'cloudpit', 'auth.db'));

  const settings = JSON.parse(fs.readFileSync(summary.settingsPath, 'utf8'));
  assert.equal(settings.residentRestore.enabled, false, 'the instance must boot with resident restore off');

  // The candidate's own snapshot, not the worktree's live dist.
  assert.ok(summary.snapshotDir.startsWith(path.join(summary.stateRoot, 'snapshots')));
  assert.equal(fs.existsSync(path.join(summary.snapshotDir, 'dist-server', 'server', 'index.js')), true);
  assert.equal(fs.existsSync(path.join(summary.snapshotDir, 'dist', 'index.html')), true);

  const status = runScript(fixture, ['status', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(status.status, 0, `status must succeed: ${status.stdout}\n${status.stderr}`);
  const reading = parseJson(status.stdout);
  assert.equal(reading.running, true);
  assert.equal(reading.healthy, true);
  assert.equal(reading.buildMatches, true);
  assert.equal(reading.invocationId, summary.invocationId);

  const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stopped.status, 0, `stop must succeed: ${stopped.stdout}\n${stopped.stderr}`);
  const stopReading = parseJson(stopped.stdout);
  assert.equal(stopReading.stopped, true);
  assert.equal(stopReading.idempotent, false);
  assert.equal(stopReading.residuals.ownedResidualProcesses, 0);
  assert.equal(stopReading.residuals.ownedResidualScopes, 0);
  assert.equal(stopReading.residuals.ownedResidualListeners, 0);
  assert.equal(pidAlive(summary.mainPid), false, 'stop must terminate the server it started');

  const stoppedAgain = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stoppedAgain.status, 0, 'a second stop must be a successful no-op');
  const secondReading = parseJson(stoppedAgain.stdout);
  assert.equal(secondReading.stopped, false);
  assert.equal(secondReading.idempotent, true);

  const calls = fs.readFileSync(fixture.systemctlLog, 'utf8');
  assert.match(calls, new RegExp(`--user stop ${summary.unit}(\\.service)?\\b`));
  assert.doesNotMatch(calls, /cloudpit-server\.service/, 'the production unit must never be named');
  assert.doesNotMatch(calls, /other|foreign/i, 'no foreign unit may be touched');
});

test('start refuses a candidate that is not the worktree HEAD and a dirty source tree', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const wrong = runScript(fixture, [
    'start', '--worktree', fixture.worktree, '--state-dir', fixture.stateDir,
    '--candidate', 'f'.repeat(40), '--json',
  ]);
  assert.notEqual(wrong.status, 0);
  assert.equal(parseJson(wrong.stdout).error, 'candidate-mismatch');
  assert.equal(fs.existsSync(path.join(fixture.systemdRoot, 'units')), false, 'nothing may be spawned');

  fs.appendFileSync(path.join(fixture.worktree, 'README.md'), 'dirty\n');
  const dirty = runScript(fixture, startArgs(fixture));
  assert.notEqual(dirty.status, 0);
  assert.equal(parseJson(dirty.stdout).error, 'worktree-dirty');
  assert.equal(fs.existsSync(path.join(fixture.systemdRoot, 'units')), false, 'nothing may be spawned');
});

test('start refuses an existing database without an ownership manifest', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(fixture.stateDir, 'cloudpit'), { recursive: true });
  fs.writeFileSync(path.join(fixture.stateDir, 'cloudpit', 'auth.db'), 'pretend-db');

  const started = runScript(fixture, startArgs(fixture));
  assert.notEqual(started.status, 0);
  assert.equal(parseJson(started.stdout).error, 'state-not-fresh');
  assert.equal(fs.existsSync(path.join(fixture.systemdRoot, 'units')), false, 'nothing may be spawned');
});

test('stop refuses a foreign unit name and a foreign state root without signalling anything', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const started = runScript(fixture, startArgs(fixture));
  assert.equal(started.status, 0, `start must succeed: ${started.stdout}\n${started.stderr}`);
  const summary = parseJson(started.stdout);
  const manifestPath = path.join(fixture.stateDir, 'instance.json');
  const original = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  const stopsBefore = fs.readFileSync(fixture.systemctlLog, 'utf8').split('\n').filter((line) => / stop /.test(line)).length;

  /** @type {Array<[string, string, any]>} */
  const refusals = [
    ['unit', 'unit-not-owned', { unit: 'cloudpit-server.service' }],
    ['stateRoot', 'manifest-invalid', { stateRoot: path.join(fixture.dir, 'elsewhere') }],
  ];
  for (const [label, expectedCode, patch] of refusals) {
    fs.writeFileSync(manifestPath, JSON.stringify({ ...original, ...patch }, null, 2));
    const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
    assert.notEqual(stopped.status, 0, `${label} must be refused`);
    assert.equal(parseJson(stopped.stdout).error, expectedCode, `${label} must fail as ${expectedCode}`);
    assert.equal(pidAlive(summary.mainPid), true, `${label} must not signal the running server`);
  }
  const stopsAfter = fs.readFileSync(fixture.systemctlLog, 'utf8').split('\n').filter((line) => / stop /.test(line)).length;
  assert.equal(stopsAfter, stopsBefore, 'foreignStopCalls=0: no systemctl stop may be issued');

  fs.writeFileSync(manifestPath, JSON.stringify(original, null, 2));
  const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stopped.status, 0, `the restored manifest must stop cleanly: ${stopped.stdout}\n${stopped.stderr}`);
  assert.equal(pidAlive(summary.mainPid), false);
});

test('the three injected fault arms exit non-zero and leave no owned process behind', (t) => {
  for (const arm of ['after-spawn', 'after-auth', 'auth-failure']) {
    const fixture = makeFixture();
    t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));
    const stateDir = path.join(fixture.dir, `state-${arm}`);
    const started = runScript(fixture, [
      'start', '--worktree', fixture.worktree, '--state-dir', stateDir,
      '--candidate', fixture.candidate, '--fault', arm, '--json',
    ]);
    assert.notEqual(started.status, 0, `${arm} must fail`);
    const output = parseJson(started.stdout);
    assert.match(String(output.error), /injected|auth-failed/, `${arm} must name its failure, got ${output.error}`);

    const manifestPath = path.join(stateDir, 'instance.json');
    assert.equal(fs.existsSync(manifestPath), true, `${arm} must leave a diagnostic manifest`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.phase, 'failed');

    const unitDirectory = path.join(fixture.systemdRoot, 'units');
    if (fs.existsSync(unitDirectory)) {
      for (const entry of fs.readdirSync(unitDirectory)) {
        const record = JSON.parse(fs.readFileSync(path.join(unitDirectory, entry), 'utf8'));
        if (!record.unit.startsWith(`cloudpit-acceptance-${manifest.nonce}`)) continue;
        assert.equal(pidAlive(record.mainPid), false, `${arm} must reap the process it spawned`);
      }
    }
  }
});

test('a port conflict fails named, cleans up, and never kills the occupant or switches to production', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const occupant = net.createServer();
  let occupantPort = 0;
  return new Promise((resolve) => {
    occupant.listen(0, '127.0.0.1', () => {
      const address = occupant.address();
      occupantPort = typeof address === 'object' && address ? address.port : 0;
      resolve(undefined);
    });
  }).then(async () => {
    try {
      const started = runScript(fixture, [...startArgs(fixture), '--port', String(occupantPort)], {
        env: { ACCEPTANCE_START_TIMEOUT_MS: '4000' },
      });
      assert.notEqual(started.status, 0);
      assert.equal(parseJson(started.stdout).error, 'health-timeout');
      assert.equal(occupant.listening, true, 'the port occupant must not be killed');
      const calls = fs.readFileSync(fixture.systemctlLog, 'utf8');
      assert.doesNotMatch(calls, /cloudpit-server\.service/);
      const manifest = JSON.parse(fs.readFileSync(path.join(fixture.stateDir, 'instance.json'), 'utf8'));
      assert.equal(manifest.phase, 'failed');
      assert.equal(manifest.residuals.ownedResidualProcesses, 0);
    } finally {
      await new Promise((resolve) => occupant.close(resolve));
    }
  });
});

test('status/stop refuse an unknown non-empty state and accept an absent one', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const absent = runScript(fixture, ['status', '--state-dir', path.join(fixture.dir, 'never-created'), '--json']);
  assert.equal(absent.status, 0);
  assert.equal(parseJson(absent.stdout).state, 'absent');

  fs.mkdirSync(fixture.stateDir, { recursive: true });
  fs.writeFileSync(path.join(fixture.stateDir, 'something.txt'), 'not ours');
  const unknown = runScript(fixture, ['status', '--state-dir', fixture.stateDir, '--json']);
  assert.notEqual(unknown.status, 0);
  assert.equal(parseJson(unknown.stdout).error, 'unknown-state');
});

test('--help exits 0 and a missing command exits non-zero with a named error', () => {
  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /usage:/);

  const missing = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.notEqual(missing.status, 0);
  assert.equal(parseJson(missing.stdout).error, 'usage');
});


// ---------------------------- SETTINGS EXTRA + SAME-UNIT RESTART ----------------------------

/** @param {any} fixture @param {string[]} args @returns {any} */
function runSystemctl(fixture, args) {
  return spawnSync(process.execPath, [fixture.env.ACCEPTANCE_SYSTEMCTL_BIN, '--user', ...args], {
    env: fixture.env,
    encoding: 'utf8',
  });
}

/** @param {any} fixture @param {any} value @param {number} [mode] @returns {string} */
function writeSettingsExtra(fixture, value, mode = 0o600) {
  const file = path.join(fixture.dir, `settings-extra-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2), { encoding: 'utf8', mode });
  fs.chmodSync(file, mode);
  return file;
}

test('--settings-extra merges before boot, the unit reads it, and its normalized hash + unit land in instance.json', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const extraSettings = {
    cockpit: { enabled: true, fixtureCards: true },
    quay: { entrypoints: { '/tmp/demo-project': '/opt/quay/bin/quay' } },
  };
  const extraFile = writeSettingsExtra(fixture, extraSettings);

  const started = runScript(fixture, startArgs(fixture, ['--settings-extra', extraFile]));
  assert.equal(started.status, 0, `start must accept --settings-extra\nstdout=${started.stdout}\nstderr=${started.stderr}`);
  const summary = parseJson(started.stdout);

  // The file written before boot is the shallow merge of the isolation base and the extra.
  const written = JSON.parse(fs.readFileSync(summary.settingsPath, 'utf8'));
  assert.equal(written.residentRestore.enabled, false, 'the isolation base survives the merge');
  assert.deepEqual(written.cockpit, { enabled: true, fixtureCards: true });
  assert.deepEqual(written.quay, { entrypoints: { '/tmp/demo-project': '/opt/quay/bin/quay' } });
  assert.equal(fs.statSync(summary.settingsPath).mode & 0o777, 0o600, 'the merged settings file stays private');

  // The isolated unit itself parsed the same file from SERVER_SETTINGS_PATH.
  const dump = JSON.parse(fs.readFileSync(path.join(fixture.stateDir, 'settings-dump.json'), 'utf8'));
  assert.equal(dump.path, summary.settingsPath);
  assert.equal(dump.settings.residentRestore.enabled, false);
  assert.equal(dump.settings.cockpit.fixtureCards, true);
  assert.deepEqual(dump.settings.quay.entrypoints, { '/tmp/demo-project': '/opt/quay/bin/quay' });

  // instance.json records the unit name and the NORMALIZED hash of the extra document.
  const manifest = JSON.parse(fs.readFileSync(path.join(fixture.stateDir, 'instance.json'), 'utf8'));
  assert.equal(manifest.unit, summary.unit);
  assert.equal(manifest.unit, `cloudpit-acceptance-${manifest.nonce}`);
  assert.equal(manifest.settingsExtra.path, extraFile);
  assert.deepEqual(manifest.settingsExtra.keys, ['cockpit', 'quay']);
  assert.match(manifest.settingsExtra.sha256, /^[0-9a-f]{64}$/);
  assert.equal(manifest.settingsExtra.sha256, loadSettingsExtra(extraFile).sha256);

  // The hash is over a CANONICAL encoding: key order and indentation do not change it.
  const reorderedFile = writeSettingsExtra(fixture, {
    quay: { entrypoints: { '/tmp/demo-project': '/opt/quay/bin/quay' } },
    cockpit: { fixtureCards: true, enabled: true },
  });
  assert.equal(loadSettingsExtra(reorderedFile).sha256, manifest.settingsExtra.sha256);
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');

  const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stopped.status, 0, `stop must succeed: ${stopped.stdout}\n${stopped.stderr}`);
});

test('omitting --settings-extra writes byte-identical isolation settings (no extra field appears)', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const started = runScript(fixture, startArgs(fixture));
  assert.equal(started.status, 0, `start must succeed\nstdout=${started.stdout}\nstderr=${started.stderr}`);
  const summary = parseJson(started.stdout);

  const text = fs.readFileSync(summary.settingsPath, 'utf8');
  assert.equal(
    text,
    `${JSON.stringify({ residentRestore: { enabled: false } }, null, 2)}\n`,
    'the no-flag settings file must match the pre-flag implementation byte for byte',
  );
  assert.deepEqual(Object.keys(JSON.parse(text)), ['residentRestore']);

  const manifest = JSON.parse(fs.readFileSync(path.join(fixture.stateDir, 'instance.json'), 'utf8'));
  assert.equal(manifest.settingsExtra, null, 'no extra document means no extra hash');

  const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stopped.status, 0, `stop must succeed: ${stopped.stdout}\n${stopped.stderr}`);
});

test('a same-unit restart is stopped cleanly: stop exits 0 and the unit becomes inactive', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const started = runScript(fixture, startArgs(fixture));
  assert.equal(started.status, 0, `start must succeed\nstdout=${started.stdout}\nstderr=${started.stderr}`);
  const summary = parseJson(started.stdout);

  const restarted = runSystemctl(fixture, ['restart', summary.unit]);
  assert.equal(restarted.status, 0, `systemctl restart must succeed: ${restarted.stderr}`);
  const activeAfterRestart = runSystemctl(fixture, ['is-active', summary.unit]);
  assert.equal(activeAfterRestart.status, 0, 'the restarted unit must be active');

  // The restart changed the process identity; stop must still recognise the UNIT as its own.
  const unitRecord = JSON.parse(fs.readFileSync(path.join(fixture.systemdRoot, 'units', `${summary.unit}.service.json`), 'utf8'));
  assert.notEqual(unitRecord.mainPid, summary.mainPid, 'the restart must replace the process');
  assert.notEqual(unitRecord.invocationId, summary.invocationId, 'the restart must replace the invocation');

  const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stopped.status, 0, `stop after a same-unit restart must exit 0\nstdout=${stopped.stdout}\nstderr=${stopped.stderr}`);
  const stopReading = parseJson(stopped.stdout);
  assert.equal(stopReading.state, 'stopped');
  assert.equal(stopReading.stopped, true);
  assert.equal(stopReading.residuals.ownedResidualProcesses, 0);
  assert.equal(stopReading.residuals.ownedResidualListeners, 0);

  const inactive = runSystemctl(fixture, ['is-active', summary.unit]);
  assert.notEqual(inactive.status, 0, 'the unit must be inactive after stop');

  const manifestAfter = JSON.parse(fs.readFileSync(path.join(fixture.stateDir, 'instance.json'), 'utf8'));
  assert.equal(manifestAfter.phase, 'stopped');
  assert.ok(Array.isArray(manifestAfter.restartObserved.changed) && manifestAfter.restartObserved.changed.length > 0,
    'the manifest records which identity fields drifted');
  assert.ok(manifestAfter.restartObserved.changed.includes('invocationId'));
});

test('--settings-extra fails closed on every ambiguous shape and spawns nothing', (t) => {
  /** @type {Array<{name: string, build: (fixture: any) => string, code: string}>} */
  const cases = [
    { name: 'relative path', build: () => 'relative-settings.json', code: 'settings-extra-not-absolute' },
    { name: 'missing file', build: (fixture) => path.join(fixture.dir, 'absent.json'), code: 'settings-extra-missing' },
    { name: 'invalid json', build: (fixture) => writeSettingsExtra(fixture, '{not json'), code: 'settings-extra-invalid-json' },
    { name: 'array document', build: (fixture) => writeSettingsExtra(fixture, '[]'), code: 'settings-extra-not-object' },
    { name: 'scalar block', build: (fixture) => writeSettingsExtra(fixture, { cockpit: true }), code: 'settings-extra-schema' },
    { name: 'empty document', build: (fixture) => writeSettingsExtra(fixture, {}), code: 'settings-extra-empty' },
    { name: 'world-readable mode', build: (fixture) => writeSettingsExtra(fixture, { cockpit: { enabled: true } }, 0o644), code: 'settings-extra-mode' },
  ];
  for (const entry of cases) {
    const fixture = makeFixture();
    t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));
    const file = entry.build(fixture);
    const started = runScript(fixture, startArgs(fixture, ['--settings-extra', file]));
    assert.notEqual(started.status, 0, `${entry.name} must fail closed`);
    assert.equal(parseJson(started.stdout).error, entry.code, `${entry.name} must name ${entry.code}`);
    assert.equal(fs.existsSync(path.join(fixture.systemdRoot, 'units')), false, `${entry.name} must spawn nothing`);
  }
});

test('mergeSettingsExtra keeps the isolation invariant and canonicalJson sorts keys at every depth', () => {
  const merged = /** @type {any} */ (mergeSettingsExtra(
    { residentRestore: { enabled: false } },
    { residentRestore: { enabled: true, max: 3 }, cockpit: { fixtureCards: true } },
  ));
  assert.equal(merged.residentRestore.enabled, false, 'the extra cannot switch resident restore back on');
  assert.equal(merged.residentRestore.max, 3, 'other residentRestore fields from the extra survive');
  assert.deepEqual(merged.cockpit, { fixtureCards: true });

  assert.equal(canonicalJson({ b: [2, 1], a: 'x' }), '{"a":"x","b":[2,1]}', 'arrays keep order, keys do not');
});

// ---------------------------- PROVIDER ENV INJECTION ----------------------------

/** @param {any} fixture @param {string} body @param {number} [mode] @returns {string} */
function writeProviderEnv(fixture, body, mode = 0o600) {
  const file = path.join(fixture.dir, `provider-env-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  fs.writeFileSync(file, body, { encoding: 'utf8', mode });
  fs.chmodSync(file, mode);
  return file;
}

test('a 0600 provider env file reaches the unit env -i and never its secrets into the manifest', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));
  const secret = 'sk-acceptance-fixture-token';
  const envFile = writeProviderEnv(fixture, [
    'ANTHROPIC_BASE_URL=http://127.0.0.1:26510/',
    `ANTHROPIC_AUTH_TOKEN=${secret}`,
    '',
  ].join('\n'));

  const started = runScript(fixture, startArgs(fixture, ['--provider-env-file', envFile]));
  assert.equal(started.status, 0, `start must accept a 0600 provider env file\nstdout=${started.stdout}\nstderr=${started.stderr}`);
  const summary = parseJson(started.stdout);
  assert.deepEqual(summary.providerEnv.variables, ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']);
  assert.equal(summary.providerEnv.endpoint, 'http://127.0.0.1:26510/');
  assert.equal('ANTHROPIC_AUTH_TOKEN' in summary.env, false, 'the mutable env table must not carry a secret');

  // The ownership manifest records names + endpoint only.
  const manifestText = fs.readFileSync(path.join(fixture.stateDir, 'instance.json'), 'utf8');
  assert.equal(manifestText.includes(secret), false, 'instance.json must never carry the credential value');
  const manifest = JSON.parse(manifestText);
  assert.deepEqual(manifest.providerEnv.variables, ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']);
  assert.equal(manifest.providerEnv.endpoint, 'http://127.0.0.1:26510/');

  // The unit really received the values: the stub server reduced them to non-secret readings.
  const dump = JSON.parse(fs.readFileSync(path.join(fixture.stateDir, 'provider-env-dump.json'), 'utf8'));
  assert.equal(dump.ANTHROPIC_BASE_URL, 'http://127.0.0.1:26510/');
  assert.equal(dump.hasAuthToken, true);
  assert.equal(dump.authTokenSha256, spawnSync(process.execPath, ['-e', `process.stdout.write(require('node:crypto').createHash('sha256').update(${JSON.stringify(secret)}).digest('hex'))`], { encoding: 'utf8' }).stdout);
  assert.equal(dump.hasApiKey, false);

  const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stopped.status, 0, `stop must succeed\nstdout=${stopped.stdout}\nstderr=${stopped.stderr}`);
});

test('provider env injection fails closed on every ambiguous shape', (t) => {
  const cases = [
    { name: 'unknown key', body: 'ANTHROPIC_BASE_URL=http://127.0.0.1:1/\nEVIL=1\n', mode: 0o600, code: 'provider-env-key-unknown' },
    { name: 'duplicate key', body: 'ANTHROPIC_BASE_URL=http://127.0.0.1:1/\nANTHROPIC_BASE_URL=http://127.0.0.1:2/\n', mode: 0o600, code: 'provider-env-key-duplicate' },
    { name: 'invalid url', body: 'ANTHROPIC_BASE_URL=not-a-url\n', mode: 0o600, code: 'provider-env-url-invalid' },
    { name: 'url credentials', body: 'ANTHROPIC_BASE_URL=http://user:pw@127.0.0.1:1/\n', mode: 0o600, code: 'provider-env-url-credentials' },
    { name: 'empty value', body: 'ANTHROPIC_AUTH_TOKEN=\n', mode: 0o600, code: 'provider-env-value-invalid' },
    { name: 'wrong mode', body: 'ANTHROPIC_AUTH_TOKEN=x\n', mode: 0o644, code: 'provider-env-file-mode' },
    { name: 'empty file', body: '# nothing\n', mode: 0o600, code: 'provider-env-empty' },
  ];
  for (const entry of cases) {
    const fixture = makeFixture();
    t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));
    const envFile = writeProviderEnv(fixture, entry.body, entry.mode);
    const started = runScript(fixture, startArgs(fixture, ['--provider-env-file', envFile]));
    assert.notEqual(started.status, 0, `${entry.name} must fail closed`);
    assert.equal(parseJson(started.stdout).error, entry.code, `${entry.name} must name ${entry.code}`);
  }

  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));
  const missing = runScript(fixture, startArgs(fixture, ['--provider-env-file', path.join(fixture.dir, 'absent.env')]));
  assert.notEqual(missing.status, 0);
  assert.equal(parseJson(missing.stdout).error, 'provider-env-file-missing');

  const relative = runScript(fixture, startArgs(fixture, ['--provider-env-file', 'relative.env']));
  assert.notEqual(relative.status, 0);
  assert.equal(parseJson(relative.stdout).error, 'provider-env-file-not-absolute');
});

test('the loader itself returns env values but only names + endpoint as metadata', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-env-loader-'));
  try {
    const file = path.join(dir, 'env');
    fs.writeFileSync(file, '# comment\nANTHROPIC_BASE_URL=http://127.0.0.1:9/v1\nANTHROPIC_API_KEY=k\n', { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    const loaded = loadProviderEnvFile(file);
    assert.equal(loaded.env.ANTHROPIC_API_KEY, 'k');
    assert.equal(loaded.endpoint, 'http://127.0.0.1:9/v1');
    assert.deepEqual(loaded.variables, ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY']);
    assert.equal(JSON.stringify({ variables: loaded.variables, endpoint: loaded.endpoint }).includes('"k"'), false);

    // buildIsolatedEnv carries the extra rows into the exact `env -i` entry list.
    const env = buildIsolatedEnv({
      stateRoot: path.join(dir, 'state'),
      port: 1,
      jwtSecret: 'probe',
      binaries: { node: process.execPath },
      extra: loaded.env,
    });
    assert.ok(env.entries.includes('ANTHROPIC_BASE_URL=http://127.0.0.1:9/v1'));
    assert.ok(env.entries.includes('ANTHROPIC_API_KEY=k'));
    assert.equal('ANTHROPIC_API_KEY' in env.mutable, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------- FIXTURE MODEL SEEDING ----------------------------

/** @param {any} fixture @returns {Array<{session_id:string, model:string|null}>} */
function readSessionRows(fixture) {
  const database = new Database(path.join(fixture.stateDir, 'cloudpit', 'auth.db'), { readonly: true });
  try {
    return /** @type {Array<{session_id:string, model:string|null}>} */ (
      database.prepare('SELECT session_id, model FROM sessions ORDER BY session_id').all()
    );
  } finally {
    database.close();
  }
}

/** @param {string} stateRoot @returns {any} */
function createSessionDatabase(stateRoot) {
  const cloudpit = path.join(stateRoot, 'cloudpit');
  fs.mkdirSync(cloudpit, { recursive: true, mode: 0o700 });
  const database = new Database(path.join(cloudpit, 'auth.db'));
  database.exec([
    'CREATE TABLE IF NOT EXISTS sessions (',
    '  session_id TEXT NOT NULL PRIMARY KEY,',
    "  provider TEXT NOT NULL DEFAULT 'claude',",
    '  provider_session_id TEXT,',
    '  project_path TEXT,',
    '  jsonl_path TEXT,',
    '  model TEXT,',
    '  effort TEXT,',
    '  model_provider_id TEXT,',
    '  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP',
    ')',
  ].join('\n'));
  return database;
}

test('--fixture-model names the transcript model AND seeds the fixture session row', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const started = runScript(fixture, startArgs(fixture, ['--fixture-model', 'v4.1flash-anthropic']));
  assert.equal(started.status, 0, `start must accept a model token\nstdout=${started.stdout}\nstderr=${started.stderr}`);
  const summary = parseJson(started.stdout);
  assert.equal(summary.fixture.model, 'v4.1flash-anthropic');

  const transcriptRows = fs.readFileSync(summary.fixture.transcriptPath, 'utf8').trim().split('\n').map((row) => JSON.parse(row));
  const assistant = transcriptRows.find((row) => row?.message?.role === 'assistant');
  assert.equal(assistant.message.model, 'v4.1flash-anthropic');

  // The discussion lane compiles launch.model from the SESSION ROW, not the transcript.
  const sessions = readSessionRows(fixture);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].session_id, summary.fixture.sessionId);
  assert.equal(sessions[0].model, 'v4.1flash-anthropic', 'the fixture session row must carry the requested model, not NULL');

  const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stopped.status, 0, `stop must succeed\nstdout=${stopped.stdout}\nstderr=${stopped.stderr}`);
});

test('without --fixture-model the fixture session row is left untouched', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  const started = runScript(fixture, startArgs(fixture));
  assert.equal(started.status, 0, `start must succeed\nstdout=${started.stdout}\nstderr=${started.stderr}`);
  const summary = parseJson(started.stdout);

  const transcriptRows = fs.readFileSync(summary.fixture.transcriptPath, 'utf8').trim().split('\n').map((row) => JSON.parse(row));
  const assistant = transcriptRows.find((row) => row?.message?.role === 'assistant');
  assert.equal(assistant.message.model, FIXTURE_SESSION_MODEL, 'the transcript keeps its default model');

  const sessions = readSessionRows(fixture);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].model, null, 'omitting --fixture-model must not write the row');

  const stopped = runScript(fixture, ['stop', '--state-dir', fixture.stateDir, '--json']);
  assert.equal(stopped.status, 0, `stop must succeed\nstdout=${stopped.stdout}\nstderr=${stopped.stderr}`);
});

test('seedFixtureSessionModel updates only the named row, is idempotent, and refuses ambiguous input', async () => {
  assert.equal(FIXTURE_MODEL_PATTERN.test('v4.1flash-anthropic'), true);
  assert.equal(FIXTURE_MODEL_PATTERN.test('bad;rm -rf'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-model-seed-'));
  try {
    const stateRoot = path.join(dir, 'state');
    let database = createSessionDatabase(stateRoot);
    const insert = database.prepare('INSERT INTO sessions (session_id, provider, model) VALUES (?, ?, ?)');
    insert.run('fixture-session', 'claude', null);
    insert.run('other-session', 'claude', 'claude-opus-5-5');
    database.close();

    const first = await seedFixtureSessionModel({ stateRoot, sessionId: 'fixture-session', model: 'v4.1flash-anthropic' });
    assert.equal(first.previousModel, null);
    assert.equal(first.model, 'v4.1flash-anthropic');
    assert.equal(first.changes, 1);

    database = new Database(path.join(stateRoot, 'cloudpit', 'auth.db'), { readonly: true });
    const rows = database.prepare('SELECT session_id, model FROM sessions ORDER BY session_id').all();
    database.close();
    assert.deepEqual(rows, [
      { session_id: 'fixture-session', model: 'v4.1flash-anthropic' },
      { session_id: 'other-session', model: 'claude-opus-5-5' },
    ]);

    // A restart re-runs the same write and observes the value it already wrote.
    const second = await seedFixtureSessionModel({ stateRoot, sessionId: 'fixture-session', model: 'v4.1flash-anthropic' });
    assert.equal(second.previousModel, 'v4.1flash-anthropic');

    await assert.rejects(
      () => seedFixtureSessionModel({ stateRoot, sessionId: 'missing-session', model: 'v4.1flash-anthropic' }),
      (/** @type {any} */ error) => error.code === 'fixture-session-row-missing',
    );
    await assert.rejects(
      () => seedFixtureSessionModel({ stateRoot, sessionId: 'fixture-session', model: 'bad;rm -rf' }),
      (/** @type {any} */ error) => error.code === 'fixture-model-invalid',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
