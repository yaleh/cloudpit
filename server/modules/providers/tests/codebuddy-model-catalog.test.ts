/**
 * codebuddy provider M6 — the runtime model catalog is WIRED, not merely defined.
 *
 * THE CLAIM. `CodebuddyProviderModels.recordAvailableModels()` existed but had
 * no production caller: the driver constructed its own facet, and the
 * `models.availableModels` block a real `session/new` answers was dropped in
 * `adoptSessionResult()`. The visible effect was measured on the live instance
 * (2026-12-10): `GET /api/providers/codebuddy/models` answered
 * `{"DEFAULT":"hy4std","OPTIONS":[]}` and `POST /api/providers/sessions` with
 * `model:"hy4std"` answered 400 `MODEL_UNKNOWN`, while the frontend's first
 * frame already carries `FALLBACK_DEFAULT_MODEL.codebuddy = 'hy4std'`.
 *
 * WHAT THIS FILE PINS, ARM BY ARM:
 *
 *   (a) a `session/new` reply's `models` block is recorded and the HTTP models
 *       route serves it (OPTIONS covers the reported entries, DEFAULT stays the
 *       measured default);
 *   (b) before any reply, the catalog offers ONE selectable row — the measured
 *       default — so the session gateway's `assertSelectableModel` accepts the
 *       model the composer shows: `POST /api/providers/sessions {"model":"hy4std"}`
 *       answers 201, not 400 `MODEL_UNKNOWN`;
 *   (c) `session/load` records too, and the later reply replaces the earlier
 *       one whole (last write wins), which is what makes the load path load-bearing
 *       rather than a second code path that only the new-session arm exercises;
 *   (d) recording a catalog is NOT evidence that effort is supported: the flag
 *       stays `false` (the runtime advertises per-model `_meta.effortOptions`
 *       and `configOptions`, but the real thought_level A/B found no
 *       reproducible reasoning-spend delta). File attachments are a separate
 *       measured reading (`codebuddy-capability-measurements`), not a catalog
 *       inference.
 *
 * The fake is an injected ACP connection (`createTransport`), so the whole arm
 * is hermetic and never spawns `codebuddy`. `session/new` and `session/load`
 * answer the MEASURED shape: the load reply omits `sessionId`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-model-catalog.test.ts
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import type { CodebuddyAcpTransport } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

// Provider construction can reach modules that resolve their environment at
// module load, so the environment is set before the aliased imports below are
// evaluated — the same ordering the sibling provider criteria use.
process.env.JWT_SECRET ??= 'codebuddy-model-catalog-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { closeConnection, initializeDatabase } = await import(
  '@/modules/database/index.js'
);
const { CodebuddyAcpConnection } = await import(
  '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js'
);
const { CODEBUDDY_DEFAULT_MODEL, CodebuddyProviderModels } = await import(
  '@/modules/providers/list/codebuddy/codebuddy-models.provider.js'
);
const { buildRuntimeModelOptions } = await import(
  '@/modules/providers/list/codebuddy/codebuddy-model-options.js'
);
const { CodebuddyProvider } = await import(
  '@/modules/providers/list/codebuddy/codebuddy.provider.js'
);
const { default: providerRouter } = await import(
  '@/modules/providers/provider.routes.js'
);
const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { installProviderRegistryPort } = await import(
  '@/shared/ports/provider-registry.port.js'
);
const { AppError } = await import('@/shared/utils.js');

type CodebuddyProviderInstance = InstanceType<typeof CodebuddyProvider>;

type Frame = Record<string, unknown>;

type ModelCatalog = {
  currentModelId: string;
  availableModels: Array<{
    modelId: string;
    name: string;
    description?: string;
    _meta?: Record<string, unknown>;
  }>;
};

/** Group A: what a first `session/new` reports (the measured default included). */
const CATALOG_A: ModelCatalog = {
  currentModelId: 'hy4std',
  availableModels: [
    { modelId: 'hy4std', name: 'Hy4' },
    { modelId: 'glm-5.4', name: 'GLM 5.4' },
  ],
};

/** Group B: what a later `session/load` reports; a DIFFERENT catalog. */
const CATALOG_B: ModelCatalog = {
  currentModelId: 'glm-5.4',
  availableModels: [
    { modelId: 'glm-5.4', name: 'GLM 5.4' },
    { modelId: 'hy4flash', name: 'Hy4 flash' },
    { modelId: 'kimi-k2', name: 'Kimi K2' },
  ],
};

type FakeScript = {
  /** The `models` block a `session/new` reply carries. */
  newModels?: ModelCatalog;
  /** The `models` block a `session/load` reply carries. */
  loadModels?: ModelCatalog;
};

/**
 * The injected ACP transport.
 *
 * It answers the four verbs the driver sends on a first turn in the measured
 * JSON-RPC shape; every reply is synchronous, which is safe because the
 * connection records the pending id before it writes. `calls` is the criterion's
 * reading that the expected verb really reached the wire.
 */
function createFakeTransport(script: FakeScript, calls: string[]): CodebuddyAcpTransport {
  let handler: ((frame: string) => void) | null = null;
  let alive = true;
  return {
    pid: null,
    write(frame: string): void {
      const parsed = JSON.parse(frame) as { id?: number; method?: string };
      const method = parsed.method ?? '';
      calls.push(method);
      const reply = (result: unknown): void => {
        handler?.(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result }));
      };
      if (method === 'initialize') {
        reply({ protocolVersion: 1, agentCapabilities: {} });
        return;
      }
      if (method === 'session/new') {
        reply({
          sessionId: 'fake-model-catalog-new-session',
          models: script.newModels,
          configOptions: [],
          modes: {},
          multitaskOn: false,
        });
        return;
      }
      if (method === 'session/load') {
        // Measured shape: load omits `sessionId` and keeps the same key set.
        reply({
          models: script.loadModels,
          configOptions: [],
          modes: {},
          multitaskOn: false,
        });
        return;
      }
      if (method === 'session/prompt') {
        reply({ stopReason: 'end_turn' });
        return;
      }
      reply({});
    },
    onMessage(next): void {
      handler = next;
    },
    onExit(): void {},
    isAlive(): boolean {
      return alive;
    },
    async terminate(): Promise<void> {
      alive = false;
    },
  };
}

/** A provider whose resident driver speaks to the injected fake transport. */
function createProvider(script: FakeScript, calls: string[]): CodebuddyProviderInstance {
  return new CodebuddyProvider({
    hostDriver: {
      createConnection: (launch) => new CodebuddyAcpConnection({
        launch,
        createTransport: () => createFakeTransport(script, calls),
      }),
      // The turn is driven against a host this file starts directly, so the
      // manager face is never asked to open one; if it ever is, fail loudly.
      host: {
        openHost: async () => {
          throw new Error('the fake host port must not open a host');
        },
        snapshot: () => [],
      },
      interruptGraceMs: 50,
    },
  });
}

/** A host record with this one session bound, as the manager would have built it. */
function createHost(appSessionId: string, providerSessionId: string | null = null): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `codebuddy-model-catalog-host-${appSessionId}`,
    provider: 'codebuddy',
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

function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(_appSessionId: string, _lease: HostLease): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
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

/**
 * Drives ONE turn, which is what makes the driver announce the conversation
 * with `session/new` (or `session/load` when the binding already carries a
 * provider session id).
 */
async function driveTurn(
  provider: CodebuddyProviderInstance,
  appSessionId: string,
  providerSessionId: string | null = null,
): Promise<void> {
  const driver = provider.residentHostDriver;
  const host = createHost(appSessionId, providerSessionId);
  const sink = createSink();
  await driver.startHost(host, sink);
  try {
    await driver.bind(host, [...host.bindings.values()][0]);
    await driver.run(
      appSessionId,
      { command: 'Say exactly: CATALOG', options: { cwd: '/tmp/codebuddy-model-catalog' } },
      createWriter(),
      createContext(),
    );
  } finally {
    await driver.closeHost(host, 'user').catch(() => undefined);
  }
}

async function withProviderServer(
  provider: CodebuddyProviderInstance,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-model-catalog-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  // The model service resolves through the installed port, so the route and the
  // session gateway read the SAME facet this test just drove.
  installProviderRegistryPort({
    listProviders: () => [provider],
    resolveProvider: (name: string) => {
      if (name === 'codebuddy') {
        return provider;
      }
      throw new AppError(`Unsupported provider "${name}".`, {
        code: 'UNSUPPORTED_PROVIDER',
        statusCode: 400,
      });
    },
  });

  const app = express().use(express.json()).use('/api/providers', providerRouter);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR' } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

type ServedModels = {
  OPTIONS: Array<{ value: string; label?: string; description?: string }>;
  DEFAULT: string;
};

async function readServedModels(baseUrl: string): Promise<ServedModels> {
  const response = await fetch(`${baseUrl}/api/providers/codebuddy/models`);
  const payload = await response.json() as { data?: { models?: ServedModels } };
  assert.equal(response.status, 200, 'the models route must answer');
  assert.ok(payload.data?.models, 'the models route must carry a models block');
  return payload.data.models;
}

type CreatedSessionReading = {
  status: number;
  body: Record<string, unknown>;
};

async function postCodebuddySession(
  baseUrl: string,
  body: Record<string, unknown>,
): Promise<CreatedSessionReading> {
  const response = await fetch(`${baseUrl}/api/providers/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'codebuddy', projectPath: '/tmp/codebuddy-model-catalog-project', ...body }),
  });
  return {
    status: response.status,
    body: await response.json() as Record<string, unknown>,
  };
}

// ---------------------------
//--------------- (a) session/new IS RECORDED AND THE ROUTE SERVES IT ------------
test('the measured `_meta.effortOptions` object shape is parsed into effort values', () => {
  const options = buildRuntimeModelOptions([
    {
      modelId: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      meta: {
        effortOptions: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
          { value: 'max', name: 'Max' },
        ],
      },
    },
    {
      modelId: 'hy4std',
      name: 'Hy4',
      meta: { effortOptions: [{ value: 'high', name: 'High' }] },
    },
    { modelId: 'no-effort', name: 'No effort' },
    // A legacy/string-shaped capture stays readable; duplicate ids collapse.
    {
      modelId: 'legacy',
      name: 'Legacy',
      meta: { effortOptions: ['low', { value: 'high', name: 'High' }, 'low'] },
    },
  ]);

  assert.deepEqual(options[0]?.effort, {
    values: [
      { value: 'low', description: 'Low' },
      { value: 'high', description: 'High' },
      { value: 'max', description: 'Max' },
    ],
  });
  assert.deepEqual(options[1]?.effort, {
    values: [{ value: 'high', description: 'High' }],
  });
  assert.equal('effort' in (options[2] ?? {}), false, 'a model without effortOptions carries no effort field');
  assert.deepEqual(options[3]?.effort, {
    values: [{ value: 'low' }, { value: 'high', description: 'High' }],
  });
});

test('(a) session/new records the runtime catalog the models route serves', async () => {
  const calls: string[] = [];
  const provider = createProvider({ newModels: CATALOG_A }, calls);

  await driveTurn(provider, 'codebuddy-catalog-new');
  assert.ok(calls.includes('session/new'), 'the turn must announce the conversation through session/new');

  await withProviderServer(provider, async (baseUrl) => {
    const models = await readServedModels(baseUrl);
    // The falsifying assertion: before the wiring this was [] (the recorded
    // block was dropped), so this is the first line the arm reports.
    assert.deepEqual(
      models.OPTIONS.map((option) => option.value),
      ['hy4std', 'glm-5.4'],
      'every availableModels entry the runtime reported must be selectable',
    );
    assert.equal(models.DEFAULT, CODEBUDDY_DEFAULT_MODEL);
    assert.equal(models.DEFAULT, 'hy4std');
  });
});

// ---------------------------
//--------------- (b) COLD START: THE DEFAULT IS STILL SELECTABLE ---------------
test('(b) cold start: an empty catalog still offers the default model and accepts it', async () => {
  const calls: string[] = [];
  const provider = createProvider({}, calls);

  await withProviderServer(provider, async (baseUrl) => {
    const models = await readServedModels(baseUrl);
    assert.ok(models.OPTIONS.length >= 1, 'the cold-start catalog must offer at least one row');
    assert.ok(
      models.OPTIONS.some((option) => option.value === 'hy4std'),
      'the measured default must be one of the cold-start rows',
    );
    assert.equal(models.DEFAULT, 'hy4std');

    const created = await postCodebuddySession(baseUrl, { model: 'hy4std' });
    // The measured incident: this answered 400 MODEL_UNKNOWN with an empty
    // catalog, while the composer's first frame already carries `hy4std`.
    assert.equal(
      created.status,
      201,
      `creating with the default model must succeed; got ${created.status} ${JSON.stringify(created.body)}`,
    );
    const data = created.body.data as Record<string, unknown> | undefined;
    assert.equal(typeof data?.sessionId, 'string', 'a created session names its row id');
    const error = created.body.error as Record<string, unknown> | undefined;
    assert.notEqual(error?.code, 'MODEL_UNKNOWN', 'the default model must never be unknown');
  });
});

// ---------------------------
//--------------- (c) session/load RECORDS TOO, LAST WRITE WINS ------------------
test('(c) session/load records the catalog and replaces the earlier reading whole', async () => {
  const calls: string[] = [];
  const provider = createProvider({ newModels: CATALOG_A, loadModels: CATALOG_B }, calls);

  await driveTurn(provider, 'codebuddy-catalog-first-new');
  const afterNew = await provider.models.getSupportedModels();
  assert.deepEqual(
    afterNew.OPTIONS.map((option) => option.value),
    ['hy4std', 'glm-5.4'],
    'the first arm must record group A before the load arm runs',
  );

  // A restored conversation: the binding already names the provider session, so
  // the driver restores it with `session/load` on its first turn.
  await driveTurn(provider, 'codebuddy-catalog-load', 'restored-codebuddy-conversation');
  assert.ok(calls.includes('session/load'), 'a bound conversation id must be restored through session/load');

  const afterLoad = await provider.models.getSupportedModels();
  assert.deepEqual(
    afterLoad.OPTIONS.map((option) => option.value),
    ['glm-5.4', 'hy4flash', 'kimi-k2'],
    'the load reply REPLACES the catalog; a merge would leave the stale hy4std row behind',
  );
  assert.equal(afterLoad.DEFAULT, 'glm-5.4');

  await withProviderServer(provider, async (baseUrl) => {
    const served = await readServedModels(baseUrl);
    assert.deepEqual(
      served.OPTIONS.map((option) => option.value),
      ['glm-5.4', 'hy4flash', 'kimi-k2'],
      'the route serves the last recorded catalog, not the first',
    );
    assert.equal(served.DEFAULT, 'glm-5.4');
  });
});

// ---------------------------
//--------------- (d) A RECORDED CATALOG IS NOT A SUPPORT READING ---------------
test('(d) a recorded catalog is not a support reading for effort', async () => {
  const calls: string[] = [];
  const provider = createProvider({ newModels: CATALOG_A }, calls);
  await driveTurn(provider, 'codebuddy-catalog-capability');

  const capabilities = providerCapabilitiesService.getProviderCapabilities('codebuddy');

  // The runtime's per-model `_meta.effortOptions` is now recorded as catalog
  // metadata (the measured `{value,name}` objects are parsed), but recording is
  // a DECLARATION by the runtime. The strict thought_level A/B found no
  // reproducible reasoning-spend delta, so `supportsEffort` stays false and the
  // composer does not offer these levels. Flipping it to true without that
  // reading reds this assertion.
  assert.equal(
    capabilities.supportsEffort,
    false,
    'a recorded catalog is not evidence that effort is honoured on the wire',
  );
  // File support has its own reading (a `session/prompt` resource block carried
  // a real file's text into the model, 2026-12-11); a recorded catalog still
  // contributes nothing to that claim.
  assert.equal(
    capabilities.supportsFiles,
    true,
    'file support is measured by the resource-block reading, not inferred here',
  );
  assert.equal(capabilities.supportsImages, true, 'image support is the one measured attachment fact');
});

// ---------------------------
//--------------- (e) EVERY RECORDED CATALOG NAMES ITS SOURCE AND COUNT --------
test('(e) each session reply logs the catalog call count, source and row count', async () => {
  const calls: string[] = [];
  const provider = createProvider({ newModels: CATALOG_A, loadModels: CATALOG_B }, calls);

  const lines: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    await driveTurn(provider, 'codebuddy-catalog-log-new');
    await driveTurn(provider, 'codebuddy-catalog-log-load', 'restored-codebuddy-conversation');
  } finally {
    console.log = originalLog;
  }

  const recorded = lines.filter((line) => line.includes('[codebuddy-models] catalog recorded'));
  assert.equal(recorded.length, 2, 'one line per session/new or session/load reply that carried a catalog');
  assert.match(recorded[0], /source=session-new/, 'the new-session reply names its source');
  assert.match(recorded[0], /calls=1/, 'the first call is counted');
  assert.match(recorded[0], /models=2/, 'the logged row count is the recorded one');
  assert.match(recorded[1], /source=session-load/, 'the restore reply names its source');
  assert.match(recorded[1], /calls=2/, 'the second call is counted');
  assert.match(recorded[1], /models=3/, 'the load reply replaced the earlier row count');
});

// ---------------------------
//--------------- (f) CONFIGURED models.json ENTRIES JOIN THE COLD-START LIST ----
test('(f) configured models.json entries are offered at cold start, version-cached and deduped against the runtime list', async () => {
  const { installCodebuddyModelsPort } = await import('@/shared/ports/codebuddy-models.port.js');

  // The installed reading is what Settings → Agents → CodeBuddy → Models writes.
  // The version is the cache key: bumping it must be visible on the NEXT read.
  let version = 'file-v1';
  const configured = [
    {
      id: 'v41flash',
      name: 'v4.1 flash',
      // CodeBuddy advertises a configured entry as `custom-<vendor>:<id>`; the facet
      // mints that form so a cold-start selection is one the driver may forward.
      vendor: 'local',
      url: 'http://127.0.0.1:26510/v1/chat/completions',
      maxInputTokens: 128000,
    },
    // An entry with no vendor keeps its raw id (no known prefix to mint).
    { id: 'raw-only', name: 'Raw', url: 'https://api.example.com/v1/chat/completions' },
    // An entry with no url is not offered: the CLI could not call it.
    { id: 'half-written', name: 'Half', url: '' },
  ];
  installCodebuddyModelsPort({ read: () => ({ version, models: configured }) });

  const calls: string[] = [];
  const provider = createProvider({}, calls);
  const cold = await provider.models.getSupportedModels();
  assert.deepEqual(
    cold.OPTIONS.map((option) => option.value),
    ['hy4std', 'custom-local:v41flash', 'raw-only'],
    'the measured fallback stays first; configured entries follow in the CLI-advertised id form; an unusable row is dropped',
  );
  const configuredRow = cold.OPTIONS[1]!;
  assert.equal(configuredRow.isCustom, true, 'a configured row is marked as custom');
  assert.equal(configuredRow.contextWindow, 128000, 'the declared token limit becomes the context window');

  // A save (a new content version) reaches the SAME facet without a new instance.
  version = 'file-v2';
  configured.push({
    id: 'glm-5.4',
    name: 'GLM 5.4',
    url: 'https://api.example.com/v1/chat/completions',
  });
  const afterSave = await provider.models.getSupportedModels();
  assert.deepEqual(
    afterSave.OPTIONS.map((option) => option.value),
    ['hy4std', 'custom-local:v41flash', 'raw-only', 'glm-5.4'],
    'the new file version is re-read; a stale cache would still show three rows',
  );

  // Once the runtime advertises the entry, the same model must not appear twice:
  // the runtime id is `custom-<vendor>:<id>`, so the configured row is deduped.
  const dedupeProvider = createProvider({
    newModels: {
      currentModelId: 'hy4std',
      availableModels: [
        { modelId: 'hy4std', name: 'Hy4' },
        { modelId: 'custom-local:v41flash', name: 'v4.1 flash' },
      ],
    },
  }, calls);
  await driveTurn(dedupeProvider, 'codebuddy-configured-dedupe');
  const merged = await dedupeProvider.models.getSupportedModels();
  assert.deepEqual(
    merged.OPTIONS.map((option) => option.value),
    ['hy4std', 'custom-local:v41flash', 'raw-only', 'glm-5.4'],
    'the runtime row wins; the configured row for the same endpoint is not offered a second time',
  );
});

// ---------------------------
//--------------- (g) THE PROVIDER SETTINGS SURFACE SEAM ----------------
test('(g) the models panel is a provider-owned settings surface the registry lists', async () => {
  // The settings module mounts provider panels by iterating the registry; no
  // settings file names CodeBuddy. This arm reads the surface through that same
  // registry path, so a slice that only existed in the settings module would
  // leave `settings` undefined here.
  const { providerRegistry } = await import('@/modules/providers/provider.registry.js');
  const provider = providerRegistry.resolveProvider('codebuddy');
  const surface = provider.settings;
  assert.ok(surface !== undefined, 'the codebuddy provider declares its own settings surface');
  assert.equal(
    surface.mountPath,
    'codebuddy',
    'the mount path is the provider data the generic settings router consumes',
  );
  for (const member of ['read', 'write', 'test'] as const) {
    assert.equal(typeof surface[member], 'function', `the surface exposes ${member}()`);
  }

  const surfaces = providerRegistry.listProviderSettingsSurfaces();
  assert.ok(surfaces.includes(surface), 'the registry lists the surface it resolved');
  const mounts = surfaces.map((entry) => entry.mountPath);
  assert.equal(new Set(mounts).size, mounts.length, 'two providers may not claim one settings mount path');
});

// ---------------------------
//--------------- (h) A COLD PROCESS DISCOVERS THE CATALOG WITHOUT A TURN ------
test('(h) refreshCatalog probes once, coalesces callers, respects the TTL, and keeps the last catalog on failure', async () => {
  // Arm (f) installed a configured-models port and left it in place; this arm
  // asserts the RUNTIME list alone, so it pins an empty configured reading.
  const { installCodebuddyModelsPort } = await import('@/shared/ports/codebuddy-models.port.js');
  installCodebuddyModelsPort({ read: () => ({ version: 'probe-arm-empty', models: [] }) });

  let now = 1_000_000;
  let probeCalls = 0;
  const models = new CodebuddyProviderModels({
    now: () => now,
    probeTtlMs: 60_000,
    probeFailureBackoffMs: 15_000,
    probeMinIntervalMs: 5_000,
  });
  models.setCatalogProbe(async () => {
    probeCalls += 1;
    return CATALOG_B;
  });

  // Two concurrent callers share one CLI probe.
  await Promise.all([
    models.refreshCatalog(undefined, 'cold-read'),
    models.refreshCatalog(undefined, 'cold-read'),
  ]);
  assert.equal(probeCalls, 1, 'concurrent refresh calls must share one CLI probe');
  const afterProbe = await models.getSupportedModels();
  assert.deepEqual(
    afterProbe.OPTIONS.map((option) => option.value),
    ['glm-5.4', 'hy4flash', 'kimi-k2'],
    'the probe result is recorded exactly like a session reply',
  );

  // A fresh catalog suppresses the event-driven reads (picker open/switch).
  now += 30_000;
  await models.refreshCatalog(undefined, 'picker-open');
  assert.equal(probeCalls, 1, 'a fresh catalog suppresses event-driven probes');

  // The manual refresh bypasses the TTL, but never the minimum interval.
  now += 5_001;
  await models.refreshCatalog(undefined, 'user-refresh');
  assert.equal(probeCalls, 2, 'the manual refresh forces a new reading');

  // A failed probe keeps the previous catalog: clearing it would turn a
  // transient CLI failure into "only Hy4".
  models.setCatalogProbe(async () => {
    probeCalls += 1;
    throw new Error('probe unavailable');
  });
  now += 5_001;
  await models.refreshCatalog(undefined, 'user-refresh');
  const afterFailure = await models.getSupportedModels();
  assert.deepEqual(
    afterFailure.OPTIONS.map((option) => option.value),
    ['glm-5.4', 'hy4flash', 'kimi-k2'],
    'a failed discovery must not erase the last recorded catalog',
  );
  assert.equal(probeCalls, 3, 'the failed attempt is the third probe');
});

test('(h2) the first cold read starts discovery in the background without blocking the fallback', async () => {
  const { installCodebuddyModelsPort } = await import('@/shared/ports/codebuddy-models.port.js');
  installCodebuddyModelsPort({ read: () => ({ version: 'probe-cold-arm-empty', models: [] }) });

  let resolveProbe!: (models: unknown) => void;
  let probeCalls = 0;
  const models = new CodebuddyProviderModels({ probeMinIntervalMs: 0 });
  models.setCatalogProbe(() => {
    probeCalls += 1;
    return new Promise<unknown>((resolve) => { resolveProbe = resolve; });
  });

  const cold = await models.getSupportedModels();
  assert.deepEqual(
    cold.OPTIONS.map((option) => option.value),
    ['hy4std'],
    'the cold response is still the one measured default row',
  );
  assert.equal(probeCalls, 1, 'the cold read starts one background probe');

  resolveProbe(CATALOG_A);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const warm = await models.getSupportedModels();
  assert.deepEqual(
    warm.OPTIONS.map((option) => option.value),
    ['hy4std', 'glm-5.4'],
    'the completed background probe replaces the fallback',
  );
});
