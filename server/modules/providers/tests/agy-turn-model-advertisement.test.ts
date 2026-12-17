/**
 * agy — the live ACP advertised model list is the dispatch-time authority.
 *
 * THE DEFECT. The resident driver recorded only `models.currentModelId` from
 * `session/new`/`session/load` and passed the persisted model id straight to
 * `session/set_model`. A gateway catalog that had renamed or removed that row
 * answered `-32602 Unknown model ID` before any prompt, so the turn died. The
 * fix makes the live `models.availableModels` list the authority: an advertised
 * requested id is selected, an unadvertised one falls back to the session's
 * already-running model with a visible `model_fallback` frame, and a session
 * with no runnable model answers a visible `kind: error` and never prompts.
 *
 * Every reading is driven through the real `AgyHostDriver` and a real
 * `AgyAcpConnection` — the committed fake `agy` process where the spawn path is
 * what matters, an in-memory JSON-RPC transport where the catalog must be shaped
 * by hand:
 *   1. adopts `availableModels` from both `session/new` and `session/load`;
 *   2. uses an advertised requested model (`session/set_model` runs);
 *   3. falls back to the current advertised model with ZERO `set_model` for the
 *      unadvertised id, and the prompt still runs;
 *   4. emits a visible `kind: error` when neither the requested nor the current
 *      model is advertised, with zero prompts;
 *   5. keeps the official built-in fallback when the reply omits the list.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-turn-model-advertisement.test.ts
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeAgySandbox } from './helpers/fake-agy-executable.js';

process.env.JWT_SECRET ??= 'agy-turn-model-advertisement-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyHostDriver } = await import(
  '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
);
const { AgyAcpConnection } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-connection.js'
);
const { AGY_MODEL_NOT_ADVERTISED, normalizeAgyAdvertisedModels } = await import(
  '@/modules/providers/list/agy/host/turn/agy-turn-model-resolution.js'
);

type Frame = Record<string, unknown>;
type LogEntry = {
  event?: string;
  method?: string;
  modelId?: string;
  [key: string]: unknown;
};

const OFFICIAL_DEFAULT = 'gemini-4-hydrogen-high';
const GATEWAY_CURRENT = 'qwen3.8-omni-flash';

function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(_appSessionId: string, _lease: HostLease): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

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

function createContext(providerSessionId: string | null = null): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => providerSessionId,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

/** A manager stand-in whose `openHost` performs the production order. */
function createHostPort(
  driver: () => InstanceType<typeof AgyHostDriver>,
  sink: IProviderHostDriverSink,
): { openHost(input: { appSessionId: string }): Promise<ProcessHost>; snapshot(): ProcessHost[] } {
  const hosts: ProcessHost[] = [];
  return {
    async openHost(input: { appSessionId: string }): Promise<ProcessHost> {
      const host = createHost(input.appSessionId);
      hosts.push(host);
      await driver().startHost(host, sink);
      await driver().bind(host, [...host.bindings.values()][0]);
      return host;
    },
    snapshot(): ProcessHost[] {
      return hosts;
    },
  };
}

async function readLog(logPath: string): Promise<LogEntry[]> {
  try {
    return (await readFile(logPath, 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as LogEntry);
  } catch {
    return [];
  }
}

const setModelCalls = (entries: LogEntry[]): string[] => entries
  .filter((entry) => entry.event === 'request' && entry.method === 'session/set_model')
  .map((entry) => String(entry.modelId));
const requestMethods = (entries: LogEntry[]): string[] => entries
  .filter((entry) => entry.event === 'request')
  .map((entry) => String(entry.method));

const fallbackFrames = (frames: Frame[]): Frame[] => frames.filter(
  (frame) => frame.kind === 'status' && frame.status === 'model_fallback',
);

/** One fake-`agy`-backed driver; `providerSessionId` drives the load arm. */
async function createFakeRig(
  appSessionId: string,
  providerSessionId: string | null = null,
): Promise<{
  driver: InstanceType<typeof AgyHostDriver>;
  host: ProcessHost;
  logPath: string;
  homeDir: string;
  dispose: () => Promise<void>;
}> {
  const sandbox = await createFakeAgySandbox();
  const logPath = path.join(sandbox.dir, 'acp.log');
  const driver = new AgyHostDriver({
    launch: {
      command: path.join(sandbox.dir, 'bin', 'agy'),
      args: ['acp'],
      cwd: sandbox.dir,
      env: { ...sandbox.env, FAKE_AGY_ACP_LOG: logPath, FAKE_AGY_PERSIST_TRANSCRIPT: '1' },
    },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const host = createHost(appSessionId, providerSessionId);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    logPath,
    homeDir: sandbox.homeDir,
    dispose: async () => {
      await driver.closeHost(host, 'user');
      await sandbox.dispose();
    },
  };
}

/** An in-memory ACP agent whose session reply carries a chosen `models` reading. */
type Agent = {
  transport: {
    pid: number;
    write(raw: string): void;
    onMessage(handler: (line: string) => void): void;
    onExit(handler: (reason: string) => void): void;
    isAlive(): boolean;
    terminate(): Promise<void>;
  };
  written: LogEntry[];
  methods(): Array<string | undefined>;
};

function createInMemoryAgent(options: {
  sessionId: string;
  models: { currentModelId?: string; availableModels?: Array<{ modelId: string; name?: string }> } | null;
}): Agent {
  const written: LogEntry[] = [];
  let messageHandler: ((line: string) => void) | null = null;
  const emit = (frame: LogEntry): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: LogEntry['id'], result: unknown): void => emit({ jsonrpc: '2.0', id, result });
  const fail = (id: LogEntry['id'], code: number, message: string): void => {
    emit({ jsonrpc: '2.0', id, error: { code, message } });
  };
  const sessionResult = (): unknown => (options.models
    ? { sessionId: options.sessionId, models: options.models, modes: { currentModeId: 'default', availableModes: [] } }
    : { sessionId: options.sessionId, modes: { currentModeId: 'default', availableModes: [] } });
  const advertisedIds = (): string[] =>
    (options.models?.availableModels ?? []).map((model) => model.modelId);

  return {
    written,
    methods: () => written.map((frame) => frame.method),
    transport: {
      pid: 918_300,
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
            reply(frame.id, sessionResult());
            return;
          case 'session/set_model': {
            const requested = String((frame.params as { modelId?: string } | undefined)?.modelId ?? '');
            const ids = advertisedIds();
            if (ids.length > 0 && !ids.includes(requested)) {
              fail(frame.id, -32602, `Unknown model ID: ${requested}`);
              return;
            }
            reply(frame.id, {});
            return;
          }
          case 'session/close':
            reply(frame.id, {});
            return;
          case 'session/prompt':
            emit({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: options.sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'MODEL_ACP_OK' } },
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

function createInMemoryDriver(
  agent: Agent,
  options: { resolveBuiltinModel?: (modelId: string) => string } = {},
): InstanceType<typeof AgyHostDriver> {
  return new AgyHostDriver({
    launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} },
    createConnection: () => new AgyAcpConnection({ createTransport: () => agent.transport }),
    ...(options.resolveBuiltinModel ? { resolveBuiltinModel: options.resolveBuiltinModel } : {}),
  });
}

// ---------------------------
//--------------- (1) THE LIST IS ADOPTED FROM NEW AND LOAD ------------
test('adopts availableModels from session/new and session/load', async () => {
  const expected = ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low'];

  const fresh = await createFakeRig('agy-adopt-new');
  try {
    await fresh.driver.run(
      'agy-adopt-new',
      { command: 'Say exactly: AGY_ADOPT_NEW', options: { cwd: fresh.host.hostId } },
      createWriter(),
      createContext(),
    );
    assert.deepEqual(
      fresh.driver.readSession('agy-adopt-new').availableModels?.map((model) => model.id),
      expected,
      'session/new must populate the advertised model ids',
    );
  } finally {
    await fresh.dispose();
  }

  const restored = await createFakeRig('agy-adopt-load', 'existing-history-session');
  try {
    await restored.driver.run(
      'agy-adopt-load',
      { command: 'Say exactly: AGY_ADOPT_LOAD', options: { cwd: '/tmp' } },
      createWriter(),
      createContext('existing-history-session'),
    );
    assert.ok(
      requestMethods(await readLog(restored.logPath)).includes('session/load'),
      'the restore must issue session/load',
    );
    assert.deepEqual(
      restored.driver.readSession('agy-adopt-load').availableModels?.map((model) => model.id),
      expected,
      'session/load must populate the advertised model ids',
    );
  } finally {
    await restored.dispose();
  }
});

test('normalizes blank and duplicate advertised entries and preserves a missing list as null', () => {
  assert.equal(normalizeAgyAdvertisedModels(undefined), null, 'an omitted field is unknown, not empty');
  assert.deepEqual(normalizeAgyAdvertisedModels([]), [], 'an empty array is a present, empty list');
  assert.deepEqual(
    normalizeAgyAdvertisedModels([
      { modelId: '  model-a  ', name: ' Model A ' },
      { modelId: 'model-a', name: 'duplicate' },
      { modelId: '   ' },
      { modelId: '' },
      { modelId: 'model-b' },
    ]),
    [{ id: 'model-a', name: 'Model A' }, { id: 'model-b' }],
  );
});

// ---------------------------
//--------------- (2) AN ADVERTISED REQUESTED MODEL IS SELECTED ------------
test('uses an advertised requested model', async () => {
  const rig = await createFakeRig('agy-advertised-request');
  const writer = createWriter();
  try {
    await rig.driver.run(
      'agy-advertised-request',
      { command: 'Say exactly: AGY_ADVERTISED', options: { cwd: rig.host.hostId, model: 'gemini-4-hydrogen-low' } },
      writer,
      createContext(),
    );
    const log = await readLog(rig.logPath);
    assert.ok(
      setModelCalls(log).includes('gemini-4-hydrogen-low'),
      'an advertised requested model must reach session/set_model',
    );
    assert.equal(fallbackFrames(writer.frames).length, 0, 'no fallback frame for an advertised id');
    assert.equal(rig.driver.readSession('agy-advertised-request').modelId, 'gemini-4-hydrogen-low');
    assert.ok(requestMethods(log).includes('session/prompt'), 'the turn prompts');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (3) AN UNADVERTISED ID FALLS BACK TO THE CURRENT MODEL ------------
test('falls back to the current advertised model with zero set_model for the unadvertised id', async () => {
  const rig = await createFakeRig('agy-fallback');
  const writer = createWriter();
  try {
    await rig.driver.run(
      'agy-fallback',
      { command: 'Say exactly: AGY_FALLBACK', options: { cwd: rig.host.hostId, model: 'legacy-custom-id' } },
      writer,
      createContext(),
    );
    const log = await readLog(rig.logPath);
    assert.equal(
      setModelCalls(log).includes('legacy-custom-id'),
      false,
      'the unadvertised id must never reach session/set_model',
    );
    assert.deepEqual(setModelCalls(log), [], 'falling back to the current model needs no set_model at all');
    const [warning] = fallbackFrames(writer.frames);
    assert.ok(warning, 'a substituted model must produce a visible warning frame');
    assert.equal(warning.requestedModel, 'legacy-custom-id');
    assert.equal(warning.resolvedModel, OFFICIAL_DEFAULT);
    assert.equal(rig.driver.readSession('agy-fallback').modelId, OFFICIAL_DEFAULT);
    assert.ok(requestMethods(log).includes('session/prompt'), 'the turn still prompts on the current model');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (4) NO RUNNABLE MODEL IS A VISIBLE ERROR ------------
test('emits a visible error when neither requested nor current is advertised', async () => {
  const agent = createInMemoryAgent({
    sessionId: 'unrunnable-session',
    models: { currentModelId: 'model-z', availableModels: [{ modelId: 'model-a', name: 'Model A' }] },
  });
  const driver = createInMemoryDriver(agent);
  const host = createHost('agy-unrunnable');
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    await driver.run(
      'agy-unrunnable',
      { command: 'Say exactly: AGY_UNRUNNABLE', options: { cwd: '/tmp', model: 'model-b' } },
      writer,
      createContext(),
    );

    const error = writer.frames.find((frame) => frame.kind === 'error');
    assert.ok(error, 'a session with no runnable model must emit a visible error frame');
    assert.equal(error.code, AGY_MODEL_NOT_ADVERTISED);
    assert.equal(error.requestedModel, 'model-b');
    assert.deepEqual(error.supportedModels, ['model-a'], 'the error carries the supported model list');
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'complete' && frame.success === false),
      'the turn still settles with a failure complete',
    );
    assert.equal(agent.methods().includes('session/set_model'), false, 'no model verb runs');
    assert.equal(agent.methods().includes('session/prompt'), false, 'no prompt runs under an unadvertisable model');
    assert.equal(driver.readSession('agy-unrunnable').modelId, 'model-z', 'the session model is untouched');
  } finally {
    await driver.closeHost(host, 'user');
  }
});

// ---------------------------
//--------------- (5) NO ADVERTISED LIST KEEPS THE OFFICIAL BUILT-IN FALLBACK ------------
test('keeps the official built-in fallback when no advertised list is returned', async () => {
  const agent = createInMemoryAgent({ sessionId: 'builtin-session', models: null });
  const driver = createInMemoryDriver(agent, {
    resolveBuiltinModel: (modelId) => (modelId === OFFICIAL_DEFAULT ? modelId : OFFICIAL_DEFAULT),
  });
  const host = createHost('agy-builtin-fallback');
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    await driver.run(
      'agy-builtin-fallback',
      { command: 'Say exactly: AGY_BUILTIN', options: { cwd: '/tmp', model: 'legacy-official-id' } },
      writer,
      createContext(),
    );

    const [warning] = fallbackFrames(writer.frames);
    assert.ok(warning, 'the substitution is a visible warning');
    assert.equal(warning.requestedModel, 'legacy-official-id');
    assert.equal(warning.resolvedModel, OFFICIAL_DEFAULT);
    const setModel = agent.written.find((frame) => frame.method === 'session/set_model');
    assert.deepEqual(
      (setModel?.params as { modelId?: string } | undefined)?.modelId,
      OFFICIAL_DEFAULT,
      'the official route still selects the built-in default when the list is absent',
    );
    assert.ok(agent.methods().includes('session/prompt'), 'the turn prompts on the built-in default');
  } finally {
    await driver.closeHost(host, 'user');
  }
});

// ---------------------------
//--------------- (6) PRODUCTION SHAPE: A GATEWAY SESSION FALLS BACK ------------
test('the gateway route falls back to its current advertised model and produces a transcript row', async () => {
  const sandbox = await createFakeAgySandbox();
  const logPath = path.join(sandbox.dir, 'acp.log');
  let driver!: InstanceType<typeof AgyHostDriver>;
  const sink = createSink();
  driver = new AgyHostDriver({
    host: createHostPort(() => driver, sink),
    launch: {
      command: path.join(sandbox.dir, 'bin', 'agy'),
      args: ['acp'],
      cwd: sandbox.dir,
      env: {
        ...sandbox.env,
        FAKE_AGY_ACP_LOG: logPath,
        FAKE_AGY_PERSIST_TRANSCRIPT: '1',
        AGY_ACP_ENABLE_GATEWAY_AUTH: '1',
      },
    },
    // A gateway profile whose child authenticates the native ACP gateway route,
    // so the fake advertises its service-specific catalog with a different
    // current model than the (renamed) persisted id.
    resolveProfileLaunch: () => ({
      serviceProfileId: 'gateway-main',
      authMethod: 'gateway',
      gateway: true,
      environment: {},
    }),
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const appSessionId = 'agy-gateway-fallback';
  const writer = createWriter();
  try {
    await driver.startResidentSession(appSessionId, {
      options: { serviceProfileId: 'gateway-main', model: 'removed-gateway-model', cwd: sandbox.dir },
      context: createContext(),
    });
    await driver.run(
      appSessionId,
      {
        command: 'Say exactly: AGY_GATEWAY_FALLBACK',
        options: { cwd: sandbox.dir, model: 'removed-gateway-model', serviceProfileId: 'gateway-main' },
      },
      writer,
      createContext(),
    );

    const log = await readLog(logPath);
    assert.equal(
      setModelCalls(log).includes('removed-gateway-model'),
      false,
      'the removed gateway id must never reach session/set_model',
    );
    assert.deepEqual(setModelCalls(log), [], 'the session already runs the advertised current model');
    const [warning] = fallbackFrames(writer.frames);
    assert.ok(warning, 'the fallback is a visible status frame');
    assert.equal(warning.requestedModel, 'removed-gateway-model');
    assert.equal(warning.resolvedModel, GATEWAY_CURRENT);
    assert.equal(warning.serviceProfileId, 'gateway-main', 'the frame names the bound profile');
    assert.ok(requestMethods(log).includes('session/prompt'), 'the prompt runs on the current model');
    assert.equal(driver.readSession(appSessionId).modelId, GATEWAY_CURRENT);

    const sessionId = driver.readSession(appSessionId).sessionId;
    assert.ok(sessionId, 'the gateway session was created');
    const transcriptPath = path.join(
      sandbox.homeDir,
      '.gemini',
      'antigravity-cli',
      'brain',
      sessionId,
      '.system_generated',
      'logs',
      'transcript_full.jsonl',
    );
    assert.ok(existsSync(transcriptPath), 'a transcript row is produced for the fallback turn');
  } finally {
    await driver.closeHost(createHost(appSessionId), 'user');
    await sandbox.dispose();
  }
});
