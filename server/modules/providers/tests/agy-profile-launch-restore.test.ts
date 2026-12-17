/**
 * agy resident launch/restore — the service-profile bound ACP protocol order.
 *
 * What this file proves (task `gap-agy-gateway-acp-binding`):
 *   (a) Google Official launches WITHOUT the gateway variables and the order is
 *       `initialize` → `session/new` → `session/set_model`;
 *   (b) a gateway profile is resolved from the persisted profile document into
 *       child-only environment values (the four `AGY_*` variables), the secret
 *       never enters argv or an ACP request body, and the order is
 *       `initialize` → `authenticate({methodId:"gateway"})` → `session/new` →
 *       `session/set_model` with the profile's OWN model id;
 *   (c) restoring an existing provider session replaces `session/new` with
 *       `session/load` carrying that id, and the same session id is kept;
 *   (d) the bound model is selected via `session/set_model` after the session
 *       exists — never assumed from the launch bag.
 *
 * The agent stand-in is an in-memory transport at the measured 1.5.26 JSON-RPC
 * envelope; no `agy` binary, Google login or gateway is needed. The real
 * process lifecycle (close/force-close/restore) is measured in
 * `agy-resident-acp.test.ts` and the fail-closed arms in
 * `agy-profile-load-fail-closed.test.ts`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-profile-launch-restore.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { IProvider, IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  HostResidentLaunch,
  LLMProvider,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

process.env.JWT_SECRET ??= 'agy-profile-launch-restore-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyHostDriver } = await import(
  '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
);
const { AgyAcpConnection } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-connection.js'
);
const { agyResidentProfileLaunch } = await import(
  '@/modules/providers/list/agy/host/resident/agy-resident-launch.js'
);
const { AgyLaunchMetadataProvider } = await import(
  '@/modules/providers/list/agy/agy-launch-metadata.provider.js'
);
const { closeConnection, initializeDatabase, sessionProfileBindingDb, sessionsDb } = await import(
  '@/modules/database/index.js'
);
const { providerRuntimeService } = await import(
  '@/modules/providers/services/provider-runtime.service.js'
);
const { installProviderRegistryPort } = await import(
  '@/shared/ports/provider-registry.port.js'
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

const SECRET = 'sk-profile-launch-restore-secret';
const GATEWAY_URL = 'https://gateway.example/v1';
const BUILTIN_IDS = ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low'];
const GATEWAY_IDS = ['v4.1flash', 'gpt-5.5'];
const GATEWAY_DEFAULT = 'qwen3.8-omni-flash';

type Agent = {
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
};

/**
 * A 1.5.26-shaped agent at the JSON-RPC envelope level.
 *
 * `gatewayEnabled` models the child environment: only with the enable flag does
 * the explicit gateway authentication succeed and the catalog become the
 * service-specific one (the native reading in `agy-gateway-auth-contract.test.ts`).
 */
function createAgent(options: { gatewayEnabled: boolean }): Agent {
  const written: Frame[] = [];
  let authenticatedOfficial = false;
  let authenticatedGateway = false;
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
  const catalog = (): { ids: string[]; current: string } => (
    authenticatedGateway
      ? { ids: GATEWAY_IDS, current: GATEWAY_DEFAULT }
      : { ids: BUILTIN_IDS, current: 'gemini-4-hydrogen-high' }
  );
  const sessionResult = (sessionId: string): unknown => ({
    sessionId,
    models: {
      availableModels: catalog().ids.map((modelId) => ({ modelId, name: modelId })),
      currentModelId: catalog().current,
    },
    modes: { currentModeId: 'default', availableModes: [] },
  });

  return {
    written,
    methods: () => written.map((frame) => frame.method),
    transport: {
      pid: 918_002,
      write(raw: string): void {
        const frame = JSON.parse(raw) as Frame;
        written.push(frame);
        switch (frame.method) {
          case 'initialize':
            reply(frame.id, {
              protocolVersion: 1,
              agentInfo: { name: 'Antigravity ACP Server', version: '1.5.26' },
              authMethods: ['oauth-personal', 'gemini-api-key'].map((id) => ({ id, name: id })),
              agentCapabilities: {
                loadSession: true,
                sessionCapabilities: { load: {}, list: {}, close: {} },
              },
            });
            return;
          case 'authenticate': {
            const methodId = frame.params?.methodId;
            if (methodId === 'oauth-personal') {
              authenticatedOfficial = true;
              reply(frame.id, { mode: 'oauth-personal' });
              return;
            }
            if (methodId !== 'gateway' || !options.gatewayEnabled) {
              fail(frame.id, -32602, `Unsupported auth method: "${String(methodId)}"`);
              return;
            }
            authenticatedGateway = true;
            reply(frame.id, { mode: 'gateway' });
            return;
          }
          case 'session/new':
          case 'session/load':
            if (!authenticatedOfficial && !authenticatedGateway) {
              fail(frame.id, -32000, 'Authentication required');
              return;
            }
            reply(
              frame.id,
              sessionResult(
                frame.method === 'session/load'
                  ? String(frame.params?.sessionId ?? 'loaded-session-id')
                  : 'new-session-id',
              ),
            );
            return;
          case 'session/set_model': {
            const requested = String(frame.params?.modelId ?? '');
            if (!catalog().ids.includes(requested)) {
              fail(frame.id, -32602, `Unknown model ID: ${requested}`);
              return;
            }
            reply(frame.id, {});
            return;
          }
          case 'session/set_mode':
          case 'session/close':
            reply(frame.id, {});
            return;
          case 'session/prompt':
            emit({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: frame.params?.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'PROFILE_ACP_OK' },
                },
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

function createHost(appSessionId: string): ProcessHost {
  return {
    hostId: `agy-host-${appSessionId}`,
    provider: 'agy',
    mode: 'resident',
    state: 'idle',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map([[appSessionId, binding(appSessionId)]]),
    closeReason: null,
    closeDetail: null,
    quietDeadlineAt: null,
    quietWindowStartAt: null,
  };
}

/**
 * A manager stand-in whose `openHost` performs the production order
 * (`startHost` then `bind`) and reports the host it built.
 */
function createHostPort(driver: () => InstanceType<typeof AgyHostDriver>, sink: IProviderHostDriverSink) {
  return {
    async openHost(input: { appSessionId: string }): Promise<ProcessHost> {
      const host = createHost(input.appSessionId);
      await driver().startHost(host, sink);
      await driver().bind(host, [...host.bindings.values()][0]);
      return host;
    },
    snapshot(): ProcessHost[] {
      return [];
    },
  };
}

/** A gateway profile document plus its `0600` secret file, in a throwaway home. */
async function withGatewayDocument(
  content: (secretFile: string) => unknown,
  run: (documentPath: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agy-profile-launch-'));
  const secretFile = path.join(directory, 'gateway-a.key');
  await writeFile(secretFile, `${SECRET}\n`, { mode: 0o600 });
  const documentPath = path.join(directory, 'agy.settings.json');
  await writeFile(documentPath, JSON.stringify(content(secretFile)));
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

const GATEWAY_PROFILE = (secretFile: string) => ({
  serviceProfiles: [
    {
      id: 'gateway-a',
      kind: 'gateway',
      label: 'Gateway A',
      baseUrl: GATEWAY_URL,
      wireProtocol: 'openai',
      secretFile,
      enabled: true,
    },
  ],
});

test('(a) Google Official: no gateway env, order initialize -> oauth-personal -> new -> set_model', async () => {
  const agent = createAgent({ gatewayEnabled: false });
  const launches: Array<{ args?: readonly string[]; env?: NodeJS.ProcessEnv }> = [];
  const driver = new AgyHostDriver({
    createConnection: (launch) => {
      launches.push(launch);
      return new AgyAcpConnection({ createTransport: () => agent.transport });
    },
  });
  const host = createHost('agy-google-profile');
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    const writer = createWriter();
    await driver.run(
      'agy-google-profile',
      { command: 'Say exactly: AGY_PROFILE_GOOGLE', options: { cwd: '/tmp', model: 'gemini-4-hydrogen-low' } },
      writer,
      createContext(),
    );

    assert.deepEqual(
      agent.methods(),
      ['initialize', 'authenticate', 'session/new', 'session/set_model', 'session/prompt'],
      'Google Official explicitly authenticates OAuth before creating the session',
    );
    assert.deepEqual(
      agent.written.find((frame) => frame.method === 'authenticate')?.params,
      { methodId: 'oauth-personal' },
    );
    assert.equal(
      launches[0]?.env?.AGY_ACP_ENABLE_GATEWAY_AUTH,
      undefined,
      'the official child carries no gateway enable flag',
    );
    assert.equal(driver.readSession('agy-google-profile').modelId, 'gemini-4-hydrogen-low');
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'session_created' && frame.newSessionId === 'new-session-id'),
    );
  } finally {
    await driver.closeHost(host, 'user');
  }
});

test('(b) a gateway profile supplies child-only env and authenticates before new', async () => {
  await withGatewayDocument(GATEWAY_PROFILE, async () => {
    const agent = createAgent({ gatewayEnabled: true });
    const launches: Array<{ args?: readonly string[]; env?: NodeJS.ProcessEnv }> = [];
    let driver!: InstanceType<typeof AgyHostDriver>;
    const sink = createSink();
    driver = new AgyHostDriver({
      host: createHostPort(() => driver, sink),
      createConnection: (launch) => {
        launches.push(launch);
        return new AgyAcpConnection({ createTransport: () => agent.transport });
      },
    });

    await driver.startResidentSession('agy-gateway-profile', {
      options: { serviceProfileId: 'gateway-a', model: 'v4.1flash', cwd: '/tmp' },
      context: createContext(),
    });
    const writer = createWriter();
    await driver.run(
      'agy-gateway-profile',
      { command: 'Say exactly: AGY_PROFILE_GATEWAY', options: { model: 'v4.1flash' } },
      writer,
      createContext(),
    );

    assert.deepEqual(
      agent.methods(),
      ['initialize', 'authenticate', 'session/new', 'session/set_model', 'session/prompt'],
      'the gateway route authenticates explicitly, then creates and binds the model',
    );
    const launch = launches[0];
    assert.deepEqual(launch?.args, ['acp'], 'the secret is not an argv entry, and the launch carries no bypass flag');
    assert.equal(launch?.env?.AGY_ACP_ENABLE_GATEWAY_AUTH, '1');
    assert.equal(launch?.env?.AGY_LLM_GATEWAY_URL, GATEWAY_URL);
    assert.equal(launch?.env?.AGY_LLM_GATEWAY_API_KEY, SECRET);
    assert.equal(launch?.env?.AGY_LLM_GATEWAY_WIRE_PROTOCOL, 'openai');
    assert.equal(
      JSON.stringify(agent.written).includes(SECRET),
      false,
      'the secret never enters an ACP request or notification body',
    );
    assert.equal(
      JSON.stringify(launch?.args ?? []).includes(SECRET),
      false,
      'the secret never enters argv',
    );

    const authenticate = agent.written.find((frame) => frame.method === 'authenticate');
    assert.deepEqual(authenticate?.params, { methodId: 'gateway' }, 'only the method id goes on the wire');
    const setModel = agent.written.find((frame) => frame.method === 'session/set_model');
    assert.deepEqual(
      setModel?.params,
      { sessionId: 'new-session-id', modelId: 'v4.1flash' },
      'the bound gateway model id is selected verbatim after the session exists',
    );
    assert.equal(driver.readSession('agy-gateway-profile').modelId, 'v4.1flash');
  });
});

test('(c) restoring a gateway session issues session/load, never session/new', async () => {
  await withGatewayDocument(GATEWAY_PROFILE, async () => {
    const agent = createAgent({ gatewayEnabled: true });
    let driver!: InstanceType<typeof AgyHostDriver>;
    const sink = createSink();
    driver = new AgyHostDriver({
      host: createHostPort(() => driver, sink),
      createConnection: () => new AgyAcpConnection({ createTransport: () => agent.transport }),
    });

    await driver.startResidentSession('agy-gateway-restore', {
      options: { serviceProfileId: 'gateway-a', model: 'gpt-5.5', cwd: '/tmp' },
      context: createContext('existing-session-id'),
    });
    const writer = createWriter();
    await driver.run(
      'agy-gateway-restore',
      { command: 'Say exactly: AGY_PROFILE_RESTORE', options: { cwd: '/tmp', model: 'gpt-5.5' } },
      writer,
      createContext('existing-session-id'),
    );

    assert.deepEqual(
      agent.methods(),
      ['initialize', 'authenticate', 'session/load', 'session/set_model', 'session/prompt'],
      'a restored session loads the provider conversation before selecting the model',
    );
    const load = agent.written.find((frame) => frame.method === 'session/load');
    assert.deepEqual(load?.params, { mcpServers: [], sessionId: 'existing-session-id', cwd: '/tmp' });
    assert.equal(agent.methods().includes('session/new'), false, 'restore must not open a new conversation');
    assert.equal(
      writer.frames.some((frame) => frame.kind === 'session_created'),
      false,
      'a restored conversation is not announced as newly created',
    );
    assert.equal(driver.readSession('agy-gateway-restore').sessionId, 'existing-session-id');
  });
});

test('(d) the launch resolver defaults to official and refuses an unknown profile', () => {
  assert.deepEqual(agyResidentProfileLaunch({}), {
    serviceProfileId: 'google-official',
    authMethod: 'oauth-personal',
    gateway: false,
    environment: {},
  });
  assert.deepEqual(
    agyResidentProfileLaunch({ serviceProfileId: 'google-official' }),
    { serviceProfileId: 'google-official', authMethod: 'oauth-personal', gateway: false, environment: {} },
  );
  assert.throws(
    () => agyResidentProfileLaunch({ serviceProfileId: 'gateway-a' }, { profiles: [] }),
    (error: unknown) => (error as { code?: string }).code === 'AGY_SERVICE_PROFILE_UNKNOWN',
  );
});

test('(e) the restore launch bag carries the profile the SESSION ROW recorded', async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agy-profile-restore-db-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();

  try {
    sessionsDb.createSession('agy-restore-profile', 'agy', directory);
    sessionsDb.setSessionModel('agy-restore-profile', 'v4.1flash');
    assert.equal(
      sessionProfileBindingDb.write('agy-restore-profile', {
        model: 'v4.1flash',
        serviceProfileId: 'gateway-a',
      }),
      true,
      'the row records the profile the session was created under',
    );
    sessionsDb.createSession('agy-restore-official', 'agy', directory);
    sessionsDb.setSessionModel('agy-restore-official', 'gemini-4-hydrogen-high');

    const launches: HostResidentLaunch[] = [];
    const fakeDriver = {
      async startResidentSession(_appSessionId: string, launch: HostResidentLaunch) {
        launches.push(launch);
        return { hostId: `host-${launches.length}`, pid: null };
      },
    } as unknown as IProviderHostDriver;
    const fakeProvider = {
      id: 'agy',
      hostDriver: fakeDriver,
      // After the single-surface move the restore seam reads the provider-owned
      // facet, so the stand-in must mount the real strategy the agy provider does.
      launchMetadata: new AgyLaunchMetadataProvider(),
      models: { getSupportedModels: async () => ({ OPTIONS: [], DEFAULT: '' }) },
      sessions: { normalizeMessage: () => [] },
      auth: { getStatus: async () => ({ installed: true }) },
    } as unknown as IProvider;
    installProviderRegistryPort({
      listProviders: () => [fakeProvider],
      resolveProvider: (id) => {
        if (id === 'agy') return fakeProvider;
        throw new Error(`unexpected provider ${id}`);
      },
    });

    await providerRuntimeService.startResidentSession('agy' as LLMProvider, 'agy-restore-profile');
    assert.equal(
      launches[0]?.options?.serviceProfileId,
      'gateway-a',
      'the production restore seam reads the persisted profile, not Settings order',
    );
    assert.equal(launches[0]?.options?.model, 'v4.1flash', 'the row model rides along too');

    await providerRuntimeService.startResidentSession('agy' as LLMProvider, 'agy-restore-official');
    assert.equal(
      'serviceProfileId' in (launches[1]?.options ?? {}),
      false,
      'a row without a recorded profile gets the implicit official route (no field)',
    );
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(directory, { recursive: true, force: true });
  }
});
