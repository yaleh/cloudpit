/**
 * AC-485 — the agy Gemini-compatible custom endpoint.
 *
 * THE READINGS, each taken off the shipping code rather than a restatement of it:
 *
 *  1. A save writes object-form `customModelsConfig.customModels` into agy's own
 *     `settings.json` (preserving its unrelated keys) and the Cloudpit document; the read-back
 *     reports only `{ set, source, masked }` and the secret value appears in NEITHER document.
 *  2. The secret file is created `0600` and a stale `expectedVersion` is a readable 409.
 *  3. The resident launch injects `GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL` from the saved
 *     documents — and injects nothing when the endpoint is disabled.
 *  4. The connection probe makes the REAL Gemini-compatible request: a local mock endpoint
 *     receives `/v1beta/models/v4.1flash:generateContent`, the `x-goog-api-key` header, and
 *     the request body.
 *  5. The model catalog merges the custom entry (value = the customModels id agy's
 *     `session/set_model` accepts) and maps the file's `modelName` to that id.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AgyProviderModels } from '@/modules/providers/list/agy/agy-models.provider.js';
import {
  agyCustomEndpointEnvironment,
  agyResidentLaunchFacts,
} from '@/modules/providers/list/agy/host/agy-resident-launch.js';
import {
  agyModelNameFromUrl,
  createAgyCustomEndpointOperations,
  createAgyCustomEndpointSource,
  resolveAgyEndpointModelUrl,
} from '@/modules/settings/index.js';
import { AppError } from '@/shared/utils.js';

const SECRET = 'test-gemini-key-123456';
const BASE_URL = 'https://gateway.example.test';

type Harness = {
  root: string;
  homeDir: string;
  settingsPath: string;
  agySettingsPath: string;
  cleanup: () => void;
};

function harness(): Harness {
  const root = mkdtempSync(path.join(tmpdir(), 'agy-custom-endpoint-'));
  const homeDir = path.join(root, 'home');
  const settingsPath = path.join(homeDir, '.config', 'cloudpit', 'agy-custom-endpoint.json');
  const agySettingsPath = path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json');
  return {
    root,
    homeDir,
    settingsPath,
    agySettingsPath,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function sourceFor(h: Harness, options: { fetchImpl?: typeof fetch; baseUrl?: string } = {}) {
  return createAgyCustomEndpointSource({
    settingsPath: h.settingsPath,
    agySettingsPath: h.agySettingsPath,
    homeDir: h.homeDir,
    fetchImpl: options.fetchImpl,
  });
}

function endpoint(baseUrl: string) {
  return {
    id: 'gemini',
    enabled: true,
    modelProvider: 'gemini',
    baseUrl,
    modelName: 'v41',
    secretFile: '',
    customModels: {
      v41: { label: 'V4.1 Flash', modelName: 'gemini-api://v4.1flash', thinkingLevel: 'high' },
    },
  };
}

test('a save writes object-form custom models, a 0600 secret, and never the secret in JSON', async () => {
  const h = harness();
  try {
    writeFileSync(path.join(h.root, 'seed.txt'), '');
    // An existing agy settings file with unrelated keys must survive the projection.
    const { mkdirSync } = await import('node:fs');
    mkdirSync(path.dirname(h.agySettingsPath), { recursive: true });
    writeFileSync(h.agySettingsPath, JSON.stringify({
      model: 'Gemini 4 Hydrogen (High)',
      trustedWorkspaces: ['/tmp/workspace'],
    }));

    const source = sourceFor(h);
    assert.equal(source.read().version, 'missing');

    const saved = await source.write({
      endpoint: endpoint(BASE_URL),
      secret: SECRET,
      expectedVersion: 'missing',
    });

    // 1. Read-back: masked secret only; no value anywhere in the reading.
    assert.equal(saved.secret.set, true);
    assert.equal(saved.secret.source, 'file');
    assert.equal(saved.secret.masked, '••••••');
    assert.equal(JSON.stringify(saved).includes(SECRET), false);
    assert.equal(saved.endpoint.customModels.v41.modelName, 'gemini-api://v4.1flash');

    // 2. object-form customModels reached agy's own file, with the unrelated keys preserved.
    const agy = JSON.parse(readFileSync(h.agySettingsPath, 'utf8'));
    assert.equal(agy.modelProvider, 'gemini');
    assert.equal(agy.modelName, 'gemini-api://v4.1flash');
    assert.equal(agy.model, 'Gemini 4 Hydrogen (High)');
    assert.deepEqual(agy.trustedWorkspaces, ['/tmp/workspace']);
    assert.equal(typeof agy.customModelsConfig.customModels, 'object');
    assert.equal(agy.customModelsConfig.customModels.v41.label, 'V4.1 Flash');
    assert.equal(agy.customModelsConfig.customModels.v41.modelName, 'gemini-api://v4.1flash');
    assert.equal(agy.customModelsConfig.customModels.v41.thinkingLevel, 'high');

    // The Cloudpit document holds the endpoint but no secret value.
    const cloudpitText = readFileSync(h.settingsPath, 'utf8');
    assert.equal(cloudpitText.includes(SECRET), false);
    assert.equal(agyText(h).includes(SECRET), false);

    // 3. The secret file is 0600 and holds exactly the write-only value.
    const secretFile = path.join(h.homeDir, '.config', 'cloudpit', 'agy.secrets', 'gemini.key');
    assert.equal(readFileSync(secretFile, 'utf8'), SECRET);
    assert.equal(statSync(secretFile).mode & 0o777, 0o600);

    // 4. A stale version is a 409, not an overwrite.
    await assert.rejects(
      () => source.write({ endpoint: endpoint(BASE_URL), expectedVersion: 'missing' }),
      (failure: unknown) => failure instanceof AppError && failure.statusCode === 409,
    );
  } finally {
    h.cleanup();
  }
});

function agyText(h: Harness): string {
  return readFileSync(h.agySettingsPath, 'utf8');
}

test('the resident launch injects the endpoint pair and stays silent when disabled', async () => {
  const h = harness();
  try {
    const source = sourceFor(h);
    await source.write({ endpoint: endpoint(BASE_URL), secret: SECRET, expectedVersion: 'missing' });

    // Through the same env override the settings API honours.
    const endpointEnv = agyCustomEndpointEnvironment({
      env: { AGY_CUSTOM_ENDPOINT_SETTINGS_PATH: h.settingsPath },
      homeDir: h.homeDir,
    });
    assert.deepEqual(endpointEnv, {
      GOOGLE_GEMINI_BASE_URL: BASE_URL,
      GEMINI_API_KEY: SECRET,
    });

    const launch = agyResidentLaunchFacts({ cwd: h.root }, { endpointEnv });
    assert.equal(launch.env?.GEMINI_API_KEY, SECRET);
    assert.equal(launch.env?.GOOGLE_GEMINI_BASE_URL, BASE_URL);
    assert.deepEqual(launch.args, ['acp']);

    // Disabled endpoint: nothing is injected.
    const current = source.read();
    await source.write({
      endpoint: { ...current.endpoint, enabled: false },
      expectedVersion: current.version,
    });
    assert.deepEqual(agyCustomEndpointEnvironment({
      env: { AGY_CUSTOM_ENDPOINT_SETTINGS_PATH: h.settingsPath },
      homeDir: h.homeDir,
    }), {});
  } finally {
    h.cleanup();
  }
});

test('the connection probe sends the real Gemini path, x-goog-api-key header and body', async () => {
  const h = harness();
  const requests: Array<{ url: string; apiKey: string | string[] | undefined; body: string }> = [];
  let server: Server | null = null;
  try {
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        requests.push({
          url: request.url ?? '',
          apiKey: request.headers['x-goog-api-key'],
          body,
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          candidates: [{ content: { role: 'model', parts: [{ text: 'OK' }] } }],
        }));
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const source = sourceFor(h);
    await source.write({ endpoint: endpoint(baseUrl), secret: SECRET, expectedVersion: 'missing' });
    const probe = await source.testConnection();

    assert.equal(probe.ok, true);
    assert.equal(probe.status, 200);
    assert.equal(probe.model, 'v4.1flash');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/v1beta/models/v4.1flash:generateContent');
    assert.equal(requests[0].apiKey, SECRET);
    assert.match(requests[0].body, /"contents"/);
    assert.match(requests[0].body, /"role":"user"/);
    // The probe answer itself never repeats the secret.
    assert.equal(JSON.stringify(probe).includes(SECRET), false);

    // A failure is a readable probe, not a thrown 500.
    const saved = source.read();
    await source.write({
      endpoint: { ...saved.endpoint, baseUrl: 'http://127.0.0.1:1' },
      expectedVersion: saved.version,
    });
    const failed = await source.testConnection();
    assert.equal(failed.ok, false);
    assert.ok(failed.error !== null && failed.error !== '');
    assert.equal(JSON.stringify(failed).includes(SECRET), false);
  } finally {
    await new Promise<void>((resolve) => {
      if (server === null) return resolve();
      server.close(() => resolve());
    });
    h.cleanup();
  }
});

test('the model catalog merges the custom entry and maps the file modelName to its id', async () => {
  const h = harness();
  try {
    const source = sourceFor(h);
    await source.write({ endpoint: endpoint(BASE_URL), secret: SECRET, expectedVersion: 'missing' });
    const models = new AgyProviderModels({
      // No CLI: the measured fallback plus the custom entry.
      listModels: async () => null,
      homeDir: () => h.homeDir,
    });
    const catalog = await models.getSupportedModels();
    const custom = catalog.OPTIONS.find((option) => option.value === 'v41');
    assert.deepEqual(custom, { value: 'v41', label: 'V4.1 Flash' });
    assert.equal(catalog.DEFAULT, 'v41');
    assert.deepEqual(await models.getCurrentActiveModel(), { model: 'v41' });
  } finally {
    h.cleanup();
  }
});

test('model URLs parse with agy grammar and custom keys resolve to their URL', () => {
  assert.equal(agyModelNameFromUrl('gemini-api://v4.1flash'), 'v4.1flash');
  assert.equal(agyModelNameFromUrl('gemini-api://https://host/v1beta/models/v4.1flash'), 'v4.1flash');
  assert.equal(agyModelNameFromUrl('blade://x/models/foo'), 'foo');
  assert.equal(agyModelNameFromUrl('plain-model'), 'plain-model');
  assert.equal(
    resolveAgyEndpointModelUrl({
      id: 'gemini',
      enabled: true,
      modelProvider: 'gemini',
      baseUrl: BASE_URL,
      modelName: 'v41',
      secretFile: '',
      customModels: { v41: { label: 'V4.1 Flash', modelName: 'gemini-api://v4.1flash' } },
    }),
    'gemini-api://v4.1flash',
  );
});

test('the service refuses unknown fields and a missing version, and returns the reading', async () => {
  const h = harness();
  try {
    const source = sourceFor(h);
    await source.write({ endpoint: endpoint(BASE_URL), secret: SECRET, expectedVersion: 'missing' });
    const operations = createAgyCustomEndpointOperations(source);

    const reading = operations.getAgyCustomEndpoint();
    assert.equal(reading.endpoint.id, 'gemini');
    assert.equal(reading.secret.set, true);

    await assert.rejects(
      () => operations.updateAgyCustomEndpoint({ body: { endpoint: endpoint(BASE_URL), bogus: 1, expectedVersion: reading.version } }),
      (failure: unknown) => failure instanceof AppError && failure.statusCode === 400,
    );
    await assert.rejects(
      () => operations.updateAgyCustomEndpoint({ body: { endpoint: endpoint(BASE_URL) } }),
      (failure: unknown) => failure instanceof AppError && failure.statusCode === 400,
    );
    await assert.rejects(
      () => operations.testAgyCustomEndpointConnection({ body: { unexpected: true } }),
      (failure: unknown) => failure instanceof AppError && failure.statusCode === 400,
    );
  } finally {
    h.cleanup();
  }
});
