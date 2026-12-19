/**
 * gap-shared-instance-account-logout-control: real-browser acceptance.
 *
 * Settings → Account used to show the signed-in principal with no way out: the
 * server logout route and `useAuth().logout()` existed, but no production control
 * called them. This spec drives the SHIPPED UI in a real Chromium context against
 * the SHIPPED server composed with `SHARED_INSTANCE=1` over a throwaway SQLite
 * database, and reads only server answers:
 *
 *  · the Account tab renders a visible `[data-testid="account-logout"]` control;
 *  · clicking it reaches `POST /api/shared-instance/logout` (200), not a hidden
 *    console request;
 *  · the cookie is gone: `GET /api/shared-instance/session` answers 401
 *    `SHARED_INSTANCE_UNAUTHENTICATED`;
 *  · the page returns to the shipped shared-instance sign-in form.
 *
 * The evidence line records the page URL, the three statuses and the tree's build
 * SHA, so a later reader can tell which bytes produced the reading.
 *
 * One file spawns its own stack (server + Vite) on kernel-assigned private ports,
 * so it is self-sufficient and coexists with the config's own webServer pair.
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

const PASSWORD = 'account-logout-e2e-password';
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

test('Settings → Account sign-out really ends the shared session', async ({ browser }) => {
  test.setTimeout(120_000);
  const dataDir = fs.mkdtempSync(path.join(process.env.QUAY_E2E_DATA_DIR ?? os.tmpdir(), 'account-logout-'));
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

    // 1. Provision the one account through the SHIPPED account service.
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
        JWT_SECRET: 'account-logout-e2e-jwt-secret',
        SHARED_INSTANCE_SESSION_SECRET: 'account-logout-e2e-session-secret',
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

    // 4. A real browser signs in through the shipped login form.
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(clientUrl, { waitUntil: 'domcontentloaded' });
      const form = page.getByTestId('shared-instance-login-form');
      await form.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
      await page.locator('#username').fill('owner');
      await page.locator('#password').fill(PASSWORD);
      const loginAnswered = page.waitForResponse(
        (response) => response.url().includes('/api/shared-instance/login')
          && response.request().method() === 'POST',
        { timeout: CHILD_READY_TIMEOUT_MS },
      );
      await form.locator('button[type="submit"]').click();
      expect((await loginAnswered).status(), 'the Owner signs in through the real form').toBe(200);
      await page.waitForFunction(() => sessionStorage.getItem('shared-instance-csrf') !== null, undefined, {
        timeout: CHILD_READY_TIMEOUT_MS,
      });

      // 5. Settings → Account, the same route a human takes.
      await page.locator('[data-testid="open-settings"]:visible').click();
      const accountTab = page.locator('[data-settings-tab="account"]:visible');
      await accountTab.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
      await accountTab.click();
      const logoutButton = page.getByTestId('account-logout');
      await logoutButton.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
      const controlText = ((await logoutButton.textContent()) ?? '').trim();
      expect(controlText.length, 'the control carries a visible label').toBeGreaterThan(0);

      const sessionBefore = await context.request.get(`${clientUrl}/api/shared-instance/session`, { failOnStatusCode: false });
      expect(sessionBefore.status(), 'the Owner starts signed in').toBe(200);

      // 6. Click the visible control; read the server's own answer.
      const logoutAnswered = page.waitForResponse(
        (response) => response.url().includes('/api/shared-instance/logout')
          && response.request().method() === 'POST',
        { timeout: CHILD_READY_TIMEOUT_MS },
      );
      await logoutButton.click();
      const logoutStatus = (await logoutAnswered).status();
      expect(logoutStatus, 'the visible control reaches the server logout route').toBe(200);

      const sessionAfter = await context.request.get(`${clientUrl}/api/shared-instance/session`, { failOnStatusCode: false });
      const afterText = await sessionAfter.text();
      let afterBody: any = null;
      try { afterBody = afterText.length > 0 ? JSON.parse(afterText) : null; } catch { afterBody = null; }
      expect(sessionAfter.status(), 'the session probe is refused after sign-out').toBe(401);
      expect(afterBody?.error?.code, 'the refusal is the shared-instance unauthenticated code')
        .toBe('SHARED_INSTANCE_UNAUTHENTICATED');
      await expect(page.getByTestId('shared-instance-login-form'), 'the page returns to the sign-in surface')
        .toBeVisible();

      readings.accountLogout = {
        control: 'Settings → Account [data-testid="account-logout"]',
        controlText,
        pageUrl: page.url(),
        buildSha: readings.buildSha,
        beforeStatus: sessionBefore.status(),
        logoutStatus,
        afterStatus: sessionAfter.status(),
        afterCode: afterBody?.error?.code,
        loginFormVisible: await page.getByTestId('shared-instance-login-form').isVisible(),
      };
      console.log(`__ACCOUNT_LOGOUT_EVIDENCE__${JSON.stringify(readings)}`);
    } finally {
      await context.close().catch(() => undefined);
    }
  } catch (error) {
    readings.ok = false;
    readings.failure = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    readings.serverLogTail = logs.server.split('\n').slice(-40);
    readings.viteLogTail = logs.vite.split('\n').slice(-20);
    console.log(`__ACCOUNT_LOGOUT_EVIDENCE__${JSON.stringify(readings)}`);
    throw error;
  } finally {
    killGroup(vite);
    killGroup(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
