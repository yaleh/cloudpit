/**
 * AC4 (gap-shared-instance-ws-session-revalidation-and-reconnect): a REAL isolated
 * shared-instance browser session survives a transport interruption and honestly
 * ends when the server revokes its cookie session.
 *
 * One file spawns its own stack — the SHIPPED server composition (`server/index.ts`)
 * with `SHARED_INSTANCE=1` over a throwaway SQLite database, plus the SHIPPED Vite
 * client proxying `/api` and `/ws` to it — so it is self-sufficient and coexists
 * with the config's own webServer pair. One real Chromium context signs in through
 * the shipped shared-instance login form (cookie present, no legacy JWT), opens the
 * app's single chat socket, and subscribes to a seeded session.
 *
 * Two legs read only what the browser+server actually did:
 *
 *  1. Live transport loss: the context is put offline (the established socket dies),
 *     then restored. The page must recover through its own signals — one replacement
 *     socket, one re-subscription of the active session, no page reload — and, with
 *     no pending send, MUST NOT emit a second `chat.send`.
 *  2. Revoked session: the server's logout revokes the session (and closes the live
 *     socket). The page's recovery revalidates `/api/shared-instance/session`, gets
 *     the server's 401, and returns to the shipped sign-in form WITHOUT a manual
 *     reload and without opening another socket.
 *
 * The evidence line records the read build SHA, the session probe statuses, the
 * socket lifecycle (opened/closed/subscribed per socket) and the chat.send count.
 */

import { spawn, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { expect, request as playwrightRequest, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

const REPO_ROOT = process.cwd();
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const VITE_BIN = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const PROVISION_SCRIPT = path.join(REPO_ROOT, 'scripts', 'shared-instance', 'provision-accounts.mjs');

const PASSWORD = 'ws-session-recovery-e2e-password';
const PROJECT_ID = 'recovery-project';
const PROJECT_PATH = '/recovery-project';
const SESSION_ID = 'recovery-session';
const CSRF_HEADER = 'x-csrf-token';
const CHILD_READY_TIMEOUT_MS = 120_000;

/** The tree this run reads. */
function buildSha(): string {
  try {
    return execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/** One WebSocket the page opened, as the browser saw it. */
type SocketRecord = {
  url: string;
  opened: boolean;
  closed: boolean;
  subscribed: boolean;
  chatSends: number;
};

/** Records every WebSocket the page opens plus the frames it sends on each. */
function attachSocketEvidence(page: Page): SocketRecord[] {
  const records: SocketRecord[] = [];
  page.on('websocket', (socket) => {
    const record: SocketRecord = { url: socket.url(), opened: false, closed: false, subscribed: false, chatSends: 0 };
    records.push(record);
    socket.on('framesent', (frame) => {
      const payload = typeof frame.payload === 'string' ? frame.payload : '';
      if (!payload) return;
      if (payload.includes('"ui.hello"')) record.opened = true;
      if (payload.includes('"chat.subscribe"')) record.subscribed = true;
      if (payload.includes('"chat.send"')) record.chatSends += 1;
    });
    socket.on('close', () => { record.closed = true; });
    socket.on('socketerror', () => { /* refused upgrades are expected while offline/revoked */ });
  });
  return records;
}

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
  throw new Error(`${url} never answered inside ${CHILD_READY_TIMEOUT_MS}ms (last: ${last}); child log tail:\n${describeLog().split('\n').slice(-30).join('\n')}`);
}

function killGroup(child: ChildProcess | undefined): void {
  if (child?.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Already gone, or never a group leader.
  }
}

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

/** Signs the page's browser in through the shipped shared-instance login form. */
async function loginThroughUi(page: Page, clientUrl: string): Promise<void> {
  await page.goto(clientUrl, { waitUntil: 'domcontentloaded' });
  const form = page.getByTestId('shared-instance-login-form');
  await form.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await page.locator('#username').fill('owner');
  await page.locator('#password').fill(PASSWORD);
  const loginResponse = page.waitForResponse(
    (response) => response.url().includes('/api/shared-instance/login') && response.request().method() === 'POST',
    { timeout: CHILD_READY_TIMEOUT_MS },
  );
  await form.locator('button[type="submit"]').click();
  const response = await loginResponse;
  expect(response.status(), 'owner signs in through the real form').toBe(200);
  await page.waitForFunction(() => sessionStorage.getItem('shared-instance-csrf') !== null, undefined, {
    timeout: CHILD_READY_TIMEOUT_MS,
  });
  const csrf = await page.evaluate(() => sessionStorage.getItem('shared-instance-csrf') ?? '');
  expect(csrf.length, 'the login publishes a server-issued CSRF token').toBeGreaterThan(20);
}

/** Reads the current session-probe status from the page's own cookied fetch. */
async function probeStatus(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const response = await fetch('/api/shared-instance/session', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
    return response.status;
  });
}

test('shared-instance socket recovers one socket/resubscription after transport loss and ends on revocation', async ({ browser }) => {
  test.setTimeout(240_000);
  const dataDir = fs.mkdtempSync(path.join(process.env.QUAY_E2E_DATA_DIR ?? os.tmpdir(), 'ws-session-recovery-'));
  const dbPath = path.join(dataDir, 'auth.db');
  const serverPort = await privatePort();
  const clientPort = await privatePort();
  const serverUrl = `http://127.0.0.1:${serverPort}`;
  const clientUrl = `http://127.0.0.1:${clientPort}`;
  const logs = { provision: '', server: '', vite: '' };
  let server: ChildProcess | undefined;
  let vite: ChildProcess | undefined;
  const contexts: BrowserContext[] = [];
  const evidence: Record<string, unknown> = {
    buildSha: buildSha(),
    serverUrl,
    clientUrl,
  };

  try {
    fs.mkdirSync(path.join(dataDir, 'home'), { recursive: true });

    // 1. Provision one shared-instance Owner through the SHIPPED account service.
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

    // 2. Seed the one project/session the page subscribes to (data, not behavior).
    const Database = (await import('better-sqlite3')).default;
    const seed = new Database(dbPath);
    seed.prepare('INSERT INTO projects (project_id, project_path) VALUES (?, ?)').run(PROJECT_ID, PROJECT_PATH);
    seed.prepare('INSERT INTO sessions (session_id, provider, project_path) VALUES (?, ?, ?)').run(SESSION_ID, 'claude', PROJECT_PATH);
    seed.close();

    // 3. Boot the SHIPPED server composition in shared-instance mode with a fast beat,
    //    so a half-open judgement is observable inside the case budget.
    const serverLog: string[] = [];
    server = spawn(process.execPath, [TSX_CLI, '--tsconfig', 'server/tsconfig.json', 'server/index.ts'], {
      cwd: REPO_ROOT,
      env: childEnv(dataDir, {
        SHARED_INSTANCE: '1',
        DATABASE_PATH: dbPath,
        HOST: '127.0.0.1',
        SERVER_PORT: String(serverPort),
        JWT_SECRET: 'ws-session-recovery-e2e-jwt-secret',
        SHARED_INSTANCE_SESSION_SECRET: 'ws-session-recovery-e2e-session-secret',
        ACTIVITY_HEARTBEAT_INTERVAL_MS: '1000',
        ACTIVITY_UNREACHABLE_AFTER_MS: '3000',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    server.stdout?.on('data', (chunk) => serverLog.push(String(chunk)));
    server.stderr?.on('data', (chunk) => serverLog.push(String(chunk)));
    await waitForHttp(`${serverUrl}/health`, () => serverLog.join(''));

    // 4. Boot the SHIPPED Vite client whose /api and /ws proxy point at THAT server.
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

    // 5. One real browser signs in (cookie present, no legacy JWT).
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    const sockets = attachSocketEvidence(page);
    await loginThroughUi(page, clientUrl);
    expect(await page.evaluate(() => localStorage.getItem('auth-token')), 'shared-instance login mints no legacy JWT').toBeNull();

    // The app's single chat socket connects on auth; opening the seeded session makes
    // ChatInterface subscribe to it (the replay path this recovery must restore).
    await page.goto(`${clientUrl}/session/${SESSION_ID}`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => sockets.filter((socket) => socket.opened).length, { timeout: 45_000 })
      .toBeGreaterThan(0);
    await expect.poll(() => sockets.some((socket) => socket.subscribed), { timeout: 45_000 }).toBe(true);

    // A marker a full page load would destroy: recovery must keep the same document.
    await page.evaluate(() => { (window as unknown as { __stayPut?: string }).__stayPut = 'no-reload'; });

    const probeBefore = await probeStatus(page);
    expect(probeBefore, 'the cookie session is live before the interruption').toBe(200);
    const openedBefore = sockets.filter((socket) => socket.opened).length;
    const subscribedBefore = sockets.filter((socket) => socket.subscribed).length;
    const chatSendsBefore = sockets.reduce((sum, socket) => sum + socket.chatSends, 0);
    expect(chatSendsBefore, 'no send was made before the interruption').toBe(0);

    // ---- Leg 1: a real transport interruption and recovery ---------------------
    // Hold the transport down past the announced heartbeat window (3s) so the
    // established socket is provably half-open — a merely brief blip leaves the
    // socket open and healthy, which is not the situation this leg is about.
    await context.setOffline(true);
    await page.waitForTimeout(4_500);
    await context.setOffline(false);
    // Coming back online + regaining focus are the real signals the client reacts to.
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    await expect.poll(() => sockets.filter((socket) => socket.opened).length, { timeout: 45_000 })
      .toBe(openedBefore + 1);
    await expect.poll(() => sockets.filter((socket) => socket.subscribed).length, { timeout: 45_000 })
      .toBeGreaterThanOrEqual(subscribedBefore + 1);
    const chatSendsAfterRecovery = sockets.reduce((sum, socket) => sum + socket.chatSends, 0);
    expect(chatSendsAfterRecovery, 'recovery must never replay a pending send').toBe(chatSendsBefore);
    expect(await page.evaluate(() => (window as unknown as { __stayPut?: string }).__stayPut), 'recovery is not a page reload')
      .toBe('no-reload');
    const probeAfterRecovery = await probeStatus(page);
    expect(probeAfterRecovery, 'the recovered session is still the same live cookie').toBe(200);

    evidence.leg1 = {
      probeBefore,
      probeAfterRecovery,
      openedSockets: sockets.filter((socket) => socket.opened).length,
      subscriptions: sockets.filter((socket) => socket.subscribed).length,
      chatSendFrames: chatSendsAfterRecovery,
      reloaded: false,
    };

    // ---- Leg 2: server-side session revocation ---------------------------------
    const cookies = await context.cookies(clientUrl);
    const session = cookies.find((cookie) => cookie.name === 'cp_shared_session');
    expect(session?.value, 'the browser holds the HttpOnly shared session cookie').toBeTruthy();
    const csrf = await page.evaluate(() => sessionStorage.getItem('shared-instance-csrf') ?? '');
    const openedBeforeRevoke = sockets.filter((socket) => socket.opened).length;

    // Revoke THIS browser's session from outside it, exactly as another tab's logout
    // (or an Owner's revoke) does: the server bumps the version and closes the live socket.
    const revoker = await playwrightRequest.newContext();
    try {
      const logout = await revoker.post(`${serverUrl}/api/shared-instance/logout`, {
        headers: { Cookie: `cp_shared_session=${session?.value ?? ''}`, [CSRF_HEADER]: csrf },
        failOnStatusCode: false,
      });
      expect(logout.status(), 'the server accepts the logout').toBe(200);
    } finally {
      await revoker.dispose();
    }

    // The client revalidates on the closed socket and returns to the sign-in form
    // without a reload, and never opens another socket for a dead session.
    const loginForm = page.getByTestId('shared-instance-login-form');
    await expect(loginForm).toBeVisible({ timeout: 30_000 });
    const probeAfterRevoke = await probeStatus(page);
    expect(probeAfterRevoke, 'the revoked cookie is refused').toBe(401);
    expect(await page.evaluate(() => (window as unknown as { __stayPut?: string }).__stayPut), 'the revocation is not a page reload')
      .toBe('no-reload');
    await page.waitForTimeout(2_000);
    expect(
      sockets.filter((socket) => socket.opened).length,
      'a lapsed session must not open another socket during recovery',
    ).toBe(openedBeforeRevoke);
    expect(
      sockets.reduce((sum, socket) => sum + socket.chatSends, 0),
      'the revocation path sends nothing',
    ).toBe(chatSendsBefore);

    evidence.leg2 = {
      probeAfterRevoke,
      openedSockets: sockets.filter((socket) => socket.opened).length,
      chatSendFrames: sockets.reduce((sum, socket) => sum + socket.chatSends, 0),
      loginFormVisible: true,
      reloaded: false,
    };
    evidence.sockets = sockets.map((socket) => ({ opened: socket.opened, closed: socket.closed, subscribed: socket.subscribed, chatSends: socket.chatSends }));
    evidence.ok = true;
    console.log(`__WS_SESSION_RECOVERY_EVIDENCE__${JSON.stringify(evidence)}`);
  } catch (error) {
    evidence.ok = false;
    evidence.failure = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    evidence.serverLogTail = logs.server.split('\n').slice(-40);
    evidence.viteLogTail = logs.vite.split('\n').slice(-20);
    console.log(`__WS_SESSION_RECOVERY_EVIDENCE__${JSON.stringify(evidence)}`);
    throw error;
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    killGroup(vite);
    killGroup(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
