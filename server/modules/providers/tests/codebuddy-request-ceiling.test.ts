/**
 * codebuddy request ceilings — progress-aware prompt watchdog and busy input.
 *
 * The M2 transport gave every JSON-RPC request the same fixed 10-minute wall
 * clock, so a healthy but long turn (`session/update` flowing the whole time)
 * was declared dead while the process was still working, and a genuinely
 * silent turn still waited the full ceiling. This file pins the replacement:
 *
 *   (a) PROGRESS — a fake that emits `session/update` every 200 ms past the
 *       configured idle ceiling completes with `end_turn`; the turn is NOT
 *       killed by passing the ceiling;
 *   (b) IDLE — a fake that accepts the prompt and says nothing is cancelled by
 *       the driver once the idle ceiling elapses, the failure is visible as
 *       `CODEBUDDY_TURN_IDLE_TIMEOUT` (error + complete), and the process
 *       survives so the next turn runs;
 *   (c) CONTROL — `session/set_mode`/`session/set_model` keep their own fixed
 *       deadline; progress on the conversation does NOT renew them;
 *   (d) BUSY — a second prompt while one is in flight is `CODEBUDDY_ACP_BUSY`
 *       (409) and the fake never receives it;
 *   (e) ABORT — an interrupt during a progress turn sends a notification-shaped
 *       `session/cancel`, settles the turn, and the process takes the next turn.
 *
 * Hermetic: a throwaway HOME/PATH and the committed `fake-codebuddy.mjs`,
 * driven through the product spawn path.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-request-ceiling.test.ts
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

import { createFakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

// A provider construction can reach modules that resolve their environment at
// module load, so the environment is set before the aliased imports below are
// evaluated — the same ordering the sibling provider criteria use.
process.env.JWT_SECRET ??= 'codebuddy-request-ceiling-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { CodebuddyHostDriver } = await import(
  '@/modules/providers/list/codebuddy/host/codebuddy-host-driver.js'
);
const {
  CodebuddyAcpConnection,
  spawnCodebuddyAcpTransport,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js');

type Frame = Record<string, unknown>;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `predicate` holds, or fails with `label` after the ceiling. */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await wait(20);
  }
}

/** Whether the POSIX process group led by `pid` still has any member. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** A recording sink; the driver's reports are the criterion's readings. */
function createSink(): IProviderHostDriverSink & {
  leases: Array<{ appSessionId: string; lease: HostLease }>;
  exits: Array<{ hostId: string; detail: string }>;
} {
  const leases: Array<{ appSessionId: string; lease: HostLease }> = [];
  const exits: Array<{ hostId: string; detail: string }> = [];
  return {
    leases,
    exits,
    leaseAdded(appSessionId: string, lease: HostLease): void {
      leases.push({ appSessionId, lease });
    },
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(event: { hostId: string; detail: string }): void {
      exits.push(event);
    },
  };
}

/** A host record with this one session bound, as the manager would have built it. */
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
    hostId: `codebuddy-host-${appSessionId}`,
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

/** A writer that records every normalized frame the run forwarded. */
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

/** The runtime context dispatch hands a driver; only the lookup seam is read here. */
function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

/** One fake-backed driver with its host and sandbox, plus the wire readings. */
async function createFakeRig(options: {
  appSessionId?: string;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  turnIdleTimeoutMs?: number;
  interruptGraceMs?: number;
} = {}): Promise<{
  driver: InstanceType<typeof CodebuddyHostDriver>;
  host: ProcessHost;
  appSessionId: string;
  sandbox: Awaited<ReturnType<typeof createFakeCodebuddySandbox>>;
  written: string[];
  inboundUpdates: () => number;
  dispose: () => Promise<void>;
}> {
  const appSessionId = options.appSessionId ?? 'codebuddy-ceiling-session';
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true, env: options.env });
  const written: string[] = [];
  let inboundUpdates = 0;
  let transports = 0;
  const driver = new CodebuddyHostDriver({
    launch: { command: sandbox.executable, args: ['--acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: options.interruptGraceMs ?? 500,
    turnIdleTimeoutMs: options.turnIdleTimeoutMs ?? 60_000,
    createConnection: (launch) => {
      const connection = new CodebuddyAcpConnection({
        launch,
        requestTimeoutMs: options.requestTimeoutMs ?? 10 * 60_000,
        // Records every byte the driver writes and every process it spawns.
        createTransport: (transportLaunch) => {
          transports += 1;
          const transport = spawnCodebuddyAcpTransport(transportLaunch);
          return {
            ...transport,
            write(frame: string): void {
              written.push(frame);
              transport.write(frame);
            },
          };
        },
      });
      // The inbound progress count the control-timeout arm reads: it proves the
      // conversation was emitting updates while the fixed control deadline ran.
      connection.onNotification((method) => {
        if (method === 'session/update') inboundUpdates += 1;
      });
      return connection;
    },
  });
  const host = createHost(appSessionId);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    appSessionId,
    sandbox,
    written,
    inboundUpdates: () => inboundUpdates,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
    },
  };
}

const turn = (text: string, cwd: string) => ({ command: text, options: { cwd } });

/** Parses the frames the driver wrote to the child's stdin. */
function writtenFrames(written: string[]): Frame[] {
  return written.map((line) => JSON.parse(line) as Frame);
}

// ---------------------------
//--------------- (a) PROGRESS KEEPS A LONG TURN ALIVE ------------
test('(a) a turn emitting session/update past the idle ceiling completes with end_turn', async () => {
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-ceiling-progress',
    turnIdleTimeoutMs: 600,
    env: { FAKE_CODEBUDDY_PROGRESS_STEP_MS: '200', FAKE_CODEBUDDY_PROGRESS_TOTAL_MS: '900' },
  });
  try {
    const writer = createWriter();
    const startedAt = Date.now();
    await rig.driver.run(
      rig.appSessionId,
      turn('FAKE_CODEBUDDY_PROGRESS keep going', rig.sandbox.dir),
      writer,
      createContext(),
    );
    const elapsed = Date.now() - startedAt;
    const reading = rig.driver.readSession(rig.appSessionId);

    assert.ok(elapsed > 600, `the turn must outlive the 600ms idle ceiling (elapsed=${elapsed}ms)`);
    assert.equal(reading.lastStopReason, 'end_turn', 'a progressing turn must reach its own end_turn');
    assert.ok(reading.pid && Number.isInteger(reading.pid), 'the process must still have a pid');
    assert.equal(groupAlive(reading.pid), true, 'a progressing turn must not be killed');
    assert.equal(
      writer.frames.filter((frame) => frame.kind === 'error').length,
      0,
      'no error frame may be written for a turn that kept producing progress',
    );
    const progressChunks = writer.frames.filter(
      (frame) => typeof frame.content === 'string' && String(frame.content).startsWith('progress '),
    );
    assert.ok(
      progressChunks.length >= 3,
      `at least three 200ms updates must have been forwarded (got ${progressChunks.length})`,
    );
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'complete' && frame.success === true),
      'the turn ends with a successful complete',
    );
    assert.equal(rig.inboundUpdates() >= 3, true, 'the updates really arrived on the wire');

    console.log(
      `[codebuddy-ceiling] progress elapsed=${elapsed}ms updates=${progressChunks.length} `
        + `stop=${String(reading.lastStopReason)} pid=${String(reading.pid)}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (b) SILENCE PAST THE IDLE CEILING IS A VISIBLE CANCEL ------------
test('(b) a silent turn is cancelled at the idle ceiling and the process survives', async () => {
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-ceiling-idle',
    turnIdleTimeoutMs: 300,
  });
  try {
    const writer = createWriter();
    const startedAt = Date.now();
    await rig.driver.run(
      rig.appSessionId,
      turn('FAKE_CODEBUDDY_IDLE say nothing', rig.sandbox.dir),
      writer,
      createContext(),
    );
    const elapsed = Date.now() - startedAt;
    const reading = rig.driver.readSession(rig.appSessionId);

    assert.ok(elapsed >= 250, `the idle ceiling must be honoured (elapsed=${elapsed}ms)`);
    assert.ok(elapsed < 3_000, `the turn must fail at the idle ceiling, not wait forever (elapsed=${elapsed}ms)`);

    const errorFrame = writer.frames.find((frame) => frame.kind === 'error');
    assert.ok(errorFrame, 'an idle turn must publish a visible error frame');
    assert.equal(
      errorFrame.code,
      'CODEBUDDY_TURN_IDLE_TIMEOUT',
      'the idle failure must name its machine-readable code',
    );
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'complete' && frame.exitCode === 1),
      'the idle turn settles with a failing complete',
    );

    const cancelFrames = writtenFrames(rig.written).filter((frame) => frame.method === 'session/cancel');
    assert.equal(cancelFrames.length, 1, 'the driver must cancel the stalled turn exactly once');
    assert.equal(
      Object.prototype.hasOwnProperty.call(cancelFrames[0], 'id'),
      false,
      'the cancel must be a notification — the measured server rejects a request-shaped cancel',
    );

    const pid = reading.pid;
    assert.ok(pid && Number.isInteger(pid), 'the process must still have a pid after an idle timeout');
    assert.doesNotThrow(() => process.kill(pid, 0), 'an idle timeout must not kill the process');
    assert.equal(groupAlive(pid), true, 'the process group must survive an idle timeout');

    const nextWriter = createWriter();
    await rig.driver.run(
      rig.appSessionId,
      turn('Say exactly: AFTER_IDLE', rig.sandbox.dir),
      nextWriter,
      createContext(),
    );
    const after = rig.driver.readSession(rig.appSessionId);
    assert.equal(after.lastStopReason, 'end_turn', 'the turn after an idle timeout must succeed');
    assert.equal(after.pid, pid, 'the next turn must run on the same process');

    console.log(
      `[codebuddy-ceiling] idle elapsed=${elapsed}ms cancel=notification pid=${String(pid)} next=${String(after.lastStopReason)}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c) CONTROL REQUESTS ARE NOT RENEWED BY PROGRESS ------------
test('(c) a stalled control request still fails on its own deadline despite progress', async () => {
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-ceiling-control',
    requestTimeoutMs: 200,
    env: {
      FAKE_CODEBUDDY_CONTROL_STALL_MS: '800',
      FAKE_CODEBUDDY_CONTROL_PROGRESS_MS: '100',
    },
  });
  try {
    // The warm-up turn arms the fake's control-stall arm AFTER its own setup
    // reply, so the control deadline under test is the one measured below.
    await rig.driver.run(
      rig.appSessionId,
      turn('FAKE_CODEBUDDY_CONTROL_STALL warm up', rig.sandbox.dir),
      createWriter(),
      createContext(),
    );
    const updatesBefore = rig.inboundUpdates();
    const startedAt = Date.now();
    await assert.rejects(
      () => rig.driver.reconfigure(rig.host, rig.appSessionId, { permissionMode: 'plan' }),
      (error: unknown) => (error as { code?: string }).code === 'CODEBUDDY_ACP_REQUEST_TIMEOUT',
      'a late control reply must fail with the ordinary request timeout code',
    );
    const elapsed = Date.now() - startedAt;
    const updatesAfter = rig.inboundUpdates();

    assert.ok(elapsed >= 150, `the control request must wait its own deadline (elapsed=${elapsed}ms)`);
    assert.ok(
      elapsed < 800,
      `the control request must NOT be renewed until the stalled reply arrives (elapsed=${elapsed}ms)`,
    );
    assert.ok(
      updatesAfter > updatesBefore,
      `the conversation must have been streaming progress during the control wait `
        + `(before=${updatesBefore}, after=${updatesAfter})`,
    );

    const pid = rig.driver.readSession(rig.appSessionId).pid;
    assert.ok(pid && groupAlive(pid), 'a timed-out control request must not kill the process');

    console.log(
      `[codebuddy-ceiling] control elapsed=${elapsed}ms updates=${updatesAfter - updatesBefore} `
        + `code=CODEBUDDY_ACP_REQUEST_TIMEOUT`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (d) A SECOND PROMPT IS BUSY, NOT QUEUED OR DROPPED ------------
test('(d) a concurrent prompt is refused with CODEBUDDY_ACP_BUSY and never reaches the fake', async () => {
  const rig = await createFakeRig({ appSessionId: 'codebuddy-ceiling-busy' });
  try {
    const context = createContext();
    await rig.driver.run(rig.appSessionId, turn('Say exactly: CB_FIRST', rig.sandbox.dir), createWriter(), context);

    const firstWriter = createWriter();
    const firstRun = rig.driver.run(
      rig.appSessionId,
      turn('FAKE_CODEBUDDY_SLOW first turn', rig.sandbox.dir),
      firstWriter,
      context,
    );
    await waitFor(
      () => writtenFrames(rig.written).some(
        (frame) => frame.method === 'session/prompt'
          && JSON.stringify(frame.params).includes('FAKE_CODEBUDDY_SLOW'),
      ),
      'the first prompt to reach the fake',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).busy, true);

    await assert.rejects(
      () => rig.driver.run(
        rig.appSessionId,
        turn('Say exactly: CB_SECOND', rig.sandbox.dir),
        createWriter(),
        context,
      ),
      (error: unknown) => {
        const typed = error as { code?: string; statusCode?: number };
        return typed.code === 'CODEBUDDY_ACP_BUSY' && typed.statusCode === 409;
      },
      'the second prompt must be refused with the explicit busy code and a 409',
    );
    assert.equal(
      writtenFrames(rig.written).filter(
        (frame) => frame.method === 'session/prompt'
          && JSON.stringify(frame.params).includes('CB_SECOND'),
      ).length,
      0,
      'the refused prompt must never be written to the agent',
    );

    await rig.driver.interrupt(rig.host, rig.appSessionId);
    await firstRun;
    assert.ok(
      firstWriter.frames.some((frame) => frame.kind === 'complete'),
      'the refused second prompt must not truncate the first turn',
    );

    console.log(
      '[codebuddy-ceiling] busy=CODEBUDDY_ACP_BUSY status=409 promptsSeen=1',
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (e) ABORT DURING A PROGRESS TURN ------------
test('(e) an interrupt during a progress turn cancels by notification and the next turn runs', async () => {
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-ceiling-abort',
    turnIdleTimeoutMs: 5_000,
    env: { FAKE_CODEBUDDY_PROGRESS_STEP_MS: '100', FAKE_CODEBUDDY_PROGRESS_TOTAL_MS: '5000' },
  });
  try {
    const context = createContext();
    const writer = createWriter();
    const slowRun = rig.driver.run(
      rig.appSessionId,
      turn('FAKE_CODEBUDDY_PROGRESS abort me', rig.sandbox.dir),
      writer,
      context,
    );
    await waitFor(
      () => writtenFrames(rig.written).some(
        (frame) => frame.method === 'session/prompt'
          && JSON.stringify(frame.params).includes('FAKE_CODEBUDDY_PROGRESS'),
      ),
      'the progress prompt to reach the fake',
    );
    // Let at least two progress updates arrive, so the abort lands inside a
    // turn that is visibly alive rather than before it started.
    await waitFor(() => rig.inboundUpdates() >= 2, 'two progress updates');
    assert.equal(rig.driver.readSession(rig.appSessionId).busy, true);

    const stopped = await rig.driver.interrupt(rig.host, rig.appSessionId);
    assert.equal(stopped, true, 'interrupt must report a turn was stopped');
    await slowRun;

    const pid = rig.driver.readSession(rig.appSessionId).pid;
    const cancelFrames = writtenFrames(rig.written).filter((frame) => frame.method === 'session/cancel');
    assert.equal(cancelFrames.length, 1, 'exactly one cancel is written');
    assert.equal(
      Object.prototype.hasOwnProperty.call(cancelFrames[0], 'id'),
      false,
      'the cancel must be a notification',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'cancelled');
    assert.ok(pid && Number.isInteger(pid), 'the process must still have a pid');
    assert.doesNotThrow(() => process.kill(pid, 0), 'the abort must not kill the process');
    assert.equal(groupAlive(pid), true, 'the process group must survive an abort');
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'complete' && frame.aborted === true),
      'a user-cancelled turn reports an aborted complete',
    );

    await rig.driver.run(
      rig.appSessionId,
      turn('Say exactly: AFTER_ABORT', rig.sandbox.dir),
      createWriter(),
      context,
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');

    console.log(
      `[codebuddy-ceiling] abort pid=${String(pid)} cancel=notification next=end_turn`,
    );
  } finally {
    await rig.dispose();
  }
});
