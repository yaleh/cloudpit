/**
 * Criterion file for the remote-access lifecycle wiring (M2 AC4).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/cloud/tests/remote-access-lifecycle.test.ts
 *
 * The three heartbeat answers are applied through `createCloudLifecycle`:
 * `active` starts the tunnel, `suspended` stops it without touching the 0600
 * store, and `revoked` stops it permanently and makes `readCredentials()`
 * return null while the file stays on disk. A missing pinned binary degrades the
 * session instead of crashing the coordinator, and a secret in the tunnel error
 * is redacted before it reaches `lastError` or the logger.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createCloudCredentialsStore } from '../cloud-credentials.store.js';
import { createConnectorSession } from '../remote-access.session.js';
import { createRemoteAccessService } from '../remote-access.service.js';
import type { StoredConnectorCredentials } from '../cloud-credentials.store.js';
import type { DeviceAuthorization } from '../connector-contract.types.js';

const TUNNEL_TOKEN = 'tunnel-token-lifecycle-secret-1234';
const INSTANCE_SECRET = 'instance-secret-lifecycle-secret-5678';

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function fakeTunnel() {
  const calls: string[] = [];
  let state: 'stopped' | 'running' = 'stopped';
  return {
    calls,
    start(): void {
      calls.push('start');
      state = 'running';
    },
    async stop(): Promise<void> {
      calls.push('stop');
      state = 'stopped';
    },
    getState() {
      return { state, pid: null, lastError: null };
    },
  };
}

function fakeWiring(status: () => 'active' | 'suspended' | 'revoked', store: ReturnType<typeof createCloudCredentialsStore>) {
  return {
    baseUrl: 'https://hub.cloudpit.dev/api/connector',
    store,
    client: {
      authorize: async () => ({ deviceCode: 'd', userCode: 'u', verificationUri: 'https://hub', expiresIn: 1, interval: 1 }),
      pollToken: async () => ({ kind: 'pending' as const, retryAfterSeconds: 1 }),
      heartbeat: async () => ({
        ok: true as const,
        serverTime: new Date().toISOString(),
        nextHeartbeatSeconds: 30,
        status: status(),
      }),
      rotateSecret: async () => ({ instanceSecret: 'r', rotatedAt: new Date().toISOString() }),
      disconnect: async () => {},
    },
    startDeviceFlow: async () => { throw new Error('not used'); },
  };
}

async function withStore(run: (store: ReturnType<typeof createCloudCredentialsStore>, directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'remote-access-lifecycle-'));
  const store = createCloudCredentialsStore({ filePath: path.join(directory, 'credentials.json') });
  const stored = await store.save({
    instanceId: 'instance-lifecycle-1',
    instanceName: 'workstation',
    slug: 'demo',
    publicOrigin: 'https://demo.cloudpit.dev',
    tunnelToken: TUNNEL_TOKEN,
    instanceSecret: INSTANCE_SECRET,
    connectorApiVersion: 1,
  });
  try {
    await run(store, directory);
    assert.ok(stored.savedAt);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('AC4-a/b/c: active starts, suspended stops, revoked stops for good and refuses the credentials', async () => {
  await withStore(async (store) => {
    let status: 'active' | 'suspended' | 'revoked' = 'active';
    const tunnel = fakeTunnel();
    const transitions: string[] = [];
    let scheduled: (() => void) | null = null;
    const credentials = await store.load() as StoredConnectorCredentials;
    const session = createConnectorSession({
      wiring: fakeWiring(() => status, store),
      credentials,
      createTunnel: () => tunnel,
      heartbeat: {
        setTimeoutImpl: (handler) => {
          scheduled = handler;
          return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeoutImpl: () => {},
      },
      onStatus: (next) => transitions.push(next),
    });
    const nextSend = async (): Promise<void> => {
      assert.ok(scheduled, 'the heartbeat must schedule its next send');
      scheduled();
      await settle();
    };

    session.heartbeat.start();
    await settle();
    assert.deepEqual(tunnel.calls, ['start'], 'active starts cloudflared');
    assert.equal(session.lifecycle.getSnapshot().status, 'active');

    status = 'suspended';
    await nextSend();
    assert.deepEqual(tunnel.calls, ['start', 'stop'], 'suspended stops cloudflared');
    assert.notEqual(await session.lifecycle.readCredentials(), null, 'suspended keeps the credentials usable');

    status = 'active';
    await nextSend();
    assert.deepEqual(tunnel.calls, ['start', 'stop', 'start'], 'active resumes after suspension');

    status = 'revoked';
    await nextSend();
    assert.deepEqual(tunnel.calls, ['start', 'stop', 'start', 'stop'], 'revoked stops cloudflared');
    assert.equal(await session.lifecycle.readCredentials(), null, 'revoked credentials are refused');
    assert.equal(session.lifecycle.retainsCredentials(), false);

    const outcome = await session.heartbeat.sendNow();
    assert.equal(outcome.kind, 'revoked', 'a revoked heartbeat loop stays revoked');
    assert.deepEqual(tunnel.calls, ['start', 'stop', 'start', 'stop'], 'revoked never starts the tunnel again');
    assert.deepEqual(transitions, ['active', 'suspended', 'active', 'revoked']);
  });
});

test('a missing pinned binary degrades the session and redacts the secret from lastError/logs', async () => {
  await withStore(async (store) => {
    const logs: string[] = [];
    let scheduled: (() => void) | null = null;
    const service = createRemoteAccessService({
      wiring: fakeWiring(() => 'active', store),
      createTunnel: () => { throw new Error(`pinned binary missing for token ${TUNNEL_TOKEN}`); },
      logger: (event) => { logs.push(`${event.type}:${'message' in event ? event.message : ''}`); },
      heartbeat: {
        setTimeoutImpl: (handler) => {
          scheduled = handler;
          return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeoutImpl: () => {},
      },
    });
    await service.start();
    await settle();

    const snapshot = await service.status();
    assert.equal(snapshot.status, 'connected', 'credentials exist, so the endpoint reports connected');
    assert.equal(snapshot.cloudflaredState, 'stopped');
    assert.ok(snapshot.lastError?.includes('[REDACTED]'), 'the secret is redacted');
    assert.ok(!snapshot.lastError?.includes(TUNNEL_TOKEN));
    assert.ok(logs.some((line) => line.includes('tunnel-error')));
    assert.ok(!logs.join('\n').includes(TUNNEL_TOKEN));
    assert.notEqual(await service.readCredentials(), null, 'a degraded tunnel does not revoke credentials');
    assert.ok(scheduled, 'the heartbeat still runs so the hub sees the instance');
  });
});

test('boot rehydration starts from the stored credentials without a new device flow', async () => {
  await withStore(async (store, directory) => {
    const status = 'active' as const;
    const tunnel = fakeTunnel();
    const service = createRemoteAccessService({
      wiring: fakeWiring(() => status, store),
      createTunnel: () => tunnel,
      heartbeat: {
        setTimeoutImpl: () => ({ unref() {} } as unknown as ReturnType<typeof setTimeout>),
        clearTimeoutImpl: () => {},
      },
    });
    await service.start();
    await settle();
    assert.equal((await service.status()).publicUrl, 'https://demo.cloudpit.dev');
    assert.deepEqual(tunnel.calls, ['start']);
    const stopped = await service.disconnect();
    assert.equal(stopped.status, 'disconnected');
    assert.deepEqual(tunnel.calls, ['start', 'stop']);
    await assert.rejects(stat(path.join(directory, 'credentials.json')));
  });
});

test('a revoked instance can re-enroll: connect clears the stale credential and starts a fresh device flow', async () => {
  await withStore(async (store) => {
    let scheduled: (() => void) | null = null;
    let flowStarted = 0;
    const base = fakeWiring(() => 'revoked', store);
    const wiring = {
      ...base,
      startDeviceFlow: async (
        _input?: unknown,
        options?: { onAuthorization?: (authorization: DeviceAuthorization) => void },
      ): Promise<StoredConnectorCredentials> => {
        flowStarted += 1;
        options?.onAuthorization?.({
          deviceCode: 'device-code-new',
          userCode: 'NEW-CODE',
          verificationUri: 'https://hub/activate',
          expiresIn: 600,
          interval: 5,
        });
        return new Promise<StoredConnectorCredentials>(() => {});
      },
    };
    const service = createRemoteAccessService({
      wiring: wiring as unknown as Parameters<typeof createRemoteAccessService>[0]['wiring'],
      createTunnel: () => fakeTunnel(),
      heartbeat: {
        setTimeoutImpl: (handler) => {
          scheduled = handler;
          return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeoutImpl: () => {},
      },
    });
    await service.start();
    // The first heartbeat is already `revoked`, so the loop sends once and
    // stops (it does not schedule another send).
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if ((await service.status()).status === 'revoked') break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal((await service.status()).status, 'revoked');

    const authorization = await service.connect();
    assert.equal(authorization.userCode, 'NEW-CODE');
    assert.equal(flowStarted, 1, 'a fresh enrollment flow is started');
    assert.equal(await store.load(), null, 'the stale revoked credential is cleared before re-enrollment');
  });
});
