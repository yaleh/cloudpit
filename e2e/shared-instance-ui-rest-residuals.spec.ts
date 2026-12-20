/**
 * gap-shared-instance-ui-rest-routes-observed-denials: real-browser acceptance.
 *
 * The shipped shared-instance server logged `[shared-instance] route-unclassified` for
 * five shapes its own web client had always used: `GET /api/taskmaster/mcp-status`,
 * `GET /api/taskmaster/tasks/:projectId`, `GET`/`PUT /api/settings/notification-preferences`
 * and `DELETE /api/user/drafts`. This spec boots the SHIPPED server composition with
 * `SHARED_INSTANCE=1` over a throwaway SQLite database, serves the SHIPPED client through
 * Vite, and drives the requests from four REAL Chromium contexts (Owner, Reader, two
 * Writers) that signed in through the shipped login form. Nothing about authorization is
 * stubbed: every reading below is the server's HTTP status + error code, plus the tree's
 * build SHA.
 *
 * What the readings prove:
 *
 *  · none of the five observed calls answers `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`: the
 *    reads reach their handlers for every role, the notification-preference save and the
 *    draft delete reach their handlers for Writer/Owner and are refused 403
 *    `SHARED_INSTANCE_FORBIDDEN` for a Reader;
 *  · notification preferences and drafts are per-user: a second Writer cannot read the
 *    first Writer's saved switches or draft scope, and the first still reads its own;
 *  · an unlisted shape beside each touched mount (`GET /api/taskmaster/tasks`,
 *    `GET /api/settings/notification-preferences/extra`) still reaches the mount's
 *    default-deny row and answers `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.
 *
 * One file spawns its own stack (server + Vite) on kernel-assigned private ports, so it is
 * self-sufficient and coexists with the config's own webServer pair.
 */

import { spawn, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';

const REPO_ROOT = process.cwd();
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const VITE_BIN = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const PROVISION_SCRIPT = path.join(REPO_ROOT, 'scripts', 'shared-instance', 'provision-accounts.mjs');

const PASSWORD = 'ui-rest-residuals-password';
const CHILD_READY_TIMEOUT_MS = 120_000;
/** The shipped user router's draft scope (a session id or `project:<id>`). */
const RESIDUAL_DRAFT_SCOPE = 'ui-rest-residuals-scope';
const ISOLATION_DRAFT_SCOPE = 'ui-rest-isolation-scope';

type Role = 'owner' | 'writer-a' | 'writer-b' | 'reader';

/** One request's server answer, as the spec reads it back from the page. */
type ShapeReading = {
  method: string;
  path: string;
  status: number;
  code: string | null;
  body: string;
};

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

/** Signs one real browser context in through the shipped shared-instance login form. */
async function signIn(browser: Browser, clientUrl: string, username: Role): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(clientUrl, { waitUntil: 'domcontentloaded' });
  const form = page.getByTestId('shared-instance-login-form');
  await form.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(PASSWORD);
  const answered = page.waitForResponse(
    (response) => response.url().includes('/api/shared-instance/login')
      && response.request().method() === 'POST',
    { timeout: CHILD_READY_TIMEOUT_MS },
  );
  await form.locator('button[type="submit"]').click();
  expect((await answered).status(), `${username} signs in through the real form`).toBe(200);
  // The ONE request path's CSRF token lives in this tab's sessionStorage; a missing
  // value would make every unsafe call a 403 CSRF refusal rather than a gate reading.
  await page.waitForFunction(() => sessionStorage.getItem('shared-instance-csrf') !== null, undefined, {
    timeout: CHILD_READY_TIMEOUT_MS,
  });
  return { context, page };
}

/**
 * Drives the five observed UI shapes plus two default-deny controls from INSIDE the page,
 * with the same cookie + `x-csrf-token` headers the shipped request helper sends.
 */
async function sampleUiShapes(page: Page): Promise<Record<string, ShapeReading>> {
  return page.evaluate(async () => {
    const csrf = sessionStorage.getItem('shared-instance-csrf');
    const call = async (method: string, requestPath: string, body?: unknown) => {
      const response = await fetch(requestPath, {
        method,
        credentials: 'include',
        headers: {
          'content-type': 'application/json',
          ...(csrf === null ? {} : { 'x-csrf-token': csrf }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let code: string | null = null;
      try {
        const parsed = JSON.parse(text) as { error?: { code?: string } };
        code = parsed?.error?.code ?? null;
      } catch {
        code = null;
      }
      return { method, path: requestPath, status: response.status, code, body: text.slice(0, 400) };
    };

    return {
      mcpStatus: await call('GET', '/api/taskmaster/mcp-status'),
      taskList: await call('GET', '/api/taskmaster/tasks/999999'),
      notificationRead: await call('GET', '/api/settings/notification-preferences'),
      notificationWrite: await call('PUT', '/api/settings/notification-preferences', {
        channels: { sound: true, desktop: false },
      }),
      draftDelete: await call('DELETE', '/api/user/drafts', { scope: 'ui-rest-residuals-scope' }),
      controlTaskList: await call('GET', '/api/taskmaster/tasks'),
      controlSettingsPath: await call('GET', '/api/settings/notification-preferences/extra'),
    };
  });
}

/** Runs one page call and returns its parsed reading. */
async function readJson(page: Page, method: string, requestPath: string, body?: unknown): Promise<ShapeReading & { json: unknown }> {
  return page.evaluate(async ({ method: callMethod, requestPath: callPath, body: callBody }) => {
    const csrf = sessionStorage.getItem('shared-instance-csrf');
    const response = await fetch(callPath, {
      method: callMethod,
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        ...(csrf === null ? {} : { 'x-csrf-token': csrf }),
      },
      ...(callBody === undefined ? {} : { body: JSON.stringify(callBody) }),
    });
    const text = await response.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { json = null; }
    const code = (json as { error?: { code?: string } } | null)?.error?.code ?? null;
    return { method: callMethod, path: callPath, status: response.status, code, body: text.slice(0, 400), json };
  }, { method, requestPath, body });
}

test('the five observed shared-instance UI REST shapes are handled without UNCLASSIFIED', async ({ browser }) => {
  test.setTimeout(240_000);
  const dataDir = fs.mkdtempSync(path.join(process.env.QUAY_E2E_DATA_DIR ?? os.tmpdir(), 'ui-rest-residuals-'));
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
    runner: 'playwright chromium, four real browser contexts (owner, writer-a, writer-b, reader)',
    buildSha: buildSha(),
    serverUrl,
    clientUrl,
  };
  const sessions: Partial<Record<Role, { context: BrowserContext; page: Page }>> = {};

  try {
    fs.mkdirSync(path.join(dataDir, 'home'), { recursive: true });

    // 1. Provision the four local accounts through the SHIPPED account service.
    const provision = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [
          PROVISION_SCRIPT,
          '--database', dbPath,
          '--password', PASSWORD,
          '--account', 'owner:owner',
          '--account', 'writer:writer-a',
          '--account', 'writer:writer-b',
          '--account', 'reader:reader',
        ],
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
        JWT_SECRET: 'ui-rest-residuals-jwt-secret',
        SHARED_INSTANCE_SESSION_SECRET: 'ui-rest-residuals-session-secret',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    server.stdout?.on('data', (chunk) => serverLog.push(String(chunk)));
    server.stderr?.on('data', (chunk) => serverLog.push(String(chunk)));
    await waitForHttp(`${serverUrl}/health`, () => serverLog.join(''));

    // 3. Boot one Vite client whose /api proxy points at THAT server.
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

    // 4. Four real sessions sign in through the shipped form.
    for (const role of ['owner', 'writer-a', 'writer-b', 'reader'] as const) {
      sessions[role] = await signIn(browser, clientUrl, role);
    }

    // 5. For every role, the five observed calls must be HANDLED — never the gate's
    //    UNCLASSIFIED refusal. The two unlisted controls must still be refused by it.
    const perRole: Record<string, unknown> = {};
    for (const role of ['owner', 'writer-a', 'writer-b', 'reader'] as const) {
      const shapes = await sampleUiShapes(sessions[role]!.page);
      const observedNames = ['mcpStatus', 'taskList', 'notificationRead', 'notificationWrite', 'draftDelete'] as const;
      for (const name of observedNames) {
        const reading = shapes[name];
        expect(reading.code, `${role} ${reading.method} ${reading.path} must not be UNCLASSIFIED (${name})`)
          .not.toBe('SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
      }

      expect(shapes.mcpStatus.status, `${role}: TaskMaster MCP status read`).toBe(200);
      // The probe project id does not exist, so the REAL handler answers its own 404 —
      // proof it ran, versus the gate's path-independent 403 UNCLASSIFIED.
      expect(shapes.taskList.status, `${role}: TaskMaster task list reached the handler`).toBe(404);
      expect(shapes.taskList.body).toContain('Project not found');
      expect(shapes.notificationRead.status, `${role}: own notification preferences read`).toBe(200);

      const writes = [['notificationWrite', shapes.notificationWrite], ['draftDelete', shapes.draftDelete]] as const;
      for (const [name, reading] of writes) {
        if (role === 'reader') {
          expect(reading.status, `Reader ${reading.method} ${reading.path} must be refused`).toBe(403);
          expect(reading.code, `Reader ${name} must be a capability denial`).toBe('SHARED_INSTANCE_FORBIDDEN');
        } else {
          expect(reading.status, `${role} ${reading.method} ${reading.path} must be handled`).toBe(200);
        }
      }

      // Default-deny controls: both are unlisted beside the touched mounts for every role.
      for (const control of [shapes.controlTaskList, shapes.controlSettingsPath]) {
        expect(control.status, `${role} ${control.method} ${control.path} must stay denied`).toBe(403);
        expect(control.code, `${role} ${control.method} ${control.path} must reach default-deny`)
          .toBe('SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
      }

      perRole[role] = shapes;
    }

    // 6. Per-user isolation against the REAL Settings/User routers and SQLite stores:
    //    writer-a saves its own switches + draft; writer-b cannot read either.
    const writerA = sessions['writer-a']!.page;
    const writerB = sessions['writer-b']!.page;
    const savedPreferences = await readJson(writerA, 'PUT', '/api/settings/notification-preferences', {
      channels: { sound: false, desktop: false },
      events: { actionRequired: false, stop: true, error: true },
    });
    expect(savedPreferences.status, 'writer-a saves its own notification preferences').toBe(200);
    const savedDraft = await readJson(writerA, 'PUT', '/api/user/drafts', {
      scope: ISOLATION_DRAFT_SCOPE,
      text: 'writer-a-only',
    });
    expect(savedDraft.status, 'writer-a saves its own draft').toBe(200);

    const ownPreferences = await readJson(writerA, 'GET', '/api/settings/notification-preferences');
    const ownDrafts = await readJson(writerA, 'GET', '/api/user/drafts');
    const otherPreferences = await readJson(writerB, 'GET', '/api/settings/notification-preferences');
    const otherDrafts = await readJson(writerB, 'GET', '/api/user/drafts');

    const ownPrefs = (ownPreferences.json as { preferences?: { channels?: { sound?: boolean }; events?: { actionRequired?: boolean } } }).preferences;
    const otherPrefs = (otherPreferences.json as { preferences?: { channels?: { sound?: boolean }; events?: { actionRequired?: boolean } } }).preferences;
    const ownDraftRows = (ownDrafts.json as { drafts?: { scope: string; text: string }[] }).drafts ?? [];
    const otherDraftRows = (otherDrafts.json as { drafts?: { scope: string; text: string }[] }).drafts ?? [];

    expect(ownPrefs?.channels?.sound, "writer-a reads back its OWN saved switch").toBe(false);
    expect(ownPrefs?.events?.actionRequired).toBe(false);
    expect(otherPrefs?.channels?.sound, "writer-b must not see writer-a's saved switch").not.toBe(false);
    expect(otherPrefs?.events?.actionRequired).not.toBe(false);
    expect(
      ownDraftRows.some((row) => row.scope === ISOLATION_DRAFT_SCOPE && row.text === 'writer-a-only'),
      "writer-a reads back its OWN draft",
    ).toBe(true);
    expect(
      otherDraftRows.some((row) => row.scope === ISOLATION_DRAFT_SCOPE),
      "writer-b must not see writer-a's draft",
    ).toBe(false);

    readings.perRole = perRole;
    readings.isolation = {
      ownPreferences: ownPrefs,
      otherPreferences: otherPrefs,
      ownDraftScopes: ownDraftRows.map((row) => row.scope),
      otherDraftScopes: otherDraftRows.map((row) => row.scope),
      savedPreferenceStatus: savedPreferences.status,
      savedDraftStatus: savedDraft.status,
    };
    readings.ok = true;
    console.log(`__UI_REST_RESIDUALS_EVIDENCE__${JSON.stringify(readings)}`);
  } catch (error) {
    readings.ok = false;
    readings.failure = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    readings.serverLogTail = logs.server.split('\n').slice(-40);
    readings.viteLogTail = logs.vite.split('\n').slice(-20);
    console.log(`__UI_REST_RESIDUALS_EVIDENCE__${JSON.stringify(readings)}`);
    throw error;
  } finally {
    for (const session of Object.values(sessions)) {
      await session?.context.close().catch(() => undefined);
    }
    killGroup(vite);
    killGroup(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
