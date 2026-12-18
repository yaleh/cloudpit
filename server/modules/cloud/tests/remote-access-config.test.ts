/**
 * Criterion file for the hub-config HTTP surface
 * (gap-remote-access-hub-url-config).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/cloud/tests/remote-access-config.test.ts
 *
 * GET reports the effective source and editability; PUT refuses the env lock
 * (409 HUB_URL_MANAGED_BY_ENV) and any non-disconnected phase (409
 * REMOTE_ACCESS_DISCONNECT_FIRST); the reachability probe is a GET on
 * `<hub-origin>/health` (never POST /device/authorize), a failure is 502
 * HUB_UNREACHABLE unless `force:true`, and a successful save persists the file and
 * rebuilds the connector. No response contains a secret.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { createCloudCredentialsStore } from '../contract/cloud-credentials.store.js';
import {
  createRemoteAccessSettingsStore,
  resolveRemoteAccessHubConfig,
} from '../remote-access.settings.js';
import { createRemoteAccessRouter } from '../remote-access.routes.js';
import { createRemoteAccessService } from '../remote-access.service.js';
import type { CloudWiring } from '../cloud-wiring.service.js';
import type { DeviceAuthorization } from '../contract/connector-contract.types.js';
import type { StoredConnectorCredentials } from '../contract/cloud-credentials.store.js';

const TUNNEL_TOKEN = 'tunnel-token-config-secret-1234';
const INSTANCE_SECRET = 'instance-secret-config-secret-5678';
const CREDENTIALS = {
  instanceId: 'instance-config-1',
  instanceName: 'workstation',
  slug: 'demo',
  publicOrigin: 'https://demo.cloudpit.dev',
  tunnelToken: TUNNEL_TOKEN,
  instanceSecret: INSTANCE_SECRET,
  connectorApiVersion: 1 as const,
};
const AUTHORIZATION: DeviceAuthorization = {
  deviceCode: 'device-code-config',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://dev.cloudpit.dev/device',
  verificationUriComplete: 'https://dev.cloudpit.dev/device?code=ABCD-EFGH',
  expiresIn: 900,
  interval: 5,
};

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

type Harness = {
  baseUrl: string;
  service: ReturnType<typeof createRemoteAccessService>;
  settings: ReturnType<typeof createRemoteAccessSettingsStore>;
  wiringBases: string[];
  flowBases: string[];
  probeCalls: Array<{ url: string; method: string }>;
};

type HarnessOptions = {
  env?: Readonly<Record<string, string | undefined>>;
  preloadCredentials?: boolean;
  reachable?: boolean;
  probeResponse?: () => Response;
};

async function startHarness(
  t: { after(callback: () => void | Promise<void>): void },
  options: HarnessOptions = {},
): Promise<Harness> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'remote-access-config-'));
  const credentialsPath = path.join(directory, 'credentials.json');
  const store = createCloudCredentialsStore({ filePath: credentialsPath });
  if (options.preloadCredentials) await store.save(CREDENTIALS);

  const settingsPath = path.join(directory, 'remote-access.settings.json');
  const settings = createRemoteAccessSettingsStore({ filePath: settingsPath });
  const hub = resolveRemoteAccessHubConfig({
    env: options.env ?? {},
    savedHubUrl: settings.read().savedHubUrl,
  });

  const wiringBases: string[] = [];
  const flowBases: string[] = [];
  const createWiring = (baseUrl: string): Pick<CloudWiring, 'baseUrl' | 'client' | 'store' | 'startDeviceFlow'> => {
    wiringBases.push(baseUrl);
    return {
      baseUrl,
      store,
      client: {
        authorize: async () => AUTHORIZATION,
        pollToken: async () => ({ kind: 'pending' as const, retryAfterSeconds: 5 }),
        heartbeat: async () => ({
          ok: true as const,
          serverTime: new Date().toISOString(),
          nextHeartbeatSeconds: 30,
          status: 'active' as const,
        }),
        rotateSecret: async () => ({ instanceSecret: 'rotated', rotatedAt: new Date().toISOString() }),
        disconnect: async () => {},
      },
      startDeviceFlow(_input, flowOptions) {
        flowBases.push(baseUrl);
        flowOptions?.onAuthorization?.(AUTHORIZATION);
        return new Promise<StoredConnectorCredentials>(() => {});
      },
    };
  };

  const service = createRemoteAccessService({
    wiring: createWiring(hub.hubUrl),
    createWiring,
    hub,
    createTunnel: () => ({
      start(): void {},
      async stop(): Promise<void> {},
      getState() { return { state: 'stopped' as const, pid: null, lastError: null }; },
    }),
    heartbeat: {
      setTimeoutImpl: () => ({ unref() {} } as unknown as ReturnType<typeof setTimeout>),
      clearTimeoutImpl: () => {},
    },
  });
  await service.start();
  await settle();

  const probeCalls: Array<{ url: string; method: string }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    probeCalls.push({ url: String(input), method: init?.method ?? 'GET' });
    if (options.probeResponse) return options.probeResponse();
    return new Response('ok', { status: options.reachable === false ? 503 : 200 });
  };

  const app = express();
  app.use(express.json());
  app.use('/api/remote-access', createRemoteAccessRouter(service, {
    settings,
    fetchImpl,
    healthTimeoutMs: 50,
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    service,
    settings,
    wiringBases,
    flowBases,
    probeCalls,
  };
}

function request(
  harness: Harness,
  method: string,
  route: string,
  body?: unknown,
): Promise<Response> {
  return fetch(`${harness.baseUrl}${route}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

test('GET reports the default source and editable=true; a PUT probes /health, persists, and rebuilds the connector', async (t) => {
  const harness = await startHarness(t);

  const initial = await jsonOf(await request(harness, 'GET', '/api/remote-access/config'));
  assert.equal(initial.source, 'default');
  assert.equal(initial.editable, true);
  assert.equal(initial.hubUrl, 'https://hub.cloudpit.dev/api/connector');
  assert.equal(initial.hubOrigin, 'https://hub.cloudpit.dev');
  assert.equal(initial.savedHubUrl, null);

  const response = await request(harness, 'PUT', '/api/remote-access/config', {
    hubUrl: 'https://dev.cloudpit.dev',
  });
  assert.equal(response.status, 200);
  const saved = await jsonOf(response);
  assert.equal(saved.source, 'setting');
  assert.equal(saved.editable, true);
  assert.equal(saved.hubUrl, 'https://dev.cloudpit.dev/api/connector');
  assert.equal(saved.hubOrigin, 'https://dev.cloudpit.dev');
  assert.equal(saved.savedHubUrl, 'https://dev.cloudpit.dev/api/connector');

  assert.deepEqual(harness.probeCalls, [
    { url: 'https://dev.cloudpit.dev/health', method: 'GET' },
  ], 'the probe is a GET on <hub-origin>/health and nothing else');

  const persisted = JSON.parse(await readFile(harness.settings.path, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(persisted, { hubUrl: 'https://dev.cloudpit.dev/api/connector' });
  assert.equal(harness.wiringBases.at(-1), 'https://dev.cloudpit.dev/api/connector', 'the connector is rebuilt on the new base');

  const after = await jsonOf(await request(harness, 'GET', '/api/remote-access/config'));
  assert.equal(after.source, 'setting');

  // The next device flow must use the new hub, not the one the client started on.
  const connect = await request(harness, 'POST', '/api/remote-access/connect');
  assert.equal(connect.status, 200);
  assert.equal(harness.flowBases.at(-1), 'https://dev.cloudpit.dev/api/connector');

  for (const surface of [JSON.stringify(initial), JSON.stringify(saved), JSON.stringify(after)]) {
    assert.ok(!surface.includes(TUNNEL_TOKEN));
    assert.ok(!surface.includes(INSTANCE_SECRET));
  }

  // Disconnecting and saving the default restores source=default without a restart.
  assert.equal((await request(harness, 'POST', '/api/remote-access/disconnect')).status, 200);
  const restored = await request(harness, 'PUT', '/api/remote-access/config', {
    hubUrl: 'https://hub.cloudpit.dev/api/connector',
  });
  assert.equal(restored.status, 200);
  const restoredConfig = await jsonOf(restored);
  assert.equal(restoredConfig.source, 'default');
  assert.equal(restoredConfig.savedHubUrl, null);
  assert.equal(restoredConfig.hubUrl, 'https://hub.cloudpit.dev/api/connector');
});

test('the PITLANE_BASE_URL lock is reported as source=env/editable=false and PUT is refused', async (t) => {
  const harness = await startHarness(t, {
    env: { PITLANE_BASE_URL: 'https://dev.cloudpit.dev' },
  });

  const config = await jsonOf(await request(harness, 'GET', '/api/remote-access/config'));
  assert.equal(config.source, 'env');
  assert.equal(config.editable, false);
  assert.equal(config.hubUrl, 'https://dev.cloudpit.dev/api/connector');

  const response = await request(harness, 'PUT', '/api/remote-access/config', {
    hubUrl: 'https://hub.cloudpit.dev',
  });
  assert.equal(response.status, 409);
  const error = (await jsonOf(response)).error as Record<string, unknown>;
  assert.equal(error.code, 'HUB_URL_MANAGED_BY_ENV');
  assert.deepEqual(harness.probeCalls, [], 'an env-locked save never probes');
});

test('PUT while connected answers 409 REMOTE_ACCESS_DISCONNECT_FIRST', async (t) => {
  const harness = await startHarness(t, { preloadCredentials: true });
  assert.equal((await harness.service.status()).status, 'connected');

  const response = await request(harness, 'PUT', '/api/remote-access/config', {
    hubUrl: 'https://dev.cloudpit.dev',
  });
  assert.equal(response.status, 409);
  assert.equal(((await jsonOf(response)).error as Record<string, unknown>).code, 'REMOTE_ACCESS_DISCONNECT_FIRST');
  assert.deepEqual(harness.probeCalls, []);
});

test('PUT while pending answers 409 REMOTE_ACCESS_DISCONNECT_FIRST', async (t) => {
  const harness = await startHarness(t);
  const connect = await request(harness, 'POST', '/api/remote-access/connect');
  assert.equal(connect.status, 200);
  assert.equal((await harness.service.status()).status, 'pending');

  const response = await request(harness, 'PUT', '/api/remote-access/config', {
    hubUrl: 'https://dev.cloudpit.dev',
  });
  assert.equal(response.status, 409);
  assert.equal(((await jsonOf(response)).error as Record<string, unknown>).code, 'REMOTE_ACCESS_DISCONNECT_FIRST');
});

test('an unreachable hub is 502 HUB_UNREACHABLE unless force:true', async (t) => {
  const harness = await startHarness(t, { reachable: false });

  const refused = await request(harness, 'PUT', '/api/remote-access/config', {
    hubUrl: 'https://dev.cloudpit.dev',
  });
  assert.equal(refused.status, 502);
  assert.equal(((await jsonOf(refused)).error as Record<string, unknown>).code, 'HUB_UNREACHABLE');
  assert.deepEqual(harness.probeCalls, [
    { url: 'https://dev.cloudpit.dev/health', method: 'GET' },
  ]);
  assert.equal(harness.wiringBases.at(-1), 'https://hub.cloudpit.dev/api/connector', 'a refused save does not rebuild');

  const forced = await request(harness, 'PUT', '/api/remote-access/config', {
    hubUrl: 'https://dev.cloudpit.dev',
    force: true,
  });
  assert.equal(forced.status, 200);
  assert.equal((await jsonOf(forced)).source, 'setting');
  assert.equal(harness.probeCalls.length, 1, 'force skips the probe');
  assert.equal(harness.wiringBases.at(-1), 'https://dev.cloudpit.dev/api/connector');
});

test('an arbitrary path or a malformed body is 400 INVALID_HUB_URL and never probes', async (t) => {
  const harness = await startHarness(t);
  for (const body of [
    { hubUrl: 'https://dev.cloudpit.dev/api/nope' },
    { hubUrl: 'ftp://dev.cloudpit.dev' },
    { hubUrl: '' },
    { hub: 'https://dev.cloudpit.dev' },
  ]) {
    const response = await request(harness, 'PUT', '/api/remote-access/config', body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(((await jsonOf(response)).error as Record<string, unknown>).code, 'INVALID_HUB_URL');
  }
  assert.deepEqual(harness.probeCalls, []);
});

test('POST /config/test probes /health only and reports reachability', async (t) => {
  const harness = await startHarness(t, { reachable: false });
  const response = await request(harness, 'POST', '/api/remote-access/config/test', {
    hubUrl: 'http://127.0.0.1:8788',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await jsonOf(response), {
    hubUrl: 'http://127.0.0.1:8788/api/connector',
    hubOrigin: 'http://127.0.0.1:8788',
    reachable: false,
  });
  assert.deepEqual(harness.probeCalls, [
    { url: 'http://127.0.0.1:8788/health', method: 'GET' },
  ]);
  assert.ok(
    harness.probeCalls.every((call) => !call.url.includes('/device/authorize')),
    'device authorization is never used as the health probe',
  );
});
