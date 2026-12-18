/**
 * Criterion file for the Cloudpit Connector API v1 client + Device Flow (M2-1).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts
 *
 * The harness drives the FROZEN contract's own reference server
 * (`mock-server.mjs` from Pitlane `connector-api-v1.0.0`, commit b4d53c9) rather
 * than a hand-written fake. The resolver prefers the vendored copy
 * (`vendor/connector-v1/`, vendored by M2-5), then `CONNECTOR_CONTRACT_DIR` /
 * `PITLANE_CONTRACT_DIR`, then the Pitlane checkout the workspace pins. No
 * OpenAPI shape is duplicated here.
 *
 * Covers: authorize 200; authorization_pending; slow_down; expired_token;
 * access_denied; quota_exceeded; provisioning (400 + Retry-After);
 * provisioning_unavailable (503 + Retry-After); rotate-secret idempotent
 * replay without the old secret; old secret 401 / new secret 200; missing
 * Connector-API-Version -> 426; missing Idempotency-Key -> 400; credentials
 * persisted atomically at 0600 before the cloudflared-start boundary, with no
 * secret in logs or argv.
 */
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  createCloudCredentialsStore,
  type StoredConnectorCredentials,
} from '../contract/cloud-credentials.store.js';
import {
  ConnectorRequestError,
  type HeartbeatPayload,
} from '../contract/connector-contract.types.js';
import { createConnectorClient } from '../connector-client.service.js';
import { runDeviceFlow } from '../device-flow.service.js';
import {
  DEFAULT_PITLANE_BASE_URL,
  PITLANE_BASE_URL_ENV,
  createCloudWiring,
} from '../cloud-wiring.service.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

type ContractMock = {
  server: { close(callback: (error?: Error) => void): void };
  state: unknown;
  port: number;
};

type ContractModule = {
  startMockServer(options?: { port?: number; host?: string }): Promise<ContractMock>;
};

/** The vendored copy wins; the canonical checkout is the fallback for M2-1 before M2-5 lands. */
function contractDirCandidates(): string[] {
  return [
    process.env.CONNECTOR_CONTRACT_DIR,
    path.join(REPO_ROOT, 'vendor/connector-v1'),
    process.env.PITLANE_CONTRACT_DIR,
    '/home/yale/work/pitlane/docs/contracts/connector-v1',
  ].filter((value): value is string => typeof value === 'string' && value.length > 0);
}

async function loadContractMock(): Promise<ContractModule> {
  for (const directory of contractDirCandidates()) {
    const entry = path.join(directory, 'mock-server.mjs');
    if (!existsSync(entry)) continue;
    const loaded = await import(pathToFileURL(entry).href) as Partial<ContractModule>;
    if (typeof loaded.startMockServer !== 'function') {
      throw new Error(`${entry} does not export startMockServer`);
    }
    return loaded as ContractModule;
  }
  throw new Error(
    'Frozen connector contract mock-server.mjs not found. Vendor it under vendor/connector-v1/ or set CONNECTOR_CONTRACT_DIR.',
  );
}

function makeClient(baseUrl: string, fetchImpl?: typeof fetch) {
  return createConnectorClient({
    baseUrl,
    clientVersion: '3.1.0-test',
    platform: 'linux',
    arch: 'x64',
    ...(fetchImpl ? { fetchImpl } : {}),
  });
}

async function withMock(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const contract = await loadContractMock();
  const started = await contract.startMockServer({ port: 0 });
  try {
    await run(`http://127.0.0.1:${started.port}/api/connector`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      started.server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

async function control(
  baseUrl: string,
  route: string,
  body: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/_mock${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`mock control ${route} failed: HTTP ${response.status}`);
  return await response.json() as Record<string, unknown>;
}

async function authorizeAndApprove(baseUrl: string, client = makeClient(baseUrl)) {
  const authorization = await client.authorize({ instanceName: 'm2-1-test' });
  await control(baseUrl, '/device/approve', {
    userCode: authorization.userCode,
    instanceName: 'm2-1-test',
  });
  return { client, authorization };
}

function heartbeat(sentAt = new Date().toISOString()): HeartbeatPayload {
  return {
    sentAt,
    cloudflared: { state: 'connected', version: '2026.1.0', pid: 4321 },
    cloudpit: { version: '3.1.0-test', uptimeSeconds: 12, hostname: 'test-host' },
  };
}

test('AC1: authorize 200 returns a device code, user code, verification URI and interval', async () => {
  await withMock(async (baseUrl) => {
    const client = makeClient(baseUrl);
    const authorization = await client.authorize({ instanceName: 'm2-1-test' });
    assert.match(authorization.deviceCode, /^dc_mock_[A-Za-z0-9_-]+$/);
    assert.match(authorization.userCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.match(authorization.verificationUri, /^http:\/\/127\.0\.0\.1:\d+\/activate$/);
    assert.equal(authorization.expiresIn, 600);
    assert.equal(authorization.interval, 5);
  });
});

test('AC1: authorization_pending keeps the caller polling at the returned interval', async () => {
  await withMock(async (baseUrl) => {
    const client = makeClient(baseUrl);
    const authorization = await client.authorize();
    assert.deepEqual(await client.pollToken(authorization.deviceCode), {
      kind: 'pending',
      retryAfterSeconds: 5,
    });
  });
});

test('AC1: polling faster than the interval returns slow_down', async () => {
  await withMock(async (baseUrl) => {
    const client = makeClient(baseUrl);
    const authorization = await client.authorize();
    assert.equal((await client.pollToken(authorization.deviceCode)).kind, 'pending');
    assert.deepEqual(await client.pollToken(authorization.deviceCode), {
      kind: 'slow_down',
      retryAfterSeconds: 5,
    });
  });
});

test('AC1: an expired device code is a terminal expired_token error', async () => {
  await withMock(async (baseUrl) => {
    const client = makeClient(baseUrl);
    const authorization = await client.authorize();
    await control(baseUrl, '/device/expire', { userCode: authorization.userCode });
    const result = await client.pollToken(authorization.deviceCode);
    assert.equal(result.kind, 'error');
    if (result.kind !== 'error') return;
    assert.equal(result.error.code, 'expired_token');
    assert.equal(result.error.status, 400);
  });
});

test('AC1: a denied request surfaces access_denied', async () => {
  await withMock(async (baseUrl) => {
    const client = makeClient(baseUrl);
    const authorization = await client.authorize();
    await control(baseUrl, '/device/deny', { userCode: authorization.userCode });
    const result = await client.pollToken(authorization.deviceCode);
    assert.equal(result.kind, 'error');
    if (result.kind !== 'error') return;
    assert.equal(result.error.code, 'access_denied');
  });
});

test('AC1: quota_exceeded surfaces the 403 and the quota details', async () => {
  await withMock(async (baseUrl) => {
    const client = makeClient(baseUrl);
    await control(baseUrl, '/config', { maxInstances: 0 });
    const authorization = await client.authorize();
    await control(baseUrl, '/device/approve', { userCode: authorization.userCode });
    const result = await client.pollToken(authorization.deviceCode);
    assert.equal(result.kind, 'error');
    if (result.kind !== 'error') return;
    assert.equal(result.error.code, 'quota_exceeded');
    assert.equal(result.error.status, 403);
    assert.equal(result.error.details?.limit, 0);
  });
});

test('AC1: provisioning (400) is retryable and carries Retry-After', async () => {
  await withMock(async (baseUrl) => {
    const client = makeClient(baseUrl);
    const authorization = await client.authorize();
    await control(baseUrl, '/device/fail', {
      userCode: authorization.userCode,
      error: 'provisioning',
      details: { retryAfterSeconds: 3 },
    });
    assert.deepEqual(await client.pollToken(authorization.deviceCode), {
      kind: 'provisioning',
      retryAfterSeconds: 3,
    });
  });
});

test('AC1: provisioning_unavailable (503) is a retryable error with Retry-After', async () => {
  await withMock(async (baseUrl) => {
    const client = makeClient(baseUrl);
    const authorization = await client.authorize();
    await control(baseUrl, '/device/fail', {
      userCode: authorization.userCode,
      error: 'provisioning_unavailable',
      details: { retryAfterSeconds: 7 },
    });
    const result = await client.pollToken(authorization.deviceCode);
    assert.equal(result.kind, 'error');
    if (result.kind !== 'error') return;
    assert.equal(result.error.code, 'provisioning_unavailable');
    assert.equal(result.error.status, 503);
    assert.equal(result.error.retryAfterSeconds, 7);
  });
});

test('AC2: rotate-secret replays the same new secret without the old secret; old 401, new 200', async () => {
  await withMock(async (baseUrl) => {
    const { client, authorization } = await authorizeAndApprove(baseUrl);
    const ready = await client.pollToken(authorization.deviceCode);
    assert.equal(ready.kind, 'ready');
    if (ready.kind !== 'ready') return;
    const { instanceId, instanceSecret: oldSecret } = ready.credentials;
    const key = 'rotate-idempotency-0001';

    const rotated = await client.rotateSecret(instanceId, oldSecret, key, 'user_requested');
    assert.notEqual(rotated.instanceSecret, oldSecret);
    assert.ok(rotated.rotatedAt.length > 0);

    // The old secret is invalid immediately. The replay must still work, because
    // the key (not the credential) is what makes the retry recoverable.
    const replayWithOldSecret = await client.rotateSecret(instanceId, oldSecret, key, 'user_requested');
    assert.equal(replayWithOldSecret.instanceSecret, rotated.instanceSecret);

    const replayWithoutAnySecret = await client.rotateSecret(instanceId, '', key, 'user_requested');
    assert.equal(replayWithoutAnySecret.instanceSecret, rotated.instanceSecret);

    await assert.rejects(client.heartbeat(instanceId, oldSecret, heartbeat()), (error: unknown) => {
      assert.ok(error instanceof ConnectorRequestError);
      assert.equal(error.code, 'invalid_secret');
      assert.equal(error.status, 401);
      return true;
    });

    const beat = await client.heartbeat(instanceId, rotated.instanceSecret, heartbeat());
    assert.equal(beat.status, 'active');
    assert.equal(beat.nextHeartbeatSeconds, 30);
  });
});

test('AC4: missing Connector-API-Version is 426; missing Idempotency-Key on rotate is 400 invalid_request', async () => {
  await withMock(async (baseUrl) => {
    const unversioned = await fetch(`${baseUrl}/device/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client: 'cloudpit', clientVersion: '1', platform: 'linux', arch: 'x64' }),
    });
    assert.equal(unversioned.status, 426);
    assert.equal((await unversioned.json() as Record<string, unknown>).error, 'unsupported_version');

    const { client, authorization } = await authorizeAndApprove(baseUrl);
    const ready = await client.pollToken(authorization.deviceCode);
    assert.equal(ready.kind, 'ready');
    if (ready.kind !== 'ready') return;
    const { instanceId, instanceSecret } = ready.credentials;

    const keyless = await fetch(`${baseUrl}/instances/${instanceId}/rotate-secret`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'connector-api-version': '1',
        authorization: `Bearer ${instanceSecret}`,
      },
      body: '{}',
    });
    assert.equal(keyless.status, 400);
    assert.equal((await keyless.json() as Record<string, unknown>).error, 'invalid_request');

    // The client refuses to even send a keyless rotation: the response could be
    // lost, and the old secret is already gone.
    await assert.rejects(client.rotateSecret(instanceId, instanceSecret, ''), (error: unknown) => {
      assert.ok(error instanceof ConnectorRequestError);
      assert.equal(error.code, 'invalid_request');
      return true;
    });
  });
});

test('AC3: credentials persist atomically at 0600 before the cloudflared-start boundary, no secret in logs or argv', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'cloudpit-m2-1-'));
  try {
    await withMock(async (baseUrl) => {
      const client = makeClient(baseUrl);
      const store = createCloudCredentialsStore({
        filePath: path.join(directory, 'cloud-connector', 'credentials.json'),
      });

      const logged: string[] = [];
      const originalConsole = { log: console.log, warn: console.warn, error: console.error };
      console.log = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
      console.warn = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
      console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
      let persisted: StoredConnectorCredentials | undefined;
      let deviceCode = '';
      try {
        persisted = await runDeviceFlow(
          {
            client,
            store,
            sleep: async () => undefined,
            onAuthorization: async (authorization) => {
              deviceCode = authorization.deviceCode;
              await control(baseUrl, '/device/approve', {
                userCode: authorization.userCode,
                instanceName: 'm2-1-test',
              });
            },
          },
          {},
        );
      } finally {
        console.log = originalConsole.log;
        console.warn = originalConsole.warn;
        console.error = originalConsole.error;
      }

      // This is the boundary at which a supervisor would exec cloudflared:
      // the file must already be complete and private.
      assert.ok(persisted, 'runDeviceFlow must return the persisted credentials');
      const stat = statSync(store.path);
      assert.equal(stat.mode & 0o777, 0o600);
      const loaded = await store.load();
      assert.deepEqual(loaded, persisted);
      const leftovers = readdirSync(path.dirname(store.path)).filter((name) => name.endsWith('.tmp'));
      assert.deepEqual(leftovers, [], 'the atomic temp file must be renamed away, not left behind');

      for (const secret of [persisted.instanceSecret, persisted.tunnelToken, deviceCode]) {
        assert.ok(secret.length > 0);
        assert.ok(!logged.join('\n').includes(secret), 'a secret appeared in a log line');
        assert.ok(!process.argv.join(' ').includes(secret), 'a secret appeared in argv');
      }
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('AC3: the credential store refuses a group/world-readable file', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'cloudpit-m2-1-mode-'));
  try {
    const store = createCloudCredentialsStore({ filePath: path.join(directory, 'credentials.json') });
    await store.save({
      instanceId: '11111111-1111-4111-8111-111111111111',
      instanceName: 'm2-1-test',
      slug: 'm2-1-test',
      publicOrigin: 'https://m2-1-test.cloudpit.dev',
      tunnelToken: 'tunnel_mock_value',
      instanceSecret: 'cipl_mock_value_that_is_long_enough',
      connectorApiVersion: 1,
    });
    chmodSync(store.path, 0o644);
    await assert.rejects(store.load(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal((error as { code?: string }).code, 'insecure_permissions');
      return true;
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('AC5: PITLANE_BASE_URL is configurable and not hard-coded in source', () => {
  const previous = process.env[PITLANE_BASE_URL_ENV];
  try {
    delete process.env[PITLANE_BASE_URL_ENV];
    assert.equal(createCloudWiring().baseUrl, DEFAULT_PITLANE_BASE_URL);
    process.env[PITLANE_BASE_URL_ENV] = 'http://127.0.0.1:8787/api/connector';
    assert.equal(createCloudWiring().baseUrl, 'http://127.0.0.1:8787/api/connector');
    assert.throws(
      () => createCloudWiring({ baseUrl: 'http://example.com/api/connector' }),
      /HTTPS/,
    );

    const sources = [readFileSync(path.join(REPO_ROOT, 'server/cloud-wiring.ts'), 'utf8')];
    for (const name of readdirSync(path.join(REPO_ROOT, 'server/modules/cloud'))
      .filter((entry) => entry.endsWith('.ts'))) {
      sources.push(readFileSync(path.join(REPO_ROOT, 'server/modules/cloud', name), 'utf8'));
    }
    assert.equal(sources.flatMap((source) => source.match(/hub\.cloudpit\.dev/g) ?? []).length, 1);
    assert.equal(sources.flatMap((source) => source.match(/api\/connector/g) ?? []).length, 1);
  } finally {
    if (previous === undefined) delete process.env[PITLANE_BASE_URL_ENV];
    else process.env[PITLANE_BASE_URL_ENV] = previous;
  }
});
