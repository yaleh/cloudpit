/**
 * AC (MU-05, GOAL-067 / AC-535): WebSocket authorization — read-only subscriptions,
 * write frames denied, revocation takes the connection down.
 *
 * The surface is driven through a REAL socket, not a fake one: a real `http` server,
 * the shipped `verifyWebSocketClient` upgrade check, a real `ws` server and the
 * shipped `handleChatConnection`. Identity comes from the shipped shared-instance
 * account/session services over a real temp database, exactly as a browser or CLI
 * would present it.
 *
 * Readings:
 *   (1) the upgrade binds a Principal; a missing/forged/disabled cookie is refused
 *       at the upgrade (401), and a Reader who subscribes receives live output
 *       (`activity.snapshot`, then `activity.upsert` after a real store change);
 *   (2) every Reader write frame (`chat.send`/`edit-send`/`abort`/`stop-task`/
 *       `permission-response`, session create/delete, terminal, port-forward) is
 *       answered `AUTHORIZATION_DENIED` and the injected control/runtime seams are
 *       called ZERO times — the refusal happens before the switch reaches a handler;
 *   (3) a Writer's existing frames pass (`chat.send` reaches the control service,
 *       `chat.permission-response` reaches the approval resolver), an Owner-only
 *       `accounts.*` frame is allowed for the Owner and refused for the Writer, and
 *       an unclassified type is denied AND recorded;
 *   (4) after an Owner disables an account the live socket closes (4001) and a new
 *       upgrade is refused; after a session revocation the next frame closes it and
 *       no business handler runs; nothing is delivered to the dead socket afterwards;
 *   (5) without the shared-instance gate the same socket behaves exactly as before
 *       (legacy JWT identity, `chat.send` reaches control, unknown type answers
 *       `UNKNOWN_MESSAGE_TYPE`).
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
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-ws-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { accessTokensDb, closeConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const {
  SHARED_SESSION_COOKIE,
  createAccountService,
  createSessionService,
  createTokenService,
  createWebSocketAuthorizer,
  createWsGate,
} = await import('@/modules/auth/index.js');
const { handleChatConnection } = await import('@/modules/websocket/services/dispatch/chat-websocket.service.js');
const { verifyWebSocketClient } = await import('@/modules/websocket/services/transport/websocket-auth.service.js');
const { activityStore } = await import('@/modules/websocket/services/activity-protocol.service.js');
const { connectedClients } = await import('@/modules/websocket/services/websocket-state.service.js');
type AnyRecord = Record<string, unknown>;

const SECRET = 'shared-instance-ws-criterion-secret';
const OWNER_ACTOR = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };
const accountService = createAccountService({ accounts: userDb });
const sessionService = createSessionService({ accounts: accountService, secret: SECRET });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });
const upgradeAuthorizer = createWebSocketAuthorizer({ sessions: sessionService, tokens: tokenService });
const gate = createWsGate({
  resolvePrincipal: upgradeAuthorizer,
  registerConnection: (userId, close) => accountService.registerConnection(Number(userId), close),
});

function say(line: string): void {
  console.log(`shared-instance-ws ${line}`);
}

// --------------------------------------------------------------- the seams ---
const calls = { controlSend: 0, controlAbort: 0, controlCancelQueued: 0, approval: 0, runtime: 0 };

function resetCalls(): void {
  calls.controlSend = 0;
  calls.controlAbort = 0;
  calls.controlCancelQueued = 0;
  calls.approval = 0;
  calls.runtime = 0;
}

/** The control/runtime seams, counting every business call a denied frame must never make. */
function createChatDependencies(): AnyRecord {
  return {
    runtime: {
      hasRuntime: () => {
        calls.runtime += 1;
        return true;
      },
      run: async () => {
        calls.runtime += 1;
      },
      abort: async () => {
        calls.runtime += 1;
        return false;
      },
      cancelQueuedInput: async () => {
        calls.runtime += 1;
        return 'unknown';
      },
      resolveToolApproval: () => {
        calls.approval += 1;
      },
      getPendingApprovalsForSession: () => [],
    },
    control: {
      send: async () => {
        calls.controlSend += 1;
        return {
          ok: true,
          runId: 'spy-run',
          queued: false,
          queuedMessageUuid: null,
          completion: Promise.resolve({ started: true, error: null }),
        };
      },
      abort: async () => {
        calls.controlAbort += 1;
        return { ok: true, aborted: true };
      },
      cancelQueued: async () => {
        calls.controlCancelQueued += 1;
        return 'withdrawn';
      },
    },
  };
}

// ------------------------------------------------------------- the server ----
type Harness = {
  readonly port: number;
  readonly deps: AnyRecord;
  close(): Promise<void>;
};

/** One REAL ws server whose upgrade check is the shipped `verifyWebSocketClient`. */
async function createHarness(options: { sharedInstance: boolean }): Promise<Harness> {
  const deps = createChatDependencies();
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const accepted = verifyWebSocketClient(
      { req: request } as never,
      {
        isPlatform: false,
        authenticateWebSocket: () => (options.sharedInstance ? null : { id: 7, username: 'legacy' }),
        ...(options.sharedInstance ? { authorizeSharedInstance: upgradeAuthorizer } : {}),
      },
    );
    if (!accepted) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleChatConnection(
        ws,
        request as never,
        (options.sharedInstance ? { ...deps, sharedInstance: gate } : deps) as never,
      );
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    port,
    deps,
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
  const seen: AnyRecord[] = [];
  const deadline = Date.now() + 4_000;
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (Date.now() < deadline) return;
      clearInterval(timer);
      ws.off('message', onMessage);
      reject(new Error(`timed out waiting for a frame; saw ${JSON.stringify(seen)}`));
    }, 25);
    const onMessage = (raw: unknown): void => {
      const frame = JSON.parse(String(raw)) as AnyRecord;
      seen.push(frame);
      if (predicate(frame)) {
        clearInterval(timer);
        ws.off('message', onMessage);
        resolve(frame);
      }
    };
    ws.on('message', onMessage);
  });
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60));
}

// -------------------------------------------------------------- accounts -----
const accounts = new Map<string, { id: number; cookie: string }>();

async function ensureAccount(name: string, role: 'reader' | 'writer' | 'owner'): Promise<{ id: number; cookie: string }> {
  const existing = accounts.get(name);
  if (existing) return existing;
  const account = await accountService.createAccount(OWNER_ACTOR, {
    username: name,
    password: 'criterion-pass',
    role,
  });
  const login = await sessionService.login(name, 'criterion-pass', { secure: false });
  assert.ok(login, `login must succeed for ${name}`);
  const cookie = `${SHARED_SESSION_COOKIE}=${login.cookie.split(';')[0].split('=').slice(1).join('=')}`;
  const entry = { id: account.id, cookie };
  accounts.set(name, entry);
  return entry;
}

const WRITE_FRAMES = [
  'chat.send',
  'chat.edit-send',
  'chat.abort',
  'chat.cancel-queued',
  'chat.stop-task',
  'chat.background-task',
  'chat.permission-response',
  'cockpit.event',
  'session.create',
  'session.delete',
  'terminal.open',
  'port-forward.open',
];

const sharedHarness: Harness = await createHarness({ sharedInstance: true });
const legacyHarness: Harness = await createHarness({ sharedInstance: false });

test('AC1 — the upgrade binds a Principal; a Reader subscribes and receives live output', async () => {  const reader = await ensureAccount('mu05-reader', 'reader');

  await assert.rejects(connect(sharedHarness.port), /401|Unexpected server response/, 'no proof must not upgrade');
  await assert.rejects(
    connect(sharedHarness.port, `${SHARED_SESSION_COOKIE}=forged`),
    /401|Unexpected server response/,
    'a forged cookie must not upgrade',
  );

  const ws = await connect(sharedHarness.port, reader.cookie);
  const sessionId = 'mu05-reader-live';
  const snapshot = nextFrame(ws, (frame) => frame.kind === 'activity.snapshot' && frame.sessionId === sessionId);
  ws.send(JSON.stringify({ type: 'activity.subscribe', sessionId }));
  const first = await snapshot;
  assert.equal(first.rev, 0);

  const upsert = nextFrame(ws, (frame) => frame.kind === 'activity.upsert' && frame.sessionId === sessionId);
  activityStore.recordChange(sessionId);
  const live = await upsert;
  assert.equal(live.rev, 1, 'the Reader must receive the live frame after a real change');
  say(`AC1 upgrade-bound role=reader; live frames rev=${String(first.rev)}→${String(live.rev)}`);

  ws.close();
  await once(ws, 'close');
});

test('AC2 — every Reader write frame is denied before a handler, and classes are recorded', async () => {
  const reader = await ensureAccount('mu05-reader', 'reader');
  const ws = await connect(sharedHarness.port, reader.cookie);
  resetCalls();

  for (const type of WRITE_FRAMES) {
    const denial = nextFrame(
      ws,
      (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED' && String(frame.error).includes(`"${type}"`),
    );
    ws.send(JSON.stringify({ type, sessionId: 'mu05-session', requestId: 'r1', toolUseId: 't1' }));
    await denial;
  }

  await settle();
  assert.deepEqual(
    { ...calls },
    { controlSend: 0, controlAbort: 0, controlCancelQueued: 0, approval: 0, runtime: 0 },
    'no business handler may run for a Reader write frame',
  );

  const records = gate.records();
  const readerDenials = records.filter((record) => record.role === 'reader' && record.allowed === false);
  for (const record of readerDenials) {
    assert.equal(record.unclassified, record.operation === null);
  }
  const deniedOps = new Set(readerDenials.map((record) => record.operation));
  assert.ok(deniedOps.has('messages.send'), 'chat.send must be classified as messages.send');
  assert.ok(deniedOps.has('messages.edit'), 'chat.edit-send must be classified as messages.edit');
  assert.ok(deniedOps.has('messages.stop'), 'chat.abort/stop-task must be classified as messages.stop');
  assert.ok(deniedOps.has(null), 'session/terminal/port-forward frames are unclassified and denied');
  say(`AC2 denied=${WRITE_FRAMES.length} frames; business calls=0; recorded denials=${readerDenials.length}`);

  ws.close();
  await once(ws, 'close');
});

test('AC3 — Writer frames pass, Owner-only frames are Owner-only, unclassified is denied and recorded', async () => {
  const writer = await ensureAccount('mu05-writer', 'writer');
  const owner = await ensureAccount('mu05-owner', 'owner');

  const writerSocket = await connect(sharedHarness.port, writer.cookie);
  resetCalls();
  writerSocket.send(JSON.stringify({ type: 'chat.send', sessionId: 'mu05-session', content: 'hello' }));
  await settle();
  assert.equal(calls.controlSend, 1, 'a Writer chat.send must reach the control service');

  writerSocket.send(JSON.stringify({ type: 'chat.permission-response', requestId: 'approval-1', allow: false }));
  await settle();
  assert.equal(calls.approval, 1, 'a Writer approval answer must reach the runtime resolver');

  const writerOwnerFrame = nextFrame(
    writerSocket,
    (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED' && String(frame.error).includes('"accounts.revoke"'),
  );
  writerSocket.send(JSON.stringify({ type: 'accounts.revoke', userId: '1' }));
  await writerOwnerFrame;
  assert.equal(gate.records().at(-1)?.reason, 'capability-not-granted', 'a Writer must not reach an Owner operation');

  const mystery = nextFrame(
    writerSocket,
    (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED' && String(frame.error).includes('"mystery.frame"'),
  );
  writerSocket.send(JSON.stringify({ type: 'mystery.frame' }));
  await mystery;
  const last = gate.records().at(-1);
  assert.equal(last?.unclassified, true, 'an unclassified type must be recorded as unclassified');
  assert.equal(last?.reason, 'unknown-operation', 'an unclassified type must be denied by the default-deny table');
  say(`AC3 writer control.send=${calls.controlSend} approval=${calls.approval}; writer owner-frame denied; unclassified recorded`);

  const ownerSocket = await connect(sharedHarness.port, owner.cookie);
  ownerSocket.send(JSON.stringify({ type: 'accounts.revoke', userId: '1' }));
  await settle();
  const ownerReading = gate.records().filter((record) => record.role === 'owner').at(-1);
  assert.equal(ownerReading?.allowed, true, 'only the Owner may pass the accounts.revoke frame');
  assert.equal(ownerReading?.operation, 'accounts.revoke');
  say('AC3 owner accounts.revoke allowed at the gate');

  writerSocket.close();
  ownerSocket.close();
  await Promise.all([once(writerSocket, 'close'), once(ownerSocket, 'close')]);
});

test('AC4 — revocation closes a live socket; a revoked session dies on its next frame', async () => {
  const disabled = await ensureAccount('mu05-disabled', 'reader');
  const disabledSocket = await connect(sharedHarness.port, disabled.cookie);
  const closed = once(disabledSocket, 'close') as Promise<[number, Buffer]>;
  const dropped = await accountService.setStatus(OWNER_ACTOR, disabled.id, 'disabled');
  assert.equal(dropped, true);
  const [code] = await closed;
  assert.equal(code, 4001, 'disabling an account must close its live socket');
  await assert.rejects(
    connect(sharedHarness.port, disabled.cookie),
    /401|Unexpected server response/,
    'a disabled identity must not upgrade again',
  );

  const revoked = await ensureAccount('mu05-revoked', 'writer');
  const revokedSocket = await connect(sharedHarness.port, revoked.cookie);
  const received: AnyRecord[] = [];
  revokedSocket.on('message', (raw) => received.push(JSON.parse(String(raw)) as AnyRecord));
  resetCalls();
  accountService.revokeSessions(revoked.id);
  const revokedClosed = once(revokedSocket, 'close') as Promise<[number, Buffer]>;
  revokedSocket.send(JSON.stringify({ type: 'chat.send', sessionId: 'mu05-session', content: 'after revoke' }));
  const [revokedCode] = await revokedClosed;
  assert.equal(revokedCode, 4001, 'a revoked session must be closed on its next frame');
  assert.equal(calls.controlSend, 0, 'the revoked frame must never reach the control service');
  assert.ok(!received.some((frame) => frame.kind === 'chat.send.accepted'), 'nothing may be delivered after revocation');
  say(`AC4 disabled→close ${code}; revoked session→close ${revokedCode}, control.send=${calls.controlSend}`);
});

test('AC5 — without the gate the single-user socket behaves exactly as before', async () => {
  const ws = await connect(legacyHarness.port);
  resetCalls();
  ws.send(JSON.stringify({ type: 'chat.send', sessionId: 'legacy-session', content: 'hi' }));
  await settle();
  assert.equal(calls.controlSend, 1, 'the legacy JWT path still dispatches chat.send');

  const unknown = nextFrame(ws, (frame) => frame.kind === 'protocol_error' && frame.code === 'UNKNOWN_MESSAGE_TYPE');
  ws.send(JSON.stringify({ type: 'mystery.frame' }));
  await unknown;
  say('AC5 single-user arm: chat.send dispatched through the unchanged path; unknown type keeps UNKNOWN_MESSAGE_TYPE');

  ws.close();
  await once(ws, 'close');
});

after(async () => {
  connectedClients.clear();
  await Promise.all([sharedHarness?.close(), legacyHarness?.close()]);
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});
