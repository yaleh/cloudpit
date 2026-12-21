/**
 * AC-560 criterion: the legacy JWT router is mount-conditional (escape hatch only).
 *
 * ADR-008 §5 says the legacy register/login/refresh flow is NOT a multi-user
 * authorization path: it may exist only while `SHARED_INSTANCE=0` is the escape
 * hatch. This criterion pins the mount decision at the production composition, in
 * both modes, with a real Express app over a real temp database:
 *
 *   · multi-user (`SHARED_INSTANCE=1`): `authRoutes` is the status-only build, so
 *     register/login/refresh/user/logout/password fall through to the shared gate's
 *     public handover and answer 404 — before AND after an Owner is provisioned, so
 *     no public Owner-creation path exists. The only identity surfaces are the
 *     shared login/session cookie and the CLI/MCP bearer token; the WebSocket
 *     authorizer resolves the shared Principal and rejects a legacy JWT.
 *   · single-user (`SHARED_INSTANCE=0`): the same `authRoutes` keeps today's
 *     register/login/refresh behavior (200 on an empty database) and the shared
 *     surface is not mounted at all (its login answers 404).
 *
 * Each mode runs in its OWN child process, because `auth.module.ts` reads the mode
 * once at module load (that is the production shape: the mount is decided at
 * composition, never per request). The parent only spawns the two arms and reads
 * their exit codes, so no ambient env can make one arm's reading decide the other.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/auth/tests/shared-instance-legacy-auth-escape-only.test.ts
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APPLICATION_ROOT = path.resolve(TEST_DIR, '../../../..');
const TSX_CLI = path.join(APPLICATION_ROOT, 'node_modules', '.bin', 'tsx');
const SERVER_TSCONFIG = 'server/tsconfig.json';
const SELF = fileURLToPath(import.meta.url);

type Arm = 'multi' | 'single';

/** One HTTP reading; the body is parsed JSON when possible. */
type Call = { label: string; status: number; headers: Headers; body: unknown };

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function call(base: string, label: string, pathname: string, init: RequestInit = {}): Promise<Call> {
  const response = await fetch(`${base}${pathname}`, init);
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { label, status: response.status, headers: response.headers, body };
}

type AppErrorClass = new (...args: never[]) => Error & {
  statusCode: number;
  code: string;
  details?: unknown;
};

/** The server's global error envelope, closing over the arm's dynamically-imported AppError. */
function makeErrorMiddleware(AppError: AppErrorClass) {
  return (error: unknown, _req: ExpressRequest, res: ExpressResponse, _next: NextFunction): void => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message, details: error.details },
      });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  };
}

/** The shared pieces every arm needs, imported AFTER the arm pins its environment. */
async function armImports() {
  const database = await import('@/modules/database/index.js');
  const { authRoutes } = await import('../auth.module.js');
  const { mountSharedInstanceRestGate } = await import('../shared-instance-rest-wiring.js');
  const { AppError } = await import('@/shared/utils.js');
  return { database, authRoutes, mountSharedInstanceRestGate, AppError: AppError as unknown as AppErrorClass };
}

/** Boots a real app over its own temp database and returns the live readings. */
async function withApp(run: (base: string, app: express.Express) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(base, app);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Multi-user arm: the legacy credential routes are absent; the shared surface is the only one. */
async function runMultiArm(): Promise<void> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'legacy-jwt-multi-'));
  try {
    process.env.NODE_ENV = 'test';
    process.env.SHARED_INSTANCE = '1';
    process.env.SHARED_INSTANCE_SESSION_SECRET = 'legacy-jwt-multi-criterion-secret';
    process.env.JWT_SECRET = 'legacy-jwt-multi-jwt-secret';
    process.env.DATABASE_PATH = path.join(dataDir, 'auth.db');
    delete process.env.VITE_IS_PLATFORM;

    const { database, authRoutes, mountSharedInstanceRestGate, AppError } = await armImports();
    await database.initializeDatabase();
    try {
      await withApp(async (base, app) => {
        app.use('/api/auth', authRoutes);
        const wiring = mountSharedInstanceRestGate(app);
        assert.ok(wiring !== null, 'multi-user mode must mount the shared-instance surface');
        app.use(makeErrorMiddleware(AppError));

        const USERNAME = 'criterion-owner';
        const PASSWORD = 'criterion-owner-password';

        // AC2: register answers 404 on an EMPTY multi-user database — there is no
        // public "first account becomes Owner" path (ADR-008 §4).
        const registerBefore = await call(base, 'register-before-provision', '/api/auth/register', json('POST', { username: USERNAME, password: PASSWORD }));
        assert.equal(registerBefore.status, 404, 'multi-user register must be absent even on an empty DB');

        // AC1: every legacy credential route is absent, not merely refused.
        const legacy = [
          await call(base, 'login', '/api/auth/login', json('POST', { username: USERNAME, password: PASSWORD })),
          await call(base, 'refresh', '/api/auth/refresh', { method: 'POST' }),
          await call(base, 'user', '/api/auth/user'),
          await call(base, 'logout', '/api/auth/logout', { method: 'POST' }),
          await call(base, 'password', '/api/auth/password', json('POST', { currentPassword: PASSWORD, newPassword: 'x' })),
        ];
        for (const reading of legacy) {
          assert.equal(reading.status, 404, `multi-user /api/auth/${reading.label} must be unmounted (404)`);
        }

        // AC1: the shared session is unauthenticated without a cookie; status stays a
        // credential-free reading.
        const sessionAnon = await call(base, 'session-anon', '/api/shared-instance/session');
        assert.equal(sessionAnon.status, 401, 'the shared session must require a Principal');
        const status = await call(base, 'status', '/api/auth/status');
        assert.equal(status.status, 200, 'the credential-free /status reading stays mounted');

        // The Owner is provisioned OUT OF BAND (ADR-008 §4), through the shipped
        // account service, not a public route.
        await wiring.accounts.createAccount(
          { userId: 'bootstrap-owner', role: 'owner', authMethod: 'session' },
          { username: USERNAME, password: PASSWORD, role: 'owner' },
        );

        // AC2: register is STILL 404 after an Owner exists — provisioning does not
        // open a route.
        const registerAfter = await call(base, 'register-after-provision', '/api/auth/register', json('POST', { username: 'second', password: 'second-password' }));
        assert.equal(registerAfter.status, 404, 'provisioning an Owner must not open a public register route');

        // AC1: the shared login is the working credential path for the provisioned account.
        const login = await call(base, 'shared-login', '/api/shared-instance/login', json('POST', { username: USERNAME, password: PASSWORD }));
        assert.equal(login.status, 200, `shared login must succeed for the provisioned Owner: ${JSON.stringify(login.body)}`);
        assert.equal((login.body as { role?: unknown }).role, 'owner');
        const cookie = login.headers.get('set-cookie') ?? '';

        const sessionAuthed = await call(base, 'session-authed', '/api/shared-instance/session', { headers: { cookie } });
        assert.equal(sessionAuthed.status, 200, 'the shared session resolves the login cookie');

        // AC5 positive control: the WebSocket upgrade resolves the shared Principal from
        // the cookie, and a legacy JWT is NOT an authorization path.
        const { createWebSocketAuthorizer } = await import('../shared-instance/sessions.js');
        const { generateToken } = await import('../auth.middleware.js');
        const authorize = createWebSocketAuthorizer({ sessions: wiring.sessions, tokens: wiring.tokens });
        const cookiePrincipal = authorize({ cookie });
        assert.equal(cookiePrincipal?.role, 'owner', 'the WebSocket upgrade must resolve the shared Principal');
        const legacyJwt = generateToken({ id: 1, username: USERNAME });
        assert.equal(authorize({ authorization: `Bearer ${legacyJwt}` }), null, 'a legacy JWT must not resolve a shared Principal');

        const users = database.getConnection().prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
        assert.equal(users.n, 1, 'exactly the provisioned Owner exists');
      });
    } finally {
      database.closeConnection();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
  console.log('[legacy-jwt-arm] multi: register/login/refresh/user/logout/password = 404; shared login/session/WS = shared Principal');
}

/** Single-user arm: today's legacy JWT flow is intact and the shared surface is not mounted. */
async function runSingleArm(): Promise<void> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'legacy-jwt-single-'));
  try {
    process.env.NODE_ENV = 'test';
    process.env.SHARED_INSTANCE = '0';
    delete process.env.SHARED_INSTANCE_SESSION_SECRET;
    process.env.JWT_SECRET = 'legacy-jwt-single-jwt-secret';
    process.env.DATABASE_PATH = path.join(dataDir, 'auth.db');
    delete process.env.VITE_IS_PLATFORM;

    const { database, authRoutes, mountSharedInstanceRestGate, AppError } = await armImports();
    await database.initializeDatabase();
    try {
      await withApp(async (base, app) => {
        app.use('/api/auth', authRoutes);
        assert.equal(mountSharedInstanceRestGate(app), null, 'single-user mode must mount no shared surface');
        app.use(makeErrorMiddleware(AppError));

        const USERNAME = 'criterion-user';
        const PASSWORD = 'criterion-password';

        // AC3: the empty single-user database keeps today's onboarding route and login.
        const register = await call(base, 'register', '/api/auth/register', json('POST', { username: USERNAME, password: PASSWORD }));
        assert.equal(register.status, 200, `single-user register must stay available: ${JSON.stringify(register.body)}`);
        assert.equal((register.body as { success?: unknown }).success, true);

        const login = await call(base, 'login', '/api/auth/login', json('POST', { username: USERNAME, password: PASSWORD }));
        assert.equal(login.status, 200, 'single-user login must stay available');
        const token = (login.body as { token?: unknown }).token;
        assert.equal(typeof token, 'string', 'login still mints a legacy JWT in the escape hatch');

        const refresh = await call(base, 'refresh', '/api/auth/refresh', { method: 'POST', headers: { authorization: `Bearer ${String(token)}` } });
        assert.equal(refresh.status, 200, 'the legacy refresh stays available in the escape hatch');

        // AC3: the shared surface is not mounted, so its login is a plain 404.
        const sharedLogin = await call(base, 'shared-login', '/api/shared-instance/login', json('POST', { username: USERNAME, password: PASSWORD }));
        assert.equal(sharedLogin.status, 404, 'single-user mode must not mount the shared login');

        const users = database.getConnection().prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
        assert.equal(users.n, 1, 'exactly the registered user exists');
      });
    } finally {
      database.closeConnection();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
  console.log('[legacy-jwt-arm] single: register/login/refresh = 200; shared login = 404');
}

// Spawned by the parent below with LEGACY_JWT_ARM set. Runs BEFORE any test definition,
// so the mode-sensitive modules are imported under the arm's own environment.
const ARM = process.env.LEGACY_JWT_ARM;
if (ARM === 'multi' || ARM === 'single') {
  const armRunner = ARM === 'multi' ? runMultiArm : runSingleArm;
  await armRunner().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
} else {
  // ── parent: two isolated processes, one per mode ─────────────────────────────────────
  function spawnArm(arm: Arm): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(TSX_CLI, ['--tsconfig', SERVER_TSCONFIG, SELF], {
        cwd: APPLICATION_ROOT,
        env: { ...process.env, LEGACY_JWT_ARM: arm, NODE_ENV: 'test' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`the ${arm} arm did not finish within 180s\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }, 180_000);
      child.once('error', reject);
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
  }

  test('AC1/AC2/AC5: multi-user mounts only /status; legacy credential routes are absent, shared login/session/WS are the identity surface', async () => {
    const result = await spawnArm('multi');
    assert.equal(result.code, 0, `the multi-user arm must pass\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  });

  test('AC3: SHARED_INSTANCE=0 keeps register/login/refresh 200 and answers /api/shared-instance/* 404', async () => {
    const result = await spawnArm('single');
    assert.equal(result.code, 0, `the single-user arm must pass\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  });
}
