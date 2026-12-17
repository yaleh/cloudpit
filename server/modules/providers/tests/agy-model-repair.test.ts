/**
 * agy stale `(service_profile_id, model)` repair — the write side.
 *
 * The criterion's arms (task `gap-agy-stale-profile-model-repair`):
 *   (a) a fallback turn dispatched through the REAL host driver repairs the row:
 *       the resolved model is written UNDER THE SAME profile (never rebound);
 *   (b) a second identical fallback is idempotent — no second write;
 *   (c) a model offered only by another profile is rejected, and a turn whose
 *       run profile differs from the row's profile never moves the row;
 *   (d) a catalog read failure performs no write.
 *
 * The dispatch arm is driven through `AgyHostDriver.run` with an in-memory ACP
 * agent, not by calling the row helper directly: the recorder is exercised in
 * the position the composition root puts it in.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-model-repair.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type { AgyResolvedModelFallback } from '@/modules/providers/list/agy/host/turn/agy-turn-model-resolution.js';
import type {
  HostLease,
  ProcessHost,
  ProviderModelsDefinition,
  ProviderModelOption,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

process.env.JWT_SECRET ??= 'agy-model-repair-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { closeConnection, initializeDatabase, sessionProfileBindingDb, sessionsDb } = await import(
  '@/modules/database/index.js'
);
const { AgyHostDriver } = await import(
  '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
);
const { AgyAcpConnection } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-connection.js'
);
const { createAgyModelRepairService } = await import(
  '@/modules/providers/services/agy-model-repair.service.js'
);
const { toAgyGatewayModelOptions } = await import(
  '@/modules/providers/agy/agy-profile-model-catalog.js'
);

const GATEWAY_MAIN = {
  id: 'gateway-main',
  label: 'Gateway Main',
  baseUrl: 'https://gateway-main.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy/main.key',
};

const GATEWAY_OTHER = {
  id: 'gateway-other',
  label: 'Gateway Other',
  baseUrl: 'https://gateway-other.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy/other.key',
};

/** Official built-in + two gateway profiles; only gateway-main offers `v4.1flash`. */
const CATALOG: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    ...toAgyGatewayModelOptions([
      { profile: GATEWAY_MAIN, models: [{ value: 'v4.1flash', label: 'V4.1 Flash' }] },
      { profile: GATEWAY_OTHER, models: [{ value: 'gpt-5.5', label: 'GPT 5.5' }] },
    ]),
  ] as ProviderModelOption[],
  DEFAULT: 'gemini-4-hydrogen-high',
};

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
      pid: 918_301,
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
                  content: { type: 'text', text: 'REPAIR_OK' },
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

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'agy-model-repair-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

type CountingStore = {
  writes: number;
  store: {
    read(sessionId: string): { model: string | null; service_profile_id: string | null } | null;
    write(sessionId: string, binding: { model: string; serviceProfileId: string }): boolean;
  };
};

function createCountingStore(): CountingStore {
  const counting: CountingStore = {
    writes: 0,
    store: {
      read: (sessionId) => sessionProfileBindingDb.read(sessionId),
      write: (sessionId, binding) => {
        counting.writes += 1;
        return sessionProfileBindingDb.write(sessionId, binding);
      },
    },
  };
  return counting;
}

/** One real driver wired to the real repair service, as the composition root does. */
function createRepairRig(
  agent: ReturnType<typeof createAgent>,
  record: (fallback: AgyResolvedModelFallback) => unknown,
) {
  return new AgyHostDriver({
    launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} },
    createConnection: () => new AgyAcpConnection({ createTransport: () => agent.transport }),
    recordResolvedModel: record,
  });
}

test('a fallback turn repairs the row under the same profile, idempotently', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('agy-repair-1', 'agy', '/tmp/project', 'Repair', {
      model: 'removed-gateway-model',
    });
    sessionProfileBindingDb.write('agy-repair-1', {
      model: 'removed-gateway-model',
      serviceProfileId: 'gateway-main',
    });

    const counting = createCountingStore();
    const logs: string[] = [];
    const repair = createAgyModelRepairService({
      getProviderModels: async () => CATALOG,
      sessionProfileBinding: counting.store,
      log: (line) => logs.push(line),
    });
    const agent = createAgent({
      sessionId: 'acp-session-1',
      currentModelId: 'v4.1flash',
      availableModels: ['v4.1flash'],
    });
    const driver = createRepairRig(agent, repair.recordResolvedModel);
    const host = createHost('agy-repair-1');
    try {
      await driver.startHost(host, createSink());
      await driver.bind(host, [...host.bindings.values()][0]);
      const turn = {
        command: 'Say exactly: REPAIR_ONE',
        options: { cwd: '/tmp', model: 'removed-gateway-model', serviceProfileId: 'gateway-main' },
      };
      await driver.run('agy-repair-1', turn, createWriter(), createContext());

      const row = sessionProfileBindingDb.read('agy-repair-1');
      assert.equal(row?.model, 'v4.1flash', 'the row records the model the turn actually ran on');
      assert.equal(row?.service_profile_id, 'gateway-main', 'the profile is preserved, never rebound');
      assert.equal(counting.writes, 1, 'the first fallback writes exactly once');
      assert.ok(
        logs.some((line) => line.startsWith('[agy] model repair session=agy-repair-1 ')),
        'the repair emits a structured log line',
      );
      assert.ok(
        logs.some((line) => line.includes('requested=removed-gateway-model')
          && line.includes('resolved=v4.1flash')
          && line.includes('profile=gateway-main')
          && line.includes('reason=not-advertised')),
        'the log names the requested/resolved/profiled pair and the reason',
      );

      // A second identical fallback (the row now names the current model) is a no-op.
      await driver.run('agy-repair-1', turn, createWriter(), createContext());
      assert.equal(counting.writes, 1, 'a repeated fallback performs no second write');
      assert.equal(sessionProfileBindingDb.read('agy-repair-1')?.model, 'v4.1flash');
    } finally {
      await driver.closeHost(host, 'user');
    }
  });
});

test('a model offered only by another profile, or a different run profile, is rejected', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('agy-repair-cross', 'agy', '/tmp/project', 'Cross', {
      model: 'removed-gateway-model',
    });
    sessionProfileBindingDb.write('agy-repair-cross', {
      model: 'removed-gateway-model',
      serviceProfileId: 'gateway-main',
    });
    const counting = createCountingStore();
    const repair = createAgyModelRepairService({
      getProviderModels: async () => CATALOG,
      sessionProfileBinding: counting.store,
    });

    const crossProfileModel = await repair.recordResolvedModel({
      appSessionId: 'agy-repair-cross',
      requestedModel: 'removed-gateway-model',
      resolvedModel: 'gpt-5.5', // offered by gateway-other only
      serviceProfileId: 'gateway-main',
      reason: 'not-advertised',
    });
    assert.equal(crossProfileModel, 'rejected');
    assert.equal(counting.writes, 0, 'a cross-profile model is never written');

    const profileChange = await repair.recordResolvedModel({
      appSessionId: 'agy-repair-cross',
      requestedModel: 'removed-gateway-model',
      resolvedModel: 'v4.1flash',
      serviceProfileId: 'gateway-other',
      reason: 'not-advertised',
    });
    assert.equal(profileChange, 'rejected', 'a run under another profile never rebinds the row');
    assert.equal(counting.writes, 0);
    assert.deepEqual(sessionProfileBindingDb.read('agy-repair-cross'), {
      provider: 'agy',
      model: 'removed-gateway-model',
      service_profile_id: 'gateway-main',
    });
  });
});

test('a catalog read failure performs no write', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('agy-repair-catalog', 'agy', '/tmp/project', 'Catalog', {
      model: 'removed-gateway-model',
    });
    sessionProfileBindingDb.write('agy-repair-catalog', {
      model: 'removed-gateway-model',
      serviceProfileId: 'gateway-main',
    });
    const counting = createCountingStore();
    const logs: string[] = [];
    const repair = createAgyModelRepairService({
      getProviderModels: async () => {
        throw new Error('catalog discovery failed');
      },
      sessionProfileBinding: counting.store,
      log: (line) => logs.push(line),
    });

    const result = await repair.recordResolvedModel({
      appSessionId: 'agy-repair-catalog',
      requestedModel: 'removed-gateway-model',
      resolvedModel: 'v4.1flash',
      serviceProfileId: 'gateway-main',
      reason: 'not-advertised',
    });
    assert.equal(result, 'rejected');
    assert.equal(counting.writes, 0, 'an unreadable catalog cannot validate a write');
    assert.equal(sessionProfileBindingDb.read('agy-repair-catalog')?.model, 'removed-gateway-model');
    assert.ok(
      logs.some((line) => line.includes('[agy] model repair failed') && line.includes('catalog discovery failed')),
      'the failure is logged rather than swallowed silently',
    );
  });
});
