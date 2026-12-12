/**
 * agy profile/restore fail-closed criterion.
 *
 * The correction this file pins: `AgyHostDriver.ensureProviderSession` used to
 * catch EVERY `session/load` failure, clear the stored id and silently open a
 * fresh conversation. That converts a failed restore into data loss — the app
 * session keeps its row and history while the provider conversation it names is
 * replaced. The same demand applies one step earlier: a profile that no longer
 * exists (deleted or malformed document) or has no credential must refuse the
 * launch BEFORE a process is spawned.
 *
 * Arms:
 *   (a) a deleted/unknown profile refuses the launch, opens no host and creates
 *       no ACP connection;
 *   (b) a profile whose secret file is missing refuses the same way;
 *   (c) a malformed profiles document reads as "no such profile", never as a
 *       guessed gateway;
 *   (d) a failing `session/load` surfaces the error, keeps the original
 *       provider session id and never issues `session/new`;
 *   (e) an unadvertised gateway model falls back to the session's own current
 *       model (a visible `model_fallback` frame, never the official built-in)
 *       and the turn still prompts, because the live advertised list is the
 *       authority at dispatch time;
 *   (f) a CROSS-PROFILE restore (the row's persisted profile did not change, its
 *       provider conversation did) fails closed exactly like (d): the measured
 *       `-32002` surfaces, `session/new` is never issued and the app session
 *       keeps the provider session id it named.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-profile-load-fail-closed.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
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

process.env.JWT_SECRET ??= 'agy-profile-load-fail-closed-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyHostDriver } = await import(
  '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
);
const { AgyAcpConnection } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-connection.js'
);

type Frame = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string };
  [key: string]: unknown;
};

const ORIGINAL_PROVIDER_SESSION = 'existing-history-session';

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

function createContext(providerSessionId: string | null = null): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => providerSessionId,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

function binding(appSessionId: string, providerSessionId: string | null = null): SessionBinding {
  return {
    appSessionId,
    providerSessionId,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
}

function createHost(appSessionId: string, providerSessionId: string | null = null): ProcessHost {
  return {
    hostId: `agy-host-${appSessionId}`,
    provider: 'agy',
    mode: 'resident',
    state: 'idle',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map([[appSessionId, binding(appSessionId, providerSessionId)]]),
    closeReason: null,
    closeDetail: null,
    quietDeadlineAt: null,
    quietWindowStartAt: null,
  };
}

/**
 * A `session/load` that fails the way a vanished/foreign provider conversation
 * does; every other verb answers the measured 1.5.26 shape. The error code is
 * the one the real 1.5.26 binary answers for an unknown session id
 * (`-32002 Session not found: <id>`), and the gateway `authenticate` verb is
 * answered so the cross-profile arm below drives the same order the app uses.
 */
function createFailingLoadAgent(): {
  transport: {
    pid: number;
    write(frame: string): void;
    onMessage(handler: (line: string) => void): void;
    onExit(handler: (reason: string) => void): void;
    isAlive(): boolean;
    terminate(): Promise<void>;
  };
  written: Frame[];
  methods(): Array<string | undefined>;
} {
  const written: Frame[] = [];
  let messageHandler: ((line: string) => void) | null = null;
  const emit = (frame: Frame): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: Frame['id'], result: unknown): void => {
    emit({ jsonrpc: '2.0', id, result });
  };
  const fail = (id: Frame['id'], code: number, message: string): void => {
    emit({ jsonrpc: '2.0', id, error: { code, message } });
  };

  return {
    written,
    methods: () => written.map((frame) => frame.method),
    transport: {
      pid: 918_003,
      write(raw: string): void {
        const frame = JSON.parse(raw) as Frame;
        written.push(frame);
        switch (frame.method) {
          case 'initialize':
            reply(frame.id, {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true, sessionCapabilities: { load: {}, close: {} } },
              authMethods: [],
            });
            return;
          case 'session/new':
            reply(frame.id, {
              sessionId: 'fresh-conversation-must-not-be-opened',
              models: { currentModelId: 'gemini-4-hydrogen-high', availableModels: [] },
              modes: { currentModeId: 'default', availableModes: [] },
            });
            return;
          case 'authenticate':
            reply(frame.id, { mode: 'gateway' });
            return;
          case 'session/load':
            fail(frame.id, -32002, 'Session not found');
            return;
          case 'session/set_model':
          case 'session/close':
            reply(frame.id, {});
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

/**
 * A gateway-authenticated child that advertises one catalog model and refuses
 * any other id, as agy 1.5.26 does after `authenticate({methodId:"gateway"})`.
 */
function createGatewayCatalogAgent(): ReturnType<typeof createFailingLoadAgent> {
  const written: Frame[] = [];
  let messageHandler: ((line: string) => void) | null = null;
  let authenticatedGateway = false;
  const emit = (frame: Frame): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: Frame['id'], result: unknown): void => {
    emit({ jsonrpc: '2.0', id, result });
  };
  const fail = (id: Frame['id'], code: number, message: string): void => {
    emit({ jsonrpc: '2.0', id, error: { code, message } });
  };

  return {
    written,
    methods: () => written.map((frame) => frame.method),
    transport: {
      pid: 918_004,
      write(raw: string): void {
        const frame = JSON.parse(raw) as Frame;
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
            authenticatedGateway = true;
            reply(frame.id, { mode: 'gateway' });
            return;
          case 'session/new':
          case 'session/load':
            reply(frame.id, {
              sessionId: 'gateway-created-session',
              models: {
                currentModelId: 'v4.1flash',
                availableModels: [{ modelId: 'v4.1flash', name: 'V4.1 Flash' }],
              },
              modes: { currentModeId: 'default', availableModes: [] },
            });
            return;
          case 'session/set_model': {
            assert.equal(authenticatedGateway, true, 'set_model follows the gateway authentication');
            const requested = String(frame.params?.modelId ?? '');
            if (requested !== 'v4.1flash') {
              fail(frame.id, -32602, `Unknown model ID: ${requested}`);
              return;
            }
            reply(frame.id, {});
            return;
          }
          case 'session/prompt':
            reply(frame.id, { stopReason: 'end_turn' });
            return;
          case 'session/close':
            reply(frame.id, {});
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

/** A throwaway profiles document; `content` may return a string for the malformed arm. */
async function withProfilesDocument(
  content: unknown,
  run: (documentPath: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agy-profile-fail-closed-'));
  const documentPath = path.join(directory, 'agy.settings.json');
  await writeFile(
    documentPath,
    typeof content === 'string' ? content : JSON.stringify(content),
  );
  const previous = process.env.AGY_SERVICE_PROFILES_SETTINGS_PATH;
  process.env.AGY_SERVICE_PROFILES_SETTINGS_PATH = documentPath;
  try {
    await run(documentPath);
  } finally {
    if (previous === undefined) delete process.env.AGY_SERVICE_PROFILES_SETTINGS_PATH;
    else process.env.AGY_SERVICE_PROFILES_SETTINGS_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Drives the launch arm and proves NOTHING was opened: a deleted profile must
 * be refused before `openHost`, so no host and no ACP connection exists.
 */
async function assertLaunchRefused(
  serviceProfileId: string,
  code: string,
): Promise<void> {
  let openHostCalls = 0;
  let connections = 0;
  const driver = new AgyHostDriver({
    host: {
      async openHost(input: { appSessionId: string }): Promise<ProcessHost> {
        openHostCalls += 1;
        return createHost(input.appSessionId);
      },
      snapshot: () => [],
    },
    createConnection: () => {
      connections += 1;
      return new AgyAcpConnection({
        createTransport: () => {
          throw new Error('no transport may be created for a refused profile');
        },
      });
    },
  });

  await assert.rejects(
    () => driver.startResidentSession('agy-refused-profile', {
      options: { serviceProfileId, cwd: '/tmp' },
      context: createContext(ORIGINAL_PROVIDER_SESSION),
    }),
    (error: unknown) => (error as { code?: string }).code === code,
    `${serviceProfileId} must be refused with ${code}`,
  );
  assert.equal(openHostCalls, 0, 'a refused profile opens no host');
  assert.equal(connections, 0, 'a refused profile creates no ACP connection');
  assert.throws(
    () => driver.readSession('agy-refused-profile'),
    /No agy resident session is bound/,
    'the original application-session binding is untouched (none was created)',
  );
}

test('(a) a deleted/unknown profile refuses the launch before any spawn', async () => {
  await withProfilesDocument(
    {
      serviceProfiles: [
        {
          id: 'gateway-b',
          kind: 'gateway',
          baseUrl: 'https://gateway-b.example/v1',
          wireProtocol: 'openai',
        },
      ],
    },
    async () => {
      await assertLaunchRefused('gateway-a', 'AGY_SERVICE_PROFILE_UNKNOWN');
    },
  );
});

test('(b) a profile whose credential is missing refuses the launch', async () => {
  await withProfilesDocument(
    {
      serviceProfiles: [
        {
          id: 'gateway-a',
          kind: 'gateway',
          baseUrl: 'https://gateway-a.example/v1',
          wireProtocol: 'openai',
          secretFile: '/nonexistent/agy/gateway-a.key',
        },
      ],
    },
    async () => {
      await assertLaunchRefused('gateway-a', 'AGY_SERVICE_PROFILE_SECRET_MISSING');
    },
  );
});

test('(c) a malformed profiles document reads as no such profile', async () => {
  await withProfilesDocument('{ this is not json', async () => {
    await assertLaunchRefused('gateway-a', 'AGY_SERVICE_PROFILE_UNKNOWN');
  });
});

test('(d) a failing session/load surfaces and never becomes session/new', async () => {
  const agent = createFailingLoadAgent();
  const driver = new AgyHostDriver({
    launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} },
    createConnection: () => new AgyAcpConnection({
      createTransport: () => agent.transport,
    }),
  });
  const host = createHost('agy-load-fails', ORIGINAL_PROVIDER_SESSION);
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);

    await assert.rejects(
      () => driver.run(
        'agy-load-fails',
        { command: 'Say exactly: AGY_LOAD_MUST_FAIL', options: { cwd: '/tmp' } },
        writer,
        createContext(ORIGINAL_PROVIDER_SESSION),
      ),
      (error: unknown) => /session\/load failed/.test(String((error as Error).message)),
      'the load failure must surface as the turn\'s error',
    );

    assert.deepEqual(agent.methods(), ['initialize', 'authenticate', 'session/load']);
    assert.equal(agent.methods().includes('session/new'), false, 'no fresh conversation may be opened');
    assert.equal(
      writer.frames.some((frame) => frame.kind === 'session_created'),
      false,
      'the app must not be told a new conversation was created',
    );
    const reading = driver.readSession('agy-load-fails');
    assert.equal(
      reading.sessionId,
      ORIGINAL_PROVIDER_SESSION,
      'the original provider session id is preserved for a repair/retry',
    );
    assert.equal(reading.busy, false, 'no turn was started');
  } finally {
    await driver.closeHost(host, 'user');
  }
});

test('(f) a failed cross-profile restore surfaces -32002, keeps the id, opens no session/new', async () => {
  const agent = createFailingLoadAgent();
  const driver = new AgyHostDriver({
    launch: {
      command: 'agy',
      args: ['acp'],
      cwd: '/tmp',
      // The row's persisted profile is a gateway, so the child authenticates
      // before it tries to restore the conversation. The profile is the one the
      // APP SESSION ROW recorded; it is not inferred from the settings here.
      env: { AGY_ACP_ENABLE_GATEWAY_AUTH: '1' },
    },
    createConnection: () => new AgyAcpConnection({
      createTransport: () => agent.transport,
    }),
  });
  const host = createHost('agy-cross-profile-load-fails', ORIGINAL_PROVIDER_SESSION);
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);

    await assert.rejects(
      () => driver.run(
        'agy-cross-profile-load-fails',
        {
          command: 'Say exactly: AGY_CROSS_PROFILE_RESTORE',
          options: { cwd: '/tmp', model: 'v4.1flash', serviceProfileId: 'gateway-a' },
        },
        writer,
        createContext(ORIGINAL_PROVIDER_SESSION),
      ),
      (error: unknown) => /session\/load failed/.test(String((error as Error).message))
        && /Session not found/.test(String((error as Error).message)),
      'the measured -32002 refusal must surface as the turn error',
    );

    assert.deepEqual(
      agent.methods(),
      ['initialize', 'authenticate', 'session/load'],
      'a gateway restore authenticates, then loads; it never falls back to session/new',
    );
    assert.equal(
      writer.frames.some((frame) => frame.kind === 'session_created'),
      false,
      'the app must not be told a fresh conversation was created',
    );
    assert.equal(
      driver.readSession('agy-cross-profile-load-fails').sessionId,
      ORIGINAL_PROVIDER_SESSION,
      'the app session keeps the provider conversation id it named, for a repair/retry',
    );
  } finally {
    await driver.closeHost(host, 'user');
  }
});

test('(e) an unadvertised gateway model falls back to the session\'s current model; the session id survives', async () => {
  const agent = createGatewayCatalogAgent();
  const driver = new AgyHostDriver({
    launch: {
      command: 'agy',
      args: ['acp'],
      cwd: '/tmp',
      env: { AGY_ACP_ENABLE_GATEWAY_AUTH: '1' },
    },
    createConnection: () => new AgyAcpConnection({
      createTransport: () => agent.transport,
    }),
  });
  const host = createHost('agy-unknown-model');
  const writer = createWriter();
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);

    await driver.run(
      'agy-unknown-model',
      { command: 'Say exactly: AGY_UNKNOWN_MODEL', options: { cwd: '/tmp', model: 'bogus-model' } },
      writer,
      createContext(),
    );

    // The live advertised list is the authority: `bogus-model` is not on it, so
    // it never reaches `session/set_model`. The session already runs the
    // profile's own current model, which is where the turn falls back to.
    assert.deepEqual(
      agent.methods(),
      ['initialize', 'authenticate', 'session/new', 'session/prompt'],
      'an unadvertised id is not handed to set_model; the prompt still runs',
    );
    const warning = writer.frames.find(
      (frame) => frame.kind === 'status' && frame.status === 'model_fallback',
    );
    assert.ok(warning, 'the substitution must be a visible warning');
    assert.equal(warning.requestedModel, 'bogus-model');
    assert.equal(warning.resolvedModel, 'v4.1flash', 'the fallback is the gateway\'s own current model');
    assert.notEqual(
      warning.resolvedModel,
      'gemini-4-hydrogen-high',
      'a gateway model is never silently remapped to the official built-in',
    );
    const reading = driver.readSession('agy-unknown-model');
    assert.equal(reading.sessionId, 'gateway-created-session', 'the created conversation id is preserved');
    assert.equal(reading.modelId, 'v4.1flash', 'the session runs the gateway current model');
  } finally {
    await driver.closeHost(host, 'user');
  }
});
