/**
 * Criterion for the session execution coordinator (AC-515).
 *
 * The subject is one session-level policy for the four transitions a
 * conversation undergoes — start, mode change, interruption and disposal. Before
 * it, only disposal had an owner; start, mode change and interruption each
 * re-implemented ordering, capability resolution and failure semantics in their
 * own caller.
 *
 * Each arm runs through the production seam it governs:
 *
 *   (start)        the real `providerRuntimeService.run`, whose resident/per-run
 *                  choice the service keeps, plus the coordinator's own
 *                  declaration fallback and no-retry failure arm.
 *   (mode change)  the real `sessionsService.switchSessionLifecycleMode` against
 *                  the real `sessionHostManager` and repository.
 *   (interrupt)    the real `createChatControlService(...).abort`, driven with a
 *                  counting runtime gateway.
 *   (dispose)      the coordinator's delegation to the existing decision table,
 *                  plus one production archive through `sessionsService`.
 *   (negative)     a refused mode change (busy host) writes no row and closes
 *                  no host — the failure the ordering exists to guarantee.
 *
 * The AC command is the literal bare
 * `npx tsx --test server/modules/providers/tests/session-execution-coordinator.test.ts`
 * from the repo root, which passes no `--tsconfig`; registering the server config
 * before any `@/` VALUE import keeps it green (type-only imports are erased and
 * never trigger alias resolution; the value imports below are dynamic).
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { register } from 'tsx/esm/api';

import type { IProvider, IProviderHostDriver } from '@/shared/interfaces.js';
import type { HostCloseReason, HostMode, LLMProvider, ProcessHost } from '@/shared/types.js';
import type { PerRunTurnInput, SessionHostManager } from '@/modules/session-hosts/index.js';
import type { ProviderRuntimeGateway } from '@/modules/websocket/index.js';

register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });

const { closeConnection, initializeDatabase, sessionsDb } = await import('@/modules/database/index.js');
const { sessionsService } = await import('@/modules/providers/services/sessions/sessions.service.js');
const { createSessionExecutionCoordinator } = await import('@/modules/providers/services/session-execution.coordinator.js');
const { createProviderRuntimeService } = await import('@/modules/providers/services/provider-runtime.service.js');
const { sessionHostManager } = await import('@/modules/session-hosts/index.js');
const { chatRunRegistry, createChatControlService } = await import('@/modules/websocket/index.js');
type SessionDisposalCommand = import('@/modules/providers/services/sessions/session-disposal.coordinator.js').SessionDisposalCommand;
type SessionDisposalOutcome = import('@/modules/providers/services/sessions/session-disposal.coordinator.js').SessionDisposalOutcome;

const PROJECT_PATH = '/workspace/session-execution-coordinator';
const OLD = '2024-01-01 00:00:00';

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'session-execution-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    await run();
  } finally {
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

function seed(sessionId: string, provider: LLMProvider = 'claude'): void {
  sessionsDb.createSession(sessionId, provider, PROJECT_PATH, '', OLD, OLD, null);
}

/** One host close, with the stored mode read at the instant of the close. */
type CloseReading = { reason: HostCloseReason; storedModeAtClose: HostMode | null };

function createDriver(sessionId: string, readings: CloseReading[]): IProviderHostDriver {
  return {
    multiplexedHost: false,
    async startHost(host: ProcessHost): Promise<ProcessHost> {
      return host;
    },
    async bind(): Promise<void> {},
    async submit(): Promise<void> {},
    async interrupt(): Promise<boolean> {
      return true;
    },
    async reconfigure(): Promise<'live' | 'next-turn'> {
      return 'live';
    },
    async unbind(): Promise<void> {},
    async closeHost(_host: ProcessHost, reason: HostCloseReason): Promise<void> {
      readings.push({ reason, storedModeAtClose: sessionsDb.getSessionLifecycleMode(sessionId) });
    },
  };
}

/** A provider whose two dispatch paths push a distinguishable marker. */
function createDispatchedProvider(calls: string[]): IProvider {
  return {
    id: 'claude',
    runtime: {
      async run(): Promise<unknown> {
        calls.push('runtime');
        return 'per-run-result';
      },
      abort(): boolean {
        return false;
      },
    },
    hostDriver: {
      async run(): Promise<unknown> {
        calls.push('resident');
        return 'resident-result';
      },
    },
    auth: {
      async getStatus() {
        return { provider: 'claude', installed: true, authenticated: true, method: 'test', details: {} };
      },
    },
    sessions: {
      normalizeMessage() {
        return [];
      },
      async fetchHistory() {
        return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
      },
    },
  } as unknown as IProvider;
}

function createDispatchService(provider: IProvider, mode: HostMode, calls: string[]) {
  return createProviderRuntimeService({
    listProviders: () => [provider],
    resolveProvider: () => provider,
    resolveProviderSessionId: (sessionId) => (sessionId ? `native-${sessionId}` : null),
    resolveSessionLifecycleMode: () => mode,
    sessionHostManager: {
      liveHostForSession: () => null,
      trackPerRunTurn: (input: PerRunTurnInput) => {
        calls.push('trackPerRun');
        return input.start(input.writer);
      },
    } as unknown as SessionHostManager,
  });
}

test('start arm: the dispatch enters one policy, keeps the service choice, and never retries', async () => {
  const residentCalls: string[] = [];
  const resident = createDispatchService(createDispatchedProvider(residentCalls), 'resident', residentCalls);
  const residentResult = await resident.run('claude', 'hello', { sessionId: 'start-resident' }, {} as never);
  assert.equal(residentResult, 'resident-result');
  assert.deepEqual(residentCalls, ['resident'], 'a resident session dispatches through the driver, not the wrapper');

  const perRunCalls: string[] = [];
  const perRun = createDispatchService(createDispatchedProvider(perRunCalls), 'per-run', perRunCalls);
  const perRunResult = await perRun.run('claude', 'hello', { sessionId: 'start-per-run' }, {} as never);
  assert.equal(perRunResult, 'per-run-result');
  assert.deepEqual(perRunCalls, ['trackPerRun', 'runtime'], 'a per-run session runs through the manager wrapper');

  // Capability fallback: a resident command for a provider that does not
  // declare resident runs per-run rather than opening a process.
  const fallback = createSessionExecutionCoordinator({
    resolveLifecycleModes: () => ['per-run'],
    hasRuntime: () => true,
  });
  const fallbackCalls: string[] = [];
  const fallbackResult = await fallback.start({
    provider: 'claude',
    mode: 'resident',
    startResident: async () => {
      fallbackCalls.push('resident');
      return 'resident';
    },
    trackPerRun: async () => {
      fallbackCalls.push('per-run');
      return 'per-run';
    },
  });
  assert.equal(fallbackResult, 'per-run');
  assert.deepEqual(fallbackCalls, ['per-run'], 'an undeclared mode falls back; it is never dispatched as resident');

  // Failure semantics: a failed resident dispatch propagates and is NOT retried
  // through the per-run path (that would run the turn twice).
  const failureCalls: string[] = [];
  const failure = createSessionExecutionCoordinator({
    resolveLifecycleModes: () => ['per-run', 'resident'],
    hasRuntime: () => true,
  });
  await assert.rejects(
    () => failure.start({
      provider: 'claude',
      mode: 'resident',
      startResident: async () => {
        failureCalls.push('resident');
        throw new Error('the driver refused to start');
      },
      trackPerRun: async () => {
        failureCalls.push('per-run');
        return 'per-run';
      },
    }),
    /the driver refused to start/,
  );
  assert.deepEqual(failureCalls, ['resident'], 'a dispatch failure is reported, never silently re-dispatched');

  console.log(`[execution] start resident=${residentResult} perRun=${perRunResult} fallback=${fallbackResult}`);
});

test('mode-change arm: the old host closes before the preference is written', async () => {
  await withIsolatedDatabase(async () => {
    const SESSION = 'exec-mode-change';
    seed(SESSION);
    const readings: CloseReading[] = [];
    try {
      const perRunHost = await sessionHostManager.openHost({
        provider: 'claude',
        mode: 'per-run',
        appSessionId: SESSION,
        driver: createDriver(SESSION, readings),
      });

      const toResident = sessionsService.switchSessionLifecycleMode('claude', SESSION, 'resident');
      assert.deepEqual(toResident, {
        provider: 'claude',
        sessionId: SESSION,
        mode: 'resident',
        changed: true,
        closedHostReason: 'superseded',
      });
      assert.equal(sessionsDb.getSessionLifecycleMode(SESSION), 'resident');
      assert.equal(sessionHostManager.liveHostForSession(SESSION), null, 'the old host is released');
      // The row still read the OLD mode when the driver was told to close: the
      // write happens after the release, never before it.
      assert.deepEqual(readings, [{ reason: 'superseded', storedModeAtClose: 'per-run' }]);
      void perRunHost;

      await sessionHostManager.openHost({
        provider: 'claude',
        mode: 'resident',
        appSessionId: SESSION,
        driver: createDriver(SESSION, readings),
      });
      const toPerRun = sessionsService.switchSessionLifecycleMode('claude', SESSION, 'per-run');
      assert.equal(toPerRun.closedHostReason, 'mode-change');
      assert.equal(toPerRun.changed, true);
      assert.equal(sessionsDb.getSessionLifecycleMode(SESSION), 'per-run');
      assert.deepEqual(readings.at(-1), { reason: 'mode-change', storedModeAtClose: 'resident' });

      const noop = sessionsService.switchSessionLifecycleMode('claude', SESSION, 'per-run');
      assert.deepEqual(noop, {
        provider: 'claude',
        sessionId: SESSION,
        mode: 'per-run',
        changed: false,
        closedHostReason: null,
      });
      assert.equal(readings.length, 2, 'a no-op change closes nothing');

      console.log(`[execution] mode-change closes=${JSON.stringify(readings)}`);
    } finally {
      for (const host of sessionHostManager.snapshot()) {
        sessionHostManager.closeHost(host.hostId, 'user');
      }
    }
  });
});

test('interrupt arm: capability, then the provider stop, then the terminal frame', async () => {
  await withIsolatedDatabase(async () => {
    const SESSION = 'exec-interrupt';
    seed(SESSION);
    let abortCalls = 0;
    const runtime = {
      hasRuntime: () => true,
      run: async () => undefined,
      abort: async () => {
        abortCalls += 1;
        return true;
      },
    } as unknown as ProviderRuntimeGateway;

    const control = createChatControlService({ runtime });
    const result = await control.abort({ userId: 1, via: 'websocket' }, { sessionId: SESSION });
    assert.deepEqual(result, { ok: true, aborted: true });
    assert.equal(abortCalls, 1, 'the provider stop is reached exactly once');

    // Capability refusal: a provider with no runtime is refused before the
    // driver is touched.
    const unsupported = createChatControlService({
      runtime: { ...runtime, hasRuntime: () => false } as unknown as ProviderRuntimeGateway,
    });
    const refused = await unsupported.abort({ userId: 1, via: 'websocket' }, { sessionId: SESSION });
    assert.equal((refused as { ok?: boolean }).ok, false);
    assert.equal((refused as { code?: string }).code, 'UNSUPPORTED_PROVIDER');
    assert.equal(abortCalls, 1, 'an unsupported provider never reaches abort');

    // Failure semantics at the policy: a throwing stop leaves the terminal frame
    // to the run's own dispatch (complete is not written on an unconfirmed stop).
    let completeCalls = 0;
    const policy = createSessionExecutionCoordinator({
      resolveLifecycleModes: () => ['per-run'],
      hasRuntime: () => true,
    });
    await assert.rejects(
      () => policy.interrupt({
        provider: 'claude',
        sessionId: SESSION,
        abort: async () => {
          throw new Error('the process is wedged');
        },
        complete: () => {
          completeCalls += 1;
        },
      }),
      /the process is wedged/,
    );
    assert.equal(completeCalls, 0, 'no terminal frame for an unconfirmed stop');

    console.log(`[execution] interrupt aborted=${JSON.stringify(result)} unsupported=${JSON.stringify(refused)}`);
  });
});

test('dispose arm: the policy delegates the archive/delete decision table unchanged', async () => {
  const forwarded: SessionDisposalCommand[] = [];
  const expected: SessionDisposalOutcome = { disposed: true, action: 'archived', deletedFromDisk: false };
  const policy = createSessionExecutionCoordinator<SessionDisposalCommand, SessionDisposalOutcome>({
    resolveLifecycleModes: () => ['per-run'],
    hasRuntime: () => false,
    dispose: async (command) => {
      forwarded.push(command);
      return expected;
    },
  });

  const command: SessionDisposalCommand = {
    subject: { sessionId: 'exec-dispose', jsonlPath: null },
    action: 'archive',
  };
  const outcome = await policy.dispose(command);
  assert.deepEqual(forwarded, [command], 'the decision table receives the caller command verbatim');
  assert.deepEqual(outcome, expected, 'and its answer is returned unchanged');

  // The production facade is wired to the real table: an idle archive really lands.
  await withIsolatedDatabase(async () => {
    seed('exec-dispose');
    const archived = await sessionsService.deleteOrArchiveSessionById('exec-dispose');
    assert.deepEqual(archived, { sessionId: 'exec-dispose', action: 'archived', deletedFromDisk: false });
    assert.equal(Boolean(sessionsDb.getSessionById('exec-dispose')?.isArchived), true);
  });

  console.log(`[execution] dispose outcome=${JSON.stringify(outcome)}`);
});

test('negative control: a refused mode change writes no row and closes no host', async () => {
  await withIsolatedDatabase(async () => {
    const SESSION = 'exec-mode-change-busy';
    seed(SESSION);
    const readings: CloseReading[] = [];
    try {
      await sessionHostManager.openHost({
        provider: 'claude',
        mode: 'per-run',
        appSessionId: SESSION,
        driver: createDriver(SESSION, readings),
      });
      assert.equal(sessionHostManager.addLease(SESSION, { kind: 'turn', runId: 'run-1' }), true);
      assert.equal(sessionHostManager.liveHostForSession(SESSION)?.state, 'busy');

      assert.throws(
        () => sessionsService.switchSessionLifecycleMode('claude', SESSION, 'resident'),
        (error: unknown) => (error as { code?: string }).code === 'LIFECYCLE_MODE_HOST_BUSY',
      );

      assert.equal(sessionsDb.getSessionLifecycleMode(SESSION), 'per-run', 'the refused write must not land');
      assert.notEqual(sessionHostManager.liveHostForSession(SESSION), null, 'the busy host keeps serving');
      assert.deepEqual(readings, [], 'no close is attempted for a refused change');
      console.log(`[execution] negative-control stored=${sessionsDb.getSessionLifecycleMode(SESSION)} closes=0`);
    } finally {
      sessionHostManager.removeLease(SESSION, 'turn');
      for (const host of sessionHostManager.snapshot()) {
        sessionHostManager.closeHost(host.hostId, 'user');
      }
    }
  });
});
