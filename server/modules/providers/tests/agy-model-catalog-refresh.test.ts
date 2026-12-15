/**
 * agy gateway-profile catalog freshness — the cache-control face.
 *
 * Task `gap-agy-profile-catalog-refresh`. The gateway profile catalog is
 * discovered through an ACP child and cached for five minutes. When the gateway
 * renames or removes a model, a session can keep a now-invalid id while the
 * picker keeps serving the stale list until the TTL expires. This criterion
 * exercises the two ways that cache is dropped:
 *
 *   (a) `invalidateProfileCatalog` clears ONE profile's cached list (and any
 *       in-flight discovery), so the next normal read rediscovers it — while an
 *       unrelated profile's successful list is untouched;
 *   (b) `refreshProfileCatalog` awaits the rediscovery immediately, and the
 *       refreshed list is then what a normal read serves from cache;
 *   (c) a turn whose requested model the live ACP session does not advertise
 *       fires the injected `invalidateProfileCatalog` callback (the turn-time
 *       guard is the signal the picker was stale).
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-model-catalog-refresh.test.ts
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

import type {
  AgyDiscoveredModel,
  AgyGatewayProfileDescriptor,
} from '@/modules/providers/list/agy/host/catalog/agy-profile-catalog.js';
import { createAgyGatewayCatalogSource } from '@/modules/providers/list/agy/host/catalog/agy-profile-catalog.js';

process.env.JWT_SECRET ??= 'agy-model-catalog-refresh-test-secret';
delete process.env.VITE_IS_PLATFORM;

const PROFILE_MAIN: AgyGatewayProfileDescriptor = {
  id: 'gateway-main',
  label: 'Gateway Main',
  baseUrl: 'https://gateway-main.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy/main.key',
};

const PROFILE_OTHER: AgyGatewayProfileDescriptor = {
  id: 'gateway-other',
  label: 'Gateway Other',
  baseUrl: 'https://gateway-other.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy/other.key',
};

const OTHER_MODELS: AgyDiscoveredModel[] = [{ value: 'other-model', label: 'Other Model' }];

const optionValues = (options: ReadonlyArray<{ value: string }>): string[] =>
  options.map((option) => option.value);

type Frame = Record<string, unknown>;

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

/** An in-memory ACP agent: one session, one advertised model list. */
function createAgent(options: {
  sessionId: string;
  currentModelId: string;
  availableModels: string[];
}): { transport: {
  pid: number;
  write(raw: string): void;
  onMessage(handler: (line: string) => void): void;
  onExit(handler: (reason: string) => void): void;
  isAlive(): boolean;
  terminate(): Promise<void>;
} } {
  let messageHandler: ((line: string) => void) | null = null;
  const emit = (frame: Record<string, unknown>): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: unknown, result: unknown): void => emit({ jsonrpc: '2.0', id, result });
  const fail = (id: unknown, code: number, message: string): void => {
    emit({ jsonrpc: '2.0', id, error: { code, message } });
  };
  const models = {
    currentModelId: options.currentModelId,
    availableModels: options.availableModels.map((modelId) => ({ modelId, name: modelId })),
  };
  return {
    transport: {
      pid: 918_401,
      write(raw: string): void {
        const frame = JSON.parse(raw) as { id?: unknown; method?: string; params?: unknown };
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
              models,
              modes: { currentModeId: 'default', availableModes: [] },
            });
            return;
          case 'session/set_model': {
            const requested = String((frame.params as { modelId?: string } | undefined)?.modelId ?? '');
            if (!options.availableModels.includes(requested)) {
              fail(frame.id, -32602, `Unknown model ID: ${requested}`);
              return;
            }
            reply(frame.id, {});
            return;
          }
          case 'session/close':
            reply(frame.id, {});
            return;
          case 'session/prompt': {
            emit({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: options.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'REFRESH_OK' },
                },
              },
            });
            reply(frame.id, { stopReason: 'end_turn' });
            return;
          }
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

test('invalidation drops only the named profile; a normal read rediscovers it and caches it', async () => {
  let mainModels: AgyDiscoveredModel[] = [{ value: 'old-main-model', label: 'Old Main' }];
  const discoveries: string[] = [];
  const source = createAgyGatewayCatalogSource({
    readProfiles: () => [PROFILE_MAIN, PROFILE_OTHER],
    loadSecret: () => 'secret',
    discover: async (profile) => {
      discoveries.push(profile.id);
      return profile.id === PROFILE_MAIN.id ? mainModels : OTHER_MODELS;
    },
    // A frozen clock keeps every cached entry inside its TTL for the whole test.
    now: () => 1_000,
    cacheTtlMs: 60_000,
    log: () => undefined,
  });

  const first = await source.listGatewayModelOptions();
  assert.deepEqual(optionValues(first), ['old-main-model', 'other-model']);
  assert.equal(discoveries.length, 2, 'the first read discovers both profiles');

  // A second normal read is served from cache.
  await source.listGatewayModelOptions();
  assert.equal(discoveries.length, 2, 'a normal read uses the cache');

  // The gateway renames the main model. Invalidation drops only main.
  mainModels = [{ value: 'new-main-model', label: 'New Main' }];
  source.invalidateProfileCatalog(PROFILE_MAIN.id, 'unknown-model');
  const afterInvalidate = await source.listGatewayModelOptions();
  assert.deepEqual(
    optionValues(afterInvalidate),
    ['new-main-model', 'other-model'],
    'invalidation clears only the main profile; the other profile stays cached',
  );
  assert.equal(
    discoveries.filter((id) => id === PROFILE_OTHER.id).length,
    1,
    'the unrelated profile is never rediscovered by main\'s invalidation',
  );

  // The rediscovered list is cached: another normal read does not discover again.
  const discoveriesAfterRefresh = discoveries.length;
  await source.listGatewayModelOptions();
  assert.equal(discoveries.length, discoveriesAfterRefresh, 'a second normal read uses the refreshed cache');
});

test('refreshProfileCatalog awaits the new list for one profile and leaves the other cached', async () => {
  let mainModels: AgyDiscoveredModel[] = [{ value: 'old-main-model', label: 'Old Main' }];
  const discoveries: string[] = [];
  const lines: string[] = [];
  const source = createAgyGatewayCatalogSource({
    readProfiles: () => [PROFILE_MAIN, PROFILE_OTHER],
    loadSecret: () => 'secret',
    discover: async (profile) => {
      discoveries.push(profile.id);
      return profile.id === PROFILE_MAIN.id ? mainModels : OTHER_MODELS;
    },
    now: () => 1_000,
    cacheTtlMs: 60_000,
    log: (line) => lines.push(line),
  });

  await source.listGatewayModelOptions();
  assert.equal(discoveries.length, 2);

  mainModels = [{ value: 'new-main-model', label: 'New Main' }];
  await source.refreshProfileCatalog(PROFILE_MAIN.id, 'user-refresh');

  const refreshed = await source.listGatewayModelOptions();
  assert.deepEqual(
    optionValues(refreshed),
    ['new-main-model', 'other-model'],
    'refresh returns the new list for the named profile',
  );
  assert.equal(
    discoveries.filter((id) => id === PROFILE_OTHER.id).length,
    1,
    'refreshing main never rediscovers the unrelated profile',
  );
  assert.ok(
    lines.some((line) => line.includes('profile=gateway-main') && line.includes('reason=user-refresh')),
    'the refresh emits one structured line with the profile id and reason',
  );
});

test('the turn-time guard fires invalidateProfileCatalog for an unadvertised model', async () => {
  const { AgyHostDriver } = await import(
    '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
  );
  const { AgyAcpConnection } = await import(
    '@/modules/providers/list/agy/acp/agy-acp-connection.js'
  );

  const invalidated: Array<string | null> = [];
  const agent = createAgent({
    sessionId: 'acp-refresh-session',
    currentModelId: 'v4.1flash',
    availableModels: ['v4.1flash'],
  });
  const driver = new AgyHostDriver({
    launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} },
    createConnection: () => new AgyAcpConnection({ createTransport: () => agent.transport }),
    invalidateProfileCatalog: (profileId) => {
      invalidated.push(profileId);
    },
  });
  const host = createHost('agy-catalog-refresh-1');
  try {
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);

    // The requested id is not advertised; the session keeps its current model,
    // so the turn falls back — and that is the signal the picker was stale.
    await driver.run(
      'agy-catalog-refresh-1',
      {
        command: 'Say exactly: FALLBACK',
        options: { cwd: '/tmp', model: 'removed-gateway-model', serviceProfileId: 'gateway-main' },
      },
      createWriter(),
      createContext(),
    );
    assert.deepEqual(
      invalidated,
      ['gateway-main'],
      'an unadvertised model invalidates the run profile\'s catalog',
    );

    // An advertised model is a no-op: no second invalidation.
    await driver.run(
      'agy-catalog-refresh-1',
      {
        command: 'Say exactly: STABLE',
        options: { cwd: '/tmp', model: 'v4.1flash', serviceProfileId: 'gateway-main' },
      },
      createWriter(),
      createContext(),
    );
    assert.deepEqual(invalidated, ['gateway-main'], 'an advertised model invalidates nothing');
  } finally {
    await driver.closeHost(host, 'user');
  }
});
