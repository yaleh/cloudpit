#!/usr/bin/env node
/**
 * Reference mock for Cloudpit Connector API v1.
 *
 * No dependencies. Runs on Node 20+.
 *
 *   node mock-server.mjs            # http://127.0.0.1:8788/api/connector
 *   PORT=9000 node mock-server.mjs
 *
 * Mock-only control surface (NOT part of the v1 contract):
 *   POST /api/connector/_mock/config
 *        { "maxInstances": 3, "rateLimited": false }
 *   POST /api/connector/_mock/device/approve
 *        { "userCode": "ABCD-1234", "instanceName": "demo", "slug": "demo-1234" }
 *   POST /api/connector/_mock/device/deny
 *        { "userCode": "ABCD-1234" }
 *   POST /api/connector/_mock/device/expire
 *        { "userCode": "ABCD-1234" }
 *   POST /api/connector/_mock/device/fail
 *        { "userCode": "ABCD-1234", "error": "provisioning", "details": { "retryAfterSeconds": 5 } }
 *   POST /api/connector/_mock/instances/{instanceId}/revoke
 *   POST /api/connector/_mock/instances/{instanceId}/suspend
 *   POST /api/connector/_mock/instances/{instanceId}/resume
 *   GET  /api/connector/_mock/state
 *
 * This file is a contract-test aid, not a production server. It stores
 * secrets in memory in plaintext; never run it with real credentials.
 */

import http from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const API_PREFIX = '/api/connector';
const API_VERSION = 1;
const DEVICE_TTL_MS = 10 * 60 * 1000;
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ERROR_STATUS = {
  invalid_request: 400,
  unsupported_version: 426,
  authorization_pending: 400,
  slow_down: 400,
  access_denied: 400,
  expired_token: 400,
  already_used: 400,
  quota_exceeded: 403,
  invalid_slug: 400,
  provisioning: 400,
  unauthorized: 401,
  invalid_secret: 401,
  revoked: 401,
  not_found: 404,
  instance_mismatch: 409,
  rate_limited: 429,
  provisioning_unavailable: 503,
  internal_error: 500,
  idempotency_conflict: 409,
};

function requestId() {
  return `req_${randomBytes(8).toString('hex')}`;
}

function randomToken(prefix, bytes = 24) {
  return `${prefix}${randomBytes(bytes).toString('base64url')}`;
}

function userCode() {
  const pick = () => USER_CODE_ALPHABET[randomBytes(1)[0] % USER_CODE_ALPHABET.length];
  return `${[0, 1, 2, 3].map(pick).join('')}-${[0, 1, 2, 3].map(pick).join('')}`;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function bodyHash(body) {
  return createHash('sha256').update(stableStringify(body)).digest('hex');
}

function json(res, status, body, headers = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    vary: 'Connector-API-Version',
    ...headers,
  });
  res.end(payload);
}

function noContent(res, status = 204, headers = {}) {
  res.writeHead(status, {
    'cache-control': 'no-store',
    vary: 'Connector-API-Version',
    ...headers,
  });
  res.end();
}

function fail(res, status, error, message, details, headers = {}) {
  const retryAfter = details?.retryAfterSeconds;
  json(res, status, {
    error,
    errorDescription: message,
    requestId: requestId(),
    ...(details === undefined ? {} : { details }),
  }, {
    ...(Number.isInteger(retryAfter) && retryAfter > 0 ? { 'retry-after': String(retryAfter) } : {}),
    ...headers,
  });
}

async function readJson(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(text);
}

function requireVersion(req, res, supported = [API_VERSION]) {
  const raw = req.headers['connector-api-version'];
  const version = Number(raw);
  if (!Number.isInteger(version) || !supported.includes(version)) {
    fail(res, 426, 'unsupported_version', 'Connector-API-Version must be 1.', {
      supportedVersions: supported,
    }, { 'Connector-API-Version': supported.join(',') });
    return false;
  }
  return true;
}

function bearer(req) {
  const header = req.headers.authorization ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1] : null;
}

function validSlug(slug) {
  return typeof slug === 'string'
    && slug.length >= 3
    && slug.length <= 32
    && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug);
}

export function createMockServer() {
  const state = {
    devices: new Map(), // deviceCode -> device
    instances: new Map(), // instanceId -> instance
    authorizeIdempotency: new Map(), // key -> { bodyHash, response, expiresAt }
    rotateIdempotency: new Map(), // key -> { instanceId, bodyHash, response, expiresAt }
    config: {
      maxInstances: 3,
      rateLimited: false,
    },
    counter: 0,
  };

  const now = () => Date.now();

  function findDeviceByUserCode(code) {
    for (const device of state.devices.values()) {
      if (device.userCode === code) return device;
    }
    return null;
  }

  function findInstanceBySecret(secret) {
    if (!secret) return null;
    for (const instance of state.instances.values()) {
      if (instance.secret === secret) return instance;
    }
    return null;
  }

  function activeInstanceCount() {
    return [...state.instances.values()].filter((i) => i.status === 'active' || i.status === 'provisioning').length;
  }

  function newInstance({ instanceName, slug }) {
    state.counter += 1;
    const instanceId = randomUUID();
    const normalizedSlug = slug || `mock-${state.counter}`;
    const instance = {
      instanceId,
      instanceName: instanceName || `mock instance ${state.counter}`,
      slug: normalizedSlug,
      publicOrigin: `https://${normalizedSlug}.cloudpit.dev`,
      secret: randomToken('cipl_mock_'),
      tunnelToken: randomToken('tunnel_mock_'),
      status: 'active',
      createdAt: new Date().toISOString(),
      lastHeartbeatAt: null,
    };
    state.instances.set(instanceId, instance);
    return instance;
  }

  function credentialsFor(instance) {
    return {
      instanceId: instance.instanceId,
      instanceName: instance.instanceName,
      slug: instance.slug,
      publicOrigin: instance.publicOrigin,
      tunnelToken: instance.tunnelToken,
      instanceSecret: instance.secret,
      connectorApiVersion: API_VERSION,
    };
  }

  async function handleMock(route, method, req, res) {
    if (route === '/_mock/state' && method === 'GET') {
      json(res, 200, {
        config: state.config,
        devices: [...state.devices.values()].map((d) => ({
          userCode: d.userCode,
          status: d.status,
          expiresAt: new Date(d.expiresAt).toISOString(),
          instanceId: d.instanceId ?? null,
          failure: d.failure ?? null,
        })),
        instances: [...state.instances.values()].map((i) => ({
          instanceId: i.instanceId,
          instanceName: i.instanceName,
          slug: i.slug,
          status: i.status,
          lastHeartbeatAt: i.lastHeartbeatAt,
          secretPrefix: i.secret.slice(0, 12),
        })),
      });
      return true;
    }

    if (route === '/_mock/config' && method === 'POST') {
      let body;
      try {
        body = await readJson(req);
      } catch {
        fail(res, 400, 'invalid_request', 'Invalid JSON body.');
        return true;
      }
      if (typeof body.maxInstances === 'number') {
        state.config.maxInstances = Math.max(0, Math.trunc(body.maxInstances));
      }
      if (typeof body.rateLimited === 'boolean') {
        state.config.rateLimited = body.rateLimited;
      }
      json(res, 200, state.config);
      return true;
    }

    if (route === '/_mock/device/approve' && method === 'POST') {
      let body;
      try {
        body = await readJson(req);
      } catch {
        fail(res, 400, 'invalid_request', 'Invalid JSON body.');
        return true;
      }
      const device = findDeviceByUserCode(String(body.userCode ?? '').toUpperCase());
      if (!device) {
        fail(res, 404, 'not_found', 'Unknown user code.');
        return true;
      }
      if (device.status !== 'pending') {
        fail(res, 409, 'conflict', `Device is already ${device.status}.`);
        return true;
      }
      if (now() > device.expiresAt) {
        device.status = 'expired';
        fail(res, 400, 'expired_token', 'Device code expired.');
        return true;
      }
      if (body.slug !== undefined && !validSlug(body.slug)) {
        device.status = 'approved';
        device.failure = { status: 400, error: 'invalid_slug', details: { slug: body.slug } };
        json(res, 200, { approved: true, invalidSlug: true });
        return true;
      }
      if (activeInstanceCount() >= state.config.maxInstances) {
        device.status = 'approved';
        device.failure = {
          status: 403,
          error: 'quota_exceeded',
          details: { limit: state.config.maxInstances, active: activeInstanceCount() },
        };
        json(res, 200, { approved: true, quotaExceeded: true });
        return true;
      }
      const instance = newInstance({ instanceName: body.instanceName, slug: body.slug });
      device.status = 'approved';
      device.instanceId = instance.instanceId;
      json(res, 200, {
        userCode: device.userCode,
        instanceId: instance.instanceId,
        slug: instance.slug,
        publicOrigin: instance.publicOrigin,
      });
      return true;
    }

    if (route === '/_mock/device/deny' && method === 'POST') {
      const body = await readJson(req).catch(() => ({}));
      const device = findDeviceByUserCode(String(body.userCode ?? '').toUpperCase());
      if (!device) {
        fail(res, 404, 'not_found', 'Unknown user code.');
        return true;
      }
      device.status = 'denied';
      json(res, 200, { userCode: device.userCode, status: device.status });
      return true;
    }

    if (route === '/_mock/device/expire' && method === 'POST') {
      const body = await readJson(req).catch(() => ({}));
      const device = findDeviceByUserCode(String(body.userCode ?? '').toUpperCase());
      if (!device) {
        fail(res, 404, 'not_found', 'Unknown user code.');
        return true;
      }
      device.expiresAt = now() - 1;
      json(res, 200, { userCode: device.userCode, status: device.status });
      return true;
    }

    if (route === '/_mock/device/fail' && method === 'POST') {
      const body = await readJson(req).catch(() => ({}));
      const device = findDeviceByUserCode(String(body.userCode ?? '').toUpperCase());
      if (!device) {
        fail(res, 404, 'not_found', 'Unknown user code.');
        return true;
      }
      const error = String(body.error ?? '');
      if (!(error in ERROR_STATUS)) {
        fail(res, 400, 'invalid_request', `Unknown error code: ${error}.`);
        return true;
      }
      device.status = 'approved';
      device.failure = {
        status: ERROR_STATUS[error],
        error,
        details: body.details ?? {},
      };
      json(res, 200, { userCode: device.userCode, failure: error });
      return true;
    }

    const instanceAction = /^\/_mock\/instances\/([^/]+)\/(revoke|suspend|resume)$/.exec(route);
    if (instanceAction && method === 'POST') {
      const instance = state.instances.get(instanceAction[1]);
      if (!instance) {
        fail(res, 404, 'not_found', 'Unknown instance.');
        return true;
      }
      instance.status = instanceAction[2] === 'revoke'
        ? 'revoked'
        : instanceAction[2] === 'suspend'
          ? 'suspended'
          : 'active';
      json(res, 200, { instanceId: instance.instanceId, status: instance.status });
      return true;
    }

    return false;
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const path = url.pathname;
    if (!path.startsWith(API_PREFIX)) {
      fail(res, 404, 'not_found', 'Unknown path.');
      return;
    }
    const route = path.slice(API_PREFIX.length) || '/';
    const method = req.method ?? 'GET';

    if (route.startsWith('/_mock/')) {
      const handled = await handleMock(route, method, req, res);
      if (!handled) fail(res, 404, 'not_found', `No mock route for ${method} ${route}.`);
      return;
    }

    if (!requireVersion(req, res)) return;

    if (state.config.rateLimited) {
      fail(res, 429, 'rate_limited', 'Too many requests.', { retryAfterSeconds: 60 });
      return;
    }

    if (route === '/device/authorize' && method === 'POST') {
      let body;
      try {
        body = await readJson(req);
      } catch {
        fail(res, 400, 'invalid_request', 'Invalid JSON body.');
        return;
      }
      if (body.client !== 'cloudpit' || !body.clientVersion || !body.platform || !body.arch) {
        fail(res, 400, 'invalid_request', 'client, clientVersion, platform and arch are required.');
        return;
      }

      const key = req.headers['idempotency-key'];
      const hash = bodyHash(body);
      if (typeof key === 'string' && key.length > 0) {
        const existing = state.authorizeIdempotency.get(key);
        if (existing && existing.expiresAt > now()) {
          if (existing.bodyHash !== hash) {
            fail(res, 409, 'idempotency_conflict', 'Idempotency-Key was reused with a different body.');
            return;
          }
          json(res, 200, existing.response);
          return;
        }
      }

      const deviceCode = randomToken('dc_mock_');
      const code = userCode();
      const expiresAt = now() + DEVICE_TTL_MS;
      state.devices.set(deviceCode, {
        deviceCode,
        userCode: code,
        status: 'pending',
        expiresAt,
        interval: 5,
        lastPollAt: null,
        instanceId: null,
        failure: null,
        meta: body,
      });
      const base = `http://${req.headers.host ?? '127.0.0.1'}`;
      const response = {
        deviceCode,
        userCode: code,
        verificationUri: `${base}/activate`,
        verificationUriComplete: `${base}/activate?user_code=${encodeURIComponent(code)}`,
        expiresIn: Math.floor(DEVICE_TTL_MS / 1000),
        interval: 5,
      };
      if (typeof key === 'string' && key.length > 0) {
        state.authorizeIdempotency.set(key, {
          bodyHash: hash,
          response,
          expiresAt: now() + IDEMPOTENCY_TTL_MS,
        });
      }
      json(res, 200, response);
      return;
    }

    if (route === '/device/token' && method === 'POST') {
      let body;
      try {
        body = await readJson(req);
      } catch {
        fail(res, 400, 'invalid_request', 'Invalid JSON body.');
        return;
      }
      const device = state.devices.get(String(body.deviceCode ?? ''));
      if (!device) {
        fail(res, 400, 'invalid_request', 'Unknown deviceCode.');
        return;
      }
      if (now() > device.expiresAt) {
        device.status = 'expired';
        fail(res, 400, 'expired_token', 'Device code expired.');
        return;
      }
      if (device.status === 'consumed') {
        fail(res, 400, 'already_used', 'This device code has already been used.');
        return;
      }
      if (device.status === 'denied') {
        fail(res, 400, 'access_denied', 'The user denied the request.');
        return;
      }
      if (device.failure) {
        const { status, error, details } = device.failure;
        fail(res, status, error, `Provisioning failed: ${error}.`, details);
        return;
      }

      const previousPoll = device.lastPollAt;
      device.lastPollAt = now();
      if (previousPoll !== null && device.lastPollAt - previousPoll < device.interval * 1000) {
        fail(res, 400, 'slow_down', 'Polling too fast.', { retryAfterSeconds: device.interval });
        return;
      }

      if (device.status === 'pending') {
        fail(res, 400, 'authorization_pending', 'The user has not approved yet.', {
          interval: device.interval,
        });
        return;
      }
      if (device.status !== 'approved') {
        fail(res, 400, 'invalid_request', `Unexpected device status: ${device.status}.`);
        return;
      }

      const instance = state.instances.get(device.instanceId);
      if (!instance) {
        fail(res, 400, 'provisioning', 'Instance is still being provisioned.', {
          retryAfterSeconds: 5,
        });
        return;
      }
      if (instance.status === 'provisioning') {
        fail(res, 400, 'provisioning', 'Instance is still being provisioned.', {
          retryAfterSeconds: 5,
        });
        return;
      }
      if (instance.status === 'revoked') {
        fail(res, 400, 'access_denied', 'The instance is no longer available.');
        return;
      }
      device.status = 'consumed';
      json(res, 200, credentialsFor(instance));
      return;
    }

    const heartbeatMatch = /^\/instances\/([^/]+)\/heartbeat$/.exec(route);
    if (heartbeatMatch && method === 'POST') {
      const instance = state.instances.get(heartbeatMatch[1]);
      if (!instance) {
        fail(res, 401, 'invalid_secret', 'Unknown instance.');
        return;
      }
      const secret = bearer(req);
      if (!secret) {
        fail(res, 401, 'unauthorized', 'Missing bearer token.');
        return;
      }
      if (secret !== instance.secret) {
        const owner = findInstanceBySecret(secret);
        if (owner && owner.instanceId !== instance.instanceId) {
          fail(res, 409, 'instance_mismatch', 'Credential belongs to a different instance.');
          return;
        }
        fail(res, 401, 'invalid_secret', 'Invalid instance secret.');
        return;
      }
      if (instance.status === 'revoked') {
        fail(res, 401, 'revoked', 'Instance has been revoked.');
        return;
      }
      let body;
      try {
        body = await readJson(req);
      } catch {
        fail(res, 400, 'invalid_request', 'Invalid JSON body.');
        return;
      }
      if (!body.sentAt || !body.cloudflared || !body.cloudpit) {
        fail(res, 400, 'invalid_request', 'sentAt, cloudflared and cloudpit are required.');
        return;
      }
      instance.lastHeartbeatAt = new Date().toISOString();
      json(res, 200, {
        ok: true,
        serverTime: instance.lastHeartbeatAt,
        nextHeartbeatSeconds: 30,
        status: instance.status,
      });
      return;
    }

    const rotateMatch = /^\/instances\/([^/]+)\/rotate-secret$/.exec(route);
    if (rotateMatch && method === 'POST') {
      const instanceId = rotateMatch[1];
      const instance = state.instances.get(instanceId);
      if (!instance) {
        fail(res, 401, 'invalid_secret', 'Unknown instance.');
        return;
      }
      let body;
      try {
        body = await readJson(req);
      } catch {
        fail(res, 400, 'invalid_request', 'Invalid JSON body.');
        return;
      }
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || key.length === 0) {
        // Retry safety is the whole point of this operation: without a key the caller cannot
        // recover a lost response (the old secret is already invalid). Refuse rather than
        // silently offer a non-retry-safe rotation.
        fail(res, 400, 'invalid_request', 'Idempotency-Key is required for rotate-secret.');
        return;
      }
      const hash = bodyHash(body);
      {
        const existing = state.rotateIdempotency.get(key);
        if (existing && existing.expiresAt > now()) {
          if (existing.instanceId !== instanceId || existing.bodyHash !== hash) {
            fail(res, 409, 'idempotency_conflict', 'Idempotency-Key was reused with a different instance or body.');
            return;
          }
          // Deliberately before auth: the old secret is already invalid after
          // the first successful rotation. Possession of the same idempotency
          // key is what makes the retry recoverable.
          json(res, 200, existing.response);
          return;
        }
      }
      const secret = bearer(req);
      if (!secret) {
        fail(res, 401, 'unauthorized', 'Missing bearer token.');
        return;
      }
      if (secret !== instance.secret) {
        const owner = findInstanceBySecret(secret);
        if (owner && owner.instanceId !== instance.instanceId) {
          fail(res, 409, 'instance_mismatch', 'Credential belongs to a different instance.');
          return;
        }
        fail(res, 401, 'invalid_secret', 'Invalid instance secret.');
        return;
      }
      if (instance.status === 'revoked') {
        fail(res, 401, 'revoked', 'Instance has been revoked.');
        return;
      }
      instance.secret = randomToken('cipl_mock_');
      const response = {
        instanceSecret: instance.secret,
        rotatedAt: new Date().toISOString(),
      };
      if (typeof key === 'string' && key.length > 0) {
        state.rotateIdempotency.set(key, {
          instanceId,
          bodyHash: hash,
          response,
          expiresAt: now() + IDEMPOTENCY_TTL_MS,
        });
      }
      json(res, 200, response);
      return;
    }

    const disconnectMatch = /^\/instances\/([^/]+)\/disconnect$/.exec(route);
    if (disconnectMatch && method === 'POST') {
      const instance = state.instances.get(disconnectMatch[1]);
      if (!instance) {
        fail(res, 401, 'invalid_secret', 'Unknown instance.');
        return;
      }
      const secret = bearer(req);
      if (!secret) {
        fail(res, 401, 'unauthorized', 'Missing bearer token.');
        return;
      }
      if (secret !== instance.secret) {
        const owner = findInstanceBySecret(secret);
        if (owner && owner.instanceId !== instance.instanceId) {
          fail(res, 409, 'instance_mismatch', 'Credential belongs to a different instance.');
          return;
        }
        fail(res, 401, 'invalid_secret', 'Invalid instance secret.');
        return;
      }
      noContent(res);
      return;
    }

    fail(res, 404, 'not_found', `No route for ${method} ${route}.`);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error('[mock] unhandled error', error);
      if (!res.headersSent) {
        fail(res, 500, 'internal_error', 'Unexpected mock-server error.');
      } else {
        res.destroy();
      }
    });
  });

  return { server, state };
}

export async function startMockServer({ port = 8788, host = '127.0.0.1' } = {}) {
  const { server, state } = createMockServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return { server, state, port: server.address().port };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT ?? 8788);
  startMockServer({ port })
    .then(({ server }) => {
      console.log(`[mock] Cloudpit Connector API v${API_VERSION} on http://127.0.0.1:${port}${API_PREFIX}`);
      const shutdown = () => server.close(() => process.exit(0));
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((error) => {
      console.error('[mock] failed to start', error);
      process.exit(1);
    });
}
