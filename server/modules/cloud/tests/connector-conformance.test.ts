/**
 * Client conformance against the vendored Cloudpit Connector API v1 contract.
 *
 * Starts the vendored reference mock (`vendor/connector-v1/mock-server.mjs`)
 * and drives the connector-side flows against it. Shapes are asserted from the
 * vendored `openapi.yaml` (required fields, paths, error enum) and fixtures —
 * no second hand-written copy of the OpenAPI schema lives in this tree.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/cloud/tests/connector-conformance.test.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../..');
const VENDOR_DIR = path.join(REPO_ROOT, 'vendor', 'connector-v1');
const OPENAPI_PATH = path.join(VENDOR_DIR, 'openapi.yaml');
const FIXTURES_DIR = path.join(VENDOR_DIR, 'fixtures');
const openapi = readFileSync(OPENAPI_PATH, 'utf8');

type MockServer = { close(callback: (error?: Error) => void): void; closeAllConnections?: () => void };
type FetchResult = { status: number; headers: Headers; data: any };

function schemaBlock(name: string): string {
  const matches = [...openapi.matchAll(/\n    ([A-Z][A-Za-z0-9]+):\n/g)];
  const index = matches.findIndex((match) => match[1] === name);
  assert.ok(index >= 0, `schema ${name} must exist in vendored openapi.yaml`);
  const start = matches[index].index ?? 0;
  const end = index + 1 < matches.length ? matches[index + 1].index ?? openapi.length : openapi.length;
  return openapi.slice(start, end);
}

function requiredFields(name: string): string[] {
  const block = schemaBlock(name);
  const inline = /\n      required: \[([^\]]+)\]/.exec(block);
  if (inline) {
    return inline[1].split(',').map((field) => field.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  }
  const anchor = block.indexOf('\n      required:\n');
  if (anchor < 0) return [];
  const fields: string[] = [];
  for (const line of block.slice(anchor + '\n      required:\n'.length).split('\n')) {
    const match = /^        - ([A-Za-z0-9_]+)$/.exec(line);
    if (!match) break;
    fields.push(match[1]);
  }
  return fields;
}

function assertRequired(data: any, schemaName: string) {
  assert.equal(typeof data, 'object', `${schemaName} response must be an object`);
  assert.notEqual(data, null, `${schemaName} response must be an object`);
  for (const field of requiredFields(schemaName)) {
    assert.ok(Object.prototype.hasOwnProperty.call(data, field), `${schemaName} is missing required field ${field}`);
  }
}

function walkFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-server') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

const fixture = <T>(name: string): T => JSON.parse(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')) as T;

async function withMock(run: (base: string) => Promise<void>) {
  const mockPath = path.join(VENDOR_DIR, 'mock-server.mjs');
  const mod = (await import(pathToFileURL(mockPath).href)) as {
    startMockServer: (options: { port: number }) => Promise<{ server: MockServer; port: number }>;
  };
  const started = await mod.startMockServer({ port: 0 });
  try {
    await run(`http://127.0.0.1:${started.port}/api/connector`);
  } finally {
    started.server.closeAllConnections?.();
    await new Promise<void>((resolve) => started.server.close(() => resolve()));
  }
}

async function call(base: string, method: string, route: string, options: {
  body?: unknown; token?: string; version?: number | null; idempotencyKey?: string;
} = {}): Promise<FetchResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.version !== null) headers['connector-api-version'] = String(options.version ?? 1);
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null };
}

function authorizeBody(overrides: Record<string, unknown> = {}) {
  return { ...fixture<Record<string, unknown>>('device-authorize.request.json'), ...overrides };
}

function heartbeatBody() {
  return fixture<Record<string, unknown>>('heartbeat.request.json');
}

async function createInstance(base: string, slug = 'conformance-1234') {
  const authorized = await call(base, 'POST', '/device/authorize', { body: authorizeBody({ instanceName: slug }) });
  assert.equal(authorized.status, 200);
  const approved = await call(base, 'POST', '/_mock/device/approve', {
    body: { userCode: authorized.data.userCode, instanceName: slug, slug },
  });
  assert.equal(approved.status, 200);
  const token = await call(base, 'POST', '/device/token', { body: { deviceCode: authorized.data.deviceCode } });
  assert.equal(token.status, 200);
  return token.data as { instanceId: string; instanceSecret: string; tunnelToken: string; publicOrigin: string };
}

test('(AC4) the vendored contract is the only copy of the OpenAPI shapes', () => {
  const pathsSection = openapi.split('\npaths:\n')[1]?.split('\ncomponents:\n')[0] ?? '';
  const paths = [...pathsSection.matchAll(/^  (\/\S+):$/gm)].map((match) => match[1]);
  assert.deepEqual(paths.sort(), [
    '/device/authorize',
    '/device/token',
    '/instances/{instanceId}/disconnect',
    '/instances/{instanceId}/heartbeat',
    '/instances/{instanceId}/rotate-secret',
  ]);

  const errorEnum = [...schemaBlock('Error').matchAll(/^\s+- ([a-z_]+)$/gm)].map((match) => match[1]);
  const fixtures = fixture<Record<string, { error: string; errorDescription: string; requestId: string }>>('errors.json');
  assert.deepEqual(Object.keys(fixtures).sort(), [...errorEnum].sort(), 'one error fixture per OpenAPI error code');
  for (const [code, envelope] of Object.entries(fixtures)) {
    assert.equal(envelope.error, code);
    assert.ok(envelope.errorDescription.length > 0 && envelope.requestId.length > 0);
  }

  const vendoredHashes = new Set(walkFiles(VENDOR_DIR).map((file) => createHash('sha256').update(readFileSync(file)).digest('hex')));
  const schemaNames = ['Error', 'DeviceAuthorizeRequest', 'DeviceAuthorizeResponse', 'DeviceTokenRequest', 'DeviceTokenSuccess', 'HeartbeatRequest', 'HeartbeatResponse', 'RotateSecretRequest', 'RotateSecretResponse', 'DisconnectRequest'];
  for (const root of ['server/modules/cloud', 'src/modules/settings', 'scripts']) {
    const absRoot = path.join(REPO_ROOT, root);
    if (!statSync(absRoot, { throwIfNoEntry: false })) continue;
    for (const file of walkFiles(absRoot)) {
      const rel = path.relative(REPO_ROOT, file);
      if (rel.endsWith('.test.ts') || rel.endsWith('.test.tsx')) continue;
      const bytes = readFileSync(file);
      assert.ok(!vendoredHashes.has(createHash('sha256').update(bytes).digest('hex')), `duplicate vendored contract file: ${rel}`);
      const text = bytes.toString('utf8');
      assert.ok(!/^\s*openapi:\s*3\./m.test(text), `hand-written OpenAPI document found in ${rel}`);
      for (const schemaName of schemaNames) {
        assert.ok(!new RegExp(`\\n    ${schemaName}:\\n      type: object`).test(text), `hand-written schema ${schemaName} in ${rel}`);
      }
    }
  }
  for (const root of ['server', 'src', 'shared', 'scripts', 'docs', 'config', 'vendor']) {
    const absRoot = path.join(REPO_ROOT, root);
    if (!statSync(absRoot, { throwIfNoEntry: false })) continue;
    const openapiCopies = walkFiles(absRoot).filter((file) => /^openapi\.(ya?ml|json)$/.test(path.basename(file)));
    for (const copy of openapiCopies) {
      assert.equal(path.relative(REPO_ROOT, copy).split(path.sep).join('/'), 'vendor/connector-v1/openapi.yaml');
    }
  }
});

test('device flow against the vendored mock server: authorize, pending, success, one-time poll', async () => {
  const logged: string[] = [];
  const capture = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  const originalLog = console.log;
  const originalError = console.error;
  console.log = capture;
  console.error = capture;
  try {
    await withMock(async (base) => {
      const noVersion = await call(base, 'POST', '/device/authorize', { body: authorizeBody(), version: null });
      assert.equal(noVersion.status, 426);
      assert.equal(noVersion.data.error, 'unsupported_version');
      assertRequired(noVersion.data, 'Error');
      assert.ok(noVersion.headers.get('vary')?.includes('Connector-API-Version'));

      const authorized = await call(base, 'POST', '/device/authorize', { body: authorizeBody() });
      assert.equal(authorized.status, 200);
      assertRequired(authorized.data, 'DeviceAuthorizeResponse');
      const pending = await call(base, 'POST', '/device/token', { body: { deviceCode: authorized.data.deviceCode } });
      assert.equal(pending.status, 400);
      assert.equal(pending.data.error, 'authorization_pending');
      assertRequired(pending.data, 'Error');

      const second = await call(base, 'POST', '/device/authorize', { body: authorizeBody({ instanceName: 'conformance' }) });
      assert.equal(second.status, 200);
      const approved = await call(base, 'POST', '/_mock/device/approve', {
        body: { userCode: second.data.userCode, instanceName: 'conformance', slug: 'conformance-1234' },
      });
      assert.equal(approved.status, 200);
      const success = await call(base, 'POST', '/device/token', { body: { deviceCode: second.data.deviceCode } });
      assert.equal(success.status, 200);
      assertRequired(success.data, 'DeviceTokenSuccess');
      assert.equal(success.data.connectorApiVersion, 1);
      assert.match(success.data.publicOrigin, /^https:\/\//);

      const again = await call(base, 'POST', '/device/token', { body: { deviceCode: second.data.deviceCode } });
      assert.equal(again.status, 400);
      assert.equal(again.data.error, 'already_used');

      for (const secret of [success.data.tunnelToken, success.data.instanceSecret]) {
        assert.ok(!logged.some((line) => line.includes(String(secret))), 'no credential may appear in logs');
      }
    });
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});

test('authenticated lifecycle: heartbeat active/suspended/revoked, rotate replay, disconnect', async () => {
  await withMock(async (base) => {
    const instance = await createInstance(base);
    const heartbeat = (secret: string) => call(base, 'POST', `/instances/${instance.instanceId}/heartbeat`, { token: secret, body: heartbeatBody() });

    const active = await heartbeat(instance.instanceSecret);
    assert.equal(active.status, 200);
    assertRequired(active.data, 'HeartbeatResponse');
    assert.equal(active.data.status, 'active');

    assert.equal((await call(base, 'POST', `/_mock/instances/${instance.instanceId}/suspend`)).status, 200);
    const suspended = await heartbeat(instance.instanceSecret);
    assert.equal(suspended.data.status, 'suspended');
    assert.equal((await call(base, 'POST', `/_mock/instances/${instance.instanceId}/resume`)).status, 200);
    assert.equal((await heartbeat(instance.instanceSecret)).data.status, 'active');

    const rotateBody = { reason: 'user_requested' };
    const missingKey = await call(base, 'POST', `/instances/${instance.instanceId}/rotate-secret`, {
      token: instance.instanceSecret, body: rotateBody,
    });
    assert.equal(missingKey.status, 400);
    assert.equal(missingKey.data.error, 'invalid_request');

    const rotated = await call(base, 'POST', `/instances/${instance.instanceId}/rotate-secret`, {
      token: instance.instanceSecret, body: rotateBody, idempotencyKey: 'conformance-rotate-key-1',
    });
    assert.equal(rotated.status, 200);
    assertRequired(rotated.data, 'RotateSecretResponse');
    assert.notEqual(rotated.data.instanceSecret, instance.instanceSecret);
    assert.equal((await heartbeat(instance.instanceSecret)).status, 401);
    assert.equal((await heartbeat(rotated.data.instanceSecret)).status, 200);
    const replay = await call(base, 'POST', `/instances/${instance.instanceId}/rotate-secret`, {
      body: rotateBody, idempotencyKey: 'conformance-rotate-key-1',
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.instanceSecret, rotated.data.instanceSecret, 'replay does not need the old secret');

    assert.equal((await call(base, 'POST', `/_mock/instances/${instance.instanceId}/revoke`)).status, 200);
    const revoked = await heartbeat(rotated.data.instanceSecret);
    assert.equal(revoked.status, 401);
    assert.equal(revoked.data.error, 'revoked');

    const other = await createInstance(base, 'conformance-disconnect-1234');
    const disconnect = await call(base, 'POST', `/instances/${other.instanceId}/disconnect`, {
      token: other.instanceSecret, body: { reason: 'shutdown' },
    });
    assert.equal(disconnect.status, 204);
  });
});
