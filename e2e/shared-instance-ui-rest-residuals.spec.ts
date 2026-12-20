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
 *    reads reach their handlers for every role, the notification-preference save is
 *    self-service for every role (Settings parity), the draft delete reaches its handler
 *    for Writer/Owner and is refused 403 `SHARED_INSTANCE_FORBIDDEN` for a Reader;
 *  · notification preferences and drafts are per-user: a second Writer cannot read the
 *    first Writer's saved switches or draft scope, and the first still reads its own;
 *  · an unlisted shape beside each touched mount (`GET /api/taskmaster/tasks`,
 *    `GET /api/settings/notification-preferences/extra`) still reaches the mount's
 *    default-deny row and answers `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`;
 *  · the write-scope step-up binds the session user: a Writer posting the Owner's
 *    username + valid password is refused 401 with no code, while the same body
 *    with the Writer's own password succeeds (the body field is ignored).
 *
 * One file spawns its own stack (server + Vite) on kernel-assigned private ports, so it is
 * self-sufficient and coexists with the config's own webServer pair.
 */

import { spawn, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import Database from 'better-sqlite3';

const REPO_ROOT = process.cwd();
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const VITE_BIN = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const PROVISION_SCRIPT = path.join(REPO_ROOT, 'scripts', 'shared-instance', 'provision-accounts.mjs');

const PASSWORD = 'ui-rest-residuals-password';
/**
 * The Owner's password deliberately DIFFERS from every other account's: the
 * cross-account step-up leg must submit an otherwise-valid credential that is
 * not the session user's, which is only discriminable when the passwords differ.
 */
const OWNER_PASSWORD = 'ui-rest-residuals-owner-password';
/** The state-changing scope this run ticks for the write-consent leg; the 3.0 wire spelling. */
const WRITE_SCOPE = 'cloudpit:navigate';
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
async function signIn(
  browser: Browser,
  clientUrl: string,
  username: Role,
  password: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(clientUrl, { waitUntil: 'domcontentloaded' });
  const form = page.getByTestId('shared-instance-login-form');
  await form.waitFor({ state: 'visible', timeout: CHILD_READY_TIMEOUT_MS });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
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

/**
 * Drives the app-UI parity shapes (gap-shared-instance-app-ui-rest-parity) from inside
 * the page: the architecture search POST read, the cockpit card actions, a git commit,
 * the worktree list, the observation wall, the cockpit card projection, a plugin
 * manifest and the browser-use status/sessions reads. Handler-level 4xx is expected
 * (the probe ids do not exist); the readings assert the GATE's disposition.
 */
async function sampleAppUiShapes(page: Page): Promise<Record<string, ShapeReading>> {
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
      architectureSearch: await call('POST', '/api/architecture/search', { projectId: '999999', query: 'ab' }),
      cockpitConfirm: await call('POST', '/api/cockpit/cards/confirm', { cardId: 'probe', revision: 1, optionId: 'probe' }),
      cockpitDismiss: await call('POST', '/api/cockpit/cards/dismiss', { cardId: 'probe', revision: 1 }),
      gitCommit: await call('POST', '/api/git/commit', { project: '999999', message: 'probe' }),
      worktreesList: await call('GET', '/api/worktrees?project=999999'),
      observationWall: await call('GET', '/api/observation/wall'),
      cockpitCards: await call('GET', '/api/cockpit/cards'),
      pluginManifest: await call('GET', '/api/plugins/probe/manifest'),
      browserStatus: await call('GET', '/api/browser-use/status'),
      browserSessions: await call('GET', '/api/browser-use/sessions'),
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
  let callbackServer: http.Server | undefined;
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
    //    The Owner gets a DIFFERENT password so the cross-account step-up leg can
    //    submit an otherwise-valid credential that is not the Writer's own.
    const provision = (
      password: string,
      accounts: string[],
    ): Promise<{ status: number | null; stdout: string; stderr: string }> =>
      new Promise((resolve) => {
        const child = spawn(
          process.execPath,
          [
            PROVISION_SCRIPT,
            '--database', dbPath,
            '--password', password,
            ...accounts.flatMap((account) => ['--account', account]),
          ],
          { cwd: REPO_ROOT, env: childEnv(dataDir, {}), stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => { stdout += String(chunk); });
        child.stderr.on('data', (chunk) => { stderr += String(chunk); });
        child.once('close', (status) => resolve({ status, stdout, stderr }));
      });
    const ownerProvision = await provision(OWNER_PASSWORD, ['owner:owner']);
    const othersProvision = await provision(PASSWORD, ['writer:writer-a', 'writer:writer-b', 'reader:reader']);
    logs.provision = `${ownerProvision.stdout}\n${ownerProvision.stderr}\n${othersProvision.stdout}\n${othersProvision.stderr}`;
    expect(ownerProvision.status, `provision-accounts (owner) failed:\n${logs.provision.split('\n').slice(-20).join('\n')}`).toBe(0);
    expect(othersProvision.status, `provision-accounts (writers/reader) failed:\n${logs.provision.split('\n').slice(-20).join('\n')}`).toBe(0);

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
        // The OAuth consent flow this spec drives end to end (registered client,
        // consent context/decision, code exchange, `/mcp` read tool). Same switches
        // playwright.config.ts injects for the connected-apps criterion.
        MCP_ENABLED: 'true',
        MCP_OAUTH_ENABLED: 'true',
        MCP_DCR: 'open',
        PUBLIC_BASE_URL: serverUrl,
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
      sessions[role] = await signIn(browser, clientUrl, role, role === 'owner' ? OWNER_PASSWORD : PASSWORD);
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

      // gap-shared-instance-settings-rest-parity moved the notification switch save into
      // the self-service table: every role writes its OWN row. The draft delete stays a
      // Writer+ message operation, so a Reader is still a role denial there.
      expect(shapes.notificationWrite.status, `${role}: own notification preferences save`).toBe(200);
      if (role === 'reader') {
        expect(shapes.draftDelete.status, 'Reader draft delete must be refused').toBe(403);
        expect(shapes.draftDelete.code, 'Reader draft delete must be a capability denial').toBe('SHARED_INSTANCE_FORBIDDEN');
      } else {
        expect(shapes.draftDelete.status, `${role} draft delete must be handled`).toBe(200);
      }

      // Default-deny controls: both are unlisted beside the touched mounts for every role.
      for (const control of [shapes.controlTaskList, shapes.controlSettingsPath]) {
        expect(control.status, `${role} ${control.method} ${control.path} must stay denied`).toBe(403);
        expect(control.code, `${role} ${control.method} ${control.path} must reach default-deny`)
          .toBe('SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
      }

      // App-UI parity shapes (gap-shared-instance-app-ui-rest-parity): the reads are
      // browsable for every role; the cockpit/git writes are Writer+ (Reader is a role
      // denial, never an UNCLASSIFIED gate refusal). Handler-level 4xx proves it ran.
      const appShapes = await sampleAppUiShapes(sessions[role]!.page);
      for (const name of ['architectureSearch', 'worktreesList', 'observationWall', 'cockpitCards', 'pluginManifest', 'browserStatus', 'browserSessions'] as const) {
        const reading = appShapes[name];
        expect(reading.status, `${role} ${reading.method} ${reading.path} must be browsable`).not.toBe(403);
        expect(reading.code, `${role} ${reading.method} ${reading.path} must not be a gate refusal`)
          .not.toBe('SHARED_INSTANCE_FORBIDDEN');
        expect(reading.code, `${role} ${reading.method} ${reading.path} must not be UNCLASSIFIED`)
          .not.toBe('SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
      }
      for (const name of ['cockpitConfirm', 'cockpitDismiss', 'gitCommit'] as const) {
        const reading = appShapes[name];
        if (role === 'reader') {
          expect(reading.status, `Reader ${reading.method} ${reading.path} must be refused`).toBe(403);
          expect(reading.code, `Reader ${name} must be a capability denial`).toBe('SHARED_INSTANCE_FORBIDDEN');
        } else {
          expect(reading.status, `${role} ${reading.method} ${reading.path} must reach the handler`).not.toBe(403);
          expect(reading.code, `${role} ${name} must not be UNCLASSIFIED`).not.toBe('SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
        }
      }

      perRole[role] = { ...shapes, appUi: appShapes };
    }

    // No authorized app-UI call may have been refused as UNCLASSIFIED (the control
    // shapes above are expected to log, so the filter names only the app-UI mounts).
    const appUnclassified = serverLog.join('').split('\n').filter(
      (line) => line.includes('route-unclassified')
        && /"path":"\/api\/(architecture|cockpit\/cards|git|worktrees|observation|plugins|browser-use)(?:[/"?])/.test(line),
    );
    expect(appUnclassified, 'the app-UI calls must never be UNCLASSIFIED').toEqual([]);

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

    // 7. OAuth consent and connected apps (gap-shared-instance-oauth-consent-and-app-
    //    surfaces-inventory). A Google-like client is registered through the real DCR
    //    endpoint; the Writer drives the consent screen through the shipped shared-instance
    //    login, a read-only allow mints a code, the code exchanges at /oauth/token, and the
    //    token authenticates a read tool at /mcp. Nothing about authorization is stubbed.
    const withDb = <T>(run: (db: Database.Database) => T): T => {
      const database = new Database(dbPath);
      database.pragma('busy_timeout = 10000');
      try {
        return run(database);
      } finally {
        database.close();
      }
    };
    const writerUserId = Number(
      (withDb((db) => db.prepare("SELECT id FROM users WHERE username = 'writer-a'").get()) as { id: number }).id,
    );
    const countAuthorizationCodes = (): number =>
      (withDb((db) => db.prepare('SELECT COUNT(*) AS n FROM oauth_authorization_codes').get()) as { n: number }).n;
    const base64url = (value: crypto.BinaryLike): string =>
      Buffer.from(value as string).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    type Arrival = { url: string; params: Record<string, string> };
    let arrival: { promise: Promise<Arrival>; settle: (value: Arrival) => void };
    const armArrival = (): void => {
      let settle: (value: Arrival) => void = () => undefined;
      const promise = new Promise<Arrival>((resolve) => { settle = resolve; });
      arrival = { promise, settle };
    };
    const waitForArrival = (label: string): Promise<Arrival> => {
      const timeout = new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error(`${label}: the browser never reached the callback`)), 20_000);
      });
      return Promise.race([arrival.promise, timeout]);
    };

    armArrival();
    let callbackPort = 0;
    callbackServer = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${callbackPort}`);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>callback</title>received');
      arrival.settle({ url: url.toString(), params: Object.fromEntries(url.searchParams.entries()) });
    });
    await new Promise<void>((resolve) => callbackServer!.listen(0, '127.0.0.1', resolve));
    const boundAddress = callbackServer.address();
    if (boundAddress === null || typeof boundAddress === 'string') throw new Error('the callback listener did not bind');
    callbackPort = boundAddress.port;
    const redirectUri = `http://127.0.0.1:${callbackPort}/callback`;

    const registration = await fetch(`${serverUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Shared Instance Consent App',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      }),
    });
    const registrationBody = (await registration.json()) as { client_id?: string };
    expect(registration.status, `DCR registration (${JSON.stringify(registrationBody)})`).toBe(201);
    const clientId = String(registrationBody.client_id);
    expect(clientId.length, 'DCR returned a client id').toBeGreaterThan(0);

    const codeVerifier = base64url(crypto.randomBytes(32));
    const codeChallenge = base64url(crypto.createHash('sha256').update(codeVerifier).digest());
    const state = 'shared-instance-consent-state';
    const authorizeQuery = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    }).toString();

    // (AC4) The server's authorization endpoint validates and 302s to the SPA consent route.
    const authorizeHop = await fetch(`${serverUrl}/oauth/authorize?${authorizeQuery}`, { redirect: 'manual' });
    const authorizeLocation = authorizeHop.headers.get('location') ?? '';
    expect(authorizeHop.status, 'GET /oauth/authorize').toBe(302);
    expect(authorizeLocation.startsWith('/oauth/consent?'), 'the hop lands on the consent route').toBe(true);

    const writerPage = sessions['writer-a']!.page;
    await writerPage.goto(`${clientUrl}/oauth/consent?${authorizeQuery}`, { waitUntil: 'domcontentloaded' });
    await expect(writerPage.getByTestId('consent-client-name')).toBeVisible({ timeout: CHILD_READY_TIMEOUT_MS });
    expect(new URL(writerPage.url()).pathname, 'the Writer lands on the consent page, not an error page').toBe('/oauth/consent');

    // (AC4) The Writer's cookie session resolves a 200 consent context, not UNCLASSIFIED/403.
    const contextReading = await writerPage.evaluate(async (search) => {
      const response = await fetch(`/api/oauth/authorize/context${search}`, { credentials: 'include' });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    }, `?${authorizeQuery}`);
    expect(contextReading.status, 'GET /api/oauth/authorize/context').toBe(200);

    // (AC4) Read-only allow: no password, mints a code the callback receives with state.
    armArrival();
    await expect(writerPage.getByTestId('consent-allow')).toBeEnabled({ timeout: 20_000 });
    await writerPage.getByTestId('consent-allow').click();
    const allowedArrival = await waitForArrival('(AC4) read-only allow');
    expect(allowedArrival.params.state).toBe(state);
    expect(allowedArrival.params.code).toBeTruthy();
    const readCode = String(allowedArrival.params.code);

    const exchange = await fetch(`${serverUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: readCode,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
    });
    const tokens = (await exchange.json()) as { access_token?: string; token_type?: string };
    expect(exchange.status, 'POST /oauth/token').toBe(200);
    const accessToken = String(tokens.access_token);
    expect(accessToken.length, 'the token endpoint returned an access token').toBeGreaterThan(0);

    // (AC4) The minted token authenticates a READ tool at /mcp (tools/list).
    const mcpResponse = await fetch(`${serverUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const mcpText = await mcpResponse.text();
    expect(mcpResponse.status, `POST /mcp tools/list (${mcpText.slice(0, 160)})`).toBe(200);
    expect(mcpText).toContain('"result"');

    // (AC4) The grant belongs to the signed-in Writer.
    const grant = withDb((db) =>
      db.prepare('SELECT user_id, client_id, scopes FROM oauth_grants WHERE client_id = ? ORDER BY id DESC LIMIT 1')
        .get(clientId),
    ) as { user_id: number; client_id: string; scopes: string } | undefined;
    expect(grant, 'a grant row exists for the registered client').toBeTruthy();
    expect(Number(grant!.user_id), 'the grant belongs to the signed-in Writer').toBe(writerUserId);

    // (AC5) Write-scope consent: the Writer's OWN password mints a code.
    await writerPage.waitForLoadState('load', { timeout: 15_000 }).catch(() => undefined);
    await writerPage.goto(`${clientUrl}/oauth/consent?${authorizeQuery}`, { waitUntil: 'domcontentloaded' });
    await expect(writerPage.getByTestId('consent-client-name')).toBeVisible({ timeout: CHILD_READY_TIMEOUT_MS });
    // Capture the Writer's own cookie + tab CSRF once: the empty-password control below is
    // a plain HTTP request, so it never depends on the page surviving a consent redirect.
    const writerSession = sessions['writer-a']!;
    const writerCookie = (await writerSession.context.cookies())
      .filter((cookie) => cookie.name === 'cp_shared_session')
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join('; ');
    const writerCsrf = await writerPage.evaluate(() => sessionStorage.getItem('shared-instance-csrf'));
    expect(writerCookie.length, 'the Writer session cookie').toBeGreaterThan(0);
    expect(writerCsrf, 'the Writer tab CSRF token').toBeTruthy();
    await writerPage.locator(`[data-testid="consent-scope"][data-scope="${WRITE_SCOPE}"] input[type=checkbox]`).check();
    await writerPage.getByTestId('consent-password').fill(PASSWORD);
    armArrival();
    await expect(writerPage.getByTestId('consent-allow')).toBeEnabled({ timeout: 20_000 });
    await writerPage.getByTestId('consent-allow').click();
    const writeArrival = await waitForArrival('(AC5) password-confirmed write allow');
    expect(writeArrival.params.code).toBeTruthy();
    expect(writeArrival.params.state).toBe(state);

    // (AC5) An empty password is 401 and mints no authorization code.
    const codesBefore = countAuthorizationCodes();
    const emptyPassword = await fetch(`${serverUrl}/api/oauth/authorize/decision`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: writerCookie,
        ...(writerCsrf === null ? {} : { 'x-csrf-token': writerCsrf }),
      },
      body: JSON.stringify({
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        action: 'allow',
        scopes: [WRITE_SCOPE],
        password: '',
      }),
    });
    const emptyPasswordBody = await emptyPassword.text();
    expect(emptyPassword.status, 'an empty password is refused 401').toBe(401);
    expect(emptyPasswordBody).toContain('invalid_credentials');
    expect(countAuthorizationCodes(), 'a refused confirmation mints no code').toBe(codesBefore);

    // (AC3) The step-up binds the SESSION user. The Writer submits the Owner's
    // username plus the Owner's otherwise-valid password: refused 401, no code.
    // The same Writer posting the same `username` with its OWN password succeeds —
    // proving the body field is ignored rather than authoritative. Real HTTP
    // against the shipped shared-instance server; the Writer's own cookie + tab
    // CSRF are the ones the shipped request helper uses. `provider.authorize`
    // inserts the code row, so a zero row delta is zero authorize calls.
    const postWriteDecision = async (
      credentials: { username: string; password: string },
    ): Promise<{ status: number; text: string }> => {
      const response = await fetch(`${serverUrl}/api/oauth/authorize/decision`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: writerCookie,
          ...(writerCsrf === null ? {} : { 'x-csrf-token': writerCsrf }),
        },
        body: JSON.stringify({
          client_id: clientId,
          redirect_uri: redirectUri,
          state,
          action: 'allow',
          scopes: [WRITE_SCOPE],
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          ...credentials,
        }),
      });
      return { status: response.status, text: await response.text() };
    };

    const crossCodesBefore = countAuthorizationCodes();
    const crossAccount = await postWriteDecision({ username: 'owner', password: OWNER_PASSWORD });
    const crossCodeRows = countAuthorizationCodes() - crossCodesBefore;
    expect(crossAccount.status, "the Owner's valid password under the Writer's session must be refused").toBe(401);
    expect(crossAccount.text).toContain('invalid_credentials');
    expect(crossCodeRows, 'a refused cross-account step-up mints no authorization code').toBe(0);

    const ownCodesBefore = countAuthorizationCodes();
    const ownWrite = await postWriteDecision({ username: 'owner', password: PASSWORD });
    const ownCodeRows = countAuthorizationCodes() - ownCodesBefore;
    expect(ownWrite.status, "the Writer's own password under the same body must be admitted").toBe(200);
    expect(ownCodeRows, 'the admitted Writer step-up mints exactly one authorization code').toBe(1);

    // (AC4) None of these paths was ever refused as UNCLASSIFIED in the server log.
    const unclassified = logs.server
      .split('\n')
      .filter((line) => line.includes('route-unclassified') && /oauth\/authorize|settings\/oauth/.test(line));
    expect(unclassified, 'the consent/connected-app paths must never be UNCLASSIFIED').toEqual([]);

    readings.oauthConsent = {
      authorizeHopStatus: authorizeHop.status,
      authorizeLocation,
      contextStatus: contextReading.status,
      callbackCodeLength: readCode.length,
      callbackState: allowedArrival.params.state,
      tokenExchangeStatus: exchange.status,
      mcpToolsListStatus: mcpResponse.status,
      grantUserId: grant === undefined ? null : Number(grant.user_id),
      writerUserId,
      writeScopeCodePresent: Boolean(writeArrival.params.code),
      emptyPasswordStatus: emptyPassword.status,
      authorizationCodesDelta: countAuthorizationCodes() - codesBefore,
      unclassifiedLines: unclassified,
    };

    // (AC3) Cross-account step-up readings. `authorizeCalls` is the code-row delta:
    // the provider inserts a row only from an admitted `authorize`, and a refused
    // identity never reaches it.
    readings.stepUp = {
      crossAccountStatus: crossAccount.status,
      crossAccountAuthorizeCalls: crossCodeRows,
      crossAccountCodeRowsDelta: crossCodeRows,
      ownPasswordStatus: ownWrite.status,
      ownAuthorizeCalls: ownCodeRows,
      ownCodeRowsDelta: ownCodeRows,
      submittedBodyUsername: 'owner',
      ownerPasswordDistinct: OWNER_PASSWORD !== PASSWORD,
      writerUserId,
    };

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
    if (callbackServer !== undefined) {
      await new Promise<void>((resolve) => callbackServer!.close(() => resolve()));
    }
    killGroup(vite);
    killGroup(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
