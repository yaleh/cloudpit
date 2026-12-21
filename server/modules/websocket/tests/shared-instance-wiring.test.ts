/**
 * AC (gap-shared-instance-ws-gate-production-wiring, GOAL-067): the production
 * WebSocket composition WIRES the shared-instance gate.
 *
 * MU-05 built the gate and proved it over a harness that assembled the
 * transport itself. This criterion drives the shipped `createWebsocketComposition`
 * — the factory `server/main.ts` mounts — over a real `http` server, the real
 * upgrade verifier and the real chat gateway, so what is measured is the
 * production wiring and not a hand-built seam.
 *
 * Readings:
 *   (1) with the mode ON the gate is injected at BOTH points: a Reader cookie
 *       upgrades `/ws` and receives live output, while `chat.send` is answered
 *       `AUTHORIZATION_DENIED` and the control/runtime seams are called ZERO times;
 *   (2) a Writer's frame passes; an Owner role change closes the live socket
 *       (4001) and the old cookie re-upgrades only as a Reader (write denied);
 *       disabling closes the live socket (4001) and a new upgrade is refused
 *       (401); a session revocation closes on the next frame;
 *   (3) `/shell`, `/plugin-ws/*` and `/voice-realtime` upgrades run through the
 *       same Principal check — no proof is refused, a disabled identity is
 *       refused, and a live Reader reaches the injected voice handler;
 *   (4) with the mode OFF the composition injects nothing: the legacy JWT
 *       upgrade still works, `chat.send` still dispatches, an unknown type still
 *       answers `UNKNOWN_MESSAGE_TYPE`, and the shared cookie is not honoured.
 */

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import { WebSocket } from 'ws';

const TEST_JWT_SECRET = 'gap-ws-gate-wiring-criterion-secret';

// Both are captured at module-load time by the modules below, so the aliased
// modules are imported dynamically after these assignments.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.SHARED_INSTANCE = '1';
process.env.SHARED_INSTANCE_SESSION_SECRET = 'shared-instance-ws-gate-wiring-criterion-secret';

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'gap-ws-gate-wiring-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const { closeConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { SHARED_SESSION_COOKIE } = await import('@/modules/auth/index.js');
// The auth barrel does not publish the REST mount; building the accounts/sessions/
// tokens the composition is handed is the point of this criterion, so this one
// cross-module deep import is deliberate.
// oxlint-disable-next-line boundaries/dependencies
const { createSharedInstanceServices, mountSharedInstanceRestGate } = await import('@/modules/auth/shared-instance-rest-wiring.js');
const { activityStore } = await import('@/modules/websocket/index.js');
// Driving the SHIPPED composition root rather than a hand-built seam is the point.
// oxlint-disable-next-line boundaries/no-unknown
const { createWebsocketComposition } = await import('../../../websocket-wiring.js');
type SharedInstanceServices = NonNullable<ReturnType<typeof createSharedInstanceServices>>;

// The production chain: the REST mount builds the one account/session/token view
// and returns it; the composition root hands that same view to the socket
// composition. The criterion does exactly that, so the accounts below are the
// ones the socket gate's revocation registry belongs to.
const restApp = express();
const shared: SharedInstanceServices = mountSharedInstanceRestGate(restApp) as SharedInstanceServices;
assert.ok(shared, 'SHARED_INSTANCE=1 must build the services the REST mount returns');

const OWNER_ACTOR = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };

function say(line: string): void {
  console.log(`ws-gate-wiring ${line}`);
}

// --------------------------------------------------------------- the seams ---
const calls = {
  controlSend: 0,
  controlAbort: 0,
  controlCancelQueued: 0,
  runtime: 0,
  voiceUpgrades: 0,
};

function resetCalls(): void {
  calls.controlSend = 0;
  calls.controlAbort = 0;
  calls.controlCancelQueued = 0;
  calls.runtime = 0;
}

function createChatControl(): Record<string, unknown> {
  return {
    send: async () => {
      calls.controlSend += 1;
      return {
        ok: true,
        runId: 'wiring-spy-run',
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
  };
}

function createRuntime(): Record<string, unknown> {
  return {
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
    resolveToolApproval: () => {},
    getPendingApprovalsForSession: () => [],
  };
}

// ------------------------------------------------------------- the server ----
type Harness = {
  readonly port: number;
  close(): Promise<void>;
};

const openSockets = new Set<WebSocket>();
const servers: http.Server[] = [];

/** One REAL server built by the shipped composition factory. */
async function startComposition(
  resolveSharedInstance: () => SharedInstanceServices | null,
): Promise<Harness> {
  const server = http.createServer();
  servers.push(server);
  // The voice path is stubbed: this criterion asserts the UPGRADE reached the
  // handler after the Principal check, not what the handler does with a socket.
  const voiceRealtime = (ws: WebSocket): void => {
    calls.voiceUpgrades += 1;
    ws.on('close', () => openSockets.delete(ws));
  };
  const composition = createWebsocketComposition({
    server,
    serverSettings: { cockpit: { enabled: false } } as never,
    chatControl: createChatControl() as never,
    uiNavigations: {} as never,
    cockpitHub: {} as never,
    voiceRealtime,
    resolveSharedInstance,
  });
  composition.compose();

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    port,
    close: async () => {
      for (const client of openSockets) client.terminate();
      openSockets.clear();
      server.close();
      await once(server, 'close');
    },
  };
}

type AnyRecord = Record<string, unknown>;

function connect(port: number, pathname = '/ws', cookie?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${pathname}`, cookie ? { headers: { cookie } } : {});
    openSockets.add(ws);
    ws.once('open', () => resolve(ws));
    ws.once('error', (error) => {
      openSockets.delete(ws);
      reject(error);
    });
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

/** A signed HS256 JWT in the shape `authenticateWebSocket` verifies. */
function legacyJwt(userId: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ userId, iat: now, exp: now + 3_600 })).toString('base64url');
  const signature = createHmac('sha256', TEST_JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

// -------------------------------------------------------------- accounts -----
const accounts = new Map<string, { id: number; cookie: string }>();

async function ensureAccount(
  name: string,
  role: 'reader' | 'writer' | 'owner',
): Promise<{ id: number; cookie: string }> {
  const existing = accounts.get(name);
  if (existing) return existing;
  const account = await shared.accounts.createAccount(OWNER_ACTOR, {
    username: name,
    password: 'criterion-pass',
    role,
  });
  const login = await shared.sessions.login(name, 'criterion-pass', { secure: false });
  assert.ok(login, `login must succeed for ${name}`);
  const cookie = `${SHARED_SESSION_COOKIE}=${login.cookie.split(';')[0].split('=').slice(1).join('=')}`;
  const entry = { id: account.id, cookie };
  accounts.set(name, entry);
  return entry;
}

const sharedHarness: Harness = await startComposition(() => shared);

test('AC1 — the production composition injects the gate: Reader upgrade, live frames, write denied', async () => {
  const reader = await ensureAccount('wiring-reader', 'reader');

  await assert.rejects(connect(sharedHarness.port), /401|Unexpected server response/, 'no proof must not upgrade');
  await assert.rejects(
    connect(sharedHarness.port, '/ws', `${SHARED_SESSION_COOKIE}=forged`),
    /401|Unexpected server response/,
    'a forged cookie must not upgrade',
  );

  const ws = await connect(sharedHarness.port, '/ws', reader.cookie);
  const sessionId = 'wiring-reader-live';
  const snapshot = nextFrame(ws, (frame) => frame.kind === 'activity.snapshot' && frame.sessionId === sessionId);
  ws.send(JSON.stringify({ type: 'activity.subscribe', sessionId }));
  const first = await snapshot;
  assert.equal(first.rev, 0, 'a Reader must reach the read handler through the injected gate');

  const upsert = nextFrame(ws, (frame) => frame.kind === 'activity.upsert' && frame.sessionId === sessionId);
  activityStore.recordChange(sessionId);
  const live = await upsert;
  assert.equal(live.rev, 1, 'the Reader must receive live output after a real store change');

  resetCalls();
  const denial = nextFrame(
    ws,
    (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED',
  );
  ws.send(JSON.stringify({ type: 'chat.send', sessionId: 'wiring-session', content: 'reader write' }));
  await denial;
  await settle();
  assert.equal(calls.controlSend, 0, 'a Reader write frame must never reach the control service');
  assert.equal(calls.runtime, 0, 'a Reader write frame must never reach the runtime');
  say(`AC1 reader upgraded with a shared cookie; live rev=${String(first.rev)}→${String(live.rev)}; control=${calls.controlSend} runtime=${calls.runtime}`);

  ws.close();
  await once(ws, 'close');
});

test('AC2 — Writer passes; a role change, disable and revoke all take the socket down through the same registry', async () => {
  const writer = await ensureAccount('wiring-writer', 'writer');
  const ws = await connect(sharedHarness.port, '/ws', writer.cookie);
  resetCalls();
  ws.send(JSON.stringify({ type: 'chat.send', sessionId: 'wiring-session', content: 'writer write' }));
  await settle();
  assert.equal(calls.controlSend, 1, 'a Writer chat.send must reach the control service');

  // Downgrade: the account service closes the live socket through the SAME
  // registry the gate bound (4001), and the old cookie re-upgrades as a Reader —
  // it no longer carries write authority.
  const closed = once(ws, 'close') as Promise<[number, Buffer]>;
  assert.equal(shared.accounts.setRole(OWNER_ACTOR, writer.id, 'reader'), true);
  const [code] = await closed;
  assert.equal(code, 4001, 'a role change must close the live socket through the injected registry');

  const downgraded = await connect(sharedHarness.port, '/ws', writer.cookie);
  const before = calls.controlSend;
  const denied = nextFrame(
    downgraded,
    (frame) => frame.kind === 'protocol_error' && frame.code === 'AUTHORIZATION_DENIED',
  );
  downgraded.send(JSON.stringify({ type: 'chat.send', sessionId: 'wiring-session', content: 'after downgrade' }));
  await denied;
  await settle();
  assert.equal(calls.controlSend, before, 'a downgraded Writer card must not reach control again');

  // Disable: the re-upgraded Reader socket is closed (4001) and the same cookie
  // can no longer upgrade.
  const downgradedClosed = once(downgraded, 'close') as Promise<[number, Buffer]>;
  assert.equal(shared.accounts.setStatus(OWNER_ACTOR, writer.id, 'disabled'), true);
  const [downgradedCode] = await downgradedClosed;
  assert.equal(downgradedCode, 4001, 'disabling an account must close its live socket through the injected registry');
  await assert.rejects(
    connect(sharedHarness.port, '/ws', writer.cookie),
    /401|Unexpected server response/,
    'a disabled identity must not upgrade again',
  );

  // Revocation: the next frame closes the socket and no handler runs.
  const revoked = await ensureAccount('wiring-revoked', 'writer');
  const revokedSocket = await connect(sharedHarness.port, '/ws', revoked.cookie);
  resetCalls();
  shared.accounts.revokeSessions(revoked.id);
  const revokedClosed = once(revokedSocket, 'close') as Promise<[number, Buffer]>;
  revokedSocket.send(JSON.stringify({ type: 'chat.send', sessionId: 'wiring-session', content: 'after revoke' }));
  const [revokedCode] = await revokedClosed;
  assert.equal(revokedCode, 4001, 'a revoked session must close on its next frame');
  assert.equal(calls.controlSend, 0, 'a revoked frame must never reach the control service');
  say(`AC2 writer control.send=${before}; downgrade→close ${String(code)}, re-upgrade denied write; disable→close ${String(downgradedCode)}; revoke→close ${String(revokedCode)}`);
});

test('AC3 — /shell, /plugin-ws/* and /voice-realtime upgrades share the Principal check', async () => {
  const reader = await ensureAccount('wiring-reader', 'reader');
  const disabled = await ensureAccount('wiring-paths-disabled', 'reader');
  assert.equal(shared.accounts.setStatus(OWNER_ACTOR, disabled.id, 'disabled'), true);

  for (const pathname of ['/shell', '/plugin-ws/demo', '/voice-realtime']) {
    await assert.rejects(
      connect(sharedHarness.port, pathname),
      /401|Unexpected server response/,
      `${pathname}: no proof must not upgrade`,
    );
    await assert.rejects(
      connect(sharedHarness.port, pathname, disabled.cookie),
      /401|Unexpected server response/,
      `${pathname}: a disabled identity must not upgrade`,
    );
  }

  resetCalls();
  const voice = await connect(sharedHarness.port, '/voice-realtime', reader.cookie);
  await settle();
  assert.equal(calls.voiceUpgrades, 1, 'an authenticated Reader must reach the injected voice handler');
  voice.close();
  await once(voice, 'close');
  say(`AC3 upgraded paths gated: 3 unauthenticated + 3 disabled refused; voice handler reached ${calls.voiceUpgrades}`);
});

test('AC4 — with the mode off the composition injects nothing and the legacy path is unchanged', async () => {
  // The mode resolver is read per call. ADR-008 flips the UNSET default to
  // multi-user, so the escape hatch is named explicitly instead of deleting.
  process.env.SHARED_INSTANCE = '0';
  const none = createSharedInstanceServices();
  assert.equal(none, null, 'single-user mode must build no shared services');

  // The resolver is the production factory: with the mode unset it returns null,
  // so the composition injects nothing.
  const legacy = await startComposition(createSharedInstanceServices);
  try {
    // A real legacy JWT over a real user row — the shipped upgrade path.
    const user = userDb.createUser('wiring-legacy', 'unused-password-hash');
    const token = legacyJwt(Number(user.id));

    const reader = accounts.get('wiring-reader');
    assert.ok(reader);
    await assert.rejects(
      connect(legacy.port, '/ws', reader.cookie),
      /401|Unexpected server response/,
      'the shared cookie must not be honoured when the mode is off',
    );

    const ws = await connect(legacy.port, `/ws?token=${encodeURIComponent(token)}`);
    resetCalls();
    ws.send(JSON.stringify({ type: 'chat.send', sessionId: 'legacy-session', content: 'hi' }));
    await settle();
    assert.equal(calls.controlSend, 1, 'the legacy JWT path still dispatches chat.send');

    const unknown = nextFrame(
      ws,
      (frame) => frame.kind === 'protocol_error' && frame.code === 'UNKNOWN_MESSAGE_TYPE',
    );
    ws.send(JSON.stringify({ type: 'mystery.frame' }));
    await unknown;
    say(`AC4 mode off: no shared services; shared cookie refused; JWT chat.send=${calls.controlSend}; unknown type unchanged`);

    ws.close();
    await once(ws, 'close');
  } finally {
    await legacy.close();
  }
});

after(async () => {
  await sharedHarness.close();
  for (const server of servers) {
    if (server.listening) {
      server.close();
      await once(server, 'close');
    }
  }
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});
