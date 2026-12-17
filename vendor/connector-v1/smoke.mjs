#!/usr/bin/env node
/**
 * Contract smoke tests for Cloudpit Connector API v1.
 *
 * Default (no CONNECTOR_BASE_URL): starts a fresh reference mock per case and
 * runs every case.
 *
 * Against an external control plane:
 *   CONNECTOR_BASE_URL=https://hub.example/api/connector node smoke.mjs
 * runs the remote-safe subset (version negotiation only). Use --case for a
 * specific remote-safe case.
 *
 *   node smoke.mjs --list
 *   node smoke.mjs --case quota_exceeded
 *
 * Every error code in fixtures/errors.json has a matching `// case: <code>`
 * marker; contract-lint.mjs enforces that.
 */

import assert from 'node:assert/strict';
import { startMockServer } from './mock-server.mjs';

const EXTERNAL_BASE = process.env.CONNECTOR_BASE_URL
  ? process.env.CONNECTOR_BASE_URL.replace(/\/+$/, '')
  : null;

function makeClient(base) {
  return async function call(method, path, { body, token, version = 1, idempotencyKey } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (version !== null) headers['connector-api-version'] = String(version);
    if (token) headers.authorization = `Bearer ${token}`;
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      data: text ? JSON.parse(text) : null,
    };
  };
}

const authorizeBody = (overrides = {}) => ({
  client: 'cloudpit',
  clientVersion: '3.1.0',
  platform: 'linux',
  arch: 'x64',
  instanceName: 'smoke-instance',
  machineId: 'smoke-machine-0001',
  ...overrides,
});

const heartbeatBody = (overrides = {}) => ({
  sentAt: new Date().toISOString(),
  cloudflared: { state: 'connected', version: 'mock-2026.1', pid: 1234 },
  cloudpit: { version: '3.1.0', uptimeSeconds: 60, provider: 'claude' },
  ...overrides,
});

async function authorize(call, overrides = {}, idempotencyKey) {
  const res = await call('POST', '/device/authorize', {
    body: authorizeBody(overrides),
    idempotencyKey,
  });
  assert.equal(res.status, 200, `authorize expected 200, got ${res.status}`);
  return res.data;
}

async function approve(call, userCode, overrides = {}) {
  const res = await call('POST', '/_mock/device/approve', {
    body: { userCode, ...overrides },
  });
  assert.equal(res.status, 200, `approve expected 200, got ${res.status}`);
  return res.data;
}

async function token(call, deviceCode) {
  return call('POST', '/device/token', { body: { deviceCode } });
}

async function createInstance(call, { slug = 'smoke-1234', name = 'smoke-instance' } = {}) {
  const dev = await authorize(call, { instanceName: name });
  await approve(call, dev.userCode, { instanceName: name, slug });
  const res = await token(call, dev.deviceCode);
  assert.equal(res.status, 200, `token expected 200, got ${res.status}`);
  return res.data;
}

async function heartbeat(call, instanceId, secret, overrides = {}) {
  return call('POST', `/instances/${instanceId}/heartbeat`, {
    token: secret,
    body: heartbeatBody(overrides),
  });
}

const CASES = {
  // case: version-negotiation
  'version-negotiation': {
    run: async ({ call }) => {
      const missing = await call('POST', '/device/authorize', {
        version: null,
        body: authorizeBody(),
      });
      assert.equal(missing.status, 426);
      assert.equal(missing.data.error, 'unsupported_version');
      assert.equal(missing.headers.get('connector-api-version'), '1');

      const ok = await call('POST', '/device/authorize', { body: authorizeBody() });
      assert.equal(ok.status, 200);
    },
  },

  // case: unsupported_version
  unsupported_version: {
    run: async ({ call }) => {
      const res = await call('POST', '/device/authorize', {
        version: null,
        body: authorizeBody(),
      });
      assert.equal(res.status, 426);
      assert.equal(res.data.error, 'unsupported_version');
    },
  },

  authorize: {
    run: async ({ call }) => {
      const res = await call('POST', '/device/authorize', { body: authorizeBody() });
      assert.equal(res.status, 200);
      assert.match(res.data.deviceCode, /^dc_mock_/);
      assert.match(res.data.userCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      assert.equal(res.data.interval, 5);
      assert.equal(res.data.expiresIn, 600);
    },
  },

  // case: authorization_pending
  authorization_pending: {
    run: async ({ call }) => {
      const dev = await authorize(call);
      const res = await token(call, dev.deviceCode);
      assert.equal(res.status, 400);
      assert.equal(res.data.error, 'authorization_pending');
    },
  },

  // case: slow_down
  slow_down: {
    run: async ({ call }) => {
      const dev = await authorize(call);
      const first = await token(call, dev.deviceCode);
      assert.equal(first.data.error, 'authorization_pending');
      const second = await token(call, dev.deviceCode);
      assert.equal(second.status, 400);
      assert.equal(second.data.error, 'slow_down');
      assert.equal(second.headers.get('retry-after'), '5');
    },
  },

  // case: access_denied
  access_denied: {
    mockOnly: true,
    run: async ({ call }) => {
      const dev = await authorize(call);
      const denied = await call('POST', '/_mock/device/deny', {
        body: { userCode: dev.userCode },
      });
      assert.equal(denied.status, 200);
      const res = await token(call, dev.deviceCode);
      assert.equal(res.status, 400);
      assert.equal(res.data.error, 'access_denied');
    },
  },

  // case: expired_token
  expired_token: {
    mockOnly: true,
    run: async ({ call }) => {
      const dev = await authorize(call);
      const expired = await call('POST', '/_mock/device/expire', {
        body: { userCode: dev.userCode },
      });
      assert.equal(expired.status, 200);
      const res = await token(call, dev.deviceCode);
      assert.equal(res.status, 400);
      assert.equal(res.data.error, 'expired_token');
    },
  },

  // case: already_used
  already_used: {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const dev = await authorize(call);
      // Consume a second device code, then poll it again.
      await approve(call, dev.userCode, { slug: 'smoke-5678' });
      const first = await token(call, dev.deviceCode);
      assert.equal(first.status, 200);
      const second = await token(call, dev.deviceCode);
      assert.equal(second.status, 400);
      assert.equal(second.data.error, 'already_used');
      assert.ok(instance.instanceSecret);
    },
  },

  // case: quota_exceeded
  quota_exceeded: {
    mockOnly: true,
    run: async ({ call }) => {
      const config = await call('POST', '/_mock/config', { body: { maxInstances: 0 } });
      assert.equal(config.status, 200);
      const dev = await authorize(call);
      const approved = await approve(call, dev.userCode);
      assert.equal(approved.approved, true);
      assert.equal(approved.quotaExceeded, true);
      const res = await token(call, dev.deviceCode);
      assert.equal(res.status, 403);
      assert.equal(res.data.error, 'quota_exceeded');
    },
  },

  // case: invalid_slug
  invalid_slug: {
    mockOnly: true,
    run: async ({ call }) => {
      const dev = await authorize(call);
      const failed = await call('POST', '/_mock/device/fail', {
        body: { userCode: dev.userCode, error: 'invalid_slug', details: { slug: 'Bad Slug' } },
      });
      assert.equal(failed.status, 200);
      const res = await token(call, dev.deviceCode);
      assert.equal(res.status, 400);
      assert.equal(res.data.error, 'invalid_slug');
    },
  },

  // case: provisioning
  provisioning: {
    mockOnly: true,
    run: async ({ call }) => {
      const dev = await authorize(call);
      const failed = await call('POST', '/_mock/device/fail', {
        body: { userCode: dev.userCode, error: 'provisioning', details: { retryAfterSeconds: 5 } },
      });
      assert.equal(failed.status, 200);
      const res = await token(call, dev.deviceCode);
      assert.equal(res.status, 400);
      assert.equal(res.data.error, 'provisioning');
      assert.equal(res.headers.get('retry-after'), '5');
    },
  },

  // case: provisioning_unavailable
  provisioning_unavailable: {
    mockOnly: true,
    run: async ({ call }) => {
      const dev = await authorize(call);
      const failed = await call('POST', '/_mock/device/fail', {
        body: { userCode: dev.userCode, error: 'provisioning_unavailable', details: { retryAfterSeconds: 30 } },
      });
      assert.equal(failed.status, 200);
      const res = await token(call, dev.deviceCode);
      assert.equal(res.status, 503);
      assert.equal(res.data.error, 'provisioning_unavailable');
      assert.equal(res.headers.get('retry-after'), '30');
    },
  },

  // case: internal_error
  internal_error: {
    mockOnly: true,
    run: async ({ call }) => {
      const dev = await authorize(call);
      const failed = await call('POST', '/_mock/device/fail', {
        body: { userCode: dev.userCode, error: 'internal_error' },
      });
      assert.equal(failed.status, 200);
      const res = await token(call, dev.deviceCode);
      assert.equal(res.status, 500);
      assert.equal(res.data.error, 'internal_error');
    },
  },

  // case: invalid_request
  invalid_request: {
    run: async ({ call }) => {
      const res = await call('POST', '/device/authorize', { body: { client: 'cloudpit' } });
      assert.equal(res.status, 400);
      assert.equal(res.data.error, 'invalid_request');
    },
  },

  // case: unauthorized
  unauthorized: {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const res = await call('POST', `/instances/${instance.instanceId}/heartbeat`, {
        body: heartbeatBody(),
      });
      assert.equal(res.status, 401);
      assert.equal(res.data.error, 'unauthorized');
    },
  },

  // case: invalid_secret
  invalid_secret: {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const res = await heartbeat(call, instance.instanceId, 'cipl_mock_wrong_secret_000000000000');
      assert.equal(res.status, 401);
      assert.equal(res.data.error, 'invalid_secret');
    },
  },

  // case: instance_mismatch
  instance_mismatch: {
    mockOnly: true,
    run: async ({ call }) => {
      const a = await createInstance(call, { slug: 'smoke-aaaa' });
      const b = await createInstance(call, { slug: 'smoke-bbbb' });
      const res = await heartbeat(call, b.instanceId, a.instanceSecret);
      assert.equal(res.status, 409);
      assert.equal(res.data.error, 'instance_mismatch');
    },
  },

  // case: revoked
  revoked: {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const revoked = await call('POST', `/_mock/instances/${instance.instanceId}/revoke`);
      assert.equal(revoked.status, 200);
      const res = await heartbeat(call, instance.instanceId, instance.instanceSecret);
      assert.equal(res.status, 401);
      assert.equal(res.data.error, 'revoked');
    },
  },

  // case: not_found
  not_found: {
    run: async ({ call }) => {
      const res = await call('GET', '/no-such-endpoint');
      assert.equal(res.status, 404);
      assert.equal(res.data.error, 'not_found');
    },
  },

  // case: rate_limited
  rate_limited: {
    mockOnly: true,
    run: async ({ call }) => {
      const config = await call('POST', '/_mock/config', { body: { rateLimited: true } });
      assert.equal(config.status, 200);
      const res = await call('POST', '/device/authorize', { body: authorizeBody() });
      assert.equal(res.status, 429);
      assert.equal(res.data.error, 'rate_limited');
      assert.equal(res.headers.get('retry-after'), '60');
    },
  },

  // case: idempotency_conflict
  idempotency_conflict: {
    mockOnly: true,
    run: async ({ call }) => {
      const key = 'idem-conflict-1';
      const first = await call('POST', '/device/authorize', {
        body: authorizeBody({ instanceName: 'first' }),
        idempotencyKey: key,
      });
      assert.equal(first.status, 200);
      const conflict = await call('POST', '/device/authorize', {
        body: authorizeBody({ instanceName: 'second' }),
        idempotencyKey: key,
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.data.error, 'idempotency_conflict');
    },
  },

  idempotency: {
    mockOnly: true,
    run: async ({ call }) => {
      const key = 'idem-replay-1';
      const first = await call('POST', '/device/authorize', {
        body: authorizeBody({ instanceName: 'same' }),
        idempotencyKey: key,
      });
      const second = await call('POST', '/device/authorize', {
        body: authorizeBody({ instanceName: 'same' }),
        idempotencyKey: key,
      });
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      assert.equal(second.data.deviceCode, first.data.deviceCode);
      assert.equal(second.data.userCode, first.data.userCode);
    },
  },

  heartbeat: {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const res = await heartbeat(call, instance.instanceId, instance.instanceSecret);
      assert.equal(res.status, 200);
      assert.equal(res.data.ok, true);
      assert.equal(res.data.status, 'active');
      assert.equal(res.data.nextHeartbeatSeconds, 30);
    },
  },

  rotate: {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const rotated = await call('POST', `/instances/${instance.instanceId}/rotate-secret`, {
        token: instance.instanceSecret,
        body: { reason: 'user_requested' },
        idempotencyKey: 'rotate-basic-1',
      });
      assert.equal(rotated.status, 200);
      assert.notEqual(rotated.data.instanceSecret, instance.instanceSecret);
      const oldSecret = await heartbeat(call, instance.instanceId, instance.instanceSecret);
      assert.equal(oldSecret.status, 401);
      const newSecret = await heartbeat(call, instance.instanceId, rotated.data.instanceSecret);
      assert.equal(newSecret.status, 200);
    },
  },

  'rotate-retry': {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const key = 'rotate-retry-1';
      const body = { reason: 'suspected_leak' };
      const first = await call('POST', `/instances/${instance.instanceId}/rotate-secret`, {
        token: instance.instanceSecret,
        body,
        idempotencyKey: key,
      });
      assert.equal(first.status, 200);
      const oldSecret = await heartbeat(call, instance.instanceId, instance.instanceSecret);
      assert.equal(oldSecret.status, 401);
      // The old secret is invalid; replay must not require it.
      const replay = await call('POST', `/instances/${instance.instanceId}/rotate-secret`, {
        body,
        idempotencyKey: key,
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.data.instanceSecret, first.data.instanceSecret);
      const newSecret = await heartbeat(call, instance.instanceId, replay.data.instanceSecret);
      assert.equal(newSecret.status, 200);
    },
  },

  disconnect: {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const res = await call('POST', `/instances/${instance.instanceId}/disconnect`, {
        token: instance.instanceSecret,
        body: { reason: 'shutdown' },
      });
      assert.equal(res.status, 204);
    },
  },

  suspended: {
    mockOnly: true,
    run: async ({ call }) => {
      const instance = await createInstance(call);
      const suspended = await call('POST', `/_mock/instances/${instance.instanceId}/suspend`);
      assert.equal(suspended.status, 200);
      const res = await heartbeat(call, instance.instanceId, instance.instanceSecret);
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'suspended');
    },
  },
};

const allCaseNames = Object.keys(CASES);
const mockOnlyCases = allCaseNames.filter((name) => CASES[name].mockOnly);
const remoteSafeCases = allCaseNames.filter((name) => !CASES[name].mockOnly);

function parseArgs(argv) {
  const args = { list: false, caseName: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--list') args.list = true;
    else if (argv[i] === '--case') args.caseName = argv[i + 1] ?? null;
  }
  return args;
}

async function runOne(name) {
  const definition = CASES[name];
  if (!definition) throw new Error(`Unknown case: ${name}. Use --list.`);
  if (!EXTERNAL_BASE && !definition.mockOnly && name === 'version-negotiation') {
    // Fine: non-mock case against mock is still a valid contract check.
  }
  if (EXTERNAL_BASE && definition.mockOnly) {
    throw new Error(`Case ${name} requires the reference mock; unset CONNECTOR_BASE_URL or use a mock.`);
  }

  let server = null;
  let base = EXTERNAL_BASE;
  if (!base) {
    const started = await startMockServer({ port: 0 });
    server = started.server;
    base = `http://127.0.0.1:${started.port}/api/connector`;
  }
  try {
    const call = makeClient(base);
    await definition.run({ call, base, mock: Boolean(server) });
    return true;
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    for (const name of allCaseNames) {
      console.log(`${CASES[name].mockOnly ? '[mock] ' : '[remote] '}${name}`);
    }
    return;
  }

  let selected;
  if (args.caseName) {
    selected = [args.caseName];
  } else if (EXTERNAL_BASE) {
    selected = ['version-negotiation'];
    console.log('[smoke] CONNECTOR_BASE_URL set; running remote-safe subset (use --case for others).');
  } else {
    selected = allCaseNames;
  }

  let failed = 0;
  for (const name of selected) {
    try {
      await runOne(name);
      console.log(`[smoke] ok   ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`[smoke] FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (failed > 0) {
    console.error(`[smoke] ${failed} case(s) failed.`);
    process.exitCode = 1;
    return;
  }
  console.log(`[smoke] OK (${selected.length} case${selected.length === 1 ? '' : 's'})`);
}

await main();
