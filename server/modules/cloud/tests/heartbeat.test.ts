/**
 * Criterion file for the connector heartbeat loop (M2-4).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/heartbeat.test.ts
 *
 * Drives the real M2-1 connector client (transport + frozen-contract response
 * readers) against a scripted loopback control plane. Covers the states the
 * contract defines: 200 `active`, 200 `suspended`, 401 `revoked`, 429 and 503
 * with `Retry-After`, and 400 `provisioning`; asserts the payload matches the
 * frozen contract, that `nextHeartbeatSeconds` drives the loop, and that no
 * tunnel token or instance secret reaches a log event or unredacted error.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { createCloudLifecycle } from '../cloudflared/cloud-lifecycle.service.js';
import { createConnectorClient } from '../connector-client.service.js';
import {
  type HeartbeatLogEvent,
  type HeartbeatReadings,
  buildHeartbeatPayload,
  createHeartbeatService,
} from '../heartbeat.service.js';

const TUNNEL_TOKEN = 'tunnel-token-6c1f4a3d-not-for-logs';
const INSTANCE_SECRET = 'instance-secret-92b7e5d0-not-for-logs';
const SENT_AT = '2026-12-17T00:00:00.000Z';

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
type Captured = { url: string; headers: http.IncomingHttpHeaders; body: unknown };

function readings(overrides: Partial<HeartbeatReadings> = {}): HeartbeatReadings {
  return {
    cloudflared: {
      state: 'connected',
      version: '2026.12.1',
      pid: 4242,
      lastError: `handshake failed token=${TUNNEL_TOKEN}`,
    },
    version: '3.1.0',
    uptimeSeconds: 3600,
    provider: 'claude',
    hostname: 'host-1',
    publicOrigin: 'https://demo.cloudpit.dev',
    ...overrides,
  };
}

async function withControlPlane(
  run: (context: {
    baseUrl: string;
    reply: (reply: Reply) => void;
    requests: Captured[];
  }) => Promise<void>,
): Promise<void> {
  const requests: Captured[] = [];
  const queue: Reply[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown = null;
      try {
        body = raw.length > 0 ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      requests.push({ url: request.url ?? '', headers: request.headers, body });
      const reply = queue.shift() ?? { status: 500, body: { error: 'internal_error', errorDescription: 'no scripted reply', requestId: 'none' } };
      response.writeHead(reply.status, {
        'content-type': 'application/json',
        connection: 'close',
        ...reply.headers,
      });
      response.end(JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run({ baseUrl: `http://127.0.0.1:${port}`, reply: (reply) => queue.push(reply), requests });
  } finally {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  }
}

function serviceFor(baseUrl: string, options: {
  logs?: HeartbeatLogEvent[];
  onStatus?: (status: 'active' | 'suspended' | 'revoked') => void | Promise<void>;
  setTimer?: (handler: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
} = {}) {
  return createHeartbeatService({
    client: createConnectorClient({
      baseUrl,
      clientVersion: 'test',
      platform: 'linux',
      arch: 'x64',
    }),
    instanceId: 'instance-1',
    instanceSecret: INSTANCE_SECRET,
    read: () => readings(),
    secrets: [TUNNEL_TOKEN],
    now: () => new Date(SENT_AT),
    logger: (event) => options.logs?.push(event),
    ...(options.onStatus ? { onStatus: options.onStatus } : {}),
    ...(options.setTimer ? { setTimeoutImpl: options.setTimer } : {}),
    ...(options.clearTimer ? { clearTimeoutImpl: options.clearTimer } : {}),
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('200 active sends the contract payload and schedules nextHeartbeatSeconds', async () => {
  await withControlPlane(async ({ baseUrl, reply, requests }) => {
    reply({ status: 200, body: { ok: true, serverTime: SENT_AT, nextHeartbeatSeconds: 30, status: 'active' } });
    const service = serviceFor(baseUrl);
    const outcome = await service.sendNow();

    assert.equal(outcome.kind, 'ok');
    if (outcome.kind === 'ok') {
      assert.equal(outcome.result.status, 'active');
      assert.equal(outcome.result.nextHeartbeatSeconds, 30);
    }
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, '/instances/instance-1/heartbeat');
    assert.equal(requests[0]?.headers.authorization, `Bearer ${INSTANCE_SECRET}`);
    assert.deepEqual(requests[0]?.body, {
      sentAt: SENT_AT,
      cloudflared: {
        state: 'connected',
        version: '2026.12.1',
        pid: 4242,
        lastError: 'handshake failed token=[REDACTED]',
      },
      cloudpit: { version: '3.1.0', uptimeSeconds: 3600, provider: 'claude', hostname: 'host-1' },
      publicOrigin: 'https://demo.cloudpit.dev',
    });
    assert.equal(service.getState().status, 'active');
    assert.equal(service.getState().nextHeartbeatSeconds, 30);
  });
});

test('200 suspended reaches the lifecycle, which stops cloudflared and keeps credentials', async () => {
  await withControlPlane(async ({ baseUrl, reply }) => {
    const calls: string[] = [];
    const lifecycle = createCloudLifecycle({
      tunnel: { start: () => calls.push('start'), stop: async () => { calls.push('stop'); } },
      credentials: { load: async () => null },
    });
    reply({ status: 200, body: { ok: true, serverTime: SENT_AT, nextHeartbeatSeconds: 45, status: 'active' } });
    reply({ status: 200, body: { ok: true, serverTime: SENT_AT, nextHeartbeatSeconds: 30, status: 'suspended' } });
    const service = serviceFor(baseUrl, {
      onStatus: async (status) => {
        await lifecycle.applyStatus(status);
      },
    });

    const active = await service.sendNow();
    assert.equal(active.kind, 'ok');
    assert.deepEqual(calls, ['start']);
    assert.equal(lifecycle.getSnapshot().status, 'active');

    const suspended = await service.sendNow();
    assert.equal(suspended.kind, 'ok');
    assert.deepEqual(calls, ['start', 'stop']);
    assert.equal(lifecycle.getSnapshot().status, 'suspended');
    assert.equal(service.getState().status, 'suspended');
    assert.equal(service.getState().nextHeartbeatSeconds, 30);
  });
});

test('401 revoked stops the loop for good and is not retried', async () => {
  await withControlPlane(async ({ baseUrl, reply, requests }) => {
    reply({
      status: 401,
      body: { error: 'revoked', errorDescription: 'Instance has been revoked.', requestId: 'req-1' },
    });
    const logs: HeartbeatLogEvent[] = [];
    const service = serviceFor(baseUrl, { logs });

    const outcome = await service.sendNow();
    assert.equal(outcome.kind, 'revoked');
    assert.equal(service.getState().status, 'revoked');
    assert.equal(logs.filter((event) => event.type === 'revoked').length, 1);

    const second = await service.sendNow();
    assert.equal(second.kind, 'revoked');
    assert.equal(requests.length, 1, 'a revoked instance must not send further heartbeats');
  });
});

test('429 honors Retry-After and backs off exponentially with the attempt counter in the log', async () => {
  await withControlPlane(async ({ baseUrl, reply }) => {
    const logs: HeartbeatLogEvent[] = [];
    for (let index = 0; index < 3; index += 1) {
      reply({
        status: 429,
        headers: { 'retry-after': '1' },
        body: { error: 'rate_limited', errorDescription: 'Too many requests.', requestId: `req-${index}` },
      });
    }
    const service = createHeartbeatService({
      client: createConnectorClient({ baseUrl, clientVersion: 'test', platform: 'linux', arch: 'x64' }),
      instanceId: 'instance-1',
      instanceSecret: INSTANCE_SECRET,
      read: () => readings(),
      now: () => new Date(SENT_AT),
      logger: (event) => logs.push(event),
      initialBackoffSeconds: 1,
      jitterRatio: 0,
      random: () => 0.5,
    });

    const first = await service.sendNow();
    const second = await service.sendNow();
    const third = await service.sendNow();
    assert.deepEqual(
      [first, second, third].map((outcome) => (outcome.kind === 'retry' ? [outcome.attempt, outcome.delaySeconds] : null)),
      [[1, 1], [2, 2], [3, 4]],
    );
    const retries = logs.filter((event) => event.type === 'retry');
    assert.deepEqual(retries.map((event) => (event.type === 'retry' ? event.delaySeconds : null)), [1, 2, 4]);
  });
});

test('503 honors a larger Retry-After as the backoff floor', async () => {
  await withControlPlane(async ({ baseUrl, reply }) => {
    reply({
      status: 503,
      headers: { 'retry-after': '2' },
      body: { error: 'provisioning_unavailable', errorDescription: 'Cloudflare is unavailable.', requestId: 'req-503' },
    });
    const service = createHeartbeatService({
      client: createConnectorClient({ baseUrl, clientVersion: 'test', platform: 'linux', arch: 'x64' }),
      instanceId: 'instance-1',
      instanceSecret: INSTANCE_SECRET,
      read: () => readings(),
      now: () => new Date(SENT_AT),
      initialBackoffSeconds: 1,
      jitterRatio: 0,
      random: () => 0.5,
    });
    const outcome = await service.sendNow();
    assert.equal(outcome.kind, 'retry');
    if (outcome.kind === 'retry') {
      assert.equal(outcome.error.code, 'provisioning_unavailable');
      assert.equal(outcome.delaySeconds, 2);
    }
  });
});

test('400 provisioning is retryable even without Retry-After', async () => {
  await withControlPlane(async ({ baseUrl, reply }) => {
    reply({
      status: 400,
      body: { error: 'provisioning', errorDescription: 'Tunnel is still provisioning.', requestId: 'req-400' },
    });
    const service = createHeartbeatService({
      client: createConnectorClient({ baseUrl, clientVersion: 'test', platform: 'linux', arch: 'x64' }),
      instanceId: 'instance-1',
      instanceSecret: INSTANCE_SECRET,
      read: () => readings(),
      now: () => new Date(SENT_AT),
      initialBackoffSeconds: 1,
      jitterRatio: 0,
      random: () => 0.5,
    });
    const outcome = await service.sendNow();
    assert.equal(outcome.kind, 'retry');
    if (outcome.kind === 'retry') {
      assert.equal(outcome.error.code, 'provisioning');
      assert.equal(outcome.delaySeconds, 1);
    }
  });
});

test('nextHeartbeatSeconds is honored inside the 30-60 second window', async () => {
  await withControlPlane(async ({ baseUrl, reply }) => {
    const service = serviceFor(baseUrl);
    reply({ status: 200, body: { ok: true, serverTime: SENT_AT, nextHeartbeatSeconds: 60, status: 'active' } });
    await service.sendNow();
    assert.equal(service.getState().nextHeartbeatSeconds, 60);

    reply({ status: 200, body: { ok: true, serverTime: SENT_AT, nextHeartbeatSeconds: 10, status: 'active' } });
    await service.sendNow();
    assert.equal(service.getState().nextHeartbeatSeconds, 30);

    reply({ status: 200, body: { ok: true, serverTime: SENT_AT, nextHeartbeatSeconds: 300, status: 'active' } });
    await service.sendNow();
    assert.equal(service.getState().nextHeartbeatSeconds, 60);
  });
});

test('start() sends immediately and schedules the reported interval; stop() clears it', async () => {
  await withControlPlane(async ({ baseUrl, reply }) => {
    reply({ status: 200, body: { ok: true, serverTime: SENT_AT, nextHeartbeatSeconds: 60, status: 'active' } });
    const timers: Array<{ cleared: boolean; ms: number }> = [];
    const service = serviceFor(baseUrl, {
      setTimer: (_handler, ms) => {
        const entry = { cleared: false, ms };
        timers.push(entry);
        return entry as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: (timer) => {
        (timer as unknown as { cleared: boolean }).cleared = true;
      },
    });

    service.start();
    await waitFor(() => timers.length > 0);
    assert.equal(timers[0]?.ms, 60_000);
    service.stop();
    assert.equal(timers[0]?.cleared, true);
  });
});

test('no tunnel token or instance secret reaches a log event or an unredacted error', async () => {
  await withControlPlane(async ({ baseUrl, reply }) => {
    reply({
      status: 500,
      body: {
        error: 'internal_error',
        errorDescription: `boom ${TUNNEL_TOKEN} ${INSTANCE_SECRET}`,
        requestId: 'req-500',
      },
    });
    const logs: HeartbeatLogEvent[] = [];
    const service = serviceFor(baseUrl, { logs });
    const outcome = await service.sendNow();

    assert.equal(outcome.kind, 'retry');
    const state = service.getState();
    assert.ok(state.lastError);
    assert.ok(!state.lastError.includes(TUNNEL_TOKEN));
    assert.ok(!state.lastError.includes(INSTANCE_SECRET));
    const serialized = JSON.stringify(logs);
    assert.ok(!serialized.includes(TUNNEL_TOKEN));
    assert.ok(!serialized.includes(INSTANCE_SECRET));

    const payload = buildHeartbeatPayload(readings(), new Date(SENT_AT), [TUNNEL_TOKEN, INSTANCE_SECRET]);
    const payloadText = JSON.stringify(payload);
    assert.ok(!payloadText.includes(TUNNEL_TOKEN));
    assert.ok(!payloadText.includes(INSTANCE_SECRET));
  });
});
