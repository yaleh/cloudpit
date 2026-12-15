/**
 * codebuddy provider M5 — the REAL-app acceptance run (AC-492).
 *
 * This criterion leaves unit/fixture land: it builds and boots the app's own
 * server against an ISOLATED data root and a non-production port, copies the
 * operator's signed-in CodeBuddy credential into that private HOME (never
 * touching `~/.codebuddy/settings.json` or the real profile), spawns real
 * `codebuddy --acp` processes through the product's resident host driver, and
 * drives the same HTTP + browser surfaces a person uses: a real browser logs in
 * through the standard form, types into the composer, answers the permission
 * card with Allow/Deny, continues after a host restart, refreshes the page and
 * opens Settings. It then reads the identity three ways — the id the UI offers
 * to copy, the `provider_session_id` row in the isolated database, and the
 * `~/.codebuddy/projects/<slug>/<sid>.jsonl` filename — and requires all three
 * to agree.
 *
 * WHAT "PASS" MEANS HERE. A fake-only run cannot satisfy this file. The whole
 * arm is gated on an EXPLICIT opt-in (`CODEBUDDY_ACCEPTANCE=1`) and on the
 * presence of the external prerequisite (a real `codebuddy` install plus an
 * unexpired credential). Without both it is reported as SKIPPED with the exact
 * reason, never as a pass — `（待外部）` is not `done`. With both it performs the
 * real run and fails loudly on any divergence.
 *
 * The not-evaluated inventory is asserted, not merely described: the capability
 * claim that still has no positive reading (`supportsEffort`) must stay `false`,
 * so a later change that flips it without producing the corresponding reading
 * reds this file. `supportsFiles` is now true because its own reading landed
 * (`codebuddy-capability-measurements`, 2026-12-11): a `session/prompt`
 * `resource` block carried a real file into the model.
 *
 * Run the default (cheap, no model call) arms directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts
 *
 * Run the REAL acceptance arm (builds if needed, calls the real model, writes
 * screenshots under `tmp/codebuddy-real-app-acceptance/`):
 *   CODEBUDDY_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

process.env.JWT_SECRET ??= 'codebuddy-real-app-acceptance-test-secret';
delete process.env.VITE_IS_PLATFORM;

// This criterion's own SQLite file, chosen BEFORE the dynamic imports below. The provider graph
// opens the shared database on its first import (`vapid-keys.service.ts:7` `const db =
// getConnection();`, reached from `@/modules/providers/index.js`), and `getConnection()`'s
// singleton makes every LATER `process.env.DATABASE_PATH` assignment a no-op. A per-arm assignment
// therefore froze whatever path the host exported — under the suite anchor the LIVE
// `~/.cloudpit/auth.db` — and arm (b)'s provider HTTP gate minted real sessions/projects rows
// there. A file-level private root is the only place early enough. Cleanup rides the process
// `exit` event: `closeConnection()` is deliberately NOT called, because the module-level handle the
// provider graph captured would then be a dead connection for every later arm in this file.
const TEST_DATABASE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'codebuddy-m5-db-'));
process.env.DATABASE_PATH = path.join(TEST_DATABASE_ROOT, 'auth.db');
process.on('exit', () => fs.rmSync(TEST_DATABASE_ROOT, { recursive: true, force: true }));

const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { providerRegistry } = await import('@/modules/providers/index.js');
const { resolveCodebuddyTranscriptPath } = await import(
  '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js'
);
const { CodebuddyAcpConnection } = await import(
  '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js'
);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const EVIDENCE_ROOT = path.join(REPO_ROOT, 'tmp', 'codebuddy-real-app-acceptance');
const SCREENSHOT_ROOT = path.join(EVIDENCE_ROOT, 'screenshots');
/** The fork arm's committed evidence (Touches: docs/evidence/…). */
const FORK_EVIDENCE_PATH = path.join(REPO_ROOT, 'docs/evidence/gap-codebuddy-fork-from-assistant-answer.json');

const ACCEPTANCE_OPT_IN = process.env.CODEBUDDY_ACCEPTANCE === '1';
const AUTH_PRODUCT_FILE = 'Tencent-Cloud.coding-copilot.info';
const AUTH_DIRECTORY = ['.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth'] as const;
const WAIT_DEFAULT_MS = 20_000;
const HEALTH_TIMEOUT_MS = 60_000;
const RESIDUE_WAIT_MS = 3_000;

type Frame = Record<string, any>;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  predicate: () => T | Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = WAIT_DEFAULT_MS,
  intervalMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value as T;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await wait(intervalMs);
  }
}

/** Absolute path of a working executable name, or null. */
function resolveExecutable(name: string): string | null {
  const found = spawnSync('which', [name], { encoding: 'utf8' });
  const candidate = found.status === 0 ? found.stdout.trim() : '';
  return candidate && fs.existsSync(candidate) ? candidate : null;
}

/** The signed-in credential of the REAL operator, read without mutating it. */
function readRealCredential(): { path: string; accessToken: string; expiresAt: number } | null {
  const directory = path.join(os.homedir(), ...AUTH_DIRECTORY);
  const primary = path.join(directory, AUTH_PRODUCT_FILE);
  if (!fs.existsSync(primary)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(primary, 'utf8')) as Frame;
    const accessToken = typeof parsed?.auth?.accessToken === 'string' ? parsed.auth.accessToken : '';
    const raw = parsed?.auth?.expiresAt;
    const expiresAt = typeof raw === 'number' ? raw : Date.parse(String(raw ?? ''));
    if (!accessToken || !Number.isFinite(expiresAt)) return null;
    return { path: primary, accessToken, expiresAt };
  } catch {
    return null;
  }
}

/** The external prerequisite, read synchronously so skip and evidence agree. */
function readExternalPrerequisite(): { ok: boolean; reason: string; binary: string | null } {
  const binary = resolveExecutable('codebuddy');
  if (!binary) {
    return { ok: false, reason: 'no real `codebuddy` executable on PATH', binary: null };
  }
  const version = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 15_000 });
  const versionText = `${version.stdout ?? ''}${version.stderr ?? ''}`.trim();
  if (version.status !== 0) {
    return { ok: false, reason: `\`codebuddy --version\` exited ${version.status}`, binary };
  }
  const credential = readRealCredential();
  if (!credential) {
    return { ok: false, reason: 'no readable CodeBuddy credential file', binary };
  }
  if (credential.expiresAt <= Date.now()) {
    return { ok: false, reason: 'the CodeBuddy credential has expired; sign in again', binary };
  }
  return { ok: true, reason: `codebuddy ${versionText}; credential unexpired`, binary };
}

const EXTERNAL = readExternalPrerequisite();

/** Copies the operator credential into the isolated HOME; never writes the real one. */
function seedIsolatedCredential(stateRoot: string, source: string): string {
  const targetDirectory = path.join(stateRoot, 'home', ...AUTH_DIRECTORY);
  fs.mkdirSync(targetDirectory, { recursive: true, mode: 0o700 });
  const target = path.join(targetDirectory, AUTH_PRODUCT_FILE);
  fs.copyFileSync(source, target);
  fs.chmodSync(target, 0o600);
  return target;
}

function buildIfMissing(): { server: string; client: string } {
  const serverEntry = path.join(REPO_ROOT, 'dist-server', 'server', 'index.js');
  const clientIndex = path.join(REPO_ROOT, 'dist', 'index.html');
  if (fs.existsSync(serverEntry) && fs.existsSync(clientIndex)) {
    return { server: serverEntry, client: clientIndex };
  }
  const build = spawnSync('npm', ['run', 'build'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 15 * 60_000,
    env: process.env,
  });
  assert.equal(
    build.status,
    0,
    `npm run build must produce the app bundle for the acceptance run\n${(build.stderr ?? '').slice(-4000)}`,
  );
  assert.ok(fs.existsSync(serverEntry), 'dist-server/server/index.js after build');
  assert.ok(fs.existsSync(clientIndex), 'dist/index.html after build');
  return { server: serverEntry, client: clientIndex };
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('no free loopback port'))));
    });
  });
}

function readDatabaseRow(databasePath: string, appSessionId: string): Frame | null {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const row = db
      .prepare('SELECT session_id, provider, provider_session_id, project_path, jsonl_path, model, lifecycle_mode FROM sessions WHERE session_id = ?')
      .get(appSessionId);
    return (row as Frame | undefined) ?? null;
  } finally {
    db.close();
  }
}

function codebuddyAcpPids(): number[] {
  const result = spawnSync('ps', ['-eo', 'pid=,cmd='], { encoding: 'utf8' });
  if (result.status !== 0) return [];
  return (result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('codebuddy --acp'))
    .map((line) => Number.parseInt(line, 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Reads the REAL ACP `historyReplay` frames of a forked transcript.
 *
 * This is the proposal §3 proof shape: a second real `codebuddy --acp` process
 * `session/load`s the fork's id and replays exactly the rows the cut left. It
 * returns the raw `session/update` objects (including the `historyReplay`
 * bracket and its `mode:"history"` offsets), which is what the evidence file
 * must carry — not a normalized app read.
 */
async function readAcpReplay(input: {
  binary: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  sessionId: string;
}): Promise<Frame[]> {
  const connection = new CodebuddyAcpConnection({
    launch: { command: input.binary, env: input.env, cwd: input.cwd },
    requestTimeoutMs: 60_000,
  });
  const updates: Frame[] = [];
  const unsubscribe = connection.onNotification((method, params) => {
    if (method !== 'session/update' || !params || typeof params !== 'object') return;
    const update = (params as Frame).update;
    if (update && typeof update === 'object') updates.push(update as Frame);
  });
  try {
    await connection.initialize();
    await connection.request('session/load', {
      sessionId: input.sessionId,
      cwd: input.cwd,
      mcpServers: [],
    });
    await waitFor(
      () => updates.some((update) => (update._meta as Frame | undefined)?.['codebuddy.ai/historyReplay'] === 'end'),
      'the forked transcript’s ACP historyReplay end',
      60_000,
    );
    return updates;
  } finally {
    unsubscribe();
    await connection.close().catch(() => {});
  }
}

type Instance = {
  baseUrl: string;
  port: number;
  stateRoot: string;
  home: string;
  databasePath: string;
  /** The exact environment the isolated server (and its children) run under. */
  environment: NodeJS.ProcessEnv;
  process: ReturnType<typeof spawn>;
  logPath: string;
  stop: () => Promise<void>;
};

/** Boots the shipped server from its built entrypoint under a private root. */
async function startIsolatedInstance(input: {
  stateRoot: string;
  port: number;
  jwtSecret: string;
  credentialSource: string;
  codebuddyBinary: string;
  /** A directory prepended to PATH (the fork arm's argv-recording wrapper). */
  pathPrefix?: string;
}): Promise<Instance> {
  const { stateRoot, port, jwtSecret } = input;
  const home = path.join(stateRoot, 'home');
  const cloudpit = path.join(stateRoot, 'cloudpit');
  for (const directory of [
    home,
    path.join(home, '.config', 'cloudpit'),
    path.join(home, '.claude', 'projects'),
    path.join(home, 'work', 'cb-acceptance'),
    cloudpit,
    path.join(stateRoot, 'tmp'),
  ]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  seedIsolatedCredential(stateRoot, input.credentialSource);
  const databasePath = path.join(cloudpit, 'auth.db');
  const settingsPath = path.join(home, '.config', 'cloudpit', 'server.settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ residentRestore: { enabled: false } }));

  const binaryDirectory = path.dirname(input.codebuddyBinary);
  const pathEntries = [
    ...(input.pathPrefix ? [input.pathPrefix] : []),
    binaryDirectory,
    path.dirname(process.execPath),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
  const environment: NodeJS.ProcessEnv = {
    HOME: home,
    CLOUDPIT_HOME: cloudpit,
    DATABASE_PATH: databasePath,
    SERVER_SETTINGS_PATH: settingsPath,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    QUAY_FLEET_HOME: path.join(stateRoot, 'quay-fleet'),
    CODEX_HOME: path.join(home, '.codex'),
    TMPDIR: path.join(stateRoot, 'tmp'),
    PATH: pathEntries.join(path.delimiter),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    JWT_SECRET: jwtSecret,
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
  };

  const { server: serverEntry } = buildIfMissing();
  const logPath = path.join(stateRoot, 'server.log');
  const log = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, [serverEntry], {
    cwd: REPO_ROOT,
    env: environment,
    stdio: ['ignore', log, log],
    detached: true,
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const stop = async (): Promise<void> => {
    try { process.kill(-(child.pid as number), 'SIGTERM'); } catch { /* already gone */ }
    const deadline = Date.now() + 10_000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
      await wait(100);
    }
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-(child.pid as number), 'SIGKILL'); } catch { /* already gone */ }
    }
  };

  try {
    await waitFor(async () => {
      try {
        const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
        if (!response.ok) return null;
        const body = (await response.json()) as Frame;
        return body?.status === 'ok' ? body : null;
      } catch {
        return null;
      }
    }, 'the isolated server health check', HEALTH_TIMEOUT_MS);
  } catch (error) {
    await stop();
    const tail = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').slice(-4000) : '';
    throw new Error(`${(error as Error).message}\nserver log tail:\n${tail}`);
  }

  return { baseUrl, port, stateRoot, home, databasePath, environment, process: child, logPath, stop };
}

async function api(
  baseUrl: string,
  pathname: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; ok: boolean; body: Frame }> {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(30_000),
  });
  let body: Frame = {};
  try {
    body = (await response.json()) as Frame;
  } catch {
    body = {};
  }
  return { status: response.status, ok: response.ok, body };
}

// ---------------------------------------------------------------------------
// (a) The capability claims: the measured ones stay true/false by reading.
// ---------------------------------------------------------------------------

test('(a) supportsFiles is true by reading; supportsEffort stays false', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('codebuddy');

  // MEASURED (2026-12-11, `codebuddy-capability-measurements`): a
  // `session/prompt` `resource` block carried a real file's text into the model
  // (it replied with a nonce present only inside the block). Flipping this back
  // to false, or to true without that reading, reds here.
  assert.equal(
    capabilities.supportsFiles,
    true,
    'measured: a resource content block carries a file attachment into the model',
  );

  // EVALUATED, NOT SUPPORTED: the real thought_level A/B found no reproducible
  // reasoning-token delta (declaration is not effect). Flipping it to true
  // without a positive reading reds here.
  assert.equal(
    capabilities.supportsEffort,
    false,
    'evaluated-negative: thought_level is declared but no reproducible spend delta was measured',
  );

  // A live control: the claims that DID get readings stay true, so this arm
  // cannot pass by simply reading an empty/degraded capability row.
  assert.equal(capabilities.supportsImages, true, 'measured three ways (proposal §6)');
  assert.equal(capabilities.supportsPermissionRequests, true, 'the allow/reject arms are measured');
  assert.deepEqual(capabilities.lifecycleModes, ['resident']);
  assert.equal(capabilities.defaultLifecycleMode, 'resident');
});

// ---------------------------------------------------------------------------
// (b) The HTTP provider-id gate really accepts codebuddy.
// ---------------------------------------------------------------------------

test('(b) the provider HTTP gate resolves codebuddy (a session can be minted)', async () => {
  const previousHome = process.env.HOME;
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codebuddy-route-gate-'));
  const privateHome = path.join(temporaryRoot, 'home');
  const projectPath = path.join(privateHome, 'work', 'gate-project');
  fs.mkdirSync(projectPath, { recursive: true });

  try {
    process.env.HOME = privateHome;
    const database = await import('@/modules/database/index.js');
    database.initializeDatabase();

    // Isolation is read from the LIVE handle, never from `getDatabasePath()`: that helper resolves
    // `process.env` at call time, so it reports this file's private path even when the frozen
    // singleton still points at the inherited one — precisely the false green this file had.
    const liveDatabasePath = database.getConnection().name;
    assert.equal(
      liveDatabasePath,
      process.env.DATABASE_PATH,
      'the provider graph must run on this file’s private database, not the inherited one',
    );
    assert.ok(
      liveDatabasePath.startsWith(os.tmpdir() + path.sep),
      `the private database must live under os.tmpdir(); got ${liveDatabasePath}`,
    );

    const { default: providerRouter } = await import('@/modules/providers/provider.routes.js');
    const express = (await import('express')).default;

    const app = express().use(express.json()).use('/api/providers', providerRouter);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${address.port}/api/providers/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'codebuddy', projectPath }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await response.json()) as Frame;
      assert.equal(
        response.status,
        201,
        `POST /api/providers/sessions must mint a codebuddy row; got ${response.status}: ${JSON.stringify(body)}`,
      );
      assert.equal(body?.data?.provider, 'codebuddy');
      assert.equal(body?.data?.lifecycleMode, 'resident');
      assert.ok(typeof body?.data?.sessionId === 'string' && body.data.sessionId.length > 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// (c) The external precondition, reported honestly.
// ---------------------------------------------------------------------------

test('(c) the real-codebuddy external prerequisite', { skip: !EXTERNAL.ok ? `not-evaluated (待外部): ${EXTERNAL.reason}` : false }, async () => {
  assert.ok(EXTERNAL.binary, 'a real codebuddy executable');
  const status = await providerRegistry.resolveProvider('codebuddy').auth.getStatus();
  assert.equal(status.authenticated, true, `the real profile is signed in (${EXTERNAL.reason})`);
  assert.equal(status.provider, 'codebuddy');
});

// ---------------------------------------------------------------------------
// (c) The real-app acceptance run.
// ---------------------------------------------------------------------------

const ACCEPTANCE_SKIP_REASON = !ACCEPTANCE_OPT_IN
  ? 'set CODEBUDDY_ACCEPTANCE=1 to run the real-app acceptance (it boots an isolated app and calls the real model)'
  : !EXTERNAL.ok
    ? `not-evaluated (待外部): ${EXTERNAL.reason}`
    : false;

test('(d) the real app: allow, reject, resume and refresh on an isolated instance', { skip: ACCEPTANCE_SKIP_REASON, timeout: 20 * 60_000 }, async () => {
  assert.ok(EXTERNAL.binary, 'a real codebuddy executable');
  const credential = readRealCredential();
  assert.ok(credential, 'the real credential file');

  fs.mkdirSync(SCREENSHOT_ROOT, { recursive: true });
  const runId = `run-${Date.now()}`;
  const stateRoot = path.join(EVIDENCE_ROOT, runId);
  fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 });

  const port = await pickFreePort();
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const preRunAcpPids = codebuddyAcpPids();
  const nonce = crypto.randomBytes(4).toString('hex');
  const allowMarker = `CB_ALLOW_${nonce}`;
  const rejectMarker = `CB_REJECT_${nonce}`;
  const afterRejectMarker = `AFTER_REJECT_${nonce}`;
  const afterLoadMarker = `AFTER_LOAD_${nonce}`;

  const evidence: Frame = {
    runId,
    startedAt: new Date().toISOString(),
    isolated: {
      stateRoot,
      port,
      home: path.join(stateRoot, 'home'),
      databasePath: path.join(stateRoot, 'cloudpit', 'auth.db'),
      credentialSource: credential.path,
      credentialCopiedNotMutated: true,
      nonProductionPort: true,
      realHomeSettingsUntouched: true,
    },
    external: { binary: EXTERNAL.binary, reason: EXTERNAL.reason },
    preRunAcpPids,
    screenshots: [] as string[],
    notEvaluated: [
      'file/resource attachments: measured separately by `codebuddy-capability-measurements` (resource block → model, 2026-12-11); not re-run in this acceptance',
      'thought_level/--effort real reasoning spend: evaluated-negative (no reproducible delta) ⇒ supportsEffort stays false',
      '`kind:"accept"`/`allow_always` session-wide whitelist effect: only the single allow/reject decisions are measured',
      'synchronizer exclusion of `memory/` and `tool-results/`: measured separately by `codebuddy-capability-measurements` (index reading); not re-run in this acceptance',
      'the runtime model catalog: CodeBuddy models facet was not recorded from `session/new` in this milestone, so the composer offers no model list (read at acceptance time, recorded as a gap)',
    ],
  };

  let instance: Instance | null = null;
  let browser: any = null;

  const screenshot = async (page: any, name: string): Promise<string> => {
    const target = path.join(SCREENSHOT_ROOT, `${runId}-${name}.png`);
    await page.screenshot({ path: target, fullPage: true });
    evidence.screenshots.push(target);
    return target;
  };

  try {
    instance = await startIsolatedInstance({
      stateRoot,
      port,
      jwtSecret,
      credentialSource: credential.path,
      codebuddyBinary: EXTERNAL.binary,
    });
    evidence.health = await (await fetch(`${instance.baseUrl}/health`, { signal: AbortSignal.timeout(5_000) })).json();
    // The instance must be running THIS tree's build, not a stale bundle: a
    // green run against an old server would prove nothing about the change.
    const headSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
    evidence.worktreeHead = headSha;
    assert.equal(
      evidence.health?.buildSha,
      headSha,
      `the isolated instance runs the worktree HEAD build (health=${evidence.health?.buildSha}, HEAD=${headSha}); rebuild before the acceptance run`,
    );

    // A private operator: the standard credential endpoint, no shortcut.
    const username = `acceptance_${nonce}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const registered = await api(instance.baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
    assert.equal(registered.status, 200, `register: ${JSON.stringify(registered.body)}`);
    const token = String(registered.body?.token ?? '');
    assert.ok(token, 'a login token');

    const onboarding = await api(instance.baseUrl, '/api/user/complete-onboarding', { method: 'POST', token });
    assert.equal(onboarding.status, 200, 'the private user leaves the first-run wizard');

    const projectPath = path.join(stateRoot, 'home', 'work', 'cb-acceptance');
    const project = await api(instance.baseUrl, '/api/projects/create-project', {
      method: 'POST',
      token,
      body: { path: projectPath, customName: 'CodeBuddy Acceptance Project' },
    });
    assert.equal(project.status, 200, `create project: ${JSON.stringify(project.body)}`);

    // The real session row: minted by the product's own gateway.
    const created = await api(instance.baseUrl, '/api/providers/sessions', {
      method: 'POST',
      token,
      body: { provider: 'codebuddy', projectPath, lifecycleMode: 'resident' },
    });
    assert.equal(created.status, 201, `create session: ${JSON.stringify(created.body)}`);
    const appSessionId = String(created.body?.data?.sessionId ?? '');
    assert.ok(appSessionId, 'the app session id');
    assert.equal(created.body.data.lifecycleMode, 'resident');
    evidence.session = {
      appSessionId,
      provider: created.body.data.provider,
      lifecycleMode: created.body.data.lifecycleMode,
      projectPath,
    };

    // ---------------------------------------------------------------------
    // The real browser: login form, composer, permission card, refresh.
    // ---------------------------------------------------------------------
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 950 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await context.newPage();
    const baseUrl = instance.baseUrl;

    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('#username', { state: 'visible', timeout: 60_000 });
    await page.fill('#username', username);
    await page.fill('#password', password);
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => !(globalThis as any).document?.querySelector('#username'), { timeout: 60_000 });

    await page.goto(`${baseUrl}/session/${appSessionId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const composer = page.locator('textarea[placeholder*="CodeBuddy"]').first();
    await composer.waitFor({ state: 'visible', timeout: 60_000 });
    evidence.browserComposerPlaceholder = await composer.getAttribute('placeholder');

    /**
     * Puts the composer in the asking mode.
     *
     * The resident posture defaults to `bypassPermissions` (nobody would answer
     * an approval on a process that outlives the page), so a permission arm has
     * to select "Default Mode" explicitly — that is the person's own choice, and
     * it is what makes the approval card appear at all.
     */
    const selectAskingMode = async (): Promise<void> => {
      const trigger = page
        .getByRole('button', { name: /How should CodeBuddy actions be approved\?/ })
        .first();
      await trigger.waitFor({ state: 'visible', timeout: 60_000 });
      await trigger.click();
      await page.getByText('Default Mode', { exact: true }).first().click();
    };
    await selectAskingMode();

    /** The activity dock's own state attribute is the page's answer to "busy?". */
    const waitForTurnSettled = async (target: any): Promise<void> => {
      await target.waitForFunction(
        () => {
          const dock = (globalThis as any).document?.querySelector('[data-activity-dock]');
          return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
        },
        undefined,
        { timeout: 240_000 },
      );
    };

    // The transcript folds each tool call into a work segment; opening the
    // segment and then the Bash row is how a person reads the command's output.
    const expandBashRow = async (marker: string): Promise<void> => {
      const segment = page.locator('[data-work-segment-count]').filter({ hasText: marker }).first();
      await segment.waitFor({ state: 'attached', timeout: 120_000 });
      const segmentToggle = segment.locator('button[aria-expanded]').first();
      if ((await segmentToggle.getAttribute('aria-expanded')) !== 'true') {
        await segmentToggle.click();
      }
      const card = page.locator('[data-card-folded-status]').filter({ hasText: marker }).last();
      const cardHeader = card.locator('[role="button"]').first();
      await cardHeader.waitFor({ state: 'attached', timeout: 120_000 });
      await cardHeader.click();
    };

    const typeAndSend = async (text: string): Promise<void> => {
      // A previous turn must have settled before the composer takes the next
      // one; a send while the dock still reads `in-turn` is queued/refused and
      // would make the next permission card never arrive.
      await waitForTurnSettled(page);
      await composer.click();
      await composer.fill(text);
      await composer.press('Enter');
    };

    // Turn 1 — a real Bash tool call, allowed by the person through the card.
    await typeAndSend(`Use the Bash tool to run exactly: echo ${allowMarker}. Then reply with its output.`);
    const allowButton = page.getByRole('button', { name: 'Allow once', exact: true });
    await allowButton.waitFor({ state: 'visible', timeout: 120_000 });
    const permissionBannerText = await page.getByText('Permission required', { exact: false }).first().innerText().catch(() => '');
    evidence.allowPermissionBanner = permissionBannerText;
    await allowButton.click();
    await page.getByText(allowMarker, { exact: true }).first().waitFor({ state: 'visible', timeout: 180_000 });
    await waitForTurnSettled(page);
    await screenshot(page, '02-allow-round');

    // Turn 2 — a tool call the person DENIES. The UI must name the denied tool,
    // not claim the conversation was cancelled; the body after it stays whole.
    await typeAndSend(`Use the Bash tool to run exactly: touch ${rejectMarker}. Then reply DONE.`);
    const denyButton = page.getByRole('button', { name: 'Deny', exact: true });
    await denyButton.waitFor({ state: 'visible', timeout: 120_000 });
    await denyButton.click();
    // The person's reading, taken before any expansion: the work segment stops
    // running — and freezes its elapsed timer — when the denied result arrives.
    const denyClickedAt = Date.now();
    await page.waitForFunction(
      (marker: string) => {
        const segments = Array.from(
          (globalThis as any).document.querySelectorAll('[data-work-segment-running]'),
        ) as any[];
        const segment = segments.find((node) => (node.textContent || '').includes(marker));
        return Boolean(segment) && segment.getAttribute('data-work-segment-running') === 'false';
      },
      rejectMarker,
      { timeout: 30_000 },
    );
    evidence.denyRowSettledInMs = Date.now() - denyClickedAt;
    assert.ok(
      (evidence.denyRowSettledInMs as number) <= 2_000,
      `the denied row must leave Running within 2 s (took ${String(evidence.denyRowSettledInMs)} ms)`,
    );
    const deniedText = 'Permission denied for tool: Bash';
    const deniedLocator = page.getByText(deniedText, { exact: false }).first();
    // Opening the rejected work segment + its Bash row is the person's reading;
    // the row only gets an expandable header once the driver's denied-tool
    // result has arrived (a Bash row stays collapsed by default).
    await expandBashRow(rejectMarker).catch(async (error) => {
      evidence.rejectRoundPageText = await page.locator('body').innerText().catch(() => '');
      fs.writeFileSync(path.join(stateRoot, 'reject-round.html'), await page.content().catch(() => ''));
      await screenshot(page, '03-reject-round-failed');
      throw error;
    });
    // The pre-expansion text and markup are the readings a failure needs.
    evidence.rejectRoundTextBeforeExpand = await page.locator('body').innerText().catch(() => '');
    fs.writeFileSync(path.join(stateRoot, 'reject-round.html'), await page.content());
    await deniedLocator.waitFor({ state: 'visible', timeout: 30_000 }).catch(async (error: unknown) => {
      // Keep the failing page's own text so the next reader can see what the UI
      // actually drew instead of guessing from a locator log.
      evidence.rejectRoundPageText = await page.locator('body').innerText().catch(() => '');
      await screenshot(page, '03-reject-round-failed');
      throw error;
    });
    // The transcript scrolls in its own container; bring the denied row into
    // the viewport so the screenshot is the reading, not a locator claim.
    await deniedLocator.scrollIntoViewIfNeeded();
    await wait(300);
    await screenshot(page, '03-reject-round');
    evidence.rejectRowText = deniedText;

    // Turn 3 — the turn AFTER a reject is CANCELLED with a complete body and is
    // rendered normally. The person's reject must not swallow the next answer.
    await typeAndSend(`Reply with exactly: ${afterRejectMarker}`);
    await page.getByText(afterRejectMarker, { exact: true }).first().waitFor({ state: 'visible', timeout: 180_000 });
    evidence.afterRejectVisible = true;
    await waitForTurnSettled(page);

    // The native id is the agent's own; it is persisted, never chosen by us.
    const providerId = await api(baseUrl, `/api/providers/sessions/${appSessionId}/provider-id`, { token });
    assert.equal(providerId.status, 200);
    const nativeId = String(providerId.body?.data?.sessionId ?? '');
    assert.ok(nativeId, 'the provider-native id');
    evidence.identity = { nativeId };

    // The session row's own lifecycle reading: resident shows "Close resident
    // mode", never "Convert to resident".
    await page.locator(`a[href="/session/${appSessionId}"]`).first().hover();
    await page.getByLabel(/^Session options for /).first().click();
    const copyLabel = 'Copy CodeBuddy session ID';
    await page.getByText(copyLabel, { exact: true }).waitFor({ state: 'visible', timeout: 30_000 });
    const closeResident = await page.getByText('Close resident mode', { exact: true }).count();
    const convertResident = await page.getByText('Convert to resident', { exact: true }).count();
    evidence.lifecycleMenuItems = { closeResidentMode: closeResident, convertToResident: convertResident };
    assert.ok(closeResident >= 1, 'the menu reads the session as resident');
    assert.equal(convertResident, 0, 'a resident session is not offered conversion');
    await screenshot(page, '01-session-created-id-and-lifecycle');

    // The UI offers the native id; the clipboard is the reading of what it
    // would copy.
    await page.getByText(copyLabel, { exact: true }).click();
    await wait(500);
    const clipboardText = await page.evaluate(() => (globalThis as any).navigator.clipboard.readText());
    evidence.nativeIdFromUi = clipboardText;
    assert.equal(clipboardText, nativeId, 'the id the UI offers IS the native id');
    await page.keyboard.press('Escape');

    // Session/load recovery: close the resident host, then send one more turn
    // through the same composer. The next host must `session/load` the SAME
    // conversation and continue it.
    const closed = await api(baseUrl, `/api/session-hosts/${appSessionId}/close`, { method: 'POST', token, body: { force: true } });
    assert.equal(closed.status, 200, `close host: ${JSON.stringify(closed.body)}`);
    evidence.hostClose = closed.body;

    await typeAndSend(`Reply with exactly: ${afterLoadMarker}`);
    await page.getByText(afterLoadMarker, { exact: true }).first().waitFor({ state: 'visible', timeout: 180_000 });
    await waitForTurnSettled(page);
    await screenshot(page, '04-session-load-round');

    const providerIdAfter = await api(baseUrl, `/api/providers/sessions/${appSessionId}/provider-id`, { token });
    const nativeIdAfter = String(providerIdAfter.body?.data?.sessionId ?? '');
    assert.equal(nativeIdAfter, nativeId, 'session/load keeps the same native conversation id');

    // The app's own project read runs the provider synchronizers (the sidebar
    // does this on every open). Triggering it is how a person's refresh finds
    // the transcript; without this read the cursor would only move on the next
    // page load.
    await api(baseUrl, '/api/projects', { token });

    // Three-way identity: the transcript file the agent wrote, named by the
    // native id, under the slug of the SESSION's project directory.
    const transcriptPath = resolveCodebuddyTranscriptPath(
      path.join(stateRoot, 'home', '.codebuddy', 'projects'),
      projectPath,
      nativeId,
    );
    await waitFor(() => fs.existsSync(transcriptPath), 'the CodeBuddy transcript file', 30_000);
    assert.equal(path.basename(transcriptPath, '.jsonl'), nativeId, 'the jsonl filename is the native id');
    const transcriptRows = fs.readFileSync(transcriptPath, 'utf8').split('\n').filter(Boolean);
    evidence.identity.transcriptPath = transcriptPath;
    evidence.identity.transcriptRows = transcriptRows.length;
    evidence.identity.transcriptDirname = path.basename(path.dirname(transcriptPath));
    assert.ok(transcriptRows.length > 0, 'the transcript has rows');

    // The isolated database agrees, and the synchronizer indexed the SAME file
    // (jsonl_path is the app's reading of the transcript, not our guess).
    const row = await waitFor(
      () => {
        const reading = readDatabaseRow(instance!.databasePath, appSessionId);
        return reading?.jsonl_path === transcriptPath ? reading : null;
      },
      'the row provider_session_id/jsonl_path reading',
      30_000,
    );
    assert.ok(row, 'the session row with the indexed transcript');
    evidence.identity.databaseRow = row;
    assert.equal(row.provider_session_id, nativeId, 'the database stores the native id');
    assert.equal(row.jsonl_path, transcriptPath, 'the synchronizer indexed the same file');
    assert.equal(row.lifecycle_mode, 'resident');

    // Refresh: history, provider selection and the settings page survive.
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByText(afterLoadMarker, { exact: true }).first().waitFor({ state: 'visible', timeout: 90_000 });
    const placeholderAfterRefresh = await page.locator('textarea').first().getAttribute('placeholder');
    evidence.placeholderAfterRefresh = placeholderAfterRefresh;
    assert.ok(
      String(placeholderAfterRefresh ?? '').includes('CodeBuddy'),
      `the composer still names CodeBuddy after refresh (placeholder: ${placeholderAfterRefresh})`,
    );

    // The refresh face: the rejected call is still an unpaired `function_call`
    // in the agent's own transcript, so the history read marks it and the row
    // renders interrupted/error — never Running.
    const postRefreshRunning = await page.evaluate((marker: string) => {
      const segments = Array.from(
        (globalThis as any).document.querySelectorAll('[data-work-segment-running]'),
      ) as any[];
      const segment = segments.find((node) => (node.textContent || '').includes(marker));
      return segment ? segment.getAttribute('data-work-segment-running') : 'missing';
    }, rejectMarker);
    assert.equal(postRefreshRunning, 'false', 'the rejected row is not running after a refresh');
    await expandBashRow(rejectMarker);
    const interruptedRowText = 'Turn interrupted before this tool returned a result.';
    await page.getByText(interruptedRowText, { exact: false }).first()
      .waitFor({ state: 'visible', timeout: 60_000 });
    evidence.rejectRowAfterRefresh = interruptedRowText;
    await screenshot(page, '05b-reject-row-after-refresh');

    // Turn 5 — abort a tool that is really running. The row must settle (the
    // sweep writes "No result recorded"), and the process must take the next
    // turn on the same conversation.
    await selectAskingMode();
    const abortAfterMarker = `AFTER_ABORT_${nonce}`;
    await typeAndSend('Use the Bash tool to run exactly: sleep 20. Then reply ABORTED.');
    const abortAllow = page.getByRole('button', { name: 'Allow once', exact: true });
    await abortAllow.waitFor({ state: 'visible', timeout: 120_000 });
    await abortAllow.click();
    await page.waitForFunction(
      () => {
        const segments = Array.from(
          (globalThis as any).document.querySelectorAll('[data-work-segment-running]'),
        ) as any[];
        const segment = segments.find((node) => (node.textContent || '').includes('sleep 20'));
        return Boolean(segment) && segment.getAttribute('data-work-segment-running') === 'true';
      },
      undefined,
      { timeout: 60_000 },
    );
    const stopButton = page.getByRole('button', { name: 'Stop', exact: true }).first();
    await stopButton.waitFor({ state: 'visible', timeout: 30_000 });
    const abortClickedAt = Date.now();
    await stopButton.click();
    await page.waitForFunction(
      () => {
        const segments = Array.from(
          (globalThis as any).document.querySelectorAll('[data-work-segment-running]'),
        ) as any[];
        const segment = segments.find((node) => (node.textContent || '').includes('sleep 20'));
        return Boolean(segment) && segment.getAttribute('data-work-segment-running') === 'false';
      },
      undefined,
      { timeout: 60_000 },
    );
    evidence.abortRowSettledInMs = Date.now() - abortClickedAt;
    await expandBashRow('sleep 20');
    // The row must carry a terminal, failed reading. WHICH sentence it is
    // depends on how the agent reports the cancel — the measured real run
    // writes `function_call_result status:"incomplete"` with "Interrupted by
    // user" — so the reading asserted is the state, not one spelling: the card
    // is no longer running and its folded status is `error`.
    const abortCard = page.locator('[data-card-folded-status]').filter({ hasText: 'sleep 20' }).last();
    await abortCard.waitFor({ state: 'attached', timeout: 30_000 });
    assert.equal(
      await abortCard.getAttribute('data-card-folded-status'),
      'error',
      'the aborted tool row carries a failed terminal status',
    );
    assert.match(
      await abortCard.innerText(),
      /No result recorded|Tool call cancelled|cancelled|error|Interrupted|incomplete/i,
      'the aborted row names that the call did not return',
    );
    await screenshot(page, '06-abort-row');
    await typeAndSend(`Reply with exactly: ${abortAfterMarker}`);
    await page.getByText(abortAfterMarker, { exact: true }).first()
      .waitFor({ state: 'visible', timeout: 180_000 });
    evidence.abortNextTurnVisible = true;
    await page.getByTestId('open-settings').first().click();
    await page.locator('.modal-backdrop').waitFor({ state: 'visible', timeout: 30_000 });
    await page.getByRole('heading', { name: 'Settings', exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 });
    await screenshot(page, '05-settings-after-refresh');

    // ---------------------------------------------------------------------
    // Shutdown: the app's own stores must not leave an ACP process behind.
    // ---------------------------------------------------------------------
    const hostsBeforeStop = await api(baseUrl, '/api/session-hosts', { token });
    const hostRows: Frame[] = Array.isArray(hostsBeforeStop.body?.data?.hosts)
      ? hostsBeforeStop.body.data.hosts as Frame[]
      : [];
    const hostPids: number[] = hostRows
      .map((host: Frame) => Number(host.pid))
      .filter((pid: number) => Number.isInteger(pid) && pid > 0);
    await instance.stop();
    instance = null;
    await wait(RESIDUE_WAIT_MS);
    const stillAlive = hostPids.filter((pid: number) => pidAlive(pid));
    const postRunAcpPids = codebuddyAcpPids();
    evidence.shutdown = { hostPids, stillAlive, preRunAcpPids, postRunAcpPids };
    assert.deepEqual(stillAlive, [], 'the resident ACP processes are gone after the app is stopped');
    assert.deepEqual(
      postRunAcpPids.filter((pid) => !preRunAcpPids.includes(pid)),
      [],
      `no NEW codebuddy --acp process survives the acceptance run (before=${preRunAcpPids}, after=${postRunAcpPids})`,
    );

    evidence.finishedAt = new Date().toISOString();
    evidence.ok = true;
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'evidence.json'), JSON.stringify(evidence, null, 2));
  } catch (error) {
    evidence.ok = false;
    evidence.error = error instanceof Error ? error.message : String(error);
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'evidence.json'), JSON.stringify(evidence, null, 2));
    throw error;
  } finally {
    try { if (browser) await browser.close(); } catch { /* already closed */ }
    try { if (instance) await instance.stop(); } catch { /* already stopped */ }
  }
});

// ---------------------------------------------------------------------------
// (e) The real-app FORK acceptance run (gap-codebuddy-fork-from-assistant-answer).
// ---------------------------------------------------------------------------

test('(e) the real app: fork the first answer, replay only that turn, and continue from it', { skip: ACCEPTANCE_SKIP_REASON, timeout: 20 * 60_000 }, async () => {
  assert.ok(EXTERNAL.binary, 'a real codebuddy executable');
  const credential = readRealCredential();
  assert.ok(credential, 'the real credential file');
  fs.mkdirSync(path.dirname(FORK_EVIDENCE_PATH), { recursive: true });
  fs.mkdirSync(SCREENSHOT_ROOT, { recursive: true });

  const runId = `fork-${Date.now()}`;
  const stateRoot = path.join(EVIDENCE_ROOT, runId);
  fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  const port = await pickFreePort();
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(4).toString('hex');
  const firstToken = `FORKSEED_${nonce}`;
  const secondToken = `LATEWORD_${nonce}`;
  const firstAck = `ACK_${nonce}`;
  const secondAck = `LATE_${nonce}`;

  // A transparent wrapper is the argv reading: the provider spawns `codebuddy`
  // from PATH, the wrapper records exactly what it received and execs the real
  // binary (so nothing else about the run changes).
  const wrapperDir = path.join(stateRoot, 'bin');
  fs.mkdirSync(wrapperDir, { recursive: true });
  const argvLog = path.join(stateRoot, 'codebuddy-argv.log');
  const wrapperPath = path.join(wrapperDir, 'codebuddy');
  fs.writeFileSync(wrapperPath, [
    '#!/usr/bin/env bash',
    '{',
    '  for a in "$@"; do printf \'%s\\n\' "$a"; done',
    "  printf -- '---\\n'",
    `} >> ${JSON.stringify(argvLog)}`,
    `exec ${JSON.stringify(EXTERNAL.binary)} "$@"`,
    '',
  ].join('\n'));
  fs.chmodSync(wrapperPath, 0o755);

  const evidence: Frame = {
    task: 'gap-codebuddy-fork-from-assistant-answer',
    runId,
    startedAt: new Date().toISOString(),
    isolated: { stateRoot, port, home: path.join(stateRoot, 'home'), nonProductionPort: true, credentialCopiedNotMutated: true },
    external: { binary: EXTERNAL.binary, reason: EXTERNAL.reason },
    tokens: { firstToken, secondToken, firstAck, secondAck },
    screenshots: [] as string[],
  };

  let instance: Instance | null = null;
  let browser: any = null;
  const preRunAcpPids = codebuddyAcpPids();
  evidence.preRunAcpPids = preRunAcpPids;
  const screenshot = async (page: any, name: string): Promise<void> => {
    const target = path.join(SCREENSHOT_ROOT, `${runId}-${name}.png`);
    await page.screenshot({ path: target, fullPage: true });
    (evidence.screenshots as string[]).push(target);
  };
  const sha256 = (filePath: string): string =>
    crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

  try {
    instance = await startIsolatedInstance({
      stateRoot,
      port,
      jwtSecret,
      credentialSource: credential.path,
      codebuddyBinary: EXTERNAL.binary,
      pathPrefix: wrapperDir,
    });
    const headSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
    evidence.worktreeHead = headSha;
    const health = await (await fetch(`${instance.baseUrl}/health`, { signal: AbortSignal.timeout(5_000) })).json() as Frame;
    assert.equal(health.buildSha, headSha, 'the isolated instance runs the worktree HEAD build');

    const username = `fork_${nonce}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const registered = await api(instance.baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
    assert.equal(registered.status, 200, `register: ${JSON.stringify(registered.body)}`);
    const token = String(registered.body?.token ?? '');
    assert.ok(token, 'a login token');
    assert.equal(
      (await api(instance.baseUrl, '/api/user/complete-onboarding', { method: 'POST', token })).status,
      200,
      'the private user leaves the first-run wizard',
    );
    const projectPath = path.join(stateRoot, 'home', 'work', 'cb-fork-acceptance');
    fs.mkdirSync(projectPath, { recursive: true });
    assert.equal(
      (await api(instance.baseUrl, '/api/projects/create-project', {
        method: 'POST', token, body: { path: projectPath, customName: 'CodeBuddy Fork Acceptance' },
      })).status,
      200,
      'create project',
    );
    const created = await api(instance.baseUrl, '/api/providers/sessions', {
      method: 'POST', token, body: { provider: 'codebuddy', projectPath, lifecycleMode: 'resident' },
    });
    assert.equal(created.status, 201, `create session: ${JSON.stringify(created.body)}`);
    const appSessionId = String(created.body?.data?.sessionId ?? '');
    evidence.sourceAppSessionId = appSessionId;

    // The paid default model answers 429 when the operator's quota is spent;
    // the measured free route still runs a real turn, so the acceptance uses it
    // rather than treating an exhausted quota as a product failure.
    const FREE_MODEL = 'hy4flash-free';
    const modelChoice = await api(instance.baseUrl, `/api/providers/codebuddy/sessions/${appSessionId}/active-model`, {
      method: 'POST', token, body: { model: FREE_MODEL },
    });
    assert.equal(modelChoice.status, 200, `select the free model: ${JSON.stringify(modelChoice.body)}`);
    evidence.model = { selected: FREE_MODEL };

    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const page = await context.newPage();
    let forkRequestBody: unknown = null;
    let forkResponse: unknown = null;
    page.on('request', (request: any) => {
      if (request.method() === 'POST' && request.url().endsWith('/fork')) {
        try { forkRequestBody = request.postDataJSON(); } catch { forkRequestBody = null; }
      }
    });
    page.on('response', (response: any) => {
      if (response.request().method() === 'POST' && response.url().endsWith('/fork')) {
        void response.json().then(
          (body: unknown) => { forkResponse = { status: response.status(), body }; },
          () => { forkResponse = { status: response.status() }; },
        );
      }
    });
    await page.goto(`${instance.baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('#username', { state: 'visible', timeout: 60_000 });
    await page.fill('#username', username);
    await page.fill('#password', password);
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => !(globalThis as any).document?.querySelector('#username'), { timeout: 60_000 });
    await page.goto(`${instance.baseUrl}/session/${appSessionId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const composer = page.locator('textarea[placeholder*="CodeBuddy"]').first();
    await composer.waitFor({ state: 'visible', timeout: 60_000 });

    const waitForTurnSettled = async (target: any): Promise<void> => {
      await target.waitForFunction(
        () => {
          const dock = (globalThis as any).document?.querySelector('[data-activity-dock]');
          return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
        },
        undefined,
        { timeout: 240_000 },
      );
    };
    const typeAndSend = async (text: string): Promise<void> => {
      await waitForTurnSettled(page);
      await composer.click();
      await composer.fill(text);
      await composer.press('Enter');
    };

    // Round 1 — a benign phrase the branch will be able to answer from. (An
    // earlier wording used "secret word"; a safety-refusing model made the
    // answer non-deterministic, which is a model behaviour, not a fork one.)
    await typeAndSend(`Please keep this session phrase in mind: ${firstToken}. Reply with exactly: ${firstAck}`);
    await page.getByText(firstAck, { exact: true }).first().waitFor({ state: 'visible', timeout: 180_000 });
    await waitForTurnSettled(page);

    // Round 2 — a later phrase the fork must NOT know about.
    await typeAndSend(`Please also keep this later session phrase in mind: ${secondToken}. Reply with exactly: ${secondAck}`);
    await page.getByText(secondAck, { exact: true }).first().waitFor({ state: 'visible', timeout: 180_000 });
    await waitForTurnSettled(page);
    // The fork control is driven by `forkAnchorId`, which only HISTORY rows
    // carry — a live-streamed answer has none until the conversation is read
    // back. A refresh is the person's own way to reach that reading.
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByText(secondAck, { exact: true }).first().waitFor({ state: 'visible', timeout: 90_000 });
    await waitForTurnSettled(page);
    await screenshot(page, 'e1-two-rounds-with-fork-buttons');

    const sourceNative = await api(instance.baseUrl, `/api/providers/sessions/${appSessionId}/provider-id`, { token });
    const sourceNativeId = String(sourceNative.body?.data?.sessionId ?? '');
    assert.ok(sourceNativeId, 'the source native id');
    const projectsRoot = path.join(stateRoot, 'home', '.codebuddy', 'projects');
    const sourcePath = resolveCodebuddyTranscriptPath(projectsRoot, projectPath, sourceNativeId);
    await waitFor(() => fs.existsSync(sourcePath), 'the source transcript', 30_000);
    const sourceShaBefore = sha256(sourcePath);
    evidence.source = { nativeId: sourceNativeId, path: sourcePath, sha256Before: sourceShaBefore, rows: fs.readFileSync(sourcePath, 'utf8').split('\n').filter(Boolean).length };

    // Two turn-ending answers, two fork controls. Pick the one on ROUND 1's
    // answer by its text, not by DOM order: the transcript container renders
    // newest-last visually but the DOM may be reversed, and forking round 2
    // would keep the whole history (the wrong branch, and a vacuous test).
    const forkButtons = page.getByRole('button', { name: 'Fork from here' });
    await waitFor(async () => (await forkButtons.count()) >= 2, 'two fork buttons', 60_000);
    const firstRoundFork = page
      .locator('[data-message-style="assistant"]')
      .filter({ hasText: firstAck })
      .getByRole('button', { name: 'Fork from here' });
    await firstRoundFork.first().click();
    await wait(500);
    evidence.forkRequestBody = forkRequestBody;
    evidence.forkResponse = forkResponse;
    await page.waitForFunction(
      (sourceId: string) => (globalThis as any).location?.pathname?.startsWith('/session/')
        && !(globalThis as any).location.pathname.includes(sourceId),
      appSessionId,
      { timeout: 60_000 },
    );
    const forkedAppSessionId = decodeURIComponent(page.url().split('/session/')[1] ?? '').split(/[?#]/)[0];
    assert.ok(forkedAppSessionId && forkedAppSessionId !== appSessionId, 'the fork opened a new app session');
    evidence.forkedAppSessionId = forkedAppSessionId;
    evidence.forkRequestBody = forkRequestBody;
    assert.ok(
      typeof (forkRequestBody as Frame | null)?.upToAnchorId === 'string',
      'the UI sent the assistant anchor with the fork',
    );

    // The branch replays round 1 only: its answer is there, round 2's is not.
    await page.getByText(firstAck, { exact: true }).first().waitFor({ state: 'visible', timeout: 120_000 });
    const branchTextAfterOpen = await page.locator('body').innerText();
    assert.ok(!branchTextAfterOpen.includes(secondAck), 'the fork does not replay round 2’s answer');
    assert.ok(!branchTextAfterOpen.includes(secondToken), 'the fork does not replay round 2’s prompt');
    await screenshot(page, 'e2-forked-session-first-round-only');

    // Continue in the fork: the only word it can know is round 1's.
    const forkedComposer = page.locator('textarea[placeholder*="CodeBuddy"]').first();
    await forkedComposer.waitFor({ state: 'visible', timeout: 60_000 });
    await waitForTurnSettled(page);
    await forkedComposer.click();
    await forkedComposer.fill(`What was the first session phrase I gave you? Reply with only that phrase.`);
    await forkedComposer.press('Enter');
    await page.getByText(firstToken, { exact: true }).first().waitFor({ state: 'visible', timeout: 180_000 });
    await waitForTurnSettled(page);
    const branchTextAfterPrompt = await page.locator('body').innerText();
    assert.ok(branchTextAfterPrompt.includes(firstToken), 'the follow-up answers with round 1’s word');
    assert.ok(!branchTextAfterPrompt.includes(secondToken), 'the follow-up must not know round 2’s word');
    assert.ok(!branchTextAfterPrompt.includes(secondAck), 'the follow-up must not see round 2’s answer');
    await screenshot(page, 'e3-fork-followup-answers-first-round');

    const forkedNative = await api(instance.baseUrl, `/api/providers/sessions/${forkedAppSessionId}/provider-id`, { token });
    const forkedNativeId = String(forkedNative.body?.data?.sessionId ?? '');
    assert.ok(forkedNativeId, 'the fork’s native id');
    const forkedPath = resolveCodebuddyTranscriptPath(projectsRoot, projectPath, forkedNativeId);
    await waitFor(() => fs.existsSync(forkedPath), 'the forked transcript', 30_000);
    const forkedContent = fs.readFileSync(forkedPath, 'utf8');
    evidence.forked = {
      nativeId: forkedNativeId,
      path: forkedPath,
      sha256: sha256(forkedPath),
      rows: forkedContent.split('\n').filter(Boolean).length,
      cutAtFirstAnswer: forkedContent.includes(firstAck),
      secondTurnAbsent: !forkedContent.includes(secondAck) && !forkedContent.includes(secondToken),
    };
    assert.equal(evidence.forked.secondTurnAbsent, true, 'the on-disk fork ends before round 2');

    // The real ACP replay of the forked id: raw `session/update` frames.
    const replay = await readAcpReplay({
      binary: EXTERNAL.binary,
      env: instance.environment,
      cwd: projectPath,
      sessionId: forkedNativeId,
    });
    const historyBracket = replay.filter(
      (update) => (update._meta as Frame | undefined)?.['codebuddy.ai/historyReplay'] !== undefined,
    );
    const replayedTexts = replay
      .filter((update) => update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'user_message_chunk')
      .map((update) => String((update.content as Frame)?.text ?? ''));
    evidence.acpReplay = {
      frameCount: replay.length,
      historyBracket,
      replayedTexts,
      containsFirstAnswer: replayedTexts.some((text) => text.includes(firstAck)),
      containsSecondAnswer: replayedTexts.some((text) => text.includes(secondAck) || text.includes(secondToken)),
    };
    assert.equal(evidence.acpReplay.containsFirstAnswer, true, 'ACP replays the kept answer');
    assert.equal(evidence.acpReplay.containsSecondAnswer, false, 'ACP does not replay round 2');

    // The source is byte-identical after the fork and the follow-up.
    evidence.source.sha256After = sha256(sourcePath);
    assert.equal(evidence.source.sha256After, sourceShaBefore, 'the source transcript is untouched');

    // The raw argv the provider handed the wrapper: exactly the measured verb.
    const blocks = fs.readFileSync(argvLog, 'utf8').split('---\n').map((block) => block.split('\n').filter(Boolean));
    const forkArgv = blocks.find((args) => args.includes('--fork-session')) ?? null;
    evidence.forkArgv = forkArgv;
    evidence.forkArgvSourceArgs = forkArgv?.filter((arg) => arg === '--fork-session') ?? [];
    assert.ok(forkArgv, 'the wrapper observed the fork invocation');
    assert.deepEqual(
      forkArgv,
      ['-r', sourceNativeId, '--fork-session', '--session-id', forkedNativeId],
      'the real argv is the measured no-p verb',
    );
    assert.ok(!forkArgv.includes('-p'), 'the fork argv carries no -p');

    await instance.stop();
    instance = null;
    await wait(RESIDUE_WAIT_MS);
    const postRunAcpPids = codebuddyAcpPids();
    evidence.postRunAcpPids = postRunAcpPids;
    evidence.survivorsAfterStop = postRunAcpPids.filter((pid) => !preRunAcpPids.includes(pid));
    assert.deepEqual(evidence.survivorsAfterStop, [], 'no codebuddy --acp process survives the fork run');

    evidence.finishedAt = new Date().toISOString();
    evidence.ok = true;
    fs.writeFileSync(FORK_EVIDENCE_PATH, JSON.stringify(evidence, null, 2));
  } catch (error) {
    evidence.ok = false;
    evidence.error = error instanceof Error ? error.message : String(error);
    fs.writeFileSync(FORK_EVIDENCE_PATH, JSON.stringify(evidence, null, 2));
    throw error;
  } finally {
    try { if (browser) await browser.close(); } catch { /* already closed */ }
    try { if (instance) await instance.stop(); } catch { /* already stopped */ }
  }
});

