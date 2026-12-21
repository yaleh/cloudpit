/**
 * AC-533 criterion: the Reader acceptance matrix for shared-instance mode.
 *
 * GOAL-067 spread its readings across one file per transport (REST, WebSocket, MCP,
 * proxy/file/terminal/port-forward, implicit launch), but AC-533's criterion names
 * THIS path and a single command. This file is the aggregate reading: it reuses the
 * shipped decision table and adapters (`contract.ts` / `gate.ts` / `rest-gate.ts` /
 * `ws-gate.ts` / `mcp-gate.ts` / `entry-gate.ts`) and asserts the whole Reader
 * contract from one place. No role judgment is re-implemented here.
 *
 * What is real: a temp SQLite database, the production REST composition
 * (`mountSharedInstanceRestGate`: identity router + REST gate), a real `ws` server
 * running the shipped `handleChatConnection` and `verifyWebSocketClient`, the shipped
 * MCP tool authorizer, and the real file-tree / remote-access routers. Only outbound
 * side effects (file writes, tunnels, processes) are spies, because their absence is
 * the reading.
 *
 * Readings, one leg each:
 *   (1) reader-browses-whitelist — REST GETs, live WS output, MCP read and file
 *       `files.read` all reach their real handler / receive real frames;
 *   (2) reader-rest-write-denied — every REST write is 403 before its handler;
 *   (3) reader-ws-write-denied — every WS write frame is AUTHORIZATION_DENIED before
 *       the business seam;
 *   (4) reader-mcp-write-denied — the MCP write tool throws SHARED_INSTANCE_FORBIDDEN
 *       before the tool body;
 *   (5) reader-proxy-file-terminal-portforward-denied — proxy, file write, terminal
 *       and port-forward are refused before the service;
 *   (6) reader-implicit-launch-denied — `agents.launch` never spawns for a Reader;
 *   (7) unclassified-default-deny — an unclassified REST mount, MCP tool and WS frame
 *       are denied for the Owner too;
 *   (8) single-user-passthrough — SHARED_INSTANCE off leaves every surface unchanged.
 *
 * Every write attempt also asserts a `before == after` side-effect snapshot (account
 * rows, role/status, files created, processes and tunnels opened).
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, RequestHandler, Response as ExpressResponse } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

import type { FileTreeServices } from '@/shared/types.js';

process.env.NODE_ENV = 'test';
process.env.SHARED_INSTANCE = '1';
process.env.JWT_SECRET = 'shared-instance-reader-criterion-secret';
process.env.SHARED_INSTANCE_SESSION_SECRET = 'shared-instance-reader-shared-session-secret';
delete process.env.VITE_IS_PLATFORM;

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-reader-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'reader.db');
const effectDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-reader-effects-'));

const { closeConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const { mountSharedInstanceRestGate } = await import('../shared-instance-rest-wiring.js');
const { createWebSocketAuthorizer } = await import('../shared-instance/sessions.js');
const { createWsGate } = await import('../shared-instance/ws-gate.js');
const { SHARED_INSTANCE_MCP_FORBIDDEN, createMcpToolAuthorizer } = await import('../shared-instance/mcp-gate.js');
const { createSurfaceGate } = await import('../shared-instance/entry-gate.js');
const { createFileTreeRouter } = await import('@/modules/file-tree/index.js');
const { createRemoteAccessRouter } = await import('@/modules/cloud/index.js');
const { assertSharedInstanceToolCall } = await import('@/modules/mcp-gateway/index.js');
const { handleChatConnection, activityStore, connectedClients } = await import('@/modules/websocket/index.js');
// oxlint-disable-next-line boundaries/dependencies -- the websocket barrel does not publish the upgrade check; driving the SHIPPED one is the point of this criterion.
const { verifyWebSocketClient } = await import('@/modules/websocket/services/transport/websocket-auth.service.js');

// ------------------------------------------------------------------ counters ---
/** Every spy below increments here; a refused write must leave these at 0. */
const counters: Record<string, number> = {};
function hit(name: string): void {
  counters[name] = (counters[name] ?? 0) + 1;
}
function count(name: string): number {
  return counters[name] ?? 0;
}

// --------------------------------------------------------------- REST server ---
const app = express();
app.use(express.json());

const wires = mountSharedInstanceRestGate(app);
assert.ok(wires !== null, 'shared-instance mode must install the REST surface');

/** Mounts a handler AFTER the gate, so reaching it proves the decision allowed. */
function mountRoute(method: 'get' | 'post' | 'put' | 'delete', route: string, name: string): void {
  const register = app[method] as unknown as (
    path: string,
    handler: (request: ExpressRequest, response: ExpressResponse) => void,
  ) => void;
  register.call(app, route, (_request, response) => {
    hit(name);
    response.json({ success: true, handler: name });
  });
}

const READER_GETS: readonly [string, string][] = [
  ['/api/projects', 'projects-list'],
  ['/api/projects/p1/taskmaster', 'project-detail'],
  ['/api/projects/p1/sessions', 'project-sessions'],
  ['/api/providers/sessions/s1', 'session-detail'],
  ['/api/providers/sessions/s1/messages', 'transcripts-read'],
  ['/api/settings/features', 'metadata-features'],
  ['/api/system/info', 'metadata-system'],
];
for (const [route, name] of READER_GETS) mountRoute('get', route, name);

/**
 * Every REST write the contract classifies is `SHARED_INSTANCE_FORBIDDEN`; a route
 * with no inventory operation is refused earlier as `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.
 * Both are 403 before the handler, and the transport column documents which is which.
 */
const WRITES: readonly [('post' | 'put' | 'delete'), string, string, string][] = [
  ['post', '/api/projects/create-project', 'project-create', 'SHARED_INSTANCE_FORBIDDEN'],
  ['delete', '/api/projects/p1', 'project-delete', 'SHARED_INSTANCE_FORBIDDEN'],
  ['post', '/api/providers/sessions', 'session-create', 'SHARED_INSTANCE_FORBIDDEN'],
  ['put', '/api/providers/sessions/s1', 'session-update', 'SHARED_INSTANCE_FORBIDDEN'],
  ['delete', '/api/providers/sessions/s1', 'session-delete', 'SHARED_INSTANCE_FORBIDDEN'],
  ['post', '/api/providers/sessions/s1/messages', 'message-write', 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED'],
  ['put', '/api/file-tree/projects/p1/file', 'file-write', 'SHARED_INSTANCE_FORBIDDEN'],
  ['post', '/api/file-tree/projects/p1/files/upload', 'file-upload', 'SHARED_INSTANCE_FORBIDDEN'],
  ['put', '/api/settings/credentials', 'settings-write', 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED'],
  ['post', '/api/plugins/install', 'plugin-write', 'SHARED_INSTANCE_FORBIDDEN'],
];
for (const [method, route, name] of WRITES) mountRoute(method, route, name);

mountRoute('post', '/api/fixture-unclassified', 'fixture-unclassified');

app.use((error: unknown, _request: ExpressRequest, response: ExpressResponse, _next: NextFunction) => {
  if (error instanceof AppError) {
    response.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  response.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
});

const restServer = app.listen(0, '127.0.0.1');
await once(restServer, 'listening');
const restBase = `http://127.0.0.1:${(restServer.address() as AddressInfo).port}`;

// ----------------------------------------------------------------- accounts ----
const BOOTSTRAP = { userId: 'bootstrap', role: 'owner' as const, authMethod: 'session' as const };
const PASSWORD = 'shared-instance-reader-password';
const actors: Record<'owner' | 'writer' | 'reader', { id: number }> = {} as never;
for (const role of ['owner', 'writer', 'reader'] as const) {
  actors[role] = await wires.accounts.createAccount(BOOTSTRAP, { username: role, password: PASSWORD, role });
}

type Session = { cookie: string; csrf: string; role: string };

function cookieFrom(response: globalThis.Response): string {
  const setCookies = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const raw = setCookies[0] ?? response.headers.get('set-cookie') ?? '';
  return raw.split(';')[0];
}

async function login(username: 'owner' | 'writer' | 'reader'): Promise<Session> {
  const response = await fetch(`${restBase}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  assert.equal(response.status, 200, `${username} must be able to log in`);
  const body = (await response.json()) as { role: string; csrfToken: string };
  return { cookie: cookieFrom(response), csrf: body.csrfToken, role: body.role };
}

function headers(session: Session, withCsrf: boolean): Record<string, string> {
  const result: Record<string, string> = { cookie: session.cookie };
  if (withCsrf) result['x-csrf-token'] = session.csrf;
  return result;
}

/** The side-effect snapshot: account rows/role/status, files created, processes, tunnels. */
async function effectSnapshot(): Promise<string> {
  const accounts = userDb
    .listAccounts()
    .map((row) => ({ id: row.id, role: row.role, status: row.status }))
    .sort((left, right) => left.id - right.id);
  const files = (await readdir(effectDirectory)).sort();
  return JSON.stringify({ accounts, files, processes: count('spawn'), tunnels: count('tunnel') });
}

// ------------------------------------------------------------ MCP authorizer ---
const mcpAuthorizer = createMcpToolAuthorizer({
  enabled: () => true,
  resolveRole: (userId) => {
    const account = userDb.findAccountById(Number(userId));
    return account === undefined ? null : (account.role as 'reader' | 'writer' | 'owner');
  },
});

function mcpPrincipal(userId: number): { userId: string; tokenId: string } {
  return { userId: String(userId), tokenId: `mcp-token-${userId}` };
}

// --------------------------------------------------------------- WS server -----
type ChatCalls = { controlSend: number; controlAbort: number; controlCancelQueued: number; approval: number; runtime: number };
const wsCalls: ChatCalls = { controlSend: 0, controlAbort: 0, controlCancelQueued: 0, approval: 0, runtime: 0 };
type AnyRecord = Record<string, unknown>;

function resetWsCalls(): void {
  wsCalls.controlSend = 0;
  wsCalls.controlAbort = 0;
  wsCalls.controlCancelQueued = 0;
  wsCalls.approval = 0;
  wsCalls.runtime = 0;
}

/** The control/runtime seams, counting every business call a denied frame must never make. */
function createChatDependencies(): AnyRecord {
  return {
    runtime: {
      hasRuntime: () => {
        wsCalls.runtime += 1;
        return true;
      },
      run: async () => {
        wsCalls.runtime += 1;
      },
      abort: async () => {
        wsCalls.runtime += 1;
        return false;
      },
      cancelQueuedInput: async () => {
        wsCalls.runtime += 1;
        return 'unknown';
      },
      resolveToolApproval: () => {
        wsCalls.approval += 1;
      },
      getPendingApprovalsForSession: () => [],
    },
    control: {
      send: async () => {
        wsCalls.controlSend += 1;
        return {
          ok: true,
          runId: 'reader-spy-run',
          queued: false,
          queuedMessageUuid: null,
          completion: Promise.resolve({ started: true, error: null }),
        };
      },
      abort: async () => {
        wsCalls.controlAbort += 1;
        return { ok: true, aborted: true };
      },
      cancelQueued: async () => {
        wsCalls.controlCancelQueued += 1;
        return 'withdrawn';
      },
    },
  };
}

const upgradeAuthorizer = createWebSocketAuthorizer({ sessions: wires.sessions, tokens: wires.tokens });
const wsGate = createWsGate({
  resolvePrincipal: upgradeAuthorizer,
  registerConnection: (userId, close) => wires.accounts.registerConnection(Number(userId), close),
});

type WsHarness = { readonly port: number; close(): Promise<void> };

/** One REAL ws server; the shared-instance arm threads the shipped frame gate. */
async function createHarness(sharedInstance: boolean): Promise<WsHarness> {
  const deps = createChatDependencies();
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const accepted = verifyWebSocketClient(
      { req: request } as never,
      {
        isPlatform: false,
        authenticateWebSocket: () => (sharedInstance ? null : { id: 7, username: 'legacy' }),
        ...(sharedInstance ? { authorizeSharedInstance: upgradeAuthorizer } : {}),
      },
    );
    if (!accepted) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleChatConnection(ws, request as never, (sharedInstance ? { ...deps, sharedInstance: wsGate } : deps) as never);
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.close();
      await once(server, 'close');
    },
  };
}

function connect(port: number, cookie?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, cookie ? { headers: { cookie } } : {});
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

async function nextFrame(ws: WebSocket, predicate: (frame: AnyRecord) => boolean): Promise<AnyRecord> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 4_000;
    const timer = setInterval(() => {
      if (Date.now() >= deadline) {
        clearInterval(timer);
        ws.off('message', onMessage);
        reject(new Error('timed out waiting for a frame'));
      }
    }, 25);
    const onMessage = (raw: unknown): void => {
      const frame = JSON.parse(String(raw)) as AnyRecord;
      if (!predicate(frame)) return;
      clearInterval(timer);
      ws.off('message', onMessage);
      resolve(frame);
    };
    ws.on('message', onMessage);
  });
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60));
}

// ------------------------------------------------------ surface-gate servers ---
const READER_PRINCIPAL = { userId: 'u-reader', role: 'reader' as const, authMethod: 'token' as const, tokenId: 't-reader' };
const WRITER_PRINCIPAL = { userId: 'u-writer', role: 'writer' as const, authMethod: 'token' as const, tokenId: 't-writer' };

/** Attaches the shared-instance principal the REST middleware would have attached. */
const attachPrincipal: RequestHandler = (request, _response, next) => {
  const role = request.headers['x-test-role'];
  (request as ExpressRequest & { sharedInstancePrincipal?: unknown }).sharedInstancePrincipal =
    role === 'writer' ? WRITER_PRINCIPAL : role === 'reader' ? READER_PRINCIPAL : null;
  next();
};

async function withServer(
  build: (app: express.Express) => void,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const surfaceApp = express();
  surfaceApp.use(express.json());
  surfaceApp.use(attachPrincipal);
  build(surfaceApp);
  const server = surfaceApp.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

/** The real file-tree service surface: browse reads, create writes a marker file. */
function createFileServices(counts: { browse: number; write: number }): FileTreeServices {
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected File Tree service call');
  };
  return {
    browseWorkspace: async () => {
      counts.browse += 1;
      return { path: '/workspace', suggestions: [] };
    },
    createWorkspaceFolder: async (target: string) => {
      counts.write += 1;
      await writeFile(path.join(effectDirectory, `folder-${counts.write}`), target);
      return { success: true as const, path: target };
    },
    readTextFile: unexpected,
    openFile: unexpected,
    saveTextFile: unexpected,
    listProjectDirectory: unexpected,
    listProjectFileIndex: unexpected,
    listProjectSearchIndex: unexpected,
    createEntry: unexpected,
    renameEntry: unexpected,
    deleteEntry: unexpected,
    storeUploadedFiles: unexpected,
  };
}

const sharedHarness = await createHarness(true);
const legacyHarness = await createHarness(false);

after(async () => {
  connectedClients.clear();
  await Promise.all([sharedHarness.close(), legacyHarness.close()]);
  await new Promise<void>((resolve) => restServer.close(() => resolve()));
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
  await rm(effectDirectory, { recursive: true, force: true });
});

// --------------------------------------------------------------- the matrix ----

test('reader-browses-whitelist — REST GETs, live WS output, MCP read and file browse reach their real handlers', async () => {
  const reader = await login('reader');
  for (const [route, name] of READER_GETS) {
    const response = await fetch(`${restBase}${route}`, { headers: { cookie: reader.cookie } });
    assert.equal(response.status, 200, `Reader GET ${route} must be allowed`);
    assert.equal(((await response.json()) as { handler: string }).handler, name, `${route} must reach its handler`);
  }

  // Live output over a REAL socket: snapshot, then a real store change pushes an upsert.
  const liveSession = 'ac533-reader-live';
  const ws = await connect(sharedHarness.port, reader.cookie);
  const snapshot = nextFrame(ws, (frame) => frame.kind === 'activity.snapshot' && frame.sessionId === liveSession);
  ws.send(JSON.stringify({ type: 'activity.subscribe', sessionId: liveSession }));
  assert.equal((await snapshot).rev, 0);
  const upsert = nextFrame(ws, (frame) => frame.kind === 'activity.upsert' && frame.sessionId === liveSession);
  activityStore.recordChange(liveSession);
  assert.equal((await upsert).rev, 1, 'the Reader must receive the live frame after a real change');
  ws.close();
  await once(ws, 'close');

  // MCP read tool: the shipped authorizer answers allow with the contract's own reading.
  const read = mcpAuthorizer(mcpPrincipal(actors.reader.id), 'session_read', 'read');
  assert.equal(read.allowed, true);
  assert.equal(read.reason, 'allowed');
  assert.equal(read.operation, 'mcp.tool.read');
  assert.equal(read.capability, 'metadata.read');

  // The file surface's browse arm (`files.read`) reaches the real browse service.
  const counts = { browse: 0, write: 0 };
  await withServer(
    (surfaceApp) => surfaceApp.use('/api/file-tree', createFileTreeRouter(createFileServices(counts), (_req, _res, next) => next(), { maximumFileSizeMegabytes: 1, maximumFileCount: 1 }, { error: () => undefined })),
    async (baseUrl) => {
      const browse = await fetch(`${baseUrl}/api/file-tree/browse-filesystem`, { headers: { 'x-test-role': 'reader' } });
      assert.equal(browse.status, 200, 'Reader must browse the file tree');
      assert.equal(counts.browse, 1);
    },
  );
});

test('reader-rest-write-denied — every REST write is 403 before its handler, with no side effects', async () => {
  const reader = await login('reader');
  const before = await effectSnapshot();
  for (const [method, route, name, code] of WRITES) {
    const handlerBefore = count(name);
    const response = await fetch(`${restBase}${route}`, { method: method.toUpperCase(), headers: headers(reader, true), body: '{}' });
    assert.equal(response.status, 403, `Reader ${method.toUpperCase()} ${route} must be refused`);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, code, `${route} refusal code`);
    assert.equal(count(name), handlerBefore, `${route} must not reach its handler`);
  }
  assert.equal(await effectSnapshot(), before, 'no account, file, process or tunnel may have changed');
});

test('reader-ws-write-denied — every WebSocket write frame is AUTHORIZATION_DENIED before the business seam', async () => {
  const reader = await login('reader');
  const ws = await connect(sharedHarness.port, reader.cookie);
  resetWsCalls();
  const before = await effectSnapshot();
  const frames = ['chat.send', 'chat.edit-send', 'chat.abort', 'chat.cancel-queued', 'chat.stop-task', 'chat.permission-response', 'cockpit.event'];
  for (const frameType of frames) {
    const denial = nextFrame(
      ws,
      (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED' && String(frame.error).includes(`"${frameType}"`),
    );
    ws.send(JSON.stringify({ type: frameType, sessionId: 'ac533-ws-session', requestId: 'r1', toolUseId: 't1' }));
    await denial;
  }
  await settle();
  assert.deepEqual(
    { ...wsCalls },
    { controlSend: 0, controlAbort: 0, controlCancelQueued: 0, approval: 0, runtime: 0 },
    'no business handler may run for a Reader write frame',
  );
  assert.equal(await effectSnapshot(), before, 'a refused write frame must leave no side effect');
  ws.close();
  await once(ws, 'close');
});

test('reader-mcp-write-denied — the MCP write tool throws SHARED_INSTANCE_FORBIDDEN before the tool body', async () => {
  const before = await effectSnapshot();
  const authorize = (principal: unknown, tool: string, operationClass: 'read' | 'write' | null) =>
    mcpAuthorizer(principal, tool, operationClass);
  let bodies = 0;
  const callTool = (principal: unknown, tool: string, readOnlyHint: boolean | null): void => {
    assertSharedInstanceToolCall(authorize, principal, tool, readOnlyHint);
    bodies += 1;
  };

  assert.throws(
    () => callTool(mcpPrincipal(actors.reader.id), 'session_send', false),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, SHARED_INSTANCE_MCP_FORBIDDEN);
      return true;
    },
    'the Reader write tool must be refused',
  );
  assert.equal(bodies, 0, 'a refused tool must not reach its body');
  assert.equal(await effectSnapshot(), before, 'a refused MCP write must leave no side effect');

  callTool(mcpPrincipal(actors.writer.id), 'session_send', false);
  assert.equal(bodies, 1, 'a Writer write tool reaches its body exactly once');
});

test('reader-proxy-file-terminal-portforward-denied — proxy, file write, terminal and port-forward are refused before the service', async () => {
  // Proxy: the real remote-access router, refused before the tunnel service.
  let tunnels = 0;
  const service = {
    start: async () => undefined,
    status: async () => ({ status: 'disconnected' }),
    connect: async () => {
      tunnels += 1;
      return { userCode: 'X', verificationUri: 'https://example.test' };
    },
    poll: async () => ({ status: 'disconnected' }),
    disconnect: async () => ({ status: 'disconnected' }),
    readCredentials: async () => null,
    config: async () => ({ hubUrl: 'https://hub.test', hubOrigin: 'https://hub.test', source: 'default', editable: true }),
    setHubUrl: async () => ({ hubUrl: 'https://hub.test', hubOrigin: 'https://hub.test', source: 'saved', editable: true }),
  } as never;
  await withServer(
    (surfaceApp) => surfaceApp.use('/api/remote-access', createRemoteAccessRouter(service)),
    async (baseUrl) => {
      const snapshotBefore = await effectSnapshot();
      const denied = await fetch(`${baseUrl}/api/remote-access/connect`, { method: 'POST', headers: { 'x-test-role': 'reader' } });
      assert.equal(denied.status, 403, 'Reader must not open a proxy tunnel');
      assert.equal(tunnels, 0, 'a refused connect must not reach the tunnel service');
      assert.equal(await effectSnapshot(), snapshotBefore, 'a refused proxy connect must leave no side effect');
      const allowed = await fetch(`${baseUrl}/api/remote-access/connect`, { method: 'POST', headers: { 'x-test-role': 'writer' } });
      assert.equal(allowed.status, 200);
      assert.equal(tunnels, 1, 'a Writer connect reaches the tunnel service once');
    },
  );

  // File write: the real file-tree router, refused before the write service.
  const counts = { browse: 0, write: 0 };
  await withServer(
    (surfaceApp) => surfaceApp.use('/api/file-tree', createFileTreeRouter(createFileServices(counts), (_req, _res, next) => next(), { maximumFileSizeMegabytes: 1, maximumFileCount: 1 }, { error: () => undefined })),
    async (baseUrl) => {
      const snapshotBefore = await effectSnapshot();
      const denied = await fetch(`${baseUrl}/api/file-tree/create-folder`, {
        method: 'POST',
        headers: { 'x-test-role': 'reader', 'content-type': 'application/json' },
        body: JSON.stringify({ path: '/workspace/denied' }),
      });
      assert.equal(denied.status, 403, 'Reader must not create a folder');
      assert.equal(((await denied.json()) as { error?: { code?: string } }).error?.code, 'SHARED_INSTANCE_FORBIDDEN');
      assert.equal(counts.write, 0, 'a refused file write must not reach the write service');
      assert.equal(await effectSnapshot(), snapshotBefore, 'a refused file write must leave no side effect');
      const allowed = await fetch(`${baseUrl}/api/file-tree/create-folder`, {
        method: 'POST',
        headers: { 'x-test-role': 'writer', 'content-type': 'application/json' },
        body: JSON.stringify({ path: '/workspace/allowed' }),
      });
      assert.equal(allowed.status, 200);
      assert.equal(counts.write, 1, 'a Writer write reaches the service once');
    },
  );

  // Terminal and port-forward: the same middleware over spy handlers.
  const operated = new Map<string, number>([
    ['terminal.create', 0],
    ['port-forward.open', 0],
  ]);
  const classify = (request: ExpressRequest) => {
    const operation = request.headers['x-test-op'];
    return typeof operation === 'string' && operation.length > 0 ? { operation, operationClass: 'write' as const } : null;
  };
  const gate = createSurfaceGate(classify, {
    enabled: () => true,
    resolvePrincipal: (request) => (request as ExpressRequest & { sharedInstancePrincipal?: never }).sharedInstancePrincipal ?? null,
  });
  await withServer(
    (surfaceApp) => {
      surfaceApp.use(gate);
      for (const operation of operated.keys()) {
        surfaceApp.post(`/${operation}`, (_request, response) => {
          operated.set(operation, (operated.get(operation) ?? 0) + 1);
          response.json({ ok: true });
        });
      }
    },
    async (baseUrl) => {
      const snapshotBefore = await effectSnapshot();
      for (const operation of operated.keys()) {
        const denied = await fetch(`${baseUrl}/${operation}`, {
          method: 'POST',
          headers: { 'x-test-role': 'reader', 'x-test-op': operation },
        });
        assert.equal(denied.status, 403, `Reader must be denied ${operation}`);
        assert.equal(operated.get(operation), 0, `${operation} must not run for a Reader`);
      }
      assert.equal(await effectSnapshot(), snapshotBefore, 'a refused terminal/port-forward must leave no side effect');
      for (const operation of operated.keys()) {
        const allowed = await fetch(`${baseUrl}/${operation}`, {
          method: 'POST',
          headers: { 'x-test-role': 'writer', 'x-test-op': operation },
        });
        assert.equal(allowed.status, 200, `Writer must keep ${operation}`);
        assert.equal(operated.get(operation), 1);
      }
    },
  );
});

test('reader-implicit-launch-denied — agents.launch never spawns for a Reader', async () => {
  const gate = createSurfaceGate(() => ({ operation: 'agents.launch', operationClass: 'write' }), {
    enabled: () => true,
    resolvePrincipal: (request) => (request as ExpressRequest & { sharedInstancePrincipal?: never }).sharedInstancePrincipal ?? null,
  });
  await withServer(
    (surfaceApp) => {
      surfaceApp.use(gate);
      surfaceApp.post('/launch', (_request, response) => {
        hit('spawn');
        response.json({ ok: true });
      });
    },
    async (baseUrl) => {
      const snapshotBefore = await effectSnapshot();
      const denied = await fetch(`${baseUrl}/launch`, { method: 'POST', headers: { 'x-test-role': 'reader' } });
      assert.equal(denied.status, 403, 'a Reader implicit launch must be refused');
      assert.equal(count('spawn'), 0, 'a refused launch must not start a process');
      assert.equal(await effectSnapshot(), snapshotBefore, 'a refused launch must leave no side effect');
      const allowed = await fetch(`${baseUrl}/launch`, { method: 'POST', headers: { 'x-test-role': 'writer' } });
      assert.equal(allowed.status, 200, 'a Writer implicit launch must be allowed');
      assert.equal(count('spawn'), 1);
    },
  );
});

test('unclassified-default-deny — an unclassified REST mount, MCP tool and WS frame are denied for the Owner too', async () => {
  const owner = await login('owner');

  // REST: a mount with no inventory row is refused before its handler.
  const handlerBefore = count('fixture-unclassified');
  const rest = await fetch(`${restBase}/api/fixture-unclassified`, {
    method: 'POST',
    headers: { ...headers(owner, true), 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(rest.status, 403);
  assert.equal(((await rest.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
  assert.equal(count('fixture-unclassified'), handlerBefore, 'an unclassified REST handler must never run');

  // MCP: an unclassified tool is denied for Owner (no readOnlyHint -> null).
  const mcp = mcpAuthorizer(mcpPrincipal(actors.owner.id), 'mystery_tool', null);
  assert.equal(mcp.allowed, false);
  assert.equal(mcp.reason, 'unknown-operation');
  assert.equal(mcp.code, SHARED_INSTANCE_MCP_FORBIDDEN);

  // WS: an unclassified frame is denied and recorded as unclassified, for the Owner too.
  const ownerSession = await login('owner');
  const ws = await connect(sharedHarness.port, ownerSession.cookie);
  const denial = nextFrame(ws, (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED' && String(frame.error).includes('"mystery.frame"'));
  ws.send(JSON.stringify({ type: 'mystery.frame' }));
  await denial;
  const last = wsGate.records().at(-1);
  assert.equal(last?.unclassified, true, 'the unclassified frame must be recorded as unclassified');
  assert.equal(last?.reason, 'unknown-operation', 'an unclassified frame must be denied by the default-deny table');
  ws.close();
  await once(ws, 'close');
});

test('credential-and-target-negative-controls — old/revoked tokens, cross-user targets and UI-hidden writes are refused server-side', async () => {
  const reader = await login('reader');

  // A LIVE CLI token is a first-class Reader proof: browse works, writes stay denied.
  const issued = wires.tokens.issueToken(BOOTSTRAP, { userId: actors.reader.id, kind: 'cli' });
  const bearer = { authorization: `Bearer ${issued.token}` };
  const browse = await fetch(`${restBase}/api/projects`, { headers: bearer });
  assert.equal(browse.status, 200, 'a Reader CLI token must browse');
  const tokenWrite = await fetch(`${restBase}/api/projects/create-project`, {
    method: 'POST',
    headers: { ...bearer, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(tokenWrite.status, 403, 'a Reader CLI token must not write');

  // CROSS-USER TARGET: the token binds to its own account even when the request names another.
  assert.equal(wires.tokens.resolve(issued.token)?.principal.userId, String(actors.reader.id));
  const crossUserRead = await fetch(`${restBase}/api/projects?userId=${actors.owner.id}`, { headers: bearer });
  assert.equal(crossUserRead.status, 200, 'the query parameter must not change the bound identity');
  const crossUserMint = await fetch(`${restBase}/api/shared-instance/tokens`, {
    method: 'POST',
    headers: { ...bearer, 'content-type': 'application/json' },
    body: JSON.stringify({ userId: actors.owner.id, kind: 'mcp' }),
  });
  assert.equal(crossUserMint.status, 403, 'a Reader token must not mint a token for another account');
  assert.equal(((await crossUserMint.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');

  // The same cross-user attempt through a browser session targets the Owner row and is refused.
  const roleAttempt = await fetch(`${restBase}/api/shared-instance/accounts/${actors.owner.id}/role`, {
    method: 'PATCH',
    headers: { ...headers(reader, true), 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'reader' }),
  });
  assert.equal(roleAttempt.status, 403, 'a Reader must not change another account role');
  assert.equal(userDb.findAccountById(actors.owner.id)?.role, 'owner', 'the target role must not change');

  // UI-HIDDEN WRITE: a raw request to a mount the Reader UI never renders is refused before any handler.
  const hiddenBefore = count('worktrees-write');
  const hidden = await fetch(`${restBase}/api/worktrees/repo-1`, { method: 'POST', headers: headers(reader, true) });
  assert.equal(hidden.status, 403, 'a UI-hidden write must be refused by the server');
  assert.equal(((await hidden.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
  assert.equal(count('worktrees-write'), hiddenBefore, 'no handler may run for a UI-hidden write');

  // OLD TOKEN after a downgrade: the same token now resolves as Reader and loses every write.
  const demoted = await wires.accounts.createAccount(BOOTSTRAP, { username: 'audit-demoted', password: PASSWORD, role: 'writer' });
  const demotedToken = wires.tokens.issueToken(BOOTSTRAP, { userId: demoted.id, kind: 'cli' });
  assert.equal(wires.tokens.resolve(demotedToken.token)?.principal.role, 'writer');
  assert.equal(wires.accounts.setRole(BOOTSTRAP, demoted.id, 'reader'), true);
  assert.equal(wires.tokens.resolve(demotedToken.token)?.principal.role, 'reader', 'the old token must read the live role');
  const demotedWrite = await fetch(`${restBase}/api/projects/create-project`, {
    method: 'POST',
    headers: { authorization: `Bearer ${demotedToken.token}`, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(demotedWrite.status, 403, 'a token minted before the downgrade must lose its write');

  // REVOKED TOKEN: the SAME bearer is refused on its next use, with no handler reached.
  assert.equal(wires.tokens.revokeToken(BOOTSTRAP, issued.tokenId), true);
  assert.equal(wires.tokens.resolve(issued.token), null);
  const revokedBrowse = await fetch(`${restBase}/api/projects`, { headers: bearer });
  assert.equal(revokedBrowse.status, 401, 'a revoked token must be refused');
  assert.equal(((await revokedBrowse.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_UNAUTHENTICATED');

  // OLD COOKIE: disabling the account refuses the cookie minted before the change; re-enabling restores it.
  const projectsBefore = count('projects-list');
  assert.equal(wires.accounts.setStatus(BOOTSTRAP, actors.reader.id, 'disabled'), true);
  try {
    const disabled = await fetch(`${restBase}/api/projects`, { headers: { cookie: reader.cookie } });
    assert.equal(disabled.status, 401, 'a cookie minted before disable must be refused');
    assert.equal(count('projects-list'), projectsBefore, 'a refused request must not reach its handler');
  } finally {
    assert.equal(wires.accounts.setStatus(BOOTSTRAP, actors.reader.id, 'active'), true);
  }
  const restored = await fetch(`${restBase}/api/projects`, { headers: { cookie: reader.cookie } });
  assert.equal(restored.status, 200, 're-enabling restores the same cookie');

  // WS: a frame that names another user cannot re-bind the connection's Principal.
  const ws = await connect(sharedHarness.port, reader.cookie);
  const denial = nextFrame(
    ws,
    (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED' && String(frame.error).includes('"chat.send"'),
  );
  ws.send(JSON.stringify({ type: 'chat.send', sessionId: 'ac533-cross-user', content: 'x', userId: String(actors.owner.id) }));
  await denial;
  ws.close();
  await once(ws, 'close');
});

test('single-user-passthrough — SHARED_INSTANCE off leaves every surface unchanged', async () => {
  const previous = process.env.SHARED_INSTANCE;
  process.env.SHARED_INSTANCE = '0';
  try {
    // REST: the production composition mounts nothing.
    const plain = express();
    plain.use(express.json());
    assert.equal(mountSharedInstanceRestGate(plain), null, 'single-user mode must not build the shared surface');
    let writes = 0;
    plain.post('/api/projects/create-project', (_request, response) => {
      writes += 1;
      response.json({ success: true });
    });
    const listener = plain.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const response = await fetch(`http://127.0.0.1:${(listener.address() as AddressInfo).port}/api/projects/create-project`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 200, 'the single-user REST path must behave exactly as before');
    assert.equal(writes, 1);
    await new Promise<void>((resolve) => listener.close(() => resolve()));

    // Surface gate: disabled is a pass-through with no principal resolution.
    let surfaces = 0;
    const gate = createSurfaceGate(() => ({ operation: 'files.write', operationClass: 'write' }), {
      enabled: () => false,
      resolvePrincipal: () => {
        throw new Error('single-user mode must not resolve a shared-instance principal');
      },
    });
    await withServer(
      (surfaceApp) => {
        surfaceApp.use(gate);
        surfaceApp.post('/write', (_request, res) => {
          surfaces += 1;
          res.json({ ok: true });
        });
      },
      async (baseUrl) => {
        const allowed = await fetch(`${baseUrl}/write`, { method: 'POST' });
        assert.equal(allowed.status, 200);
        assert.equal(surfaces, 1);
      },
    );

    // MCP: disabled authorizer allows every tool and records nothing.
    const records: unknown[] = [];
    const disabled = createMcpToolAuthorizer({
      enabled: () => false,
      resolveRole: () => {
        throw new Error('single-user mode must not consult the account directory');
      },
      audit: (record) => records.push(record),
    });
    assert.equal(disabled(mcpPrincipal(actors.reader.id), 'session_send', 'write').allowed, true);
    assert.equal(disabled(null, 'mystery_tool', null).allowed, true);
    assert.equal(records.length, 0);

    // WS: the legacy socket dispatches chat.send to control exactly as before.
    const legacy = await connect(legacyHarness.port);
    resetWsCalls();
    legacy.send(JSON.stringify({ type: 'chat.send', sessionId: 'legacy-session', content: 'hi' }));
    await settle();
    assert.equal(wsCalls.controlSend, 1, 'the legacy single-user socket must dispatch chat.send');
    legacy.close();
    await once(legacy, 'close');
  } finally {
    if (previous === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = previous;
  }
});
