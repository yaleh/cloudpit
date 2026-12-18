/**
 * Criterion file for the connector instance lifecycle (M2-4).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloud-lifecycle.test.ts
 *
 * `active` starts cloudflared, `suspended` stops it without touching the 0600
 * credential store, and `revoked` stops it permanently while refusing to hand
 * the stored credentials out. Reapplying the same status is idempotent, and a
 * revoked instance never starts again.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createCloudCredentialsStore } from '../contract/cloud-credentials.store.js';
import { createCloudLifecycle, type CloudLifecycleLogEvent } from '../cloudflared/cloud-lifecycle.service.js';

const TUNNEL_TOKEN = 'tunnel-token-lifecycle-secret';
const INSTANCE_SECRET = 'instance-secret-lifecycle-secret';

function fakeTunnel(): { calls: string[]; start(): void; stop(): Promise<void> } {
  const calls: string[] = [];
  return {
    calls,
    start(): void {
      calls.push('start');
    },
    async stop(): Promise<void> {
      calls.push('stop');
    },
  };
}

async function withCredentials(
  run: (context: {
    store: ReturnType<typeof createCloudCredentialsStore>;
    filePath: string;
  }) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'cloud-lifecycle-'));
  const filePath = path.join(directory, 'credentials.json');
  const store = createCloudCredentialsStore({ filePath });
  await store.save({
    instanceId: 'instance-1',
    instanceName: 'workstation',
    slug: 'demo',
    publicOrigin: 'https://demo.cloudpit.dev',
    tunnelToken: TUNNEL_TOKEN,
    instanceSecret: INSTANCE_SECRET,
    connectorApiVersion: 1,
  });
  try {
    await run({ store, filePath });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('suspended stops cloudflared and keeps the credentials on disk', async () => {
  await withCredentials(async ({ store, filePath }) => {
    const tunnel = fakeTunnel();
    const lifecycle = createCloudLifecycle({ tunnel, credentials: store });

    await lifecycle.applyStatus('active');
    assert.deepEqual(tunnel.calls, ['start']);
    assert.equal(lifecycle.getSnapshot().status, 'active');

    await lifecycle.applyStatus('suspended');
    assert.deepEqual(tunnel.calls, ['start', 'stop']);
    assert.equal(lifecycle.getSnapshot().status, 'suspended');
    assert.equal(lifecycle.retainsCredentials(), true);
    assert.equal(existsSync(filePath), true);
    const stored = await store.load();
    assert.equal(stored?.tunnelToken, TUNNEL_TOKEN);
    assert.equal(stored?.instanceSecret, INSTANCE_SECRET);
  });
});

test('active resumes cloudflared after a suspension without a new Device Flow', async () => {
  await withCredentials(async ({ store }) => {
    const tunnel = fakeTunnel();
    const lifecycle = createCloudLifecycle({ tunnel, credentials: store });

    await lifecycle.applyStatus('active');
    await lifecycle.applyStatus('suspended');
    await lifecycle.applyStatus('active');

    assert.deepEqual(tunnel.calls, ['start', 'stop', 'start']);
    assert.equal(lifecycle.getSnapshot().status, 'active');
    assert.equal(lifecycle.getSnapshot().transitions, 3);
  });
});

test('revoked stops cloudflared, ignores credentials, and never starts again', async () => {
  await withCredentials(async ({ store, filePath }) => {
    const tunnel = fakeTunnel();
    const lifecycle = createCloudLifecycle({ tunnel, credentials: store });

    await lifecycle.applyStatus('active');
    await lifecycle.applyStatus('revoked');
    assert.deepEqual(tunnel.calls, ['start', 'stop']);
    assert.equal(lifecycle.getSnapshot().status, 'revoked');
    assert.equal(lifecycle.retainsCredentials(), false);

    assert.equal(await lifecycle.readCredentials(), null);
    assert.equal(existsSync(filePath), true, 'revoked keeps the file but refuses its contents');
    assert.equal((await store.load())?.instanceSecret, INSTANCE_SECRET);

    await lifecycle.applyStatus('active');
    assert.deepEqual(tunnel.calls, ['start', 'stop'], 'revoked must not restart cloudflared');
    assert.equal(lifecycle.getSnapshot().status, 'revoked');
    assert.equal(await lifecycle.readCredentials(), null);
  });
});

test('reapplying the same status is idempotent', async () => {
  await withCredentials(async ({ store }) => {
    const tunnel = fakeTunnel();
    const lifecycle = createCloudLifecycle({ tunnel, credentials: store });

    await lifecycle.applyStatus('active');
    await lifecycle.applyStatus('active');
    await lifecycle.applyStatus('suspended');
    await lifecycle.applyStatus('suspended');
    assert.deepEqual(tunnel.calls, ['start', 'stop']);
    assert.equal(lifecycle.getSnapshot().transitions, 2);

    await lifecycle.applyStatus('revoked');
    await lifecycle.applyStatus('revoked');
    assert.deepEqual(tunnel.calls, ['start', 'stop']);
    assert.equal(lifecycle.getSnapshot().transitions, 3);
  });
});

test('revoked as the first status still stops a running tunnel', async () => {
  await withCredentials(async ({ store }) => {
    const tunnel = fakeTunnel();
    const lifecycle = createCloudLifecycle({ tunnel, credentials: store });

    await lifecycle.applyStatus('revoked');
    assert.deepEqual(tunnel.calls, ['stop']);
    assert.equal(await lifecycle.readCredentials(), null);
  });
});

test('lifecycle log events never carry connector secrets', async () => {
  await withCredentials(async ({ store }) => {
    const tunnel = fakeTunnel();
    const logs: CloudLifecycleLogEvent[] = [];
    const lifecycle = createCloudLifecycle({
      tunnel,
      credentials: store,
      logger: (event) => logs.push(event),
    });

    await lifecycle.applyStatus('active');
    await lifecycle.applyStatus('suspended');
    await lifecycle.applyStatus('active');
    await lifecycle.applyStatus('revoked');

    const serialized = JSON.stringify(logs);
    assert.ok(logs.length > 0);
    assert.ok(!serialized.includes(TUNNEL_TOKEN));
    assert.ok(!serialized.includes(INSTANCE_SECRET));
  });
});
