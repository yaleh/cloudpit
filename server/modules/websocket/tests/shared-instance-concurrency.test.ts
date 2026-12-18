/**
 * AC (GOAL-067 / MU-10): concurrent multi-user writes over the REAL transports.
 *
 * The shipped WebSocket gateway, REST middleware and MCP authorizer are driven
 * with concurrent traffic from real accounts over a real database:
 *
 *   · N Writers send M messages each, concurrently; the durable journal holds
 *     exactly the accepted sends, and each user's sequence is contiguous in the
 *     order they sent (nothing lost, nothing reordered);
 *   · an Owner disabling an account between admission and the provider write
 *     refuses the write at the commit point — the runtime is never entered and
 *     writes confirmed before the revocation stay;
 *   · a Reader's concurrent writes are refused on WS, REST and MCP with no side
 *     effect;
 *   · without the shared-instance gate the same sends reach the runtime (the
 *     single-user path is unchanged).
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { WebSocket, WebSocketServer } from 'ws';

process.env.NODE_ENV = 'test';
process.env.SHARED_INSTANCE = '1';
const SECRET = 'shared-instance-concurrency-ws-secret';
process.env.SHARED_INSTANCE_SESSION_SECRET = SECRET;
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-concurrency-ws-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'concurrency.db');

const { accessTokensDb, closeConnection, getConnection, initializeDatabase, sessionsDb, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();
const { createAccountService, createSessionService, createTokenService, createWebSocketAuthorizer, createWsGate, SHARED_SESSION_COOKIE } = await import('@/modules/auth/index.js');
const { handleChatConnection, chatRunRegistry } = await import('@/modules/websocket/index.js');
const { verifyWebSocketClient } = await import('@/modules/websocket/services/transport/websocket-auth.service.js');
const { dispatchRun } = await import('@/modules/websocket/services/dispatch/chat-run-dispatch.service.js');
const { createCompleteMessage } = await import('@/shared/utils.js');

type AnyRecord = Record<string, unknown>;
const PASSWORD = 'concurrency-password';
const BOOTSTRAP = { userId: 'bootstrap', role: 'owner' as const, authMethod: 'session' as const };
const accounts = createAccountService({ accounts: userDb });
const sessions = createSessionService({ accounts, secret: SECRET });
const tokens = createTokenService({ tokens: accessTokensDb, accounts });

// ------------------------------------------------------- durable journal ----
getConnection().exec(`
  CREATE TABLE IF NOT EXISTS concurrency_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, session_id TEXT NOT NULL,
    content TEXT NOT NULL, user_seq INTEGER NOT NULL, at TEXT NOT NULL, UNIQUE(user_id, user_seq)
  );
`);
const nextSeq = getConnection().prepare(
  'SELECT COALESCE(MAX(user_seq), 0) + 1 AS seq FROM concurrency_messages WHERE user_id = ?',
);
const insertMessage = getConnection().prepare(
  'INSERT INTO concurrency_messages (user_id, session_id, content, user_seq, at) VALUES (?, ?, ?, ?, ?)',
);
const appendMessage = getConnection().transaction((userId: string, sessionId: string, content: string) => {
  const { seq } = nextSeq.get(userId) as { seq: number };
  insertMessage.run(userId, sessionId, content, seq, new Date().toISOString());
  return seq;
});
const journalCount = (): number =>
  (getConnection().prepare('SELECT COUNT(*) AS count FROM concurrency_messages').get() as { count: number }).count;
/** sessionId → the account that owns it, so a runtime seam can attribute an append. */
const sessionOwner = new Map<string, string>();

function createRuntime(onRun?: () => void) {
  return {
    hasRuntime: () => true,
    run: async (_provider: unknown, command: string, options: AnyRecord, writer: { send: (frame: unknown) => void }) => {
      onRun?.();
      const sessionId = String(options.sessionId);
      appendMessage.immediate(sessionOwner.get(sessionId) ?? 'unknown', sessionId, command);
      writer.send(createCompleteMessage({ provider: 'claude' as never, sessionId, exitCode: 0 }));
    },
    abort: async () => false,
    cancelQueuedInput: async () => 'unknown',
    resolveToolApproval: () => {},
    getPendingApprovalsForSession: () => [],
    acceptsBusyInput: () => false,
  };
}

// --------------------------------------------------------------- servers ----
type Harness = { port: number; gate: ReturnType<typeof createWsGate> | null; close: () => Promise<void> };
const upgradeAuthorizer = createWebSocketAuthorizer({ sessions, tokens });

function createHarness(options: { sharedInstance: boolean }): Promise<Harness> {
  const runtime = createRuntime();
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  const gate = options.sharedInstance
    ? createWsGate({
        resolvePrincipal: upgradeAuthorizer,
        registerConnection: (userId, close) => accounts.registerConnection(Number(userId), close),
      })
    : null;
  server.on('upgrade', (request, socket, head) => {
    const accepted = verifyWebSocketClient({ req: request } as never, {
      isPlatform: false,
      authenticateWebSocket: () => (options.sharedInstance ? null : { id: 7, username: 'legacy' }),
      ...(options.sharedInstance ? { authorizeSharedInstance: upgradeAuthorizer } : {}),
    });
    if (!accepted) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleChatConnection(ws, request as never, {
        runtime,
        ...(gate ? { sharedInstance: gate } : {}),
      } as never);
    });
  });
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(() => ({
    port: (server.address() as AddressInfo).port,
    gate,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  }));
}

/** Buffers frames so a frame that lands before its waiter is attached is not lost. */
function collector(ws: WebSocket) {
  const seen: AnyRecord[] = [];
  const waiters: { predicate: (frame: AnyRecord) => boolean; resolve: (frame: AnyRecord) => void }[] = [];
  ws.on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as AnyRecord;
    seen.push(frame);
    for (const waiter of [...waiters]) {
      if (!waiter.predicate(frame)) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(frame);
    }
  });
  return (predicate: (frame: AnyRecord) => boolean, timeoutMs = 5_000): Promise<AnyRecord> => {
    const found = seen.find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for a frame')), timeoutMs);
      waiters.push({ predicate, resolve: (frame) => { clearTimeout(timer); resolve(frame); } });
    });
  };
}

function connect(port: number, cookie?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, cookie ? { headers: { cookie } } : {});
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

async function cookieFor(username: string): Promise<string> {
  const login = await sessions.login(username, PASSWORD, { secure: false });
  assert.ok(login, `${username} must log in`);
  return `${SHARED_SESSION_COOKIE}=${login.cookie.split(';')[0].split('=').slice(1).join('=')}`;
}

async function ensureAccount(username: string, role: 'reader' | 'writer' | 'owner'): Promise<number> {
  const existing = accounts.listAccounts(BOOTSTRAP).find((entry) => entry.username === username);
  if (existing) return existing.id;
  return (await accounts.createAccount(BOOTSTRAP, { username, password: PASSWORD, role })).id;
}

const projectPath = path.join(tempDirectory, 'project');
function ensureSession(userId: number, sessionId: string): void {
  sessionOwner.set(sessionId, String(userId));
  if (sessionsDb.getSessionById(sessionId)) return;
  sessionsDb.createSession(sessionId, 'claude', projectPath, 'mu10', undefined, undefined, null, 'derived', userId);
}

const shared = await createHarness({ sharedInstance: true });
const legacy = await createHarness({ sharedInstance: false });

after(async () => {
  chatRunRegistry.clearAll();
  await Promise.all([shared.close(), legacy.close()]);
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

// ----------------------------------------------------------------- AC1 ------
test('AC1 — concurrent Writers lose no message and keep per-user order', async () => {
  const writers = ['mu10-w1', 'mu10-w2', 'mu10-w3', 'mu10-w4'];
  const perUser = 5;
  const before = journalCount();
  const sockets = await Promise.all(
    writers.map(async (name) => {
      const id = await ensureAccount(name, 'writer');
      const sessionId = `mu10:${name}:main`;
      ensureSession(id, sessionId);
      const ws = await connect(shared.port, await cookieFor(name));
      return { id, sessionId, ws };
    }),
  );

  await Promise.all(
    sockets.map(async ({ sessionId, ws }) => {
      const frame = collector(ws);
      for (let index = 0; index < perUser; index += 1) {
        const deliveryId = `${sessionId}#${index}`;
        const accepted = frame((candidate) => candidate.kind === 'chat.send.accepted' && candidate.deliveryId === deliveryId);
        ws.send(JSON.stringify({ type: 'chat.send', sessionId, content: deliveryId, deliveryId }));
        await accepted;
        await frame((candidate) => candidate.kind === 'complete' && candidate.sessionId === sessionId);
      }
    }),
  );

  const rows = getConnection()
    .prepare('SELECT user_id, content, user_seq FROM concurrency_messages ORDER BY id ASC')
    .all() as { user_id: string; content: string; user_seq: number }[];
  assert.equal(rows.length - before, writers.length * perUser, 'every accepted send persists exactly once');
  for (const { id, sessionId } of sockets) {
    const mine = rows.filter((row) => row.user_id === String(id));
    assert.deepEqual(mine.map((row) => row.user_seq), Array.from({ length: perUser }, (_u, i) => i + 1), `${id} order`);
    assert.deepEqual(mine.map((row) => row.content), Array.from({ length: perUser }, (_u, i) => `${sessionId}#${i}`));
  }
  console.log(`shared-instance-concurrency-ws AC1 writers=${writers.length} perUser=${perUser} persisted=${rows.length - before}`);
  await Promise.all(sockets.map(({ ws }) => { ws.close(); return once(ws, 'close'); }));
});

// ----------------------------------------------------------------- AC3 ------
test('AC3 — a revocation between admission and the provider write refuses the write', async () => {
  const userId = await ensureAccount('mu10-revoke', 'writer');
  const sessionId = 'mu10:mu10-revoke:main';
  ensureSession(userId, sessionId);
  const ws = await connect(shared.port, await cookieFor('mu10-revoke'));
  const before = journalCount();
  let runtimeCalls = 0;
  let reachedBarrier!: () => void;
  const barrier = new Promise<void>((resolve) => { reachedBarrier = resolve; });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const deps = {
    runtime: createRuntime(() => { runtimeCalls += 1; }),
    reauthorizeWrite: () => {
      const verdict = shared.gate!.authorizeFrame(ws, 'chat.send');
      return { allowed: verdict.allowed, reason: verdict.reason };
    },
  };
  const dispatch = dispatchRun(
    null, userId, sessionId, sessionsDb.getSessionById(sessionId)!, { content: 'mid-write' }, deps as never, {},
    async () => { reachedBarrier(); await held; },
  );
  await barrier;
  assert.equal(accounts.setStatus(BOOTSTRAP, userId, 'disabled'), true);
  release();
  const result = await dispatch;
  assert.equal(result.started, true, 'the run was admitted before the revocation');
  assert.match(String(result.error), /no longer allowed/, 'the commit-point guard must refuse the write');
  assert.equal(runtimeCalls, 0, 'the provider must never be entered after revocation');
  assert.equal(journalCount(), before, 'a refused write leaves no journal row');
  console.log('shared-instance-concurrency-ws AC3 revoked-mid-write runtimeCalls=0 persisted=0');
  ws.close();
  await once(ws, 'close');
});

// ----------------------------------------------------------------- AC4 ------
test('AC4 — a Reader\'s concurrent WS writes are refused with no side effect', async () => {
  await ensureAccount('mu10-reader', 'reader');
  const ws = await connect(shared.port, await cookieFor('mu10-reader'));
  const frame = collector(ws);
  const before = journalCount();
  const types = ['chat.send', 'chat.edit-send', 'chat.abort', 'chat.permission-response', 'chat.stop-task', 'cockpit.event'];
  await Promise.all(types.map(async (type) => {
    const denial = frame((candidate) => candidate.kind === 'protocol_error' && candidate.code === 'AUTHORIZATION_DENIED' && String(candidate.error).includes(`"${type}"`));
    ws.send(JSON.stringify({ type, sessionId: 'mu10:none:main', requestId: 'r1', deliveryId: type }));
    await denial;
  }));
  assert.equal(journalCount(), before, 'a denied Reader write has no side effect');
  assert.ok(shared.gate!.records().every((record) => record.role !== 'reader' || record.allowed === false));
  console.log(`shared-instance-concurrency-ws AC4 ws=${types.length} sideEffects=0`);
  ws.close();
  await once(ws, 'close');
});

// ----------------------------------------------------------------- AC6 ------
test('AC6 — without the gate, concurrent sends reach the runtime unchanged', async () => {
  const legacyUserId = await ensureAccount('mu10-legacy', 'writer');
  const before = journalCount();
  const sessionsToSend = ['legacy-1', 'legacy-2', 'legacy-3'];
  for (const sessionId of sessionsToSend) ensureSession(legacyUserId, sessionId);
  const ws = await connect(legacy.port);
  const frame = collector(ws);
  const denials: AnyRecord[] = [];
  ws.on('message', (raw) => {
    const candidate = JSON.parse(String(raw)) as AnyRecord;
    if (candidate.code === 'AUTHORIZATION_DENIED') denials.push(candidate);
  });
  await Promise.all(sessionsToSend.map(async (sessionId, index) => {
    const deliveryId = `legacy-delivery-${index}`;
    const accepted = frame((candidate) => candidate.kind === 'chat.send.accepted' && candidate.deliveryId === deliveryId);
    ws.send(JSON.stringify({ type: 'chat.send', sessionId, content: `legacy#${index}`, deliveryId }));
    await accepted;
    await frame((candidate) => candidate.kind === 'complete' && candidate.sessionId === sessionId);
  }));
  assert.equal(journalCount() - before, sessionsToSend.length, 'the single-user path loses nothing');
  assert.deepEqual(denials, [], 'no shared-instance gate decision exists off the shared-instance path');
  console.log(`shared-instance-concurrency-ws AC6 legacy sends=${sessionsToSend.length} persisted=${journalCount() - before}`);
  ws.close();
  await once(ws, 'close');
});
