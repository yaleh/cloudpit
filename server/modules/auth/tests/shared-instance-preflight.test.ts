/**
 * Shared-instance startup preflight criterion (ADR-008 §4).
 *
 * A multi-user instance must prove, before it binds its port, that the database is
 * readable and holds at least one active Owner. Otherwise it fails closed with the
 * out-of-band provision command, because there is deliberately no public "first
 * account becomes Owner" route.
 *
 * The arms:
 *
 *   AC1 (pure + adapter)  empty table / missing table / Writer only / disabled Owner
 *                         all refuse; exactly one active Owner passes.
 *   AC2 (real boot)       SHARED_INSTANCE=1 + explicit secret + empty DB exits
 *                         non-zero, names provision-accounts.mjs on stderr, and
 *                         the reserved port never listens.
 *   AC3 (real boot)       the same config with an Owner provisioned by the SHIPPED
 *                         script boots; /health=200, session=401, login=200, and
 *                         the Owner lists accounts=200.
 *   AC4 (upgrade arm)     a pre-existing single-user database (legacy `users`
 *                         columns, one bcrypt row) migrates to owner/active and
 *                         logs in through the shared login with the old password.
 *   AC5 (escape hatch)    SHARED_INSTANCE=0 boots unchanged (unit reading + two
 *                         isolated boots of /api/auth/status).
 *
 * Every server boot runs in its own temp HOME + DATABASE_PATH + port against the
 * process's own `tsx --test` entry, so no arm reads the developer's real state.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/auth/tests/shared-instance-preflight.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import net from 'node:net';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import {
  PROVISION_ACCOUNTS_SCRIPT,
  createShippedOwnerPreflightStore,
  evaluateOwnerPreflight,
  provisionOwnerCommand,
  runOwnerPreflight,
} from '../shared-instance/preflight.js';
import { resolveSharedInstanceMode } from '../shared-instance/mode.js';

const require = createRequire(import.meta.url);
const bcrypt = require('bcrypt') as {
  hash(password: string, rounds: number): Promise<string>;
};

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APPLICATION_ROOT = path.resolve(TEST_DIR, '../../../..');
const TSX_CLI = path.join(APPLICATION_ROOT, 'node_modules', '.bin', 'tsx');
const SERVER_ENTRY = 'server/index.ts';
const SERVER_TSCONFIG = 'server/tsconfig.json';
assert.equal(existsSync(TSX_CLI), true, `the project tsx runner must exist at ${TSX_CLI}`);

process.env.NODE_ENV = 'test';
// The adapter arm below opens a database through the shipped resolver; keep it off
// the suite's run-private database and the operator's real file.
const adapterDirectory = mkdtempSync(path.join(os.tmpdir(), 'shared-instance-preflight-adapter-'));
process.env.DATABASE_PATH = path.join(adapterDirectory, 'auth.db');

const { closeConnection, getConnection, initializeDatabase } = await import('@/modules/database/index.js');

const tempDirectories = new Set<string>([adapterDirectory]);

after(async () => {
  closeConnection();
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

function serverEnvironment(options: {
  home: string;
  databasePath: string;
  port: number;
  sharedInstance: '0' | '1';
  sessionSecret?: string;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // The runner (and the developer's shell) may carry any of these; every arm
  // decides its own, so nothing ambient may leak into the child.
  for (const key of [
    'DATABASE_PATH',
    'SHARED_INSTANCE',
    'SHARED_INSTANCE_SESSION_SECRET',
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

async function waitForExit(child: ChildProcess, log: ChildLog, timeoutMs: number): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      reject(new Error(`server did not exit within ${timeoutMs}ms\nstdout:\n${log.stdout.slice(-4000)}\nstderr:\n${log.stderr.slice(-4000)}`));
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function waitForHealth(child: ChildProcess, log: ChildLog, port: number, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`server exited before it answered /health (code=${child.exitCode}, signal=${child.signalCode})\nstdout:\n${log.stdout.slice(-4000)}\nstderr:\n${log.stderr.slice(-4000)}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await delay(250);
  }
  throw new Error(`server did not answer /health within ${timeoutMs}ms\nstdout:\n${log.stdout.slice(-4000)}\nstderr:\n${log.stderr.slice(-4000)}`);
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

/** Creates a pre-primary-key single-user database: only the legacy `users` columns. */
function createLegacySingleUserDatabase(databasePath: string, username: string, passwordHash: string): void {
  const database = new Database(databasePath);
  try {
    database.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        last_login DATETIME,
        is_active BOOLEAN DEFAULT 1
      );
    `);
    database.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(username, passwordHash);
  } finally {
    database.close();
  }
}

// ---------------------------------------------------------------------------
// AC1 — the pure decision and its two adapter arms
// ---------------------------------------------------------------------------

test('AC1: the pure preflight refuses an empty table, a Writer only and a disabled Owner, and accepts one active Owner', () => {
  const empty = evaluateOwnerPreflight([], '/tmp/empty.db');
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'no-active-owner');
  assert.match(empty.message, /no active Owner/);
  assert.ok(empty.message.includes(PROVISION_ACCOUNTS_SCRIPT), 'the refusal must name the shipped provision script');

  const writerOnly = evaluateOwnerPreflight([{ role: 'writer', status: 'active' }]);
  assert.equal(writerOnly.ok, false, 'a Writer is not an administrator');

  const disabledOwner = evaluateOwnerPreflight([{ role: 'owner', status: 'disabled' }]);
  assert.equal(disabledOwner.ok, false, 'a disabled Owner cannot administer the instance');

  const oneOwner = evaluateOwnerPreflight([{ role: 'owner', status: 'active' }, { role: 'reader', status: 'active' }]);
  assert.equal(oneOwner.ok, true);
  assert.equal(oneOwner.activeOwners, 1);

  const twoOwners = evaluateOwnerPreflight([{ role: 'owner', status: 'active' }, { role: 'owner', status: 'active' }]);
  assert.equal(twoOwners.ok, true, 'ADR-008 requires at least one active Owner, not exactly one');
  assert.equal(twoOwners.activeOwners, 2);

  assert.ok(provisionOwnerCommand('/data/auth.db').includes('--account owner:<username>'));
});

test('AC1: the shipped adapter reports a missing users table as not-ok, and a migrated table with an Owner as ok', async () => {
  // The file-level DATABASE_PATH is an empty, unmigrated file: `users` is absent.
  const missing = runOwnerPreflight(createShippedOwnerPreflightStore(), process.env.DATABASE_PATH);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'database-unreadable');
  assert.match(missing.message, /users table could not be read/);
  assert.ok(missing.message.includes(PROVISION_ACCOUNTS_SCRIPT));

  // Migrate the same file, add an active Owner, and re-read through the adapter.
  await initializeDatabase();
  const connection = getConnection();
  connection
    .prepare("INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, 'owner', 'active')")
    .run('adapter-owner', 'unused-hash');
  const passed = runOwnerPreflight(createShippedOwnerPreflightStore());
  assert.equal(passed.ok, true);
  assert.equal(passed.activeOwners, 1);
});

// ---------------------------------------------------------------------------
// AC2 — an empty database fails closed before listening
// ---------------------------------------------------------------------------

test('AC2: SHARED_INSTANCE=1 with an empty database exits non-zero, names the provision command, and never listens', async () => {
  const home = tempDirectory('shared-instance-preflight-empty-home-');
  const databaseDirectory = tempDirectory('shared-instance-preflight-empty-db-');
  const databasePath = path.join(databaseDirectory, 'auth.db');
  const port = await reservePort();
  assert.equal(await portIsListening(port), false, 'the reserved port must be free before the boot');

  const { child, log } = startServer(
    serverEnvironment({ home, databasePath, port, sharedInstance: '1', sessionSecret: 'preflight-criterion-secret' }),
  );
  const exit = await waitForExit(child, log, 120_000);

  assert.notEqual(exit.code, 0, `an empty shared database must fail closed; stderr:\n${log.stderr.slice(-4000)}`);
  assert.ok(log.stderr.includes(PROVISION_ACCOUNTS_SCRIPT), `stderr must name ${PROVISION_ACCOUNTS_SCRIPT}:\n${log.stderr.slice(-4000)}`);
  assert.match(log.stderr, /--account owner:<username>/, 'the refusal must show the complete provisioning command');
  assert.match(log.stderr, /no active Owner/);
  assert.equal(await portIsListening(port), false, 'the refused boot must not have bound its port');

  console.log(`[preflight] AC2 empty-db boot exit=${exit.code} port_listening=false`);
});

// ---------------------------------------------------------------------------
// AC3 — a provisioned Owner boots the same config and serves the shared surface
// ---------------------------------------------------------------------------

test('AC3: the same config with a provisioned Owner boots, and the shared routes answer as expected', async () => {
  const home = tempDirectory('shared-instance-preflight-owner-home-');
  const databaseDirectory = tempDirectory('shared-instance-preflight-owner-db-');
  const databasePath = path.join(databaseDirectory, 'auth.db');
  const secret = 'preflight-criterion-secret';
  const ownerPassword = 'owner-password';

  // Provision through the SHIPPED operator path, exactly as the error message tells
  // the operator to — this also proves the command the refusal prints is runnable.
  execFileSync(
    process.execPath,
    [PROVISION_ACCOUNTS_SCRIPT, '--database', databasePath, '--password', ownerPassword, '--account', 'owner:owner'],
    { cwd: APPLICATION_ROOT, env: { ...process.env, DATABASE_PATH: databasePath }, encoding: 'utf8', timeout: 120_000 },
  );

  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const { child, log } = startServer(
    serverEnvironment({ home, databasePath, port, sharedInstance: '1', sessionSecret: secret }),
  );
  try {
    await waitForHealth(child, log, port);

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);

    const session = await fetch(`${base}/api/shared-instance/session`);
    assert.equal(session.status, 401, 'no cookie must be refused');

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

    const accounts = await fetch(`${base}/api/shared-instance/accounts`, { headers: { cookie } });
    assert.equal(accounts.status, 200, 'the Owner must be able to list accounts');

    console.log(`[preflight] AC3 boot health=200 session=401 login=200 accounts=200 pid=${child.pid}`);
  } finally {
    await stopServer(child);
  }
});

// ---------------------------------------------------------------------------
// AC4 — an upgraded single-user database starts with its account as Owner
// ---------------------------------------------------------------------------

test('AC4: an existing single-user database is migrated to owner/active and logs in with the old password', async () => {
  const home = tempDirectory('shared-instance-preflight-upgrade-home-');
  const databaseDirectory = tempDirectory('shared-instance-preflight-upgrade-db-');
  const databasePath = path.join(databaseDirectory, 'auth.db');
  const username = 'legacy-user';
  const password = 'legacy-password';

  const legacyHash = await bcrypt.hash(password, 8);
  createLegacySingleUserDatabase(databasePath, username, legacyHash);

  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const { child, log } = startServer(
    serverEnvironment({ home, databasePath, port, sharedInstance: '1', sessionSecret: 'preflight-upgrade-secret' }),
  );
  try {
    // Reaching /health proves the preflight passed over the migrated row.
    await waitForHealth(child, log, port);

    const login = await fetch(`${base}/api/shared-instance/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(login.status, 200, `the upgraded account must log in with its old password; body=${await login.clone().text()}`);

    // The migration's reading, not an assumption: the stored row is owner/active.
    // Read through the file's own connection (the in-process singleton belongs to
    // the adapter arm's database).
    const upgradeDatabase = new Database(databasePath, { readonly: true });
    try {
      const row = upgradeDatabase
        .prepare('SELECT role, status FROM users WHERE username = ?')
        .get(username) as { role: string; status: string } | undefined;
      assert.deepEqual(row, { role: 'owner', status: 'active' });
      console.log(`[preflight] AC4 upgraded database boot health=200 shared_login=200 row=${JSON.stringify(row)}`);
    } finally {
      upgradeDatabase.close();
    }
  } finally {
    await stopServer(child);
  }
});

// ---------------------------------------------------------------------------
// AC5 — the single-user escape hatch boots unchanged
// ---------------------------------------------------------------------------

test('AC5: SHARED_INSTANCE=0 keeps the single-user boot, read twice in isolation', async () => {
  const unit = resolveSharedInstanceMode({ SHARED_INSTANCE: '0' });
  assert.equal(unit.enabled, false);

  const readings: Array<{ boot: number; status: number; needsSetup: boolean }> = [];
  for (const boot of [1, 2]) {
    const home = tempDirectory(`shared-instance-preflight-single-user-${boot}-home-`);
    const databaseDirectory = tempDirectory(`shared-instance-preflight-single-user-${boot}-db-`);
    const databasePath = path.join(databaseDirectory, 'auth.db');
    const port = await reservePort();
    const { child, log } = startServer(
      serverEnvironment({ home, databasePath, port, sharedInstance: '0' }),
    );
    try {
      await waitForHealth(child, log, port);
      const status = await fetch(`http://127.0.0.1:${port}/api/auth/status`);
      assert.equal(status.status, 200, `single-user boot ${boot} must answer /api/auth/status`);
      const body = (await status.json()) as { needsSetup: boolean; isAuthenticated: boolean };
      assert.deepEqual(body, { needsSetup: true, isAuthenticated: false });
      readings.push({ boot, status: status.status, needsSetup: body.needsSetup });
    } finally {
      await stopServer(child);
    }
  }
  assert.equal(readings.length, 2);
  console.log(`[preflight] AC5 single-user two-boot readings=${JSON.stringify(readings)}`);
});
