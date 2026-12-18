/**
 * Criterion file for the remote-access HTTP face (M2). Run directly with
 * `npx tsx --tsconfig server/tsconfig.json --test <this file>`.
 *
 * Mounts the real `authenticateToken` in front of the four routes: 401 without a
 * token, 200 with a real JWT; connect → pending → success with a 0600 credential
 * file; revoked refuses the stored credentials; no secret reaches a response or
 * log; and the documented start entry is pinned.
 */import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';

import type { StoredConnectorCredentials } from '../contract/cloud-credentials.store.js';
const TEST_JWT_SECRET = 'remote-access-routes-test-secret';
process.env.JWT_SECRET = TEST_JWT_SECRET;
delete process.env.VITE_IS_PLATFORM;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const tempDbDir = await mkdtemp(path.join(os.tmpdir(), 'remote-access-routes-db-'));
process.env.DATABASE_PATH = path.join(tempDbDir, 'auth.db');

const { closeConnection, getConnection, initializeDatabase } = await import('@/modules/database/index.js');
const { authenticateToken } = await import('@/modules/auth/index.js');
const { createCloudCredentialsStore } = await import('../contract/cloud-credentials.store.js');
const { createRemoteAccessRouter } = await import('../remote-access.routes.js');
const { createRemoteAccessService } = await import('../remote-access.service.js');
await initializeDatabase();
getConnection().prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)')
  .run(1, 'owner', 'hash');
test.after(async () => {
  closeConnection();
  await rm(tempDbDir, { recursive: true, force: true });
});
const TUNNEL_TOKEN = 'tunnel-token-routes-secret-1234';
const INSTANCE_SECRET = 'instance-secret-routes-secret-5678';
const CREDENTIALS = {
  instanceId: 'instance-routes-1',
  instanceName: 'workstation',
  slug: 'demo',
  publicOrigin: 'https://demo.cloudpit.dev',
  tunnelToken: TUNNEL_TOKEN,
  instanceSecret: INSTANCE_SECRET,
  connectorApiVersion: 1 as const,
};
const AUTHORIZATION = {
  deviceCode: 'device-code-routes',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://hub.cloudpit.dev/device',
  verificationUriComplete: 'https://hub.cloudpit.dev/device?code=ABCD-EFGH',
  expiresIn: 900,
  interval: 5,
};
function signToken(): string {
  const issuedAt = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const body = encode({ userId: 1, username: 'owner', iat: issuedAt, exp: issuedAt + 3600 });
  const signature = createHmac('sha256', TEST_JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

/** Two macrotask turns: enough for the heartbeat's async notify chain to settle. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

type Harness = {
  baseUrl: string;
  service: Awaited<ReturnType<typeof createRemoteAccessService>>;
  credentialsPath: string;
  tunnelCalls: string[];
  logText: () => string;
  completeFlow: () => Promise<void>;
  triggerHeartbeat: (status: 'active' | 'suspended' | 'revoked') => Promise<void>;
};
async function startHarness(t: { after(callback: () => void | Promise<void>): void }): Promise<Harness> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'remote-access-routes-'));
  const credentialsPath = path.join(directory, 'credentials.json');
  const store = createCloudCredentialsStore({ filePath: credentialsPath });
  const tunnelCalls: string[] = [];
  const logs: string[] = [];
  let tunnelState: 'stopped' | 'running' = 'stopped';
  let heartbeatStatus: 'active' | 'suspended' | 'revoked' = 'active';
  let scheduled: (() => void) | null = null;
  let resolveFlow: ((value: StoredConnectorCredentials) => void) | null = null;
  const tunnel = {
    start(): void { tunnelCalls.push('start'); tunnelState = 'running'; },
    async stop(): Promise<void> { tunnelCalls.push('stop'); tunnelState = 'stopped'; },
    getState() { return { state: tunnelState, pid: null, lastError: null }; },
  };
  const service = createRemoteAccessService({
    wiring: {
      baseUrl: 'https://hub.cloudpit.dev/api/connector',
      store,
      client: {
        authorize: async () => AUTHORIZATION,
        pollToken: async () => ({ kind: 'pending' as const, retryAfterSeconds: 5 }),
        heartbeat: async () => ({
          ok: true as const, serverTime: new Date().toISOString(), nextHeartbeatSeconds: 30, status: heartbeatStatus,
        }),
        rotateSecret: async () => ({ instanceSecret: 'rotated', rotatedAt: new Date().toISOString() }),
        disconnect: async () => {},
      },
      startDeviceFlow(_input, flowOptions) {
        flowOptions?.onAuthorization?.(AUTHORIZATION);
        return new Promise((resolve) => { resolveFlow = resolve; });
      },
    },
    createTunnel: () => tunnel,
    logger: (event) => { logs.push(`${event.type}:${'message' in event ? event.message : ''}`); },
    heartbeat: {
      setTimeoutImpl: (handler) => {
        scheduled = handler;
        return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutImpl: () => {},
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/remote-access', authenticateToken, createRemoteAccessRouter(service));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });

  return {
    baseUrl: `http://127.0.0.1:${port}`, service, credentialsPath, tunnelCalls,
    logText: () => logs.join('\n'),
    async completeFlow() {
      assert.ok(resolveFlow, 'connect must have started a device flow');
      resolveFlow(await store.save(CREDENTIALS));
      await settle();
    },
    async triggerHeartbeat(status) {
      heartbeatStatus = status;
      assert.ok(scheduled, 'the heartbeat must have scheduled its next send');
      scheduled();
      await settle();
    },
  };
}

function request(baseUrl: string, method: string, route: string, token?: string): Promise<Response> {
  return fetch(`${baseUrl}${route}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });
}

test('AC1: all four routes are mounted and refuse an unauthenticated caller', async (t) => {
  const { baseUrl } = await startHarness(t);
  for (const [method, route] of [
    ['GET', '/api/remote-access/status'],
    ['POST', '/api/remote-access/connect'],
    ['POST', '/api/remote-access/poll'],
    ['POST', '/api/remote-access/disconnect'],
  ] as const) {
    assert.equal((await request(baseUrl, method, route)).status, 401, `${method} ${route} refuses an anonymous caller`);
  }
});

test('AC1/AC2: with a token connect returns the codes and poll stays pending until approval', async (t) => {
  const token = signToken();
  const { baseUrl } = await startHarness(t);
  const status = await request(baseUrl, 'GET', '/api/remote-access/status', token);
  assert.equal(status.status, 200);
  assert.equal(((await status.json()) as { status: string }).status, 'disconnected');

  const connect = await request(baseUrl, 'POST', '/api/remote-access/connect', token);
  assert.equal(connect.status, 200);
  const authorization = (await connect.json()) as Record<string, unknown>;
  for (const [key, value] of [
    ['userCode', AUTHORIZATION.userCode],
    ['verificationUri', AUTHORIZATION.verificationUri],
    ['verificationUriComplete', AUTHORIZATION.verificationUriComplete],
    ['intervalSeconds', AUTHORIZATION.interval],
    ['expiresInSeconds', AUTHORIZATION.expiresIn],
  ] as const) assert.equal(authorization[key], value, `connect answers ${key}`);

  const poll = await request(baseUrl, 'POST', '/api/remote-access/poll', token);
  assert.equal(((await poll.json()) as { status: string }).status, 'pending');
});

test('AC2: approval makes poll connected, the credential file is 0600, and no secret is echoed', async (t) => {
  const token = signToken();
  const harness = await startHarness(t);
  await request(harness.baseUrl, 'POST', '/api/remote-access/connect', token);
  await harness.completeFlow();

  const pollText = await (await request(harness.baseUrl, 'POST', '/api/remote-access/poll', token)).text();
  const snapshot = JSON.parse(pollText) as Record<string, unknown>;
  assert.equal(snapshot.status, 'connected');
  assert.equal(snapshot.publicUrl, CREDENTIALS.publicOrigin);
  assert.equal(snapshot.cloudflaredState, 'online');
  assert.equal(snapshot.cloudflaredVersion, '2026.12.1');
  assert.deepEqual(harness.tunnelCalls, ['start'], 'the first active heartbeat starts cloudflared');

  assert.equal((await stat(harness.credentialsPath)).mode & 0o777, 0o600, 'credentials must be 0600');
  assert.ok((await readFile(harness.credentialsPath, 'utf8')).includes(TUNNEL_TOKEN), 'the file is the only holder');
  const surfaces = [
    pollText,
    await (await request(harness.baseUrl, 'GET', '/api/remote-access/status', token)).text(),
    harness.logText(),
  ].join('\n');
  for (const secret of [TUNNEL_TOKEN, INSTANCE_SECRET]) {
    assert.ok(!surfaces.includes(secret), 'a secret must never reach a response or log');
  }
});

test('AC2/AC4: suspended stops, revoked stops for good and refuses the stored credentials', async (t) => {
  const token = signToken();
  const harness = await startHarness(t);
  await request(harness.baseUrl, 'POST', '/api/remote-access/connect', token);
  await harness.completeFlow();
  await harness.triggerHeartbeat('suspended');
  assert.deepEqual(harness.tunnelCalls, ['start', 'stop'], 'suspended stops cloudflared');
  await harness.triggerHeartbeat('active');
  assert.deepEqual(harness.tunnelCalls, ['start', 'stop', 'start'], 'active resumes after suspension');
  await harness.triggerHeartbeat('revoked');
  assert.deepEqual(harness.tunnelCalls, ['start', 'stop', 'start', 'stop'], 'revoked stops cloudflared');
  assert.equal(await harness.service.readCredentials(), null, 'revoked credentials are refused');
  assert.ok((await stat(harness.credentialsPath)).size > 0, 'the file remains; the reader refuses');
  const poll = await request(harness.baseUrl, 'POST', '/api/remote-access/poll', token);
  assert.equal(((await poll.json()) as { status: string }).status, 'revoked');
});

test('AC2: disconnect clears the credential file and returns disconnected', async (t) => {
  const token = signToken();
  const harness = await startHarness(t);
  await request(harness.baseUrl, 'POST', '/api/remote-access/connect', token);
  await harness.completeFlow();
  const disconnect = await request(harness.baseUrl, 'POST', '/api/remote-access/disconnect', token);
  assert.equal(disconnect.status, 200);
  assert.equal(((await disconnect.json()) as { status: string }).status, 'disconnected');
  await assert.rejects(stat(harness.credentialsPath), 'the credential file is removed');
});

test('AC3: the documented start entries are the Settings UI + HTTP API and the connector CLI, and no external command name is assumed', () => {
  const doc = execFileSync('cat', [path.join(REPO_ROOT, 'docs/operations/remote-access-connector.md')], { encoding: 'utf8' });
  assert.match(doc, /Settings → Remote Access/);
  assert.match(doc, /HTTP API/);
  assert.match(doc, /cloudpit connector --config <path> --hub <origin>/);
  assert.match(doc, /~\/\.local\/share\/cloudpit\/connector\/connector\.mjs/);
  const name = ['CLOUDPIT', 'CONNECTOR', 'CMD'].join('_');
  let hit = '';
  try {
    hit = execFileSync('git', ['grep', '-n', '--', name, 'server', 'src', 'scripts', 'docs', 'shared', 'package.json'], { cwd: REPO_ROOT, encoding: 'utf8' });
  } catch (error) {
    hit = (error as { status?: number }).status === 1 ? '' : String(error);
  }
  assert.equal(hit, '', 'the repository must not assume an external connector command name');
});
