/**
 * MU-12 / AC-540: real three-browser Shared Instance acceptance (GOAL-067).
 *
 * Three REAL Chromium browser contexts sign in through the shipped login form at
 * the same time — Reader, Writer and Owner — against the SHIPPED server composition
 * (`server/index.ts`) booted with `SHARED_INSTANCE=1` over its own throwaway SQLite
 * database. Nothing about authorization is stubbed: the page talks to the real
 * server through the real Vite `/api` proxy, and every verdict below is a SERVER
 * answer (HTTP status + stable error code, or a WebSocket `protocol_error` frame),
 * never a hidden control.
 *
 * What the readings prove:
 *
 *  · Reader browses projects, recent sessions, a transcript, server features and the
 *    activity read; every classified write and every unclassified mount is refused
 *    403 before a handler, with no side effect; the Reader's WebSocket write frame
 *    is AUTHORIZATION_DENIED while a read subscription is not.
 *  · Writer keeps the shipped project write (a real `session_filter` row lands), and
 *    is refused every Owner account action.
 *  · Owner manages accounts, mints a CLI token bound to Writer (bearer works with no
 *    cookie), revokes it (bearer refused on the next request), disables Reader and
 *    demotes Writer with immediate effect — including closing Reader's live socket.
 *  · Two identical approval decisions on the Writer's socket apply ONCE: one
 *    append-only ledger row (`shared_instance_approval_ledger`), attributable to the
 *    Writer's role/capability — read back from committed SQLite bytes.
 *  · Password change (PW-05) through the real Settings surfaces: a Reader changes
 *    their own password (wrong current password is 400 and does not sign them out;
 *    the old password stops working, the new one logs in, another live Reader
 *    context is refused on its next request) and the Owner resets the Writer from
 *    Users & Roles (old cookie 401, live socket closed 4001, new password works);
 *    Reader/Writer direct resets are refused 403, and the single-user
 *    `POST /api/auth/password` route is absent in shared mode.
 *
 * One file spawns its own stack (server + Vite) on private ports, so it is
 * self-sufficient: the criterion's one-file invocation leaves Playwright's own
 * `webServer` pair unused, and a full-tree run coexists with it. The private ports
 * are kernel-assigned here rather than taken from `QUAY_E2E_SERVER_PORT` /
 * `QUAY_E2E_CLIENT_PORT`, which this run's config watchdog is watching.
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

const PASSWORD = 'shared-instance-e2e-password';
/** Replacement passwords the acceptance rotates through the REAL Settings surfaces. */
const NEW_READER_PASSWORD = 'reader-changed-password';
const NEW_WRITER_PASSWORD = 'writer-changed-password';
const PROJECT_ID = 'mu12-project';
const PROJECT_PATH = '/mu12-project';
const SESSION_ID = 'mu12-session';
const OWNER_CSRF_HEADER = 'x-csrf-token';
/** The ledger target both identical approval submissions name. */
const APPROVAL_REQUEST_ID = 'mu12-approval-request';

const CHILD_READY_TIMEOUT_MS = 120_000;
const WS_FRAME_TIMEOUT_MS = 10_000;

/** The tree the browser criterion is reading, recorded with every evidence line. */
function buildSha(): string {
  try {
    return execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

type Session = {
  username: 'reader' | 'writer' | 'owner';
  context: BrowserContext;
  page: Page;
  csrf: string;
  role: string | null;
};

type HttpReading = { status: number; body: any; text: string };

/** A private kernel-assigned port on loopback, never the pair this run publishes. */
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

/** A private port that also differs from the two the config's watchdog probes. */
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
  throw new Error(`${url} never answered inside ${CHILD_READY_TIMEOUT_MS}ms (last: ${last}); child log tail:\n${describeLog().split('\n').slice(-30).join('\n')}`);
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

/** Parses the provisioning child's marker line. */
function readProvisionSummary(stdout: string): { accounts: { username: string; role: string; id: number }[] } {
  const line = stdout.split('\n').find((entry) => entry.startsWith('__PROVISION__'));
  if (line === undefined) throw new Error(`provision-accounts printed no __PROVISION__ line; stdout tail:\n${stdout.split('\n').slice(-20).join('\n')}`);
  return JSON.parse(line.slice('__PROVISION__'.length));
}

/** Reads the last JSON answer of an API request without assuming every body is JSON. */
async function readHttp(response: { status(): number; text(): Promise<string> }): Promise<HttpReading> {
  const text = await response.text();
  let body: any = null;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status(), body, text };
}

/** Signs one real browser context in through the shipped shared-instance login form. */
async function loginThroughUi(
  context: BrowserContext,
  clientUrl: string,
  username: Session['username'],
  password: string = PASSWORD,
): Promise<Session> {
  const page = await context.newPage();
  await page.goto(clientUrl, { waitUntil: 'domcontentloaded' });
  const form = page.getByTestId('shared-instance-login-form');
  await form.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  const loginResponse = page.waitForResponse(
    (response) => response.url().includes('/api/shared-instance/login') && response.request().method() === 'POST',
    { timeout: CHILD_READY_TIMEOUT_MS },
  );
  await form.locator('button[type="submit"]').click();
  const response = await loginResponse;
  expect(response.status(), `${username} must sign in through the real form`).toBe(200);
  // The hook publishes the server-issued CSRF token only after adopting the login answer.
  await page.waitForFunction(() => sessionStorage.getItem('shared-instance-csrf') !== null, undefined, {
    timeout: CHILD_READY_TIMEOUT_MS,
  });
  const csrf = await page.evaluate(() => sessionStorage.getItem('shared-instance-csrf') ?? '');
  const role = await page.evaluate(() => {
    const raw = sessionStorage.getItem('shared-instance-identity');
    try {
      return raw === null ? null : (JSON.parse(raw) as { role?: string }).role ?? null;
    } catch {
      return null;
    }
  });
  expect(csrf.length, `${username} must hold a server-issued CSRF token`).toBeGreaterThan(20);
  return { username, context, page, csrf, role };
}

/** One request through the browser context's own cookie jar (and through the real Vite proxy). */
async function call(
  session: Session,
  clientUrl: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  pathname: string,
  options: { csrf?: boolean; data?: unknown } = {},
): Promise<HttpReading> {
  const headers: Record<string, string> = {};
  if (options.csrf === true) headers[OWNER_CSRF_HEADER] = session.csrf;
  const response = await session.context.request.fetch(`${clientUrl}${pathname}`, {
    method,
    headers,
    failOnStatusCode: false,
    ...(options.data === undefined ? {} : { data: options.data }),
  });
  return readHttp(response);
}

/** Expects a server-side refusal carrying one of the gate's stable codes. */
function expectRefused(reading: HttpReading, label: string): void {
  expect(reading.status, `${label} must be refused by the server, not hidden by the UI`).toBe(403);
  expect(['SHARED_INSTANCE_FORBIDDEN', 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED'], `${label} refusal code`)
    .toContain(reading.body?.error?.code);
}

/** Opens a real browser WebSocket to the server's `/ws` (the context's cookie is sent). */
async function openSocket(page: Page, serverPort: number): Promise<void> {
  await page.evaluate((port) => new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const state: { frames: Array<Record<string, unknown>>; close: { code: number | null; reason: string } } = {
      frames: [],
      close: { code: null, reason: '' },
    };
    (window as unknown as { __mu12Socket: unknown }).__mu12Socket = { socket, state };
    // A revoked session may reload the page before the test reads the handle; persist
    // the server's close verdict where a reload cannot lose it.
    try { sessionStorage.removeItem('mu12-socket-close'); } catch { /* storage unavailable */ }
    socket.onmessage = (event) => {
      try {
        state.frames.push(JSON.parse(String(event.data)) as Record<string, unknown>);
      } catch {
        // A non-JSON frame is not a gate verdict; ignore it.
      }
    };
    socket.onclose = (event) => {
      state.close = { code: event.code, reason: event.reason };
      try { sessionStorage.setItem('mu12-socket-close', JSON.stringify(state.close)); } catch { /* storage unavailable */ }
    };
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('the browser WebSocket errored before opening'));
  }), serverPort);
}

async function sendFrame(page: Page, frame: Record<string, unknown>): Promise<void> {
  await page.evaluate((payload) => {
    (window as unknown as { __mu12Socket: { socket: WebSocket } }).__mu12Socket.socket.send(JSON.stringify(payload));
  }, frame);
}

async function socketState(page: Page): Promise<{ frames: Array<Record<string, unknown>>; close: { code: number | null; reason: string } }> {
  return page.evaluate(() => {
    const live = (window as unknown as { __mu12Socket?: { state?: { frames?: Array<Record<string, unknown>>; close?: { code: number | null; reason: string } } } }).__mu12Socket;
    return live?.state ?? { frames: [], close: { code: null, reason: '' } };
  });
}

/** Reads the close verdict from the live handle OR the reload-surviving sessionStorage copy. */
async function readSocketClose(page: Page): Promise<{ code: number | null; reason: string }> {
  return page.evaluate(() => {
    try {
      const stored = sessionStorage.getItem('mu12-socket-close');
      if (stored !== null) {
        const parsed = JSON.parse(stored) as { code?: unknown; reason?: unknown };
        return { code: typeof parsed.code === 'number' ? parsed.code : null, reason: String(parsed.reason ?? '') };
      }
    } catch {
      // Fall through to the live handle.
    }
    const live = (window as unknown as { __mu12Socket?: { state?: { close?: { code: number | null; reason: string } } } }).__mu12Socket;
    return live?.state?.close ?? { code: null, reason: '' };
  });
}

async function waitForDenial(page: Page, frameType: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + WS_FRAME_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const frames = (await socketState(page)).frames;
    const denied = frames.find(
      (frame) => frame.kind === 'protocol_error'
        && frame.code === 'AUTHORIZATION_DENIED'
        && String(frame.error ?? '').includes(`"${frameType}"`),
    );
    if (denied !== undefined) return denied;
    await page.waitForTimeout(100);
  }
  throw new Error(`no AUTHORIZATION_DENIED frame for "${frameType}" inside ${WS_FRAME_TIMEOUT_MS}ms`);
}

async function expectNoDenial(page: Page, frameType: string, settleMs = 700): Promise<void> {
  await page.waitForTimeout(settleMs);
  const frames = (await socketState(page)).frames;
  const denied = frames.filter(
    (frame) => frame.kind === 'protocol_error'
      && frame.code === 'AUTHORIZATION_DENIED'
      && String(frame.error ?? '').includes(`"${frameType}"`),
  );
  expect(denied, `an allowed "${frameType}" frame must not be refused`).toEqual([]);
}

/** Waits for the gate's revocation to close the context's live socket, and returns the close frame. */
async function waitForSocketClose(page: Page, timeoutMs = WS_FRAME_TIMEOUT_MS): Promise<{ code: number | null; reason: string }> {
  const deadline = Date.now() + timeoutMs;
  let close: { code: number | null; reason: string } = { code: null, reason: '' };
  while (Date.now() < deadline) {
    close = await readSocketClose(page);
    if (close.code !== null) return close;
    await page.waitForTimeout(100);
  }
  return close;
}

/** Signs in through the REAL shared-instance login route in a throwaway request context. */
async function loginReading(
  serverUrl: string,
  username: string,
  password: string,
): Promise<{ status: number; setCookie: string; reading: HttpReading }> {
  const context = await playwrightRequest.newContext();
  try {
    const response = await context.post(`${serverUrl}/api/shared-instance/login`, {
      data: { username, password },
      failOnStatusCode: false,
    });
    return {
      status: response.status(),
      setCookie: response.headers()['set-cookie'] ?? '',
      reading: await readHttp(response),
    };
  } finally {
    await context.dispose();
  }
}

/** Opens the Settings dialog on one named tab through the shipped sidebar. */
async function openSettingsTab(session: Session, tab: 'account' | 'sharedInstanceUsers'): Promise<void> {
  await session.page.locator('[data-testid="open-settings"]:visible').click();
  const tabButton = session.page.locator(`[data-settings-tab="${tab}"]:visible`);
  await tabButton.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await tabButton.click();
}

/** Fills and submits the Account tab's password form, returning the server's own answer. */
async function submitPasswordForm(page: Page, currentPassword: string, newPassword: string): Promise<HttpReading> {
  const form = page.getByTestId('account-password-form');
  await form.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await form.locator('input[name="currentPassword"]').fill(currentPassword);
  await form.locator('input[name="newPassword"]').fill(newPassword);
  await form.locator('input[name="confirmPassword"]').fill(newPassword);
  const answered = page.waitForResponse(
    (response) => response.url().includes('/api/shared-instance/password') && response.request().method() === 'POST',
    { timeout: CHILD_READY_TIMEOUT_MS },
  );
  await form.locator('button[type="submit"]').click();
  return readHttp(await answered);
}

/** Reads the CSRF token the shared-instance hook publishes into session storage. */
async function readCsrf(page: Page): Promise<string> {
  return page.evaluate(() => sessionStorage.getItem('shared-instance-csrf') ?? '');
}

/** Waits for a self change to adopt the NEW cookie's CSRF token into this browser. */
async function waitForCsrfChange(page: Page, previous: string): Promise<string> {
  await page.waitForFunction(
    (old) => {
      const next = sessionStorage.getItem('shared-instance-csrf');
      return next !== null && next !== old;
    },
    previous,
    { timeout: CHILD_READY_TIMEOUT_MS },
  );
  return readCsrf(page);
}

/** Resets another account through the Owner's Users & Roles dialog, returning the REST answer. */
async function resetPasswordThroughUi(owner: Session, targetId: number, newPassword: string): Promise<HttpReading> {
  await openSettingsTab(owner, 'sharedInstanceUsers');
  const row = owner.page.getByTestId(`shared-instance-account-${targetId}`);
  await row.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await row.getByTestId(`shared-instance-account-${targetId}-reset-password`).click();
  const dialog = owner.page.getByTestId('shared-instance-reset-password-dialog');
  await dialog.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await dialog.locator('input[name="resetPassword"]').fill(newPassword);
  await dialog.locator('input[name="resetPasswordConfirm"]').fill(newPassword);
  const answered = owner.page.waitForResponse(
    (response) => response.url().includes(`/api/shared-instance/accounts/${targetId}/password`)
      && response.request().method() === 'POST',
    { timeout: CHILD_READY_TIMEOUT_MS },
  );
  await dialog.locator('button[type="submit"]').click();
  const reading = await readHttp(await answered);
  await dialog.waitFor({ state: 'hidden', timeout: CHILD_READY_TIMEOUT_MS });
  return reading;
}

test('three real browsers: Reader browse/write denial, Writer operations, Owner revocation, one approval row', async ({ browser }) => {
  test.setTimeout(300_000);
  const dataDir = fs.mkdtempSync(path.join(process.env.QUAY_E2E_DATA_DIR ?? os.tmpdir(), 'shared-instance-multi-browser-'));
  const dbPath = path.join(dataDir, 'auth.db');
  const serverPort = await privatePort();
  const clientPort = await privatePort();
  const serverUrl = `http://127.0.0.1:${serverPort}`;
  const clientUrl = `http://127.0.0.1:${clientPort}`;
  const logs = { provision: '', server: '', vite: '' };
  let server: ChildProcess | undefined;
  let vite: ChildProcess | undefined;
  const contexts: BrowserContext[] = [];
  const readings: Record<string, unknown> = {
    mode: 'shared-instance',
    runner: 'playwright chromium, 4 browser contexts (Reader x2, Writer, Owner)',
    buildSha: buildSha(),
    serverUrl,
    clientUrl,
  };

  try {
    fs.mkdirSync(path.join(dataDir, 'home'), { recursive: true });

    // 1. Provision the three local accounts through the SHIPPED account service.
    const provision = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [PROVISION_SCRIPT, '--database', dbPath, '--password', PASSWORD,
          '--account', 'owner:owner', '--account', 'writer:writer', '--account', 'reader:reader'],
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
    const provisioned = readProvisionSummary(provision.stdout);
    expect(provisioned.accounts.map((entry) => entry.username).sort()).toEqual(['owner', 'reader', 'writer']);

    // 2. Seed the one project/session the browse readings visit (data, not behavior).
    const Database = (await import('better-sqlite3')).default;
    const seed = new Database(dbPath);
    seed.prepare('INSERT INTO projects (project_id, project_path) VALUES (?, ?)').run(PROJECT_ID, PROJECT_PATH);
    seed.prepare('INSERT INTO sessions (session_id, provider, project_path) VALUES (?, ?, ?)').run(SESSION_ID, 'claude', PROJECT_PATH);
    seed.close();

    // 3. Boot the SHIPPED server composition in shared-instance mode.
    const serverLog: string[] = [];
    server = spawn(process.execPath, [TSX_CLI, '--tsconfig', 'server/tsconfig.json', 'server/index.ts'], {
      cwd: REPO_ROOT,
      env: childEnv(dataDir, {
        SHARED_INSTANCE: '1',
        DATABASE_PATH: dbPath,
        HOST: '127.0.0.1',
        SERVER_PORT: String(serverPort),
        JWT_SECRET: 'shared-instance-e2e-jwt-secret',
        SHARED_INSTANCE_SESSION_SECRET: 'shared-instance-e2e-session-secret',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    server.stdout?.on('data', (chunk) => serverLog.push(String(chunk)));
    server.stderr?.on('data', (chunk) => serverLog.push(String(chunk)));
    await waitForHttp(`${serverUrl}/health`, () => serverLog.join(''));

    // 4. Boot one Vite client whose /api and /ws proxies point at THAT server.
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

    // 5. Three REAL browser contexts sign in at the same time.
    const readerContext = await browser.newContext();
    contexts.push(readerContext);
    const writerContext = await browser.newContext();
    contexts.push(writerContext);
    const ownerContext = await browser.newContext();
    contexts.push(ownerContext);
    // A SECOND real Reader context, signed in before the password change: its stale
    // cookie is what the next-request assertion checks after the session is re-signed.
    const readerOtherContext = await browser.newContext();
    contexts.push(readerOtherContext);
    const reader = await loginThroughUi(readerContext, clientUrl, 'reader');
    let writer = await loginThroughUi(writerContext, clientUrl, 'writer');
    const owner = await loginThroughUi(ownerContext, clientUrl, 'owner');
    const readerOther = await loginThroughUi(readerOtherContext, clientUrl, 'reader');
    expect([reader.role, writer.role, owner.role, readerOther.role]).toEqual(['reader', 'writer', 'owner', 'reader']);
    readings.signedIn = { reader: reader.role, writer: writer.role, owner: owner.role, readerOther: readerOther.role };

    // ---- Settings role visibility: the matrix, and no request from a hidden surface ----
    // Each role opens the REAL Settings dialog. The sidebar's visible tab ids must equal
    // the registry matrix, and a Reader/Writer must make ZERO requests to an Owner
    // surface (the dialog is derived from the same `visibleSettingsTabs` policy, so a
    // hidden tab's component never mounts). The Owner is the positive control: opening
    // its administration tabs really does request those endpoints.
    const forbiddenSurfaces = [
      /\/api\/settings\/oauth-clients/,
      /\/api\/remote-access\//,
      /\/api\/diagnostics(?:\/|\?|$)/,
      /\/api\/browser-use\/(?:settings|runtime)/,
      /\/api\/plugins(?:\/|\?|$)/,
      /\/api\/settings\/cockpit\/session-start/,
    ];
    const expectedSettingsTabs: Record<string, string[]> = {
      reader: ['appearance', 'thisDevice', 'notifications', 'account', 'api', 'about'],
      writer: ['agents', 'inference', 'voice', 'appearance', 'thisDevice', 'notifications', 'account', 'git', 'api', 'tasks', 'about'],
      owner: [
        'agents', 'inference', 'voice', 'cockpit', 'appearance', 'thisDevice', 'notifications',
        'account', 'git', 'api', 'remoteAccess', 'sharedInstanceUsers', 'browser', 'tasks',
        'plugins', 'about', 'diagnostics',
      ],
    };
    const settingsVisibility: Record<string, unknown> = {};
    const settingsResponses: Record<string, unknown> = {};
    /** Reader-only surfaces that must not even be requested (the Agents tabs are Writer+). */
    const readerForbiddenProvider = /\/api\/settings\/(?:codex|agy|codebuddy|dsh|inference)(?:\/|\?|$)/;
    for (const session of [reader, writer, owner]) {
      const requests: string[] = [];
      const responses: Record<string, { status: number; code: string | null }> = {};
      const record = (request: { method(): string; url(): string }) => {
        const url = new URL(request.url());
        requests.push(`${request.method()} ${url.pathname}${url.search}`);
      };
      const recordResponse = async (response: {
        url(): string;
        status(): number;
        request(): { method(): string };
        json(): Promise<unknown>;
      }) => {
        const url = new URL(response.url());
        if (!url.pathname.startsWith('/api/')) return;
        let code: string | null = null;
        try {
          const body = await response.json() as { error?: { code?: string } };
          code = body?.error?.code ?? null;
        } catch {
          code = null;
        }
        responses[`${response.request().method()} ${url.pathname}`] = { status: response.status(), code };
      };
      session.page.on('request', record);
      session.page.on('response', recordResponse);
      await session.page.locator('[data-testid="open-settings"]:visible').click();
      await session.page.locator('[data-settings-tab]:visible').first().waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
      await session.page.waitForTimeout(800);
      const tabs = await session.page.locator('[data-settings-tab]').evaluateAll((elements) =>
        elements
          .filter((element) => (element as HTMLElement).offsetParent !== null)
          .map((element) => element.getAttribute('data-settings-tab') ?? ''),
      );
      // Click EVERY visible tab, so each rendered surface really issues its data fetch and
      // the reading below is "what the visible page got", not a synthetic request.
      for (const tab of tabs) {
        const button = session.page.locator(`[data-settings-tab="${tab}"]:visible`).first();
        if (await button.count() === 0) continue;
        await button.click();
        await session.page.waitForTimeout(300);
      }
      await session.page.waitForTimeout(500);
      session.page.off('request', record);
      session.page.off('response', recordResponse);
      const uniqueRequests = Array.from(new Set(requests));
      const forbidden = uniqueRequests.filter((entry) => forbiddenSurfaces.some((pattern) => pattern.test(entry)));
      // A VISIBLE Settings → API/provider/instance surface must never answer the gate's
      // refusal. A role may see a handler-level 4xx for its own data, but 403 from the
      // shared-instance gate on these surfaces is the silent-empty-list bug this criterion
      // guards. (Unrelated tabs — e.g. the voice speaker-model preview — have their own
      // inventory tasks and are not part of this reading.)
      const settingsSurface = /^\/api\/(?:settings|user|diagnostics|remote-access|plugins|browser-use|system)(?:\/|$)/;
      const refused = Object.entries(responses)
        .filter(([key, reading]) => reading.status === 403 && settingsSurface.test(key.slice(key.indexOf(' ') + 1)));
      const gateRefusals = refused.filter(([, reading]) =>
        reading.code === 'SHARED_INSTANCE_FORBIDDEN' || reading.code === 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
      settingsVisibility[session.username] = { tabs, requests: uniqueRequests, forbidden, refused, gateRefusals };
      settingsResponses[session.username] = Object.fromEntries(refused);
      expect(tabs, `${session.username} settings tabs`).toEqual(expectedSettingsTabs[session.username]);
      expect(gateRefusals, `${session.username}: no visible settings surface may be refused by the gate`).toEqual([]);
      if (session.username === 'reader') {
        expect(
          uniqueRequests.filter((entry) => readerForbiddenProvider.test(entry)),
          'Reader must not even request a Writer+ provider surface',
        ).toEqual([]);
      }
      if (session.username === 'owner') {
        for (const [label, needle] of [
          ['OAuth clients', '/api/settings/oauth-clients'],
          ['remote access', '/api/remote-access/'],
          ['browser use', '/api/browser-use/'],
        ] as const) {
          expect(
            uniqueRequests.some((entry) => entry.includes(needle)),
            `the Owner settings surfaces must request ${label}`,
          ).toBe(true);
        }
      } else {
        expect(forbidden, `${session.username} must make no request to a hidden Owner surface`).toEqual([]);
      }
      await session.page.keyboard.press('Escape');
      await session.page.locator('[data-settings-tab]').first().waitFor({ state: 'hidden', timeout: CHILD_READY_TIMEOUT_MS }).catch(() => undefined);
    }
    readings.settingsVisibility = settingsVisibility;
    readings.settingsRefusals = settingsResponses;

    // ---- Settings → API parity: every role's OWN personal surfaces answer a real
    // reading, provider settings are Writer+, and the Owner instance surfaces stay Owner.
    // These are direct server calls through the browser's own cookie jar (the real Vite
    // proxy), so the reading is the API answer the page receives.
    const personalReads: readonly [string, (body: any) => boolean][] = [
      ['/api/settings/access-tokens', (body) => Array.isArray(body?.tokens)],
      ['/api/settings/oauth-tokens', (body) => Array.isArray(body?.tokens)],
      ['/api/settings/credentials?type=github_token', (body) => Array.isArray(body?.credentials)],
      ['/api/settings/notification-preferences', (body) => body?.success === true],
      ['/api/settings/push/vapid-public-key', (body) => body !== null],
      ['/api/settings/mcp-gateway', (body) => body !== null && typeof body?.enabled === 'boolean'],
      ['/api/settings/mcp-audit', (body) => Array.isArray(body?.rows)],
      ['/api/user/preferences', (body) => body !== null],
      ['/api/user/git-config', (body) => body !== null],
    ];
    const settingsParity: Record<string, unknown> = {};
    for (const session of [reader, writer, owner]) {
      const readingsByRole: Record<string, number> = {};
      for (const [pathname, hasRealReading] of personalReads) {
        const reading = await call(session, clientUrl, 'GET', pathname);
        expect(reading.status, `${session.username} GET ${pathname} is personal self-service`).toBe(200);
        expect(hasRealReading(reading.body), `${pathname} must answer a real list/reading for ${session.username}`).toBe(true);
        readingsByRole[`GET ${pathname}`] = reading.status;
      }
      const saved = await call(session, clientUrl, 'PUT', '/api/settings/notification-preferences', { csrf: true, data: {} });
      expect(saved.status, `${session.username} saves only its own notification preferences`).toBe(200);
      readingsByRole['PUT /api/settings/notification-preferences'] = saved.status;
      settingsParity[session.username] = readingsByRole;
    }
    // Provider settings: reads are metadata for every role; a save is Writer+.
    const providerReads: readonly string[] = [
      '/api/settings/codex/model-providers',
      '/api/settings/agy/custom-endpoint',
      '/api/settings/codebuddy/models',
      '/api/settings/inference',
    ];
    for (const session of [reader, writer, owner]) {
      for (const pathname of providerReads) {
        const reading = await call(session, clientUrl, 'GET', pathname);
        expect(reading.status, `${session.username} GET ${pathname} must be a metadata read`).toBe(200);
      }
    }
    const readerSave = await call(reader, clientUrl, 'PUT', '/api/settings/agy/custom-endpoint', { csrf: true, data: {} });
    expectRefused(readerSave, 'Reader provider save');
    const writerSave = await call(writer, clientUrl, 'PUT', '/api/settings/inference', { csrf: true, data: {} });
    expect(writerSave.status, 'a Writer provider save must reach its handler, never the role gate').not.toBe(403);
    settingsParity.readerProviderSave = readerSave.status;
    settingsParity.writerProviderSave = writerSave.status;
    // Instance settings: the Owner reaches each read; Writer and Reader get the capability denial.
    for (const pathname of [
      '/api/diagnostics/features',
      '/api/remote-access/status',
      '/api/settings/cockpit/session-start',
      '/api/browser-use/settings',
    ]) {
      const ownerReading = await call(owner, clientUrl, 'GET', pathname);
      expect(ownerReading.status, `Owner GET ${pathname} must be allowed`).toBe(200);
      for (const session of [writer, reader]) {
        expectRefused(await call(session, clientUrl, 'GET', pathname), `${session.username} GET ${pathname}`);
      }
      settingsParity[`GET ${pathname}`] = ownerReading.status;
    }
    readings.settingsParity = settingsParity;

    // ---- Reader: browse is allowed, every write is refused server-side ----------
    const browse: Record<string, unknown> = {};
    for (const pathname of [
      '/api/projects?skipSynchronization=1',
      '/api/providers/sessions/recent',
      `/api/providers/sessions/${SESSION_ID}/messages`,
      '/api/settings/features',
    ]) {
      const reading = await call(reader, clientUrl, 'GET', pathname);
      expect(reading.status, `Reader GET ${pathname}`).toBe(200);
      browse[pathname] = reading.status;
    }
    // The activity read is a metadata/read operation: it reaches the router and answers
    // its own 404 (no snapshot), rather than the gate's 403.
    const activity = await call(reader, clientUrl, 'GET', `/api/sessions/${SESSION_ID}/activity`);
    expect(activity.status, 'Reader activity read reaches the router').toBe(404);
    expect(activity.body?.error?.code).toBe('SESSION_ACTIVITY_NOT_FOUND');
    browse.activity = activity.status;
    readings.readerBrowse = browse;

    const readerDenials: Record<string, unknown> = {};
    for (const [method, pathname, data] of [
      ['POST', '/api/projects/create-project', { path: '/tmp/mu12-reader-write' }],
      ['DELETE', `/api/projects/${PROJECT_ID}`, undefined],
      ['PUT', `/api/projects/${PROJECT_ID}/session-filter`, { hide: ['^e2e-reader-'] }],
      ['POST', '/api/shared-instance/accounts', { username: 'reader-made', password: 'reader-made-password', role: 'owner' }],
      ['PUT', `/api/file-tree/projects/${PROJECT_ID}/file`, { path: 'x', content: 'y' }],
      ['POST', '/api/plugins/install', {}],
    ] as const) {
      const reading = await call(reader, clientUrl, method, pathname, { csrf: true, data });
      expectRefused(reading, `Reader ${method} ${pathname}`);
      readerDenials[`${method} ${pathname}`] = { status: reading.status, code: reading.body?.error?.code };
    }
    readings.readerDenials = readerDenials;
    // No side effect: the only project is still the seeded one, unchanged.
    const afterReaderWrites = await call(reader, clientUrl, 'GET', '/api/projects?skipSynchronization=1');
    expect(afterReaderWrites.status).toBe(200);
    expect(Array.isArray(afterReaderWrites.body), 'projects list stays an array').toBe(true);
    expect(afterReaderWrites.body.length, 'Reader writes created no project').toBe(1);

    // Reader WebSocket: a write frame is refused, a read subscription is not.
    await openSocket(reader.page, serverPort);
    await sendFrame(reader.page, { type: 'chat.send', sessionId: SESSION_ID, content: 'reader-write' });
    readings.readerWsWrite = await waitForDenial(reader.page, 'chat.send');
    await sendFrame(reader.page, { type: 'chat.subscribe', sessionId: SESSION_ID });
    await expectNoDenial(reader.page, 'chat.subscribe');
    await sendFrame(reader.page, { type: 'chat.permission-response', requestId: 'reader-approval', allow: true });
    readings.readerWsApproval = await waitForDenial(reader.page, 'chat.permission-response');

    // ---- Writer: the shipped project write still lands ---------------------------
    const writerWrite = await call(writer, clientUrl, 'PUT', `/api/projects/${PROJECT_ID}/session-filter`, {
      csrf: true,
      data: { hide: ['^e2e-writer-'] },
    });
    expect(writerWrite.status, 'Writer keeps the shipped session-filter write').toBe(200);
    expect(writerWrite.body?.data?.sessionFilter).toEqual({ hide: ['^e2e-writer-'] });
    const writerAccountWrite = await call(writer, clientUrl, 'POST', '/api/shared-instance/accounts', {
      csrf: true,
      data: { username: 'writer-made', password: 'writer-made-password', role: 'owner' },
    });
    expectRefused(writerAccountWrite, 'Writer account creation');
    readings.writer = {
      sessionFilter: writerWrite.status,
      accountCreate: { status: writerAccountWrite.status, code: writerAccountWrite.body?.error?.code },
    };

    // Writer approval decisions are the duplicate the ledger must collapse. Both frames
    // leave the page in ONE evaluate tick, so the wire carries them back-to-back and the
    // ledger's synchronous reservation — not handler latency — is what must de-duplicate.
    await openSocket(writer.page, serverPort);
    const approvalFrame = { type: 'chat.permission-response', requestId: APPROVAL_REQUEST_ID, idempotencyKey: APPROVAL_REQUEST_ID, allow: true };
    await writer.page.evaluate((payload) => {
      const socket = (window as unknown as { __mu12Socket: { socket: WebSocket } }).__mu12Socket.socket;
      socket.send(JSON.stringify(payload));
      socket.send(JSON.stringify(payload));
    }, approvalFrame);
    await expectNoDenial(writer.page, 'chat.permission-response');

    // ---- Owner: accounts, token binding, immediate revocation -------------------
    const accountsReading = await call(owner, clientUrl, 'GET', '/api/shared-instance/accounts', { csrf: true });
    expect(accountsReading.status, 'Owner lists accounts').toBe(200);
    const accounts = accountsReading.body?.accounts as { id: number; username: string; role: string }[];
    expect(accounts.map((account) => account.username).sort()).toEqual(['owner', 'reader', 'writer']);
    const idOf = (username: string): number => {
      const account = accounts.find((entry) => entry.username === username);
      if (account === undefined) throw new Error(`account "${username}" is missing from the Owner listing`);
      return account.id;
    };
    const writerId = idOf('writer');

    // ---- Password change: self-service, Owner reset, next-request revocation ----
    // The three browser contexts meet the REAL Settings surfaces; every verdict below
    // is the server's status/code, and the stale-cookie readings come from a second
    // real Reader context signed in before the change.
    const password: Record<string, unknown> = {};

    // The reset route is Owner-only at the gate: the UI hides it, but a direct POST
    // from either browser role is refused 403 before the handler.
    const readerResetAttempt = await call(reader, clientUrl, 'POST', `/api/shared-instance/accounts/${writerId}/password`, {
      csrf: true,
      data: { newPassword: 'reader-reset-attempt' },
    });
    expectRefused(readerResetAttempt, 'Reader resetting another account');
    const writerResetAttempt = await call(writer, clientUrl, 'POST', `/api/shared-instance/accounts/${idOf('reader')}/password`, {
      csrf: true,
      data: { newPassword: 'writer-reset-attempt' },
    });
    expectRefused(writerResetAttempt, 'Writer resetting another account');

    // Reader: Settings → Account, wrong current password first (400, still signed in),
    // then the real change (200). The reader's Settings sidebar keeps only Reader tabs.
    await openSettingsTab(reader, 'account');
    const readerTabs = await reader.page.locator('[data-settings-tab]').evaluateAll((elements) =>
      elements
        .filter((element) => (element as HTMLElement).offsetParent !== null)
        .map((element) => element.getAttribute('data-settings-tab')),
    );
    expect(readerTabs, 'Reader keeps the Account tab').toContain('account');
    expect(readerTabs, 'Reader has no Users & Roles tab').not.toContain('sharedInstanceUsers');

    const wrongCurrent = await submitPasswordForm(reader.page, 'definitely-wrong-current', NEW_READER_PASSWORD);
    expect(wrongCurrent.status, 'a wrong current password is 400, not 401').toBe(400);
    expect(wrongCurrent.body?.error?.code).toBe('SHARED_INSTANCE_PASSWORD_CURRENT_INVALID');
    await expect(reader.page.getByTestId('account-error')).toHaveAttribute('data-code', 'invalidCurrent');
    const afterWrongCurrent = await call(reader, clientUrl, 'GET', '/api/shared-instance/session');
    expect(afterWrongCurrent.status, 'a wrong current password does not sign the Reader out').toBe(200);

    const readerChanged = await submitPasswordForm(reader.page, PASSWORD, NEW_READER_PASSWORD);
    expect(readerChanged.status, 'Reader changes their own password').toBe(200);
    expect(readerChanged.body?.success).toBe(true);
    expect(readerChanged.body?.role).toBe('reader');
    await expect(reader.page.getByTestId('account-success')).toBeVisible();
    reader.csrf = await waitForCsrfChange(reader.page, reader.csrf);
    const afterReaderChange = await call(reader, clientUrl, 'GET', '/api/shared-instance/session');
    expect(afterReaderChange.status, 'the re-signed Reader browser stays signed in').toBe(200);

    const oldReaderLogin = await loginReading(serverUrl, 'reader', PASSWORD);
    expect(oldReaderLogin.status, 'the old Reader password is refused').toBe(401);
    const newReaderLogin = await loginReading(serverUrl, 'reader', NEW_READER_PASSWORD);
    expect(newReaderLogin.status, 'the new Reader password logs in').toBe(200);
    expect(newReaderLogin.setCookie, 'the successful login sets the shared cookie').toContain('cp_shared_session=');
    const readerOtherAfter = await call(readerOther, clientUrl, 'GET', '/api/projects?skipSynchronization=1');
    expect(readerOtherAfter.status, 'another Reader context is refused on its next request').toBe(401);
    password.readerSelf = {
      wrongCurrent: wrongCurrent.status,
      afterWrongCurrent: afterWrongCurrent.status,
      changed: readerChanged.status,
      afterChange: afterReaderChange.status,
      oldPasswordLogin: oldReaderLogin.status,
      newPasswordLogin: newReaderLogin.status,
      otherContextNextRequest: readerOtherAfter.status,
      readerTabs,
    };

    // Owner resets Writer through Users & Roles. The target's next request is 401 and
    // its live socket is closed by the revocation fan-out; the new password logs in.
    const writerReset = await resetPasswordThroughUi(owner, writerId, NEW_WRITER_PASSWORD);
    expect(writerReset.status, 'Owner resets the Writer password').toBe(200);
    expect(writerReset.body?.success).toBe(true);
    const writerOldCookie = await call(writer, clientUrl, 'GET', '/api/projects?skipSynchronization=1');
    expect(writerOldCookie.status, 'the reset Writer cookie is refused on its next request').toBe(401);
    const writerSocketAfterReset = await waitForSocketClose(writer.page);
    expect(writerSocketAfterReset.code, 'the reset Writer live socket is closed').toBe(4001);
    const oldWriterLogin = await loginReading(serverUrl, 'writer', PASSWORD);
    expect(oldWriterLogin.status, 'the old Writer password is refused').toBe(401);
    const newWriterLogin = await loginReading(serverUrl, 'writer', NEW_WRITER_PASSWORD);
    expect(newWriterLogin.status, 'the new Writer password logs in').toBe(200);

    // Restore a live Writer session for the demotion readings below.
    writer = await loginThroughUi(writerContext, clientUrl, 'writer', NEW_WRITER_PASSWORD);
    password.ownerReset = {
      reset: writerReset.status,
      oldCookieNextRequest: writerOldCookie.status,
      liveSocketClose: writerSocketAfterReset,
      oldPasswordLogin: oldWriterLogin.status,
      newPasswordLogin: newWriterLogin.status,
    };

    // Shared mode does not mount the single-user change route at all.
    const singleUserPassword = await call(owner, clientUrl, 'POST', '/api/auth/password', {
      data: { currentPassword: PASSWORD, newPassword: 'not-used-in-shared-mode' },
    });
    expect(singleUserPassword.status, 'the single-user password route is unavailable in shared mode').toBe(404);
    password.singleUserRouteInSharedMode = { status: singleUserPassword.status };
    readings.passwordChange = password;

    // A CLI token is bound to Writer: it works WITHOUT a cookie, and revocation is next-request.
    // (Run AFTER the demotion/socket readings: MU-03's revocation closes every live connection
    // held by the user, this spec's Writer socket included.)

    // Owner account management: create, re-role and disable a temporary account.
    const created = await call(owner, clientUrl, 'POST', '/api/shared-instance/accounts', {
      csrf: true,
      data: { username: 'mu12-temp', password: 'mu12-temp-password', role: 'reader' },
    });
    expect(created.status, 'Owner creates an account').toBe(201);
    const tempId: number = created.body?.account?.id;
    const reroled = await call(owner, clientUrl, 'PATCH', `/api/shared-instance/accounts/${tempId}/role`, { csrf: true, data: { role: 'writer' } });
    expect(reroled.status, 'Owner changes a role').toBe(200);
    const disabledTemp = await call(owner, clientUrl, 'POST', `/api/shared-instance/accounts/${tempId}/status`, { csrf: true, data: { status: 'disabled' } });
    expect(disabledTemp.status, 'Owner disables an account').toBe(200);

    // Revocation is immediate on the ALREADY-SIGNED-IN Reader: next request 401, live socket closed.
    const disabledReader = await call(owner, clientUrl, 'POST', `/api/shared-instance/accounts/${idOf('reader')}/status`, { csrf: true, data: { status: 'disabled' } });
    expect(disabledReader.status, 'Owner disables Reader').toBe(200);
    const readerAfterDisable = await call(reader, clientUrl, 'GET', '/api/projects');
    expect(readerAfterDisable.status, 'the disabled Reader cookie is refused on its next request').toBe(401);
    const readerClose = await waitForSocketClose(reader.page);
    expect(readerClose.code, 'disable closes the live Reader socket').toBe(4001);

    // Downgrade takes effect immediately: the live Writer socket is closed (revocation
    // fan-out covers role changes), and a NEW socket bound as Reader is refused the
    // approval frame while REST browse still works. The Writer re-signed in after the
    // Owner reset, so open its socket again for the demotion reading.
    await openSocket(writer.page, serverPort);
    const demoted = await call(owner, clientUrl, 'PATCH', `/api/shared-instance/accounts/${idOf('writer')}/role`, { csrf: true, data: { role: 'reader' } });
    expect(demoted.status, 'Owner demotes Writer to Reader').toBe(200);
    const writerClose = await waitForSocketClose(writer.page);
    expect(writerClose.code, 'a role change closes the live Writer socket').toBe(4001);
    const writerAfterDemote = await call(writer, clientUrl, 'PUT', `/api/projects/${PROJECT_ID}/session-filter`, { csrf: true, data: { hide: ['^after-demote-'] } });
    expectRefused(writerAfterDemote, 'the demoted Writer write');
    const writerReadAfterDemote = await call(writer, clientUrl, 'GET', '/api/projects?skipSynchronization=1');
    expect(writerReadAfterDemote.status, 'a demoted Writer keeps Reader browse').toBe(200);
    await openSocket(writer.page, serverPort);
    await sendFrame(writer.page, { type: 'chat.permission-response', requestId: 'after-demote', allow: true });
    readings.writerAfterDemote = { writeStatus: writerAfterDemote.status, readStatus: writerReadAfterDemote.status, socketClose: writerClose, wsDenial: await waitForDenial(writer.page, 'chat.permission-response') };
    readings.owner = { created: created.status, reroled: reroled.status, disabledTemp: disabledTemp.status, disabledReader: disabledReader.status, readerNext: readerAfterDisable.status, readerSocket: readerClose, demoted: demoted.status };

    // Token binding + revocation last: revocation closes every live connection the account holds,
    // so the Writer socket's demotion reading above must come first.
    const minted = await call(owner, clientUrl, 'POST', '/api/shared-instance/tokens', {
      csrf: true,
      data: { userId: idOf('writer'), kind: 'cli' },
    });
    expect(minted.status, 'Owner mints a token for the (now Reader) account').toBe(201);
    const token: string = minted.body?.token;
    expect(typeof token).toBe('string');
    const bearerContext = await playwrightRequest.newContext();
    try {
      const bearerHeaders = { authorization: `Bearer ${token}` };
      const allowed = await readHttp(await bearerContext.get(`${serverUrl}/api/projects?skipSynchronization=1`, { headers: bearerHeaders, failOnStatusCode: false }));
      expect(allowed.status, 'a live bearer token reads without a cookie').toBe(200);
      const revoked = await call(owner, clientUrl, 'DELETE', `/api/shared-instance/tokens/${minted.body.tokenId}`, { csrf: true });
      expect(revoked.status, 'Owner revokes the token').toBe(200);
      const refused = await readHttp(await bearerContext.get(`${serverUrl}/api/projects`, { headers: bearerHeaders, failOnStatusCode: false }));
      expect(refused.status, 'the revoked bearer token is refused on its next use').toBe(401);
      readings.token = { mint: minted.status, beforeRevoke: allowed.status, revoke: revoked.status, afterRevoke: refused.status };
    } finally {
      await bearerContext.dispose();
    }

    // ---- Audit: ONE append-only ledger row, attributed, from committed bytes -----
    const audit = new Database(dbPath, { readonly: true });
    const rows = audit.prepare(
      'SELECT actor_user_id, actor_role, capability, surface, operation, target, decision, result, idempotency_key '
      + 'FROM shared_instance_approval_ledger WHERE target = ?',
    ).all(APPROVAL_REQUEST_ID) as Array<Record<string, unknown>>;
    const persistedFilter = audit.prepare('SELECT session_filter FROM projects WHERE project_id = ?').get(PROJECT_ID) as { session_filter: string | null };
    const accountCount = (audit.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count;
    audit.close();
    expect(rows.length, 'two identical approval submissions create exactly one ledger row').toBe(1);
    expect(rows[0]).toMatchObject({
      actor_role: 'writer',
      capability: 'message.write',
      surface: 'ws',
      operation: 'approvals.decide.ws',
      decision: 'allow',
      result: 'applied',
      idempotency_key: APPROVAL_REQUEST_ID,
    });
    expect(persistedFilter.session_filter, 'the Writer session-filter really landed in the database').toBe(JSON.stringify({ hide: ['^e2e-writer-'] }));
    expect(accountCount, 'Reader/Writer account writes created nothing (3 provisioned + 1 Owner-created)').toBe(4);
    readings.audit = { approvalSubmission: 'two identical chat.permission-response frames in one evaluate tick', approvalRows: rows, persistedFilter, accountCount };
    readings.ok = true;
    console.log(`__MU12_EVIDENCE__${JSON.stringify(readings)}`);
  } catch (error) {
    readings.ok = false;
    readings.failure = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    readings.serverLogTail = logs.server.split('\n').slice(-40);
    readings.viteLogTail = logs.vite.split('\n').slice(-20);
    console.log(`__MU12_EVIDENCE__${JSON.stringify(readings)}`);
    throw error;
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    killGroup(vite);
    killGroup(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

/**
 * AC4's single-user browser reading: an install with NO access provider renders the
 * unchanged settings dialog — the FULL registry tab list and no role notice/role
 * layout. The account is created through the shipped register API and onboarding is
 * committed, so the run reads the real app shell rather than the first-run wizard.
 */
test('single-user settings show the full tab list and no role notice', async ({ browser }) => {
  test.setTimeout(180_000);
  const dataDir = fs.mkdtempSync(path.join(process.env.QUAY_E2E_DATA_DIR ?? os.tmpdir(), 'single-user-settings-'));
  const dbPath = path.join(dataDir, 'auth.db');
  const serverPort = await privatePort();
  const clientPort = await privatePort();
  const serverUrl = `http://127.0.0.1:${serverPort}`;
  const clientUrl = `http://127.0.0.1:${clientPort}`;
  const readings: Record<string, unknown> = { mode: 'single-user', buildSha: buildSha(), serverUrl, clientUrl };
  let server: ChildProcess | undefined;
  let vite: ChildProcess | undefined;
  const contexts: BrowserContext[] = [];

  try {
    fs.mkdirSync(path.join(dataDir, 'home'), { recursive: true });

    const serverLog: string[] = [];
    server = spawn(process.execPath, [TSX_CLI, '--tsconfig', 'server/tsconfig.json', 'server/index.ts'], {
      cwd: REPO_ROOT,
      env: childEnv(dataDir, {
        DATABASE_PATH: dbPath,
        HOST: '127.0.0.1',
        SERVER_PORT: String(serverPort),
        JWT_SECRET: 'single-user-e2e-jwt-secret',
        // This arm is the escape hatch: pin it explicitly instead of relying on the UNSET
        // default, which ADR-008 §1 flips to multi-user. The fixture below registers through
        // the legacy route, which a multi-user child does not mount.
        SHARED_INSTANCE: '0',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    server.stdout?.on('data', (chunk) => serverLog.push(String(chunk)));
    server.stderr?.on('data', (chunk) => serverLog.push(String(chunk)));
    await waitForHttp(`${serverUrl}/health`, () => serverLog.join(''));

    // Create the one single-user account and commit onboarding through the shipped API.
    const apiContext = await playwrightRequest.newContext();
    let token = '';
    try {
      const registered = await apiContext.post(`${serverUrl}/api/auth/register`, {
        data: { username: 'localuser', password: 'single-user-password' },
        failOnStatusCode: false,
      });
      const registeredBody = await registered.json();
      expect(registered.status(), `register single-user account: ${JSON.stringify(registeredBody)}`).toBe(200);
      token = String(registeredBody?.token ?? '');
      expect(token.length, 'register returns an auth token').toBeGreaterThan(20);
      const onboarding = await apiContext.post(`${serverUrl}/api/user/complete-onboarding`, {
        headers: { authorization: `Bearer ${token}` },
        failOnStatusCode: false,
      });
      expect(onboarding.status(), 'onboarding is committed').toBe(200);
    } finally {
      await apiContext.dispose();
    }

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

    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await page.goto(clientUrl, { waitUntil: 'domcontentloaded' });
    await page.evaluate((value) => localStorage.setItem('auth-token', value), token);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const settingsButton = page.locator('[data-testid="open-settings"]:visible');
    await settingsButton.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
    await settingsButton.click();
    await page.locator('[data-settings-tab]:visible').first().waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
    await page.waitForTimeout(500);

    const tabs = await page.locator('[data-settings-tab]').evaluateAll((elements) =>
      elements
        .filter((element) => (element as HTMLElement).offsetParent !== null)
        .map((element) => element.getAttribute('data-settings-tab') ?? ''),
    );
    expect(tabs, 'single-user shows the registry minus the shared-instance-only Users & Roles tab').toEqual([
      'agents', 'inference', 'voice', 'cockpit', 'appearance', 'thisDevice', 'notifications',
      'account', 'git', 'api', 'remoteAccess', 'browser', 'tasks',
      'plugins', 'about', 'diagnostics',
    ]);
    const readerNotice = await page.locator('[data-settings-reader-layout]').count();
    const roleLayout = await page.locator('[data-settings-role-layout]').count();
    const forbiddenNotice = await page.locator('[data-testid="shared-instance-users-forbidden"]').count();
    expect(readerNotice, 'single-user draws no reader notice').toBe(0);
    expect(roleLayout, 'single-user draws no role layout').toBe(0);
    expect(forbiddenNotice, 'single-user never opens the shared-instance Owner surface').toBe(0);
    readings.singleUserSettings = { tabs, readerNotice, roleLayout, forbiddenNotice };
    console.log(`__SINGLE_USER_SETTINGS_EVIDENCE__${JSON.stringify(readings)}`);
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    killGroup(vite);
    killGroup(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
