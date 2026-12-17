/**
 * agy — the Gemini-compatible custom endpoint after the A decision.
 *
 * THE READINGS, each taken off the shipping code rather than a restatement of it:
 *
 *  1. A save still writes `modelProvider`, `modelName` and a `0600` secret, and
 *     the read-back reports only `{ set, source, masked }`; the secret value
 *     appears in NEITHER document.
 *  2. The resident launch still injects `GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL`
 *     from the saved documents — and injects nothing when the endpoint is disabled.
 *  3. The connection probe makes the REAL Gemini-compatible request.
 *  4. CUSTOM MODELS ARE NOT PICKER ENTRIES: even with a legacy
 *     `customModelsConfig.customModels` object present and the projected
 *     `agy models` output listing it, the catalog filters it out and falls back
 *     to a built-in default.
 *  5. A legacy custom model id on a resident turn is a visible WARNING plus the
 *     built-in default, never an ACP `Unknown model ID` that fails the turn.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AgyHostDriver } from '@/modules/providers/list/agy/host/agy-host-driver.provider.js';
import { AgyProviderModels } from '@/modules/providers/list/agy/agy-models.provider.js';
import {
  agyCustomEndpointEnvironment,
  agyResidentLaunchFacts,
} from '@/modules/providers/list/agy/host/resident/agy-resident-launch.js';
import {
  agyModelNameFromUrl,
  createAgyCustomEndpointOperations,
  createAgyCustomEndpointSource,
  resolveAgyEndpointModelUrl,
} from '@/modules/settings/index.js';
import { createAgySettingsSource } from '@/modules/providers/agy/agy-settings-service.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { createFakeAgySandbox } from './helpers/fake-agy-executable.js';

const SECRET = 'test-gemini-key-123456';
const BASE_URL = 'https://gateway.example.test';
const BUILTIN_DEFAULT = 'gemini-4-hydrogen-high';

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

function sourceFor(h: Harness, options: { fetchImpl?: typeof fetch } = {}) {
  return createAgyCustomEndpointSource({
    settingsPath: h.settingsPath,
    agySettingsPath: h.agySettingsPath,
    homeDir: h.homeDir,
    fetchImpl: options.fetchImpl,
  });
}

function endpoint(baseUrl: string, modelName = BUILTIN_DEFAULT) {
  return {
    id: 'gemini',
    enabled: true,
    modelProvider: 'gemini',
    baseUrl,
    modelName,
    secretFile: '',
    customModels: {
      // A LEGACY entry: the panel no longer edits it, the picker must not offer
      // it, and the resident turn must fall back from it.
      v41: { label: 'V4.1 Flash', modelName: 'gemini-api://v4.1flash', thinkingLevel: 'high' },
    },
  };
}

test('a save writes the endpoint route and a 0600 secret, and never the secret in JSON', async () => {
  const h = harness();
  try {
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
    assert.equal(saved.endpoint.modelProvider, 'gemini');
    assert.equal(saved.endpoint.baseUrl, BASE_URL);

    // 2. The agy-facing fields reached agy's own file, unrelated keys preserved.
    const agy = JSON.parse(readFileSync(h.agySettingsPath, 'utf8'));
    assert.equal(agy.modelProvider, 'gemini');
    assert.equal(agy.modelName, BUILTIN_DEFAULT);
    assert.equal(agy.model, 'Gemini 4 Hydrogen (High)');
    assert.deepEqual(agy.trustedWorkspaces, ['/tmp/workspace']);
    assert.equal(typeof agy.customModelsConfig.customModels, 'object');

    // The secret appears in neither document.
    assert.equal(readFileSync(h.settingsPath, 'utf8').includes(SECRET), false);
    assert.equal(readFileSync(h.agySettingsPath, 'utf8').includes(SECRET), false);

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

test('an endpoint without a customModels field still saves (the editor was removed)', async () => {
  const h = harness();
  try {
    const source = sourceFor(h);
    const { customModels: _legacy, ...withoutCustomModels } = endpoint(BASE_URL);
    const saved = await source.write({
      endpoint: withoutCustomModels,
      secret: SECRET,
      expectedVersion: 'missing',
    });
    assert.equal(saved.endpoint.modelProvider, 'gemini');
    assert.deepEqual(saved.endpoint.customModels, {}, 'an omitted map is the empty map');
  } finally {
    h.cleanup();
  }
});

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
    // The launch carries the endpoint in the child's environment only; the
    // resident permission policy is applied through ACP, so argv stays plain.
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
    assert.equal(probe.model, BUILTIN_DEFAULT);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `/v1beta/models/${BUILTIN_DEFAULT}:generateContent`);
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

test('the model catalog does NOT merge a legacy custom entry and keeps the built-in default', async () => {
  const h = harness();
  try {
    const source = sourceFor(h);
    await source.write({ endpoint: endpoint(BASE_URL), secret: SECRET, expectedVersion: 'missing' });
    const models = new AgyProviderModels({
      // The projected HOME makes `agy models` list the legacy label as both id
      // and name; the catalog must filter it out.
      listModels: async () => [
        'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
        'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
        'V4.1 Flash\tV4.1 Flash',
      ].join('\n'),
      homeDir: () => h.homeDir,
    });
    const catalog = await models.getSupportedModels();
    assert.deepEqual(
      catalog.OPTIONS.map((option) => option.value),
      ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low'],
    );
    assert.equal(catalog.DEFAULT, BUILTIN_DEFAULT);
    assert.equal(catalog.OPTIONS.some((option) => option.value === 'v41'), false);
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

test('the named-profile reading reports this legacy endpoint as a distinguishable profile', async () => {
  const h = harness();
  try {
    // Configure the legacy route exactly as the panel does today.
    const legacySource = sourceFor(h);
    await legacySource.write({ endpoint: endpoint(BASE_URL), secret: SECRET, expectedVersion: 'missing' });

    // The new settings source reads the same legacy document. It must NOT reinterpret the
    // Gemini-compatible route as an ACP gateway: the two auth methods differ and only the
    // legacy profile names GOOGLE_GEMINI_BASE_URL / GEMINI_API_KEY.
    const profilesSource = createAgySettingsSource({
      settingsPath: path.join(h.homeDir, '.config', 'cloudpit', 'agy.settings.json'),
      legacySettingsPath: h.settingsPath,
      homeDir: h.homeDir,
    });
    const reading = profilesSource.read();
    const legacyProfile = reading.serviceProfiles.find((profile) => profile.id === 'gemini');
    assert.ok(legacyProfile, 'the legacy endpoint is visible to the new profiles reading');
    assert.equal(legacyProfile.legacy, true);
    assert.equal(legacyProfile.kind, 'gemini-compatible');
    assert.equal(legacyProfile.auth.method, 'gemini-api-key');
    assert.equal(legacyProfile.wireProtocol, 'gemini');
    assert.equal(legacyProfile.baseUrl, BASE_URL);
    assert.equal(legacyProfile.secret.set, true);
    assert.equal(legacyProfile.secret.masked, '••••••');
    assert.equal(legacyProfile.environment.baseUrlEnvironment, 'GOOGLE_GEMINI_BASE_URL');
    assert.equal(legacyProfile.environment.secretEnvironment, 'GEMINI_API_KEY');
    assert.equal(JSON.stringify(reading).includes(SECRET), false);
    assert.deepEqual(reading.serviceProfiles.map((profile) => profile.auth.method), [
      'google-native',
      'gemini-api-key',
    ]);

    // A new gateway profile coexists with the migrated legacy one, on its own route.
    const saved = await profilesSource.write({
      expectedRevision: reading.revision,
      serviceProfiles: [{
        id: 'gateway-main',
        label: 'Gateway Main',
        kind: 'gateway',
        enabled: true,
        baseUrl: 'https://gateway.example.test',
        wireProtocol: 'openai',
        secretFile: '',
        secret: 'test-gateway-key-abcd',
      }],
    });
    const gateway = saved.serviceProfiles.find((profile) => profile.id === 'gateway-main');
    assert.ok(gateway);
    assert.equal(gateway.auth.method, 'gateway-acp');
    assert.equal(gateway.wireProtocol, 'openai');
    assert.equal(saved.serviceProfiles.find((profile) => profile.id === 'gemini')?.auth.method, 'gemini-api-key');

    // The legacy route still reads its own document unchanged (compatibility, not replacement).
    const stillLegacy = legacySource.read();
    assert.equal(stillLegacy.endpoint.baseUrl, BASE_URL);
    assert.equal(stillLegacy.secret.set, true);
  } finally {
    h.cleanup();
  }
});

// ---------------------------
// THE RESIDENT GUARD: a legacy custom id must fall back with a warning, not fail.
type Frame = Record<string, unknown>;

function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

function createHost(appSessionId: string): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId: null,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `agy-host-${appSessionId}`,
    provider: 'agy',
    mode: 'resident',
    state: 'idle',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map([[appSessionId, binding]]),
    closeReason: null,
    closeDetail: null,
    quietDeadlineAt: null,
    quietWindowStartAt: null,
  };
}

function createWriter(): ProviderRuntimeWriter & { frames: Frame[] } {
  const frames: Frame[] = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data as Frame);
    },
    setSessionId(): void {},
  };
}

function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

test('a legacy custom model on a resident turn warns and runs on the built-in default', async () => {
  const sandbox = await createFakeAgySandbox();
  const appSessionId = 'agy-custom-model-guard';
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const driver = new AgyHostDriver({
    launch: { command: executable, args: ['acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    closeRequestMs: 500,
    // The resolver the provider injects, in its isolated form: the requested id
    // is a legacy custom one, so the built-in default is the only selectable id.
    resolveBuiltinModel: (modelId) => (modelId === 'gemini-4-hydrogen-low' ? modelId : BUILTIN_DEFAULT),
  });
  const host = createHost(appSessionId);
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);

    await driver.run(
      appSessionId,
      {
        command: 'Say exactly: AGY_CUSTOM_MODEL_GUARD',
        options: { cwd: sandbox.dir, model: 'v41' },
      },
      writer,
      createContext(),
    );

    const warning = writer.frames.find(
      (frame) => frame.kind === 'status' && frame.status === 'model_fallback',
    );
    assert.ok(warning, 'a substituted model must produce a visible warning frame');
    assert.equal(warning.requestedModel, 'v41');
    assert.equal(warning.resolvedModel, BUILTIN_DEFAULT);
    assert.equal(writer.frames.some((frame) => frame.kind === 'error'), false, 'the turn must not fail');
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'complete' && frame.success !== false),
      'the turn must complete on the built-in default',
    );
    assert.equal(
      driver.readSession(appSessionId).modelId,
      BUILTIN_DEFAULT,
      'the ACP session must be set to the built-in default, never the custom id',
    );
  } finally {
    await driver.closeHost(host, 'user');
    await sandbox.dispose();
  }
});
