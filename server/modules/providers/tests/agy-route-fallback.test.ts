/**
 * agy — route-aware static model fallback (official OAuth vs gateway).
 *
 * THE DEFECT. The static built-in table and the resident turn resolver shared
 * one fallback, `gemini-4-hydrogen`, measured on the GATEWAY route. On the
 * official OAuth route that id is not advertised and `session/set_model`
 * answers `-32602 Unknown model ID`, so a turn whose live reply omitted the
 * advertised list still selected an id the session refuses.
 *
 * THE FIX. The fallback is route-scoped. The gateway route keeps normalizing a
 * legacy/custom id onto the measured table; the official route answers "no
 * verified id" (null) and the turn keeps the session's already-running model
 * instead of handing an unverified id to `session/set_model`.
 *
 * This criterion reads:
 *   1. `agyModelRouteForProfile` — the profile id → route derivation;
 *   2. `agyDefaultBuiltinModel` — official null vs gateway measured default;
 *   3. `resolveAgyTurnModel` — the pure decision for each route;
 *   4. the REAL `AgyHostDriver` on both routes: an official turn never sends
 *      the gateway-only id and keeps its current model; a gateway turn keeps
 *      its current model too (zero `set_model` for the unadvertised request).
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-route-fallback.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

process.env.JWT_SECRET ??= 'agy-route-fallback-test-secret';
delete process.env.VITE_IS_PLATFORM;

const {
  AGY_PREDEFINED_MODELS,
  agyModelRouteForProfile,
  agyStaticCatalogForRoute,
} = await import('@/modules/providers/list/agy/host/catalog/agy-builtin-models.js');
const { agyDefaultBuiltinModel } = await import(
  '@/modules/providers/list/agy/host/resident/agy-resident-launch.js'
);
const {
  AGY_MODEL_NOT_ADVERTISED,
  resolveAgyTurnModel,
} = await import('@/modules/providers/list/agy/host/turn/agy-turn-model-resolution.js');
const { AgyHostDriver } = await import(
  '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
);
const { AgyAcpConnection } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-connection.js'
);

/** The gateway route's measured default — the id that must never reach official set_model. */
const GATEWAY_ONLY_DEFAULT = AGY_PREDEFINED_MODELS.DEFAULT;

type Frame = Record<string, unknown>;
type LogEntry = { method?: string; modelId?: string; [key: string]: unknown };

function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(_appSessionId: string, _lease: HostLease): void {},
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

/**
 * An in-memory ACP agent whose `session/new` reply carries a chosen `models`
 * reading. `models: {}` means the field was omitted (the official-route
 * discovery-failure shape); `models: { currentModelId }` with no
 * `availableModels` means the session runs a model but the list is absent.
 */
function createInMemoryAgent(options: {
  sessionId: string;
  models: { currentModelId?: string; availableModels?: Array<{ modelId: string; name?: string }> };
}): { written: LogEntry[]; methods(): Array<string | undefined>; transport: {
  pid: number;
  write(raw: string): void;
  onMessage(handler: (line: string) => void): void;
  onExit(handler: (reason: string) => void): void;
  isAlive(): boolean;
  terminate(): Promise<void>;
} } {
  const written: LogEntry[] = [];
  let messageHandler: ((line: string) => void) | null = null;
  const emit = (frame: LogEntry): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: LogEntry['id'], result: unknown): void => emit({ jsonrpc: '2.0', id, result });
  const fail = (id: LogEntry['id'], code: number, message: string): void => {
    emit({ jsonrpc: '2.0', id, error: { code, message } });
  };
  return {
    written,
    methods: () => written.map((frame) => frame.method),
    transport: {
      pid: 918_401,
      write(raw: string): void {
        const frame = JSON.parse(raw) as LogEntry;
        written.push(frame);
        switch (frame.method) {
          case 'initialize':
            reply(frame.id, {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true, sessionCapabilities: { load: {}, close: {} } },
              authMethods: [],
            });
            return;
          case 'authenticate':
            reply(frame.id, { mode: 'oauth-personal' });
            return;
          case 'session/new':
          case 'session/load':
            reply(frame.id, {
              sessionId: options.sessionId,
              models: options.models,
              modes: { currentModeId: 'default', availableModes: [] },
            });
            return;
          case 'session/set_model':
            // The fake accepts anything; the criterion is that the driver never
            // sends the unverified id at all on the official route.
            reply(frame.id, {});
            return;
          case 'session/close':
            reply(frame.id, {});
            return;
          case 'session/prompt':
            emit({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: options.sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ROUTE_OK' } },
              },
            });
            reply(frame.id, { stopReason: 'end_turn' });
            return;
          default:
            fail(frame.id, -32601, `Method not found: ${String(frame.method)}`);
        }
      },
      onMessage(handler): void {
        messageHandler = handler;
      },
      onExit(): void {},
      isAlive(): boolean {
        return true;
      },
      async terminate(): Promise<void> {},
    },
  };
}

function createDriver(
  agent: ReturnType<typeof createInMemoryAgent>,
  gateway: boolean,
): InstanceType<typeof AgyHostDriver> {
  return new AgyHostDriver({
    launch: {
      command: 'agy',
      args: ['acp'],
      cwd: '/tmp',
      env: gateway ? { AGY_ACP_ENABLE_GATEWAY_AUTH: '1' } : {},
    },
    createConnection: () => new AgyAcpConnection({ createTransport: () => agent.transport }),
  });
}

const setModelCalls = (entries: LogEntry[]): string[] => entries
  .filter((entry) => entry.method === 'session/set_model')
  .map((entry) => String(entry.modelId));
const fallbackFrames = (frames: Frame[]): Frame[] => frames.filter(
  (frame) => frame.kind === 'status' && frame.status === 'model_fallback',
);

// ---------------------------
//--------------- (1) PROFILE ID → ROUTE ------------
test('the route is derived from the service profile id', () => {
  assert.equal(agyModelRouteForProfile(undefined), 'official');
  assert.equal(agyModelRouteForProfile(null), 'official');
  assert.equal(agyModelRouteForProfile(''), 'official');
  assert.equal(agyModelRouteForProfile('google-official'), 'official');
  assert.equal(agyModelRouteForProfile('tokyo-alpha'), 'gateway');
  assert.equal(agyModelRouteForProfile('  gateway-main  '), 'gateway');
});

// ---------------------------
//--------------- (2) STATIC RESOLVER IS ROUTE-SCOPED ------------
test('agyDefaultBuiltinModel: official null, gateway measured default', () => {
  // Unknown/legacy ids.
  assert.equal(agyDefaultBuiltinModel('v41', 'official'), null, 'official route gets NO builtin');
  assert.equal(agyDefaultBuiltinModel('v41', 'gateway'), GATEWAY_ONLY_DEFAULT);
  // A known gateway id is still gateway-only.
  assert.equal(agyDefaultBuiltinModel(GATEWAY_ONLY_DEFAULT, 'official'), null);
  assert.equal(agyDefaultBuiltinModel(GATEWAY_ONLY_DEFAULT, 'gateway'), GATEWAY_ONLY_DEFAULT);
  // The undetermined route (omitted) fails closed.
  assert.equal(agyDefaultBuiltinModel('v41'), null);
  // The static catalog itself is route-scoped, not universal.
  assert.deepEqual(agyStaticCatalogForRoute('official').OPTIONS, []);
  assert.deepEqual(
    agyStaticCatalogForRoute('gateway').OPTIONS.map((option) => option.value),
    ['gemini-4-hydrogen', 'gemini-4-neon'],
  );
});

// ---------------------------
//--------------- (3) PURE TURN DECISION ------------
test('resolveAgyTurnModel never passes an unverified id through', () => {
  // Official route, no advertised list, no verified static table, current model
  // present → keep the current model (fallback), never select the request.
  assert.deepEqual(
    resolveAgyTurnModel({
      requestedModel: 'gemini-4-hydrogen',
      currentModelId: 'official-current',
      advertisedModels: null,
      route: 'official',
      builtinFallback: null,
    }),
    { action: 'fallback', modelId: 'official-current', requestedModel: 'gemini-4-hydrogen' },
  );
  // Official, no advertised list, no current model → visible error, no set.
  const error = resolveAgyTurnModel({
    requestedModel: 'gemini-4-hydrogen',
    currentModelId: null,
    advertisedModels: null,
    route: 'official',
    builtinFallback: null,
  });
  assert.equal(error.action, 'error');
  assert.equal(error.action === 'error' ? error.code : '', AGY_MODEL_NOT_ADVERTISED);
  // Gateway, no advertised list, current model → keep the current model.
  assert.deepEqual(
    resolveAgyTurnModel({
      requestedModel: 'legacy-custom-id',
      currentModelId: 'gateway-current',
      advertisedModels: null,
      route: 'gateway',
      builtinFallback: GATEWAY_ONLY_DEFAULT,
    }),
    { action: 'fallback', modelId: 'gateway-current', requestedModel: 'legacy-custom-id' },
  );
  // Official WITH a verified static table still selects it (the pre-existing arm).
  assert.deepEqual(
    resolveAgyTurnModel({
      requestedModel: 'legacy-official-id',
      currentModelId: 'official-current',
      advertisedModels: null,
      route: 'official',
      builtinFallback: 'official-static',
    }),
    { action: 'set', modelId: 'official-static', requestedModel: 'legacy-official-id', fallback: true },
  );
});

// ---------------------------
//--------------- (4) REAL DRIVER: OFFICIAL ROUTE KEEPS CURRENT ------------
test('official route: the gateway-only id never reaches session/set_model', async () => {
  const agent = createInMemoryAgent({
    sessionId: 'official-route-session',
    // The reply omits `availableModels` (the discovery-failure shape) but the
    // session runs a model, so the turn keeps it instead of selecting the
    // gateway-only request.
    models: { currentModelId: 'official-current' },
  });
  const driver = createDriver(agent, false);
  const host = createHost('agy-official-route');
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    await driver.run(
      'agy-official-route',
      { command: 'Say exactly: OFFICIAL_ROUTE', options: { cwd: '/tmp', model: GATEWAY_ONLY_DEFAULT } },
      writer,
      createContext(),
    );

    assert.equal(
      setModelCalls(agent.written).includes(GATEWAY_ONLY_DEFAULT),
      false,
      'the gateway-only id must never reach official session/set_model',
    );
    assert.deepEqual(setModelCalls(agent.written), [], 'keeping the current model needs no set_model');
    const [warning] = fallbackFrames(writer.frames);
    assert.ok(warning, 'the substitution is a visible warning');
    assert.equal(warning.requestedModel, GATEWAY_ONLY_DEFAULT);
    assert.equal(warning.resolvedModel, 'official-current');
    assert.ok(agent.methods().includes('session/prompt'), 'the turn still prompts on the current model');
    assert.equal(driver.readSession('agy-official-route').modelId, 'official-current');
  } finally {
    await driver.closeHost(host, 'user');
  }
});

test('official route with no runnable model settles an error and never prompts', async () => {
  const agent = createInMemoryAgent({ sessionId: 'official-unrunnable', models: {} });
  const driver = createDriver(agent, false);
  const host = createHost('agy-official-unrunnable');
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    await driver.run(
      'agy-official-unrunnable',
      { command: 'Say exactly: OFFICIAL_UNRUNNABLE', options: { cwd: '/tmp', model: GATEWAY_ONLY_DEFAULT } },
      writer,
      createContext(),
    );

    assert.deepEqual(setModelCalls(agent.written), [], 'no model verb runs');
    assert.equal(agent.methods().includes('session/prompt'), false, 'no prompt runs without a runnable model');
    const error = writer.frames.find((frame) => frame.kind === 'error');
    assert.ok(error, 'the fail-closed state is visible');
    assert.equal(error.code, AGY_MODEL_NOT_ADVERTISED);
  } finally {
    await driver.closeHost(host, 'user');
  }
});

test('gateway route: an unadvertised request keeps the current model with zero set_model', async () => {
  const agent = createInMemoryAgent({
    sessionId: 'gateway-route-session',
    models: { currentModelId: 'gateway-current' },
  });
  const driver = createDriver(agent, true);
  const host = createHost('agy-gateway-route');
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    await driver.run(
      'agy-gateway-route',
      { command: 'Say exactly: GATEWAY_ROUTE', options: { cwd: '/tmp', model: 'v41' } },
      writer,
      createContext(),
    );

    assert.deepEqual(setModelCalls(agent.written), [], 'the unadvertised id is never selected');
    const [warning] = fallbackFrames(writer.frames);
    assert.ok(warning, 'the fallback is a visible status frame');
    assert.equal(warning.resolvedModel, 'gateway-current');
    assert.ok(agent.methods().includes('session/prompt'), 'the turn prompts on the current model');
  } finally {
    await driver.closeHost(host, 'user');
  }
});
