/**
 * gap-shared-instance-session-bootstrap-on-live-cookie: real-browser acceptance.
 *
 * A shared-instance browser session is a seven-day HttpOnly cookie, but the client
 * kept the public identity and CSRF token only in per-tab `sessionStorage`. A second
 * tab, an evicted mobile tab or a reload therefore lost them while the cookie stayed
 * valid, and the app asked for the password again. The shipped server now answers
 * `GET /api/shared-instance/session` with the account, role and THIS session's CSRF
 * token, and the mount adopts it.
 *
 * This spec drives the SHIPPED UI in a real Chromium context against the SHIPPED
 * server composed with `SHARED_INSTANCE=1` over a throwaway SQLite database and reads
 * only server answers:
 *
 *  · page A signs in through the shipped login form;
 *  · page B — a NEW tab in the SAME context, so it shares the cookie but has an empty
 *    `sessionStorage` — opens the site and reaches the authenticated UI, its
 *    `GET /api/shared-instance/session` answering 200;
 *  · page B reuses the bootstrapped CSRF token for a protected write: an empty-body
 *    `POST /api/shared-instance/accounts` reaches the handler (400 parameter error) with
 *    the token, and is refused 403 `SHARED_INSTANCE_CSRF_INVALID` without it;
 *  · page A clears `sessionStorage` and reloads, yet stays signed in;
 *  · logging out returns the page to the shipped sign-in form.
 *
 * The evidence line records the build SHA, both page URLs, the session/CSRF write
 * statuses and whether the login form rendered.
 *
 * One file spawns its own stack (server + Vite) on kernel-assigned private ports, so
 * it is self-sufficient and coexists with the config's own webServer pair.
 */

import { spawn, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from '@playwright/test';

const REPO_ROOT = process.cwd();
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const VITE_BIN = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const PROVISION_SCRIPT = path.join(REPO_ROOT, 'scripts', 'shared-instance', 'provision-accounts.mjs');

const PASSWORD = 'session-restore-e2e-password';
const CHILD_READY_TIMEOUT_MS = 120_000;

/** The tree this browser reading is about. */
function buildSha(): string {
  try {
    return execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/** A private kernel-assigned loopback port. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close(() => reject(new Error('no numeric loopback port')));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

/** A private port that differs from the two the config's watchdog probes. */
async function privatePort(): Promise<number> {
  const reserved = new Set([
    Number(process.env.QUAY_E2E_SERVER_PORT),
    Number(process.env.QUAY_E2E_CLIENT_PORT),
  ]);
  for (;;) {
    const port = await freePort();
    if (!reserved.has(port)) return port;
  }
}

/** GETs until `url` answers 2xx/3xx, or throws with the child's own log tail. */
async function waitForHttp(url: string, describeLog: () => string): Promise<void> {
  const deadline = Date.now() + CHILD_READY_TIMEOUT_MS;
  let last = 'no request was attempted';
  while (Date.now() < deadline) {
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const request = http.get(url, (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        });
        request.once('error', reject);
        request.setTimeout(2_000, () => request.destroy(new Error('probe timeout')));
      });
      if (status >= 200 && status < 400) return;
      last = `HTTP ${status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `${url} never answered inside ${CHILD_READY_TIMEOUT_MS}ms (last: ${last}); child log tail:\n`
    + describeLog().split('\n').slice(-30).join('\n'),
  );
}

/** Kills a detached child's whole process group. */
function killGroup(child: ChildProcess | undefined): void {
  if (child?.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Already gone, or never a group leader.
  }
}

/** The spec process's environment minus anything that could point a child at a real DB/home/port. */
function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  for (const name of [
    'DATABASE_PATH', 'HOST', 'SERVER_PORT', 'VITE_PORT', 'JWT_SECRET', 'NODE_OPTIONS', 'NO_COLOR',
    'SHARED_INSTANCE', 'SHARED_INSTANCE_SESSION_SECRET',
  ]) {
    delete env[name];
  }
  return env;
}

/** The isolated home/database/proxy environment both spawned children share. */
function childEnv(dataDir: string, overrides: Record<string, string>): Record<string, string> {
  return {
    ...baseEnv(),
    HOME: path.join(dataDir, 'home'),
    CODEX_HOME: path.join(dataDir, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(dataDir, 'claude-config'),
    XDG_CONFIG_HOME: path.join(dataDir, '.config'),
    XDG_DATA_HOME: path.join(dataDir, '.local', 'share'),
    XDG_CACHE_HOME: path.join(dataDir, '.cache'),
    XDG_STATE_HOME: path.join(dataDir, '.local', 'state'),
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
    FORCE_COLOR: '0',
    NODE_ENV: 'test',
    ...overrides,
  };
}

type WriteReading = { status: number; code: string | null };

test('a live cookie restores a fresh tab and a cleared tab', async ({ browser }) => {
  test.setTimeout(120_000);
  const dataDir = fs.mkdtempSync(path.join(process.env.QUAY_E2E_DATA_DIR ?? os.tmpdir(), 'session-restore-'));
  const dbPath = path.join(dataDir, 'auth.db');
  const serverPort = await privatePort();
  const clientPort = await privatePort();
  const serverUrl = `http://127.0.0.1:${serverPort}`;
  const clientUrl = `http://127.0.0.1:${clientPort}`;
  const logs = { provision: '', server: '', vite: '' };
  let server: ChildProcess | undefined;
  let vite: ChildProcess | undefined;
  const readings: Record<string, unknown> = {
    mode: 'shared-instance',
    runner: 'playwright chromium, 1 real browser context',
    buildSha: buildSha(),
    serverUrl,
    clientUrl,
  };

  try {
    fs.mkdirSync(path.join(dataDir, 'home'), { recursive: true });

    // 1. Provision the one Owner account through the SHIPPED account service.
    const provision = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [PROVISION_SCRIPT, '--database', dbPath, '--password', PASSWORD, '--account', 'owner:owner'],
        { cwd: REPO_ROOT, env: childEnv(dataDir, {}), stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += String(chunk); });
      child.stderr.on('data', (chunk) => { stderr += String(chunk); });
      child.once('close', (status) => resolve({ status, stdout, stderr }));
    });
    logs.provision = `${provision.stdout}\n${provision.stderr}`;
    expect(provision.status, `provision-accounts failed:\n${logs.provision.split('\n').slice(-20).join('\n')}`).toBe(0);

    // 2. Boot the SHIPPED server composition in shared-instance mode.
    const serverLog: string[] = [];
    server = spawn(process.execPath, [TSX_CLI, '--tsconfig', 'server/tsconfig.json', 'server/index.ts'], {
      cwd: REPO_ROOT,
      env: childEnv(dataDir, {
        SHARED_INSTANCE: '1',
        DATABASE_PATH: dbPath,
        HOST: '127.0.0.1',
        SERVER_PORT: String(serverPort),
        JWT_SECRET: 'session-restore-e2e-jwt-secret',
        SHARED_INSTANCE_SESSION_SECRET: 'session-restore-e2e-session-secret',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    server.stdout?.on('data', (chunk) => serverLog.push(String(chunk)));
    server.stderr?.on('data', (chunk) => serverLog.push(String(chunk)));
    await waitForHttp(`${serverUrl}/health`, () => serverLog.join(''));

    // 3. Boot one Vite client whose /api and /ws proxies point at THAT server.
    const viteLog: string[] = [];
    vite = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--strictPort'], {
      cwd: REPO_ROOT,
      env: childEnv(dataDir, {
        HOST: '127.0.0.1',
        SERVER_PORT: String(serverPort),
        VITE_PORT: String(clientPort),
        VITE_CACHE_DIR: path.join(dataDir, 'vite-cache'),
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    vite.stdout?.on('data', (chunk) => viteLog.push(String(chunk)));
    vite.stderr?.on('data', (chunk) => viteLog.push(String(chunk)));
    await waitForHttp(`${clientUrl}/`, () => viteLog.join(''));
    logs.server = serverLog.join('');
    logs.vite = viteLog.join('');

    const context = await browser.newContext();
    try {
      // 4. Page A signs in through the shipped login form.
      const pageA = await context.newPage();
      await pageA.goto(clientUrl, { waitUntil: 'domcontentloaded' });
      const form = pageA.getByTestId('shared-instance-login-form');
      await form.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
      await pageA.locator('#username').fill('owner');
      await pageA.locator('#password').fill(PASSWORD);
      const loginAnswered = pageA.waitForResponse(
        (response) => response.url().includes('/api/shared-instance/login')
          && response.request().method() === 'POST',
        { timeout: CHILD_READY_TIMEOUT_MS },
      );
      await form.locator('button[type="submit"]').click();
      expect((await loginAnswered).status(), 'the Owner signs in through the real form').toBe(200);
      await expect(pageA.getByTestId('shared-instance-login-form')).toHaveCount(0);
      await pageA.locator('[data-testid="open-settings"]:visible').waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });

      // 5. Page B: a NEW tab in the SAME context — shared cookie, empty sessionStorage.
      const pageB = await context.newPage();
      const sessionBResponse = pageB.waitForResponse(
        (response) => response.url().includes('/api/shared-instance/session')
          && response.request().method() === 'GET',
        { timeout: CHILD_READY_TIMEOUT_MS },
      );
      await pageB.goto(clientUrl, { waitUntil: 'domcontentloaded' });
      const sessionBStatus = (await sessionBResponse).status();
      expect(sessionBStatus, 'the fresh tab bootstraps a 200 session answer').toBe(200);
      await pageB.locator('[data-testid="open-settings"]:visible').waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
      const loginFormVisibleB = await pageB.getByTestId('shared-instance-login-form').isVisible();

      // 6. Reuse the bootstrapped CSRF token for a protected write (negative, then positive).
      const writes = await pageB.evaluate(async (): Promise<{ tokenPresent: boolean; without: WriteReading; withToken: WriteReading }> => {
        const token = window.sessionStorage.getItem('shared-instance-csrf');
        const post = async (headers: Record<string, string>): Promise<{ status: number; code: string | null }> => {
          const response = await fetch('/api/shared-instance/accounts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: '{}',
          });
          let code: string | null = null;
          try {
            const body = (await response.json()) as { error?: { code?: unknown } };
            code = typeof body.error?.code === 'string' ? body.error.code : null;
          } catch {
            code = null;
          }
          return { status: response.status, code };
        };
        const without = await post({});
        const withToken = await post(typeof token === 'string' && token.length > 0 ? { 'x-csrf-token': token } : {});
        return { tokenPresent: typeof token === 'string' && token.length > 0, without, withToken };
      }) as { tokenPresent: boolean; without: WriteReading; withToken: WriteReading };
      expect(writes.tokenPresent, 'the bootstrapped CSRF token was written through to this tab').toBe(true);
      expect(writes.without.status, 'no token is refused 403 before the handler').toBe(403);
      expect(writes.without.code, 'the refusal is the CSRF code').toBe('SHARED_INSTANCE_CSRF_INVALID');
      expect(writes.withToken.status, 'the re-issued token reaches the handler (400 parameter error)').toBe(400);
      expect(writes.withToken.code, 'the positive control is a parameter error, not a CSRF refusal')
        .toBe('SHARED_INSTANCE_CREDENTIALS_REQUIRED');

      // 7. Page A loses its sessionStorage and reloads: still signed in.
      await pageA.evaluate(() => window.sessionStorage.clear());
      const sessionAfterClearRequest = pageA.waitForResponse(
        (response) => response.url().includes('/api/shared-instance/session')
          && response.request().method() === 'GET',
        { timeout: CHILD_READY_TIMEOUT_MS },
      );
      await pageA.reload({ waitUntil: 'domcontentloaded' });
      const sessionAfterClear = (await sessionAfterClearRequest).status();
      expect(sessionAfterClear, 'the cleared tab re-bootstraps from the cookie').toBe(200);
      await pageA.locator('[data-testid="open-settings"]:visible').waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
      const loginFormVisibleAfterClear = await pageA.getByTestId('shared-instance-login-form').isVisible();

      // 8. Logout ends the session and the page returns to the sign-in form.
      const logoutStatus = await pageA.evaluate(async () => {
        const token = window.sessionStorage.getItem('shared-instance-csrf');
        const response = await fetch('/api/shared-instance/logout', {
          method: 'POST',
          headers: typeof token === 'string' && token.length > 0 ? { 'x-csrf-token': token } : {},
        });
        window.sessionStorage.clear();
        return response.status;
      });
      expect(logoutStatus, 'the visible session logout is accepted').toBe(200);
      const sessionAfterLogoutRequest = pageA.waitForResponse(
        (response) => response.url().includes('/api/shared-instance/session')
          && response.request().method() === 'GET',
        { timeout: CHILD_READY_TIMEOUT_MS },
      );
      await pageA.reload({ waitUntil: 'domcontentloaded' });
      const sessionAfterLogout = (await sessionAfterLogoutRequest).status();
      expect(sessionAfterLogout, 'the cleared cookie is refused 401').toBe(401);
      await expect(pageA.getByTestId('shared-instance-login-form')).toBeVisible();

      readings.sessionRestore = {
        buildSha: readings.buildSha,
        pageAUrl: pageA.url(),
        pageBUrl: pageB.url(),
        pageB: {
          sessionStatus: sessionBStatus,
          csrfTokenPresent: writes.tokenPresent,
          loginFormVisible: loginFormVisibleB,
        },
        csrfWrite: {
          withoutToken: writes.without.status,
          withoutTokenCode: writes.without.code,
          withToken: writes.withToken.status,
          withTokenCode: writes.withToken.code,
        },
        pageAAfterClear: {
          sessionStatus: sessionAfterClear,
          loginFormVisible: loginFormVisibleAfterClear,
        },
        logout: {
          status: logoutStatus,
          sessionAfterLogout,
          loginFormVisible: await pageA.getByTestId('shared-instance-login-form').isVisible(),
        },
      };
      console.log(`__SHARED_INSTANCE_SESSION_RESTORE__${JSON.stringify(readings)}`);
    } finally {
      await context.close().catch(() => undefined);
    }
  } catch (error) {
    readings.ok = false;
    readings.failure = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    readings.serverLogTail = logs.server.split('\n').slice(-40);
    readings.viteLogTail = logs.vite.split('\n').slice(-20);
    console.log(`__SHARED_INSTANCE_SESSION_RESTORE__${JSON.stringify(readings)}`);
    throw error;
  } finally {
    killGroup(vite);
    killGroup(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
