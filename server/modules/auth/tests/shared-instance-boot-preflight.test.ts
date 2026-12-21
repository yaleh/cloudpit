/**
 * AC-559 criterion: the JOINT shared-instance boot preflight.
 *
 * A multi-user instance has two preconditions before it may bind its port:
 *   1. an explicit `SHARED_INSTANCE_SESSION_SECRET` (ADR-008 §3 — the legacy JWT
 *      key is not a fallback for the shared cookie/browser-session key), and
 *   2. a readable database holding at least one active Owner (ADR-008 §4 — there
 *      is deliberately no public "first account becomes Owner" route).
 *
 * Either failure must end the process non-zero, print the out-of-band provision
 * command on stderr, and never open the port. The positive arm proves the harness
 * can actually boot, so the negative arms cannot pass vacuously.
 *
 * The arms:
 *
 *   AC1 (harness)  every arm builds its own temp env (HOME, CLAUDE_CONFIG_DIR,
 *                  DATABASE_PATH, free SERVER_PORT) and never inherits an ambient
 *                  SHARED_INSTANCE / SHARED_INSTANCE_SESSION_SECRET.
 *   AC2 (boot)     SHARED_INSTANCE=1 + SECRET deleted ⇒ non-zero exit; stderr has
 *                  SHARED_INSTANCE_SESSION_SECRET_MISSING, `openssl rand -hex 32`,
 *                  and the literal provision-accounts command; the port never listens.
 *   AC3 (boot)     the same with a whitespace-only secret.
 *   AC4 (boot)     explicit secret + a freshly migrated database with no Owner ⇒
 *                  non-zero exit; stderr names the provision command; no listen.
 *   AC5 (boot)     explicit secret + an Owner provisioned through the SHIPPED
 *                  script ⇒ /health=200, session=401 without a cookie, login=200;
 *                  then the child is stopped and its port closes.
 *
 * Every server boot runs in its own temp HOME + DATABASE_PATH + port against the
 * process's own tsx entry, so no arm reads the developer's real state.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/auth/tests/shared-instance-boot-preflight.test.ts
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
const MISSING_SECRET_CODE = 'SHARED_INSTANCE_SESSION_SECRET_MISSING';
const GENERATION_HINT = 'openssl rand -hex 32';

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

async function portIsListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const finish = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1_000, () => finish(false));
  });
}

type ChildLog = { stdout: string; stderr: string };

/**
 * The scrubbed child environment: every arm decides its own database, home, and
 * port, and no ambient shared-instance switch or secret may leak in.
 */
function serverEnvironment(options: {
  home: string;
  databasePath: string;
  port: number;
  sharedInstance: '0' | '1';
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
  env.SHARED_INSTANCE = options.sharedInstance;
  env.CLAUDE_SESSION_SCOPE_SWEEP = 'off';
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

type ChildExit = { code: number | null; signal: NodeJS.Signals | null };

/**
 * Watches the port and `/health` for the whole boot window, then returns the
 * exit. A negative arm passes only when the child exits AND the port never
 * listened AND `/health` never answered.
 */
async function observeRefusal(
  child: ChildProcess,
  log: ChildLog,
  port: number,
  timeoutMs = 120_000,
): Promise<{ exit: ChildExit; everListened: boolean; healthAnswered: boolean }> {
  let everListened = false;
  let healthAnswered = false;
  let exit: ChildExit | null = null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      exit = { code: child.exitCode, signal: child.signalCode };
      break;
    }
    if (await portIsListening(port)) everListened = true;
    try {
      await fetch(`http://127.0.0.1:${port}/health`);
      healthAnswered = true;
    } catch {
      // Not listening — exactly what a refused boot must look like.
    }
    await delay(100);
  }
  if (exit === null) {
    if (child.exitCode !== null || child.signalCode !== null) {
      exit = { code: child.exitCode, signal: child.signalCode };
    } else {
      child.kill('SIGKILL');
      throw new Error(
        `server did not exit within ${timeoutMs}ms\nstdout:\n${log.stdout.slice(-4000)}\nstderr:\n${log.stderr.slice(-4000)}`,
      );
    }
  }
  // One last reading after the exit, in case it bound between the polls.
  if (await portIsListening(port)) everListened = true;
  return { exit, everListened, healthAnswered };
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

async function waitForPortClosed(port: number, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await portIsListening(port))) return true;
    await delay(100);
  }
  return false;
}

/** Provisions an Owner through the SHIPPED operator path the error text names. */
function provisionOwner(databasePath: string, password: string): void {
  execFileSync(
    process.execPath,
    [PROVISION_SCRIPT, '--database', databasePath, '--password', password, '--account', 'owner:owner'],
    {
      cwd: APPLICATION_ROOT,
      env: { ...process.env, DATABASE_PATH: databasePath },
      encoding: 'utf8',
      timeout: 120_000,
    },
  );
}

function assertNamesProvisionRemedy(message: string): void {
  assert.ok(
    message.includes(`node ${PROVISION_SCRIPT}`),
    `the refusal must name the provision command: ${message.slice(0, 2000)}`,
  );
}

// ---------------------------------------------------------------------------
// AC1 — the harness scrubs ambient shared-instance state
// ---------------------------------------------------------------------------

test('AC1: each arm builds its own temp env and never inherits an ambient shared-instance secret', () => {
  const home = tempDirectory('shared-instance-boot-preflight-harness-home-');
  const databaseDirectory = tempDirectory('shared-instance-boot-preflight-harness-db-');
  mkdirSync(path.join(home, '.claude'), { recursive: true });

  const ambientInstance = process.env.SHARED_INSTANCE;
  const ambientSecret = process.env.SHARED_INSTANCE_SESSION_SECRET;
  process.env.SHARED_INSTANCE = '1';
  process.env.SHARED_INSTANCE_SESSION_SECRET = 'ambient-shell-secret-that-must-not-leak';
  try {
    const env = serverEnvironment({
      home,
      databasePath: path.join(databaseDirectory, 'auth.db'),
      port: 43210,
      sharedInstance: '1',
    });
    assert.equal(env.SHARED_INSTANCE, '1', 'the arm sets its own mode');
    assert.equal(
      env.SHARED_INSTANCE_SESSION_SECRET,
      undefined,
      'an ambient session secret must be dropped, then set only by the arm that wants one',
    );
    assert.equal(env.HOME, home, 'each arm gets its own HOME');
    assert.ok(env.CLAUDE_CONFIG_DIR?.startsWith(home), 'CLAUDE_CONFIG_DIR lives under the arm HOME');
    assert.equal(env.SERVER_PORT, '43210', 'the arm gets its own port');
    assert.equal(env.DATABASE_PATH, path.join(databaseDirectory, 'auth.db'), 'the arm gets its own database');

    console.log(
      `[boot-preflight] AC1 reading=${JSON.stringify({
        home_isolated: env.HOME === home,
        ambient_secret_dropped: env.SHARED_INSTANCE_SESSION_SECRET === undefined,
        port: env.SERVER_PORT,
      })}`,
    );
  } finally {
    if (ambientInstance === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = ambientInstance;
    if (ambientSecret === undefined) delete process.env.SHARED_INSTANCE_SESSION_SECRET;
    else process.env.SHARED_INSTANCE_SESSION_SECRET = ambientSecret;
  }
});

// ---------------------------------------------------------------------------
// AC2 — a missing secret fails closed before the port binds
// ---------------------------------------------------------------------------

test('AC2: SHARED_INSTANCE=1 with SHARED_INSTANCE_SESSION_SECRET deleted exits non-zero, names both remedies, and never listens', async () => {
  const home = tempDirectory('shared-instance-boot-preflight-missing-home-');
  const databaseDirectory = tempDirectory('shared-instance-boot-preflight-missing-db-');
  const databasePath = path.join(databaseDirectory, 'auth.db');
  const port = await reservePort();
  assert.equal(await portIsListening(port), false, 'the reserved port must be free before the boot');

  const env = serverEnvironment({ home, databasePath, port, sharedInstance: '1' });
  assert.equal('SHARED_INSTANCE_SESSION_SECRET' in env, false, 'the secret must be absent for this arm');
  const { child, log } = startServer(env);
  const observed = await observeRefusal(child, log, port);

  assert.notEqual(observed.exit.code, 0, `a missing secret must fail closed; stderr:\n${log.stderr.slice(-4000)}`);
  const combined = `${log.stdout}\n${log.stderr}`;
  assert.ok(combined.includes(MISSING_SECRET_CODE), `stderr must carry ${MISSING_SECRET_CODE}:\n${combined.slice(-4000)}`);
  assert.ok(combined.includes(GENERATION_HINT), `stderr must carry the generation hint:\n${combined.slice(-4000)}`);
  assertNamesProvisionRemedy(combined);
  assert.equal(observed.everListened, false, 'the refused boot must never bind its port');
  assert.equal(observed.healthAnswered, false, '/health must never answer for a refused boot');

  console.log(
    `[boot-preflight] AC2 reading=${JSON.stringify({
      exit: observed.exit.code,
      ever_listened: observed.everListened,
      health_answered: observed.healthAnswered,
      names_code: combined.includes(MISSING_SECRET_CODE),
      names_hint: combined.includes(GENERATION_HINT),
    })}`,
  );
});

// ---------------------------------------------------------------------------
// AC3 — a whitespace-only secret fails closed identically
// ---------------------------------------------------------------------------

test('AC3: a whitespace-only SHARED_INSTANCE_SESSION_SECRET fails closed the same way', async () => {
  const home = tempDirectory('shared-instance-boot-preflight-blank-home-');
  const databaseDirectory = tempDirectory('shared-instance-boot-preflight-blank-db-');
  const databasePath = path.join(databaseDirectory, 'auth.db');
  const port = await reservePort();

  const { child, log } = startServer(
    serverEnvironment({ home, databasePath, port, sharedInstance: '1', sessionSecret: '   ' }),
  );
  const observed = await observeRefusal(child, log, port);

  assert.notEqual(observed.exit.code, 0, `a blank secret must fail closed; stderr:\n${log.stderr.slice(-4000)}`);
  const combined = `${log.stdout}\n${log.stderr}`;
  assert.ok(combined.includes(MISSING_SECRET_CODE), `stderr must carry ${MISSING_SECRET_CODE}:\n${combined.slice(-4000)}`);
  assert.ok(combined.includes(GENERATION_HINT), `stderr must carry the generation hint:\n${combined.slice(-4000)}`);
  assertNamesProvisionRemedy(combined);
  assert.equal(observed.everListened, false, 'the refused boot must never bind its port');
  assert.equal(observed.healthAnswered, false, '/health must never answer for a refused boot');

  console.log(
    `[boot-preflight] AC3 reading=${JSON.stringify({
      exit: observed.exit.code,
      ever_listened: observed.everListened,
      health_answered: observed.healthAnswered,
      names_code: combined.includes(MISSING_SECRET_CODE),
      names_hint: combined.includes(GENERATION_HINT),
    })}`,
  );
});

// ---------------------------------------------------------------------------
// AC4 — an explicit secret over an unprovisioned database still fails closed
// ---------------------------------------------------------------------------

test('AC4: an explicit secret with no active Owner exits non-zero, names the provision command, and never listens', async () => {
  const home = tempDirectory('shared-instance-boot-preflight-ownerless-home-');
  const databaseDirectory = tempDirectory('shared-instance-boot-preflight-ownerless-db-');
  // A path that does not exist yet: the boot migrates it, then finds 0 active Owners.
  const databasePath = path.join(databaseDirectory, 'auth.db');
  const port = await reservePort();

  const { child, log } = startServer(
    serverEnvironment({ home, databasePath, port, sharedInstance: '1', sessionSecret: 'boot-preflight-explicit-secret' }),
  );
  const observed = await observeRefusal(child, log, port);

  assert.notEqual(observed.exit.code, 0, `an ownerless database must fail closed; stderr:\n${log.stderr.slice(-4000)}`);
  const combined = `${log.stdout}\n${log.stderr}`;
  assertNamesProvisionRemedy(combined);
  assert.match(combined, /no active Owner/, 'the refusal must say the database has no active Owner');
  assert.equal(observed.everListened, false, 'the refused boot must never bind its port');
  assert.equal(observed.healthAnswered, false, '/health must never answer for a refused boot');

  console.log(
    `[boot-preflight] AC4 reading=${JSON.stringify({
      exit: observed.exit.code,
      ever_listened: observed.everListened,
      health_answered: observed.healthAnswered,
      names_provision_command: combined.includes(`node ${PROVISION_SCRIPT}`),
    })}`,
  );
});

// ---------------------------------------------------------------------------
// AC5 — explicit secret + a provisioned Owner: the same harness boots
// ---------------------------------------------------------------------------

test('AC5: with an explicit secret and a provisioned Owner the shipped server boots, serves the shared surface, and closes its port on stop', async () => {
  const home = tempDirectory('shared-instance-boot-preflight-owner-home-');
  const databaseDirectory = tempDirectory('shared-instance-boot-preflight-owner-db-');
  const databasePath = path.join(databaseDirectory, 'auth.db');
  const ownerPassword = 'owner-password';

  provisionOwner(databasePath, ownerPassword);

  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const { child, log } = startServer(
    serverEnvironment({ home, databasePath, port, sharedInstance: '1', sessionSecret: 'boot-preflight-positive-secret' }),
  );
  try {
    await waitForHealth(child, log, port);

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200, 'a provisioned instance must answer /health');

    const session = await fetch(`${base}/api/shared-instance/session`);
    assert.equal(session.status, 401, 'no cookie must be refused on the session route');

    const login = await fetch(`${base}/api/shared-instance/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: ownerPassword }),
    });
    assert.equal(login.status, 200, `the provisioned Owner must log in; body=${await login.clone().text()}`);

    const setCookie = (login.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.()[0]
      ?? login.headers.get('set-cookie')
      ?? '';
    const cookie = setCookie.split(';')[0];
    assert.ok(cookie.length > 0, 'a login must set the shared session cookie');

    console.log(
      `[boot-preflight] AC5 reading=${JSON.stringify({
        health: health.status,
        session: session.status,
        login: login.status,
        pid: child.pid,
      })}`,
    );
  } finally {
    await stopServer(child);
  }

  const closed = await waitForPortClosed(port);
  assert.equal(closed, true, 'the stopped child must release its port');
  const closedAgain = await portIsListening(port);
  assert.equal(closedAgain, false, 'the port must stay closed after the child exits');
});
