/**
 * Settings → Inference (THSR-010 v2): the shared document's settings surface.
 *
 * Drives the PRODUCTION route factory and service over real HTTP (`app.listen(0)` +
 * `node:http`, never `fetch`) against a temporary HOME and an explicit
 * `INFERENCE_SETTINGS_PATH`. The completion transport is the injected `complete` seam,
 * so `/test` exercises the real `GatewayInferenceClient` without a billable call.
 *
 * Legs, one reading each:
 *   (a) an empty GET reports the shipped provider + both fixed profiles, `tokenSet:false`
 *       and a warning, and creates no file;
 *   (b) a PUT creates the document and the token atomically (dir 0700, files 0600) and
 *       never echoes the token or a path;
 *   (c) a stale revision is a readable 409 that touches neither file;
 *   (d) unknown fields and invalid values are refused without writing anything;
 *   (e) a blank token keeps the stored token; `If-Match` proves the same revision and a
 *       save without any proof is refused;
 *   (f) the reading has exactly the v2 shape: no legacy source, no key-file/env-var field
 *       and no token;
 *   (g) `/test` makes exactly one completion for a fixed profile and writes no report,
 *       task or session; an unknown id is a typed refusal with no upstream call;
 *   (h) the deleted legacy/draft/CRUD routes do not exist.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import {
  createInferenceSettingsRouter,
  createInferenceSettingsService,
  LlmClientError,
} from '@/modules/llm-gateway/index.js';
import type { LlmCompletion, LlmCompletionRequest } from '@/modules/llm-gateway/index.js';
import { AppError } from '@/shared/utils.js';

const TOKEN = 'test-write-only-token';
const NEXT_TOKEN = 'test-second-token';
const STALE_TOKEN = 'test-stale-token-never-written';

type Harness = {
  home: string;
  settingsPath: string;
  tokenPath: string;
  completions: LlmCompletionRequest[];
  baseUrl: string;
  close: () => Promise<void>;
  dispose: () => void;
};

type Completion = (request: LlmCompletionRequest) => Promise<LlmCompletion>;

const OK_COMPLETION: Completion = async () => ({
  text: 'OK', inputTokens: 5, outputTokens: 1, stopReason: 'end_turn', truncated: false,
});

function filesUnder(directory: string): string[] {
  const files: string[] = [];
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path.join(current, entry.name), relative);
      else files.push(relative);
    }
  };
  if (existsSync(directory)) walk(directory, '');
  return files.sort();
}

/** A single real-HTTP call over `node:http` (never `fetch`). */
function call(
  baseUrl: string,
  method: string,
  route: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; text: string; json: any; headers: IncomingHttpHeaders }> {
  const url = new URL(`${baseUrl}${route}`);
  const payload = options.body === undefined ? null : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method,
        headers: {
          ...(payload === null ? {} : {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
          }),
          ...options.headers,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => { text += chunk; });
        res.on('end', () => {
          let json: unknown = null;
          try { json = JSON.parse(text) as unknown; } catch { json = null; }
          resolve({ status: res.statusCode ?? 0, text, json, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function harness(options: { completion?: Completion } = {}): Promise<Harness> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'inference-settings-'));
  const home = path.join(root, 'home');
  mkdirSync(home, { recursive: true });
  const settingsPath = path.join(home, '.config', 'cloudpit', 'inference.settings.json');
  const tokenPath = path.join(home, '.config', 'cloudpit', 'inference.token');
  const completions: LlmCompletionRequest[] = [];
  const service = createInferenceSettingsService({
    env: { INFERENCE_SETTINGS_PATH: settingsPath },
    homeDir: home,
    complete: async (request) => {
      completions.push(request);
      return (options.completion ?? OK_COMPLETION)(request);
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/settings/inference', createInferenceSettingsRouter(service));
  // Mirrors the production AppError translation in server/index.ts.
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  return {
    home,
    settingsPath,
    tokenPath,
    completions,
    baseUrl: `http://127.0.0.1:${address.port}/api/settings/inference`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** The v2 PUT body a panel's save sends: the reading's provider + profiles, a token. */
function saveBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    provider: { protocol: 'anthropic', baseUrl: 'http://gateway.example.test' },
    profiles: {
      default: {
        model: 'default-model', timeoutMs: 5000, maxOutputTokens: 2000, temperature: 0.3,
        budget: { callsPerMinute: 30, callsPerDay: 3000 },
      },
      'task-history': {
        model: 'history-model', timeoutMs: 300000, maxOutputTokens: 8000, temperature: 0.2,
        batchSize: 4, maxSectionChars: 4000,
        budget: { callsPerMinute: 20, callsPerDay: 1000, maxOutputTokensPerRun: 250000 },
      },
    },
    ...extra,
  };
}

test('an empty GET reports the shipped provider and both fixed profiles and creates no file', async () => {
  const h = await harness();
  try {
    const read = await call(h.baseUrl, 'GET', '/');
    assert.equal(read.status, 200, read.text);
    assert.equal(read.json.revision, 'missing');
    assert.equal(read.json.tokenSet, false);
    assert.equal(read.json.provider.protocol, 'anthropic');
    assert.deepEqual(Object.keys(read.json.profiles).sort(), ['default', 'task-history']);
    assert.ok((read.json.warnings as string[]).some((warning) => warning.includes('access token')));
    assert.equal(read.headers.etag, '"missing"');
    assert.equal(existsSync(h.settingsPath), false, 'a read must never create the document');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('a PUT creates the document and the token atomically with private modes and no echo', async () => {
  const h = await harness();
  try {
    const put = await call(h.baseUrl, 'PUT', '/', { body: saveBody({ expectedRevision: 'missing', token: TOKEN }) });
    assert.equal(put.status, 200, put.text);
    assert.match(put.json.revision, /^[0-9a-f]{64}$/);
    assert.equal(put.headers.etag, `"${put.json.revision}"`);
    assert.equal(put.json.tokenSet, true);
    assert.equal(put.json.provider.baseUrl, 'http://gateway.example.test');
    assert.equal(put.json.profiles['task-history'].batchSize, 4);
    assert.equal(put.text.includes(TOKEN), false, 'no plaintext token in the save response');
    assert.equal(put.text.includes(h.settingsPath), false);
    assert.equal(put.text.includes(h.tokenPath), false);

    assert.equal(statSync(h.settingsPath).mode & 0o777, 0o600);
    assert.equal(statSync(h.tokenPath).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(h.settingsPath)).mode & 0o777, 0o700);
    const document = JSON.parse(readFileSync(h.settingsPath, 'utf8'));
    assert.equal(document.schema, 'inference-settings/v2');
    assert.equal(JSON.stringify(document).includes(TOKEN), false, 'the token never enters the document');
    assert.equal(readFileSync(h.tokenPath, 'utf8'), TOKEN);
    assert.deepEqual(readdirSync(path.dirname(h.settingsPath)).filter((name) => name.includes('.tmp')), []);

    const read = await call(h.baseUrl, 'GET', '/');
    assert.equal(read.status, 200, read.text);
    assert.equal(read.json.revision, put.json.revision);
    assert.equal(read.json.tokenSet, true);
    assert.equal(read.text.includes(TOKEN), false);
    assert.equal(read.text.includes(h.settingsPath), false, 'the settings path never appears in a reading');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('the reading has exactly the v2 shape: no legacy source, no key-file field, no token', async () => {
  const h = await harness();
  try {
    await call(h.baseUrl, 'PUT', '/', { body: saveBody({ expectedRevision: 'missing', token: TOKEN }) });
    const read = await call(h.baseUrl, 'GET', '/');
    assert.deepEqual(Object.keys(read.json).sort(), ['profiles', 'provider', 'revision', 'tokenSet', 'warnings']);
    assert.deepEqual(Object.keys(read.json.provider).sort(), ['baseUrl', 'protocol']);
    assert.deepEqual(Object.keys(read.json.profiles.default).sort(), ['budget', 'maxOutputTokens', 'model', 'temperature', 'timeoutMs']);
    assert.deepEqual(
      Object.keys(read.json.profiles['task-history']).sort(),
      ['batchSize', 'budget', 'maxOutputTokens', 'maxSectionChars', 'model', 'temperature', 'timeoutMs'],
    );
    for (const forbidden of ['legacy', 'source', 'apiKeyFile', 'apiKeyVar', 'secret', 'authScheme', 'capabilities']) {
      assert.equal(read.text.includes(forbidden), false, `the reading must not carry ${forbidden}`);
    }
    assert.equal(read.text.includes(TOKEN), false);
  } finally {
    await h.close();
    h.dispose();
  }
});

test('a stale revision is a 409 that touches neither the document nor the token', async () => {
  const h = await harness();
  try {
    const put = await call(h.baseUrl, 'PUT', '/', { body: saveBody({ expectedRevision: 'missing', token: TOKEN }) });
    assert.equal(put.status, 200, put.text);
    const beforeDocument = readFileSync(h.settingsPath);
    const beforeToken = readFileSync(h.tokenPath);

    const stale = await call(h.baseUrl, 'PUT', '/', {
      body: saveBody({
        expectedRevision: 'missing',
        token: STALE_TOKEN,
        provider: { protocol: 'openai', baseUrl: 'http://stale.example.test' },
      }),
    });
    assert.equal(stale.status, 409, stale.text);
    assert.equal(stale.json.error.code, 'REVISION_CONFLICT');
    assert.equal(stale.json.error.details.currentRevision, put.json.revision);
    assert.deepEqual(readFileSync(h.settingsPath), beforeDocument, 'the document bytes are unchanged');
    assert.deepEqual(readFileSync(h.tokenPath), beforeToken, 'a refused save writes no token');
    assert.equal(stale.text.includes(STALE_TOKEN), false);
  } finally {
    await h.close();
    h.dispose();
  }
});

test('unknown fields and invalid values are refused without writing anything', async () => {
  const h = await harness();
  try {
    const unknownTop = await call(h.baseUrl, 'PUT', '/', { body: saveBody({ expectedRevision: 'missing', bogus: true }) });
    assert.equal(unknownTop.status, 400, unknownTop.text);
    assert.equal(unknownTop.json.error.code, 'UNKNOWN_FIELD');

    const unknownProfile = saveBody({ expectedRevision: 'missing', token: TOKEN });
    (unknownProfile.profiles as any).default.apiKeyFile = '/tmp/key';
    const refused = await call(h.baseUrl, 'PUT', '/', { body: unknownProfile });
    assert.equal(refused.status, 400, refused.text);
    assert.equal(refused.json.error.code, 'profile-invalid');

    const invalidTemperature = saveBody({ expectedRevision: 'missing', token: TOKEN });
    (invalidTemperature.profiles as any).default.temperature = 5;
    const refusedTemperature = await call(h.baseUrl, 'PUT', '/', { body: invalidTemperature });
    assert.equal(refusedTemperature.status, 400, refusedTemperature.text);
    assert.equal(refusedTemperature.json.error.code, 'profile-invalid');

    const thirdProfile = saveBody({ expectedRevision: 'missing', token: TOKEN });
    (thirdProfile.profiles as any).third = (thirdProfile.profiles as any).default;
    const refusedThird = await call(h.baseUrl, 'PUT', '/', { body: thirdProfile });
    assert.equal(refusedThird.status, 400, refusedThird.text);
    assert.equal(refusedThird.json.error.code, 'profile-invalid');

    const invalidProtocol = saveBody({ expectedRevision: 'missing', token: TOKEN });
    (invalidProtocol.provider as any).protocol = 'grpc';
    const refusedProtocol = await call(h.baseUrl, 'PUT', '/', { body: invalidProtocol });
    assert.equal(refusedProtocol.status, 400, refusedProtocol.text);
    assert.equal(refusedProtocol.json.error.code, 'profile-invalid');

    assert.equal(existsSync(h.settingsPath), false, 'no refused save created the document');
    assert.equal(existsSync(h.tokenPath), false, 'no refused save created the token');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('a blank token keeps the stored token and If-Match proves the revision', async () => {
  const h = await harness();
  try {
    const created = await call(h.baseUrl, 'PUT', '/', { body: saveBody({ expectedRevision: 'missing', token: TOKEN }) });
    assert.equal(created.status, 200, created.text);

    const saved = await call(h.baseUrl, 'PUT', '/', {
      body: saveBody({ token: '' }),
      headers: { 'if-match': created.headers.etag as string },
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(readFileSync(h.tokenPath, 'utf8'), TOKEN, 'a blank save keeps the stored token');

    const replaced = await call(h.baseUrl, 'PUT', '/', {
      body: saveBody({ token: NEXT_TOKEN }),
      headers: { 'if-match': saved.headers.etag as string },
    });
    assert.equal(replaced.status, 200, replaced.text);
    assert.equal(readFileSync(h.tokenPath, 'utf8'), NEXT_TOKEN);

    const missingProof = await call(h.baseUrl, 'PUT', '/', { body: saveBody() });
    assert.equal(missingProof.status, 400, missingProof.text);
    assert.equal(missingProof.json.error.code, 'VERSION_REQUIRED');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('/test makes exactly one completion for a fixed profile and writes nothing', async () => {
  const h = await harness();
  try {
    await call(h.baseUrl, 'PUT', '/', { body: saveBody({ expectedRevision: 'missing', token: TOKEN }) });
    const before = filesUnder(h.home);

    const probe = await call(h.baseUrl, 'POST', '/test', { body: { profileId: 'default' } });
    assert.equal(probe.status, 200, probe.text);
    assert.equal(probe.json.ok, true);
    assert.equal(probe.json.profileId, 'default');
    assert.equal(probe.json.protocol, 'anthropic');
    assert.equal(probe.json.model, 'default-model');
    assert.equal(probe.json.stopReason, 'end_turn');
    assert.equal(typeof probe.json.latencyMs, 'number');
    assert.deepEqual(probe.json.usage, { inputTokens: 5, outputTokens: 1 });
    assert.equal(h.completions.length, 1, 'exactly one completion');
    assert.equal(h.completions[0]?.maxOutputTokens, 64);
    assert.equal(h.completions[0]?.config.model, 'default-model');
    assert.equal(probe.text.includes(TOKEN), false);
    assert.equal(probe.text.includes(h.settingsPath), false);
    assert.equal(probe.text.includes('inference.token'), false);
    assert.deepEqual(filesUnder(h.home), before, 'the probe writes no report, task or session');

    const unknown = await call(h.baseUrl, 'POST', '/test', { body: { profileId: 'no-such-profile' } });
    assert.equal(unknown.status, 200, unknown.text);
    assert.equal(unknown.json.ok, false);
    assert.equal(unknown.json.code, 'profile-not-found');
    assert.equal(h.completions.length, 1, 'a refused profile makes no upstream call');
  } finally {
    await h.close();
    h.dispose();
  }
});

test('/test returns the typed code on failure and never a token or a path', async () => {
  const h = await harness({
    completion: async () => { throw new LlmClientError('timeout', 'the upstream call timed out'); },
  });
  try {
    await call(h.baseUrl, 'PUT', '/', { body: saveBody({ expectedRevision: 'missing', token: TOKEN }) });
    const probe = await call(h.baseUrl, 'POST', '/test', { body: { profileId: 'task-history' } });
    assert.equal(probe.status, 200, probe.text);
    assert.equal(probe.json.ok, false);
    assert.equal(probe.json.code, 'upstream-timeout');
    assert.equal(probe.text.includes(TOKEN), false);
    assert.equal(probe.text.includes(h.settingsPath), false);
    assert.equal(probe.text.includes('inference.token'), false);
    assert.equal(h.completions.length, 1);
  } finally {
    await h.close();
    h.dispose();
  }
});

test('the deleted legacy, draft and CRUD routes do not exist', async () => {
  const h = await harness();
  try {
    for (const [method, route] of [
      ['POST', '/initial-draft'],
      ['POST', '/profiles'],
      ['DELETE', '/profiles/default'],
      ['POST', '/legacy/import'],
    ] as const) {
      const response = await call(h.baseUrl, method, route, { body: {} });
      assert.equal(response.status, 404, `${method} ${route} must not exist`);
    }
  } finally {
    await h.close();
    h.dispose();
  }
});
