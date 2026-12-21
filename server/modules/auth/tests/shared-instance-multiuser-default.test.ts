/**
 * AC-558 criterion: the shared-instance DEFAULT is multi-user.
 *
 * ADR-008 flips the switch: an UNSET/empty/unknown `SHARED_INSTANCE` resolves
 * ENABLED (Reader/Writer/Owner behind one server-side gate), `1`/`true` is the
 * same mode spelled out, and only an explicit `0`/`false` selects the one-release
 * single-user escape hatch. The pure resolver table alone cannot prove that: the
 * install actually boots by reading `process.env` in the server entrypoint. So the
 * two surface arms run the SHIPPED `server/index.ts` in a CHILD PROCESS, each in
 * its own temp HOME/database/port, against the process's own tsx:
 *
 *   AC1 (pure)     `{}`, `''`, blanks and unknown text ⇒ enabled (source
 *                  `default`); `0`/`false` ⇒ disabled; `1`/`true` ⇒ enabled.
 *   AC2 (boot)     SHARED_INSTANCE DELETED (not the suite's `0`), an explicit
 *                  `SHARED_INSTANCE_SESSION_SECRET`, and an Owner provisioned
 *                  through the shipped operator script: `/health`=200,
 *                  `GET /api/shared-instance/session`=401, `POST .../login`=200,
 *                  `POST /api/auth/register`=404, and the Owner reads
 *                  `GET /api/shared-instance/accounts`=200.
 *   AC3 (boot)     `SHARED_INSTANCE=0` over an EMPTY database keeps the escape
 *                  hatch: `POST /api/auth/register`=200 and `.../login`=200, and
 *                  every MUTATING shared-instance route answers 404 because the
 *                  router is not mounted. (GET is a poor mount reading: the static
 *                  layer's SPA catch-all answers unmatched GETs, so the probes
 *                  below use the route table's non-GET methods — the same reason
 *                  the existing single-user criterion uses POST for login.)
 *
 * The Settings UI arm of AC3 (a single-user install draws 16 tabs, no Users &
 * Roles) is a CLIENT rendering criterion; it is pinned by
 * `src/modules/settings/tests/settingsSidebarOrder.test.tsx` and the shipped
 * single-user arm of `e2e/shared-instance-multi-browser.spec.ts`, not by a server
 * child process.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/auth/tests/shared-instance-multiuser-default.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APPLICATION_ROOT = path.resolve(TEST_DIR, '../../../..');
const TSX_CLI = path.join(APPLICATION_ROOT, 'node_modules', '.bin', 'tsx');
const SERVER_ENTRY = 'server/index.ts';
const SERVER_TSCONFIG = 'server/tsconfig.json';
const PROVISION_SCRIPT = 'scripts/shared-instance/provision-accounts.mjs';

const OWNER_USERNAME = 'default-owner';
const OWNER_PASSWORD = 'multiuser-default-owner-password';
const SINGLE_USER_NAME = 'escape-hatch-user';
const SINGLE_USER_PASSWORD = 'escape-hatch-password';
const EXPLICIT_SECRET = 'multiuser-default-criterion-session-secret';

assert.equal(existsSync(TSX_CLI), true, `the project tsx runner must exist at ${TSX_CLI}`);
assert.equal(
  existsSync(path.join(APPLICATION_ROOT, PROVISION_SCRIPT)),
  true,
  `the shipped provision script must exist at ${PROVISION_SCRIPT}`,
);

process.env.NODE_ENV = 'test';

const tempDirectories = new Set<string>();

after(async () => {
  for (const directory of tempDirectories) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
});

function tempDirectory(prefix: string): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirectories.add(directory);
  return directory;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reserves a currently-free loopback port by binding and releasing it. */
async function reservePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

type ChildLog = { stdout: string; stderr: string };

/**
 * A scrubbed child environment: the arm decides its own HOME, database and port,
 * and the ambient shared-instance switch/secret never leak in. `mode` is the
 * point of this criterion: `'unset'` DELETES the variable (it must not inherit
 * the suite's `SHARED_INSTANCE=0`), `'0'` names the escape hatch explicitly.
 */
function serverEnvironment(options: {
  home: string;
  databasePath: string;
  port: number;
  mode: 'unset' | '0' | '1';
  sessionSecret?: string;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    'DATABASE_PATH',
    'SHARED_INSTANCE',
    'SHARED_INSTANCE_SESSION_SECRET',
    'CLAUDE_CONFIG_DIR',
    'CLOUDPIT_HOME',
    'CLOUDCLI_HOME',
    'SERVER_SETTINGS_PATH',
    'HOST',
    'SERVER_PORT',
    'VITE_PORT',
    'RESIDENT_RUN_IS_TURN',
    'VOICE_CAPTURE',
  ]) {
    delete env[key];
  }
  env.HOME = options.home;
  env.CLAUDE_CONFIG_DIR = path.join(options.home, '.claude');
  env.NODE_ENV = 'test';
  env.HOST = '127.0.0.1';
  env.SERVER_PORT = String(options.port);
  env.VITE_PORT = String(options.port);
  env.DATABASE_PATH = options.databasePath;
  env.CLAUDE_SESSION_SCOPE_SWEEP = 'off';
  if (options.mode !== 'unset') env.SHARED_INSTANCE = options.mode;
  if (options.sessionSecret !== undefined) env.SHARED_INSTANCE_SESSION_SECRET = options.sessionSecret;
  return env;
}

function startServer(env: NodeJS.ProcessEnv): { child: ChildProcess; log: ChildLog } {
  const log: ChildLog = { stdout: '', stderr: '' };
  const child = spawn(TSX_CLI, ['--tsconfig', SERVER_TSCONFIG, SERVER_ENTRY], {
    cwd: APPLICATION_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    log.stdout += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    log.stderr += chunk.toString();
  });
  assert.ok(child.pid, 'the server entry must have started');
  return { child, log };
}

async function waitForHealth(child: ChildProcess, log: ChildLog, port: number, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `server exited before it answered /health (code=${child.exitCode}, signal=${child.signalCode})\nstdout:\n${log.stdout.slice(-4000)}\nstderr:\n${log.stderr.slice(-4000)}`,
      );
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await delay(250);
  }
  throw new Error(
    `server did not answer /health within ${timeoutMs}ms\nstdout:\n${log.stdout.slice(-4000)}\nstderr:\n${log.stderr.slice(-4000)}`,
  );
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const deadline = Date.now() + 10_000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await delay(100);
  }
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

/** Provisions an Owner through the shipped operator path ADR-008 §4 names. */
function provisionOwner(databasePath: string, password: string): void {
  execFileSync(
    process.execPath,
    [PROVISION_SCRIPT, '--database', databasePath, '--password', password, '--account', `owner:${OWNER_USERNAME}`],
    {
      cwd: APPLICATION_ROOT,
      env: { ...process.env, DATABASE_PATH: databasePath },
      encoding: 'utf8',
      timeout: 120_000,
    },
  );
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * Every MUTATING shared-instance route the shipped routers declare (auth.routes,
 * browser-session routes and github-routes). In the escape hatch none of them is
 * mounted, so each answers a plain 404.
 */
const SHARED_INSTANCE_WRITE_ROUTES: ReadonlyArray<[string, string]> = [
  ['POST', '/api/shared-instance/login'],
  ['POST', '/api/shared-instance/logout'],
  ['POST', '/api/shared-instance/accounts'],
  ['PATCH', '/api/shared-instance/accounts/1/role'],
  ['POST', '/api/shared-instance/accounts/1/status'],
  ['POST', '/api/shared-instance/password'],
  ['POST', '/api/shared-instance/accounts/1/password'],
  ['POST', '/api/shared-instance/tokens'],
  ['DELETE', '/api/shared-instance/tokens/1'],
  ['POST', '/api/shared-instance/browser-session/grant'],
  ['POST', '/api/shared-instance/browser-session/exchange'],
  ['DELETE', '/api/shared-instance/browser-session/grants/1'],
  ['POST', '/api/shared-instance/device/authorize'],
  ['POST', '/api/shared-instance/device/lookup'],
  ['POST', '/api/shared-instance/device/decision'],
  ['POST', '/api/shared-instance/device/token'],
  ['POST', '/api/shared-instance/device/revoke'],
  ['POST', '/api/shared-instance/github/bind/start'],
  ['POST', '/api/shared-instance/github/unlink'],
  ['PUT', '/api/shared-instance/github/config'],
];

// ---------------------------------------------------------------------------
// AC1 — the pure resolver answers the ADR-008 table
// ---------------------------------------------------------------------------

test('AC1: the pure resolver defaults to multi-user and only an explicit 0/false selects the escape hatch', async () => {
  const modeModule = await import('../shared-instance/mode.js');
  const { resolveSharedInstanceMode, isSharedInstanceEnabled } = modeModule;

  for (const record of [
    {},
    { SHARED_INSTANCE: undefined },
    { SHARED_INSTANCE: '' },
    { SHARED_INSTANCE: '   ' },
    { SHARED_INSTANCE: 'yes' },
    { SHARED_INSTANCE: 'multirow' },
  ]) {
    assert.deepEqual(
      resolveSharedInstanceMode(record),
      { enabled: true, source: 'default' },
      `${JSON.stringify(record)} must resolve the multi-user DEFAULT`,
    );
  }

  for (const value of ['0', 'false', ' FALSE ', 'False']) {
    assert.deepEqual(
      resolveSharedInstanceMode({ SHARED_INSTANCE: value }),
      { enabled: false, source: 'env' },
      `SHARED_INSTANCE=${JSON.stringify(value)} must select the single-user escape hatch`,
    );
  }

  for (const value of ['1', 'true', ' TRUE ']) {
    assert.deepEqual(
      resolveSharedInstanceMode({ SHARED_INSTANCE: value }),
      { enabled: true, source: 'env' },
      `SHARED_INSTANCE=${JSON.stringify(value)} must select multi-user`,
    );
  }

  // The production adapter follows `process.env` with no sticky state: deleting
  // the variable is the multi-user default, and '0' is the escape hatch.
  const previous = process.env.SHARED_INSTANCE;
  try {
    delete process.env.SHARED_INSTANCE;
    assert.equal(isSharedInstanceEnabled(), true, 'a deleted SHARED_INSTANCE must enable multi-user');
    process.env.SHARED_INSTANCE = '0';
    assert.equal(isSharedInstanceEnabled(), false, "an explicit '0' must disable it again");
  } finally {
    if (previous === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = previous;
  }

  console.log(
    `[multiuser-default] AC1 reading=${JSON.stringify({
      unset: 'enabled',
      empty: 'enabled',
      unknown: 'enabled',
      zero: 'disabled',
      one: 'enabled',
    })}`,
  );
});

// ---------------------------------------------------------------------------
// AC2 — a DELETED switch boots multi-user over the shipped server entrypoint
// ---------------------------------------------------------------------------

test('AC2: SHARED_INSTANCE deleted + explicit secret + a provisioned Owner boots the shared surface and refuses legacy register', async () => {
  const home = tempDirectory('shared-instance-multiuser-default-owner-home-');
  const databaseDirectory = tempDirectory('shared-instance-multiuser-default-owner-db-');
  const databasePath = path.join(databaseDirectory, 'auth.db');
  mkdirSync(path.join(home, '.claude'), { recursive: true });

  provisionOwner(databasePath, OWNER_PASSWORD);

  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const env = serverEnvironment({
    home,
    databasePath,
    port,
    mode: 'unset',
    sessionSecret: EXPLICIT_SECRET,
  });
  assert.equal('SHARED_INSTANCE' in env, false, 'the arm must delete SHARED_INSTANCE, not inherit the suite 0');
  assert.equal('SHARED_INSTANCE_SESSION_SECRET' in env, true, 'the arm sets the explicit session secret');

  const { child, log } = startServer(env);
  const reading: Record<string, unknown> = {};
  try {
    await waitForHealth(child, log, port);

    const health = await fetch(`${base}/health`);
    reading.health = health.status;
    assert.equal(health.status, 200, 'a provisioned multi-user default must answer /health');

    const session = await fetch(`${base}/api/shared-instance/session`);
    reading.session = session.status;
    assert.equal(session.status, 401, 'no cookie must be refused on the shared session route');

    const login = await fetch(`${base}/api/shared-instance/login`, json('POST', { username: OWNER_USERNAME, password: OWNER_PASSWORD }));
    reading.login = login.status;
    assert.equal(login.status, 200, `the provisioned Owner must log in: ${await login.clone().text()}`);
    const setCookie = (login.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.()[0]
      ?? login.headers.get('set-cookie')
      ?? '';
    const cookie = setCookie.split(';')[0];
    assert.ok(cookie.length > 0, 'the Owner login must set the shared session cookie');

    const register = await fetch(`${base}/api/auth/register`, json('POST', { username: 'intruder', password: 'intruder-password' }));
    reading.legacyRegister = register.status;
    assert.equal(register.status, 404, 'multi-user must not mount the legacy first-account register route');

    const accounts = await fetch(`${base}/api/shared-instance/accounts`, { headers: { cookie } });
    reading.accounts = accounts.status;
    assert.equal(accounts.status, 200, `the Owner must read accounts: ${await accounts.clone().text()}`);
    const accountsBody = (await accounts.json()) as { success: boolean; accounts: Array<{ username?: string }> };
    assert.equal(accountsBody.success, true);
    assert.ok(
      accountsBody.accounts.some((account) => account.username === OWNER_USERNAME),
      'the accounts reading must include the provisioned Owner',
    );

    console.log(`[multiuser-default] AC2 reading=${JSON.stringify(reading)}`);
  } finally {
    await stopServer(child);
  }
});

// ---------------------------------------------------------------------------
// AC3 — an explicit SHARED_INSTANCE=0 keeps the single-user escape hatch
// ---------------------------------------------------------------------------

test('AC3: SHARED_INSTANCE=0 boots the single-user escape hatch over an empty database and mounts no shared route', async () => {
  const home = tempDirectory('shared-instance-multiuser-default-hatch-home-');
  const databaseDirectory = tempDirectory('shared-instance-multiuser-default-hatch-db-');
  const databasePath = path.join(databaseDirectory, 'auth.db');
  mkdirSync(path.join(home, '.claude'), { recursive: true });

  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const env = serverEnvironment({ home, databasePath, port, mode: '0' });
  assert.equal(env.SHARED_INSTANCE, '0', 'the escape hatch is explicit');
  assert.equal('SHARED_INSTANCE_SESSION_SECRET' in env, false, 'single-user needs no shared session secret');

  const { child, log } = startServer(env);
  const reading: Record<string, unknown> = {};
  try {
    await waitForHealth(child, log, port);

    const register = await fetch(`${base}/api/auth/register`, json('POST', { username: SINGLE_USER_NAME, password: SINGLE_USER_PASSWORD }));
    reading.register = register.status;
    assert.equal(register.status, 200, `an empty single-user database must accept the first account: ${await register.clone().text()}`);
    const registered = (await register.json()) as { success: boolean; token?: string };
    assert.equal(registered.success, true);
    assert.equal(typeof registered.token, 'string', 'the legacy register answers a JWT');

    const login = await fetch(`${base}/api/auth/login`, json('POST', { username: SINGLE_USER_NAME, password: SINGLE_USER_PASSWORD }));
    reading.login = login.status;
    assert.equal(login.status, 200, `the legacy login must keep working: ${await login.clone().text()}`);

    const statuses: Record<string, number> = {};
    for (const [method, pathname] of SHARED_INSTANCE_WRITE_ROUTES) {
      const response = await fetch(`${base}${pathname}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'DELETE' ? undefined : '{}',
      });
      statuses[`${method} ${pathname}`] = response.status;
      assert.equal(
        response.status,
        404,
        `${method} ${pathname} must be 404: the shared router is not mounted in the escape hatch`,
      );
    }
    reading.sharedRoutes = `${Object.keys(statuses).length} non-GET routes 404`;

    // The GET-only shared readings are not a mount discriminator (the SPA/static
    // layer answers unmatched GETs), so pin the weaker, true statement: they never
    // authenticate a cookie (401) in the escape hatch.
    for (const pathname of ['/api/shared-instance/session', '/api/shared-instance/accounts', '/api/shared-instance/github/config']) {
      // `redirect: 'manual'`: with no built `dist/`, the SPA branch redirects to
      // the dev-server port and following that redirect loops.
      const response = await fetch(`${base}${pathname}`, {
        headers: { cookie: 'cp_shared_session=forged' },
        redirect: 'manual',
      });
      assert.notEqual(response.status, 401, `${pathname} must not be answered by a mounted shared gate`);
    }

    console.log(`[multiuser-default] AC3 reading=${JSON.stringify({ ...reading, registerToken: typeof registered.token })}`);
  } finally {
    await stopServer(child);
  }
});
