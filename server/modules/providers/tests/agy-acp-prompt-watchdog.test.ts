/**
 * agy ACP prompt watchdog: an idle window PLUS an absolute ceiling.
 *
 * Why this criterion exists. `session/prompt` answers only when the whole turn
 * ends, so one fixed `setTimeout` over it is a bet on turn length: measured
 * resident turns have run 2513 s, and the ten-minute default expired mid-turn
 * on a healthy agent, surfacing `agy ACP did not answer session/prompt within
 * 600000ms` while work was still going on. The fix is not a bigger constant —
 * it is to read the turn's own `session/update` stream as the liveness signal
 * (a silent agent is a dead agent) and keep the fixed ceiling only as the last
 * resort against a turn that never ends.
 *
 * These criteria drive a REAL `AgyAcpConnection` over an injected transport, so
 * the timer arithmetic under test is the production one, not a stub's.
 *
 * The second half of the file pins the ERROR BODY: the timeout `AppError` must
 * carry `details.mode`/`elapsedMs`/`lastUpdateAgoMs`/`inFlightToolCalls` (plus
 * the fired window), the in-flight count must follow `tool_call` status, and
 * the host driver must forward `code`/`statusCode`/`details` into its
 * `kind: error` frame instead of flattening them to `content`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

process.env.JWT_SECRET ??= 'agy-acp-prompt-watchdog-test-secret';
// The watchdog is the DEFAULT; an ambient knob from the operator's shell would
// turn every case below into a fixed-window one.
delete process.env.AGY_ACP_PROMPT_TIMEOUT_MS;
delete process.env.AGY_ACP_PROMPT_IDLE_TIMEOUT_MS;
delete process.env.AGY_ACP_PROMPT_CEILING_MS;

const { AppError } = await import('@/shared/utils.js');
const { AgyAcpConnection } = await import('@/modules/providers/list/agy/acp/agy-acp-connection.js');
const {
  AgyAcpClient,
  DEFAULT_AGY_ACP_PROMPT_CEILING_MS,
  DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS,
  agyAcpPromptCeilingMs,
  agyAcpPromptIdleTimeoutMs,
} = await import('@/modules/providers/list/agy/acp/agy-acp-client.js');
const { AgyHostDriver } = await import(
  '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
);

type AgyAcpTransport = import('@/modules/providers/list/agy/acp/agy-acp-connection.js').AgyAcpTransport;
type AgyAcpTimeoutDetails = import('@/modules/providers/list/agy/acp/agy-acp-connection.js').AgyAcpTimeoutDetails;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A transport that records every outbound frame and lets the criterion inject
 * inbound ones. `isAlive()` is true so the connection treats it as usable.
 */
function createFakeTransport(): AgyAcpTransport & {
  push: (frame: Record<string, unknown>) => void;
  outbound: Array<Record<string, unknown>>;
} {
  const messageHandlers = new Set<(frame: string) => void>();
  const outbound: Array<Record<string, unknown>> = [];
  let alive = true;
  return {
    outbound,
    pid: null,
    write(frame: string): void {
      outbound.push(JSON.parse(frame) as Record<string, unknown>);
    },
    onMessage(handler): void {
      messageHandlers.add(handler);
    },
    onExit(): void {},
    isAlive(): boolean {
      return alive;
    },
    async terminate(): Promise<void> {
      alive = false;
    },
    push(frame: Record<string, unknown>): void {
      for (const handler of messageHandlers) {
        handler(JSON.stringify(frame));
      }
    },
  };
}

/** One `session/update` frame, the measured shape that proves the agent is alive. */
function updateFrame(sessionId: string): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '.' } },
    },
  };
}

test('the watchdog knobs default to an idle window and an absolute ceiling', () => {
  assert.equal(DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS, 120_000);
  assert.equal(DEFAULT_AGY_ACP_PROMPT_CEILING_MS, 2 * 60 * 60_000);
  assert.equal(agyAcpPromptIdleTimeoutMs({}), 120_000);
  assert.equal(agyAcpPromptCeilingMs({}), 2 * 60 * 60_000);
  assert.equal(agyAcpPromptIdleTimeoutMs({ AGY_ACP_PROMPT_IDLE_TIMEOUT_MS: 'bad' }), 120_000);
  assert.equal(agyAcpPromptCeilingMs({ AGY_ACP_PROMPT_CEILING_MS: '-5' }), 2 * 60 * 60_000);
  assert.equal(agyAcpPromptIdleTimeoutMs({ AGY_ACP_PROMPT_IDLE_TIMEOUT_MS: '45000' }), 45_000);
  assert.equal(agyAcpPromptCeilingMs({ AGY_ACP_PROMPT_CEILING_MS: '3600000' }), 3_600_000);
});

test('a chatty turn outlives the idle window and settles on its own reply', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const updates = setInterval(() => transport.push(updateFrame('session-1')), 15);
  // Five idle windows of streaming: a fixed timeout of one window would have
  // expired here, which is exactly the defect this criterion pins.
  setTimeout(() => {
    clearInterval(updates);
    transport.push({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } });
  }, 250);

  const result = await client.prompt({
    sessionId: 'session-1',
    text: 'long turn',
    idleTimeoutMs: 50,
    ceilingMs: 5_000,
  });

  assert.equal(result.stopReason, 'end_turn');
  assert.equal(transport.outbound.length, 1, 'no cancel may be sent for a turn that replied');
  assert.equal(transport.outbound[0].method, 'session/prompt');
  await connection.close();
});

test('a silent turn rejects with AGY_ACP_REQUEST_TIMEOUT after the idle window and cancels', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const startedAt = Date.now();

  await assert.rejects(
    client.prompt({
      sessionId: 'session-1',
      text: 'dead turn',
      idleTimeoutMs: 60,
      ceilingMs: 30_000,
    }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'AGY_ACP_REQUEST_TIMEOUT');
      assert.match((error as Error).message, /session\/prompt/);
      assert.match((error as Error).message, /idle/);
      return true;
    },
  );

  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 5_000, `the idle window, not the ceiling, must decide (waited ${elapsed}ms)`);
  assert.deepEqual(
    transport.outbound.map((frame) => frame.method),
    ['session/prompt', 'session/cancel'],
    'the dead turn must be cancelled, exactly as the fixed-timeout path already does',
  );
  await connection.close();
});

test('the absolute ceiling still fires during a turn that never ends', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const updates = setInterval(() => transport.push(updateFrame('session-1')), 10);
  const startedAt = Date.now();

  try {
    await assert.rejects(
      client.prompt({
        sessionId: 'session-1',
        text: 'endless turn',
        idleTimeoutMs: 60,
        ceilingMs: 220,
      }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'AGY_ACP_REQUEST_TIMEOUT');
        assert.match((error as Error).message, /ceiling/);
        return true;
      },
    );
  } finally {
    clearInterval(updates);
  }

  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 200, `the ceiling must not fire early (fired at ${elapsed}ms)`);
  assert.ok(elapsed < 5_000, `the ceiling must fire on its own deadline (fired at ${elapsed}ms)`);
  assert.deepEqual(
    transport.outbound.map((frame) => frame.method),
    ['session/prompt', 'session/cancel'],
  );
  await connection.close();
});

test('an explicit fixed timeout still wins and keeps the legacy cancel path', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);

  await assert.rejects(
    client.prompt({ sessionId: 'session-1', text: 'fixed', timeoutMs: 80 }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'AGY_ACP_REQUEST_TIMEOUT');
      return true;
    },
  );

  assert.deepEqual(
    transport.outbound.map((frame) => frame.method),
    ['session/prompt', 'session/cancel'],
  );
  await connection.close();
  await wait(1);
});

// ---------------------------
//--------------- THE ERROR BODY: THREE INSTRUMENTS, ONE SHAPE ------------
/** Awaits a prompt that must time out, returning its `AppError` and details. */
async function timeoutFailure(
  start: Promise<unknown>,
): Promise<{ error: InstanceType<typeof AppError>; details: AgyAcpTimeoutDetails }> {
  try {
    await start;
  } catch (error) {
    assert.ok(error instanceof AppError, 'the timeout path must reject with an AppError');
    const details = error.details as AgyAcpTimeoutDetails;
    assert.ok(details, 'the timeout AppError must carry structured details');
    return { error, details };
  }
  throw new Error('expected the prompt to time out');
}

/** One `session/update` carrying a tool call, optionally with a terminal status. */
function toolCallFrame(
  sessionId: string,
  toolCallId: string,
  status?: string,
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'tool_call', toolCallId, ...(status ? { status } : {}) },
    },
  };
}

test('the idle watchdog timeout carries mode:idle and its window', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const idleMs = 60;

  try {
    const { details } = await timeoutFailure(
      client.prompt({
        sessionId: 'session-1',
        text: 'dead turn',
        idleTimeoutMs: idleMs,
        ceilingMs: 30_000,
      }),
    );
    console.log(
      `[watchdog] idle mode=${details.mode} idleMs=${details.idleMs} `
        + `lastUpdateAgoMs=${details.lastUpdateAgoMs} elapsedMs=${details.elapsedMs} `
        + `inFlightToolCalls=${details.inFlightToolCalls}`,
    );
    assert.equal(details.mode, 'idle');
    assert.equal(details.idleMs, idleMs, 'details.idleMs must equal the configured idle window');
    // Node timers may fire up to ~1ms under the nominal window (`Date.now()`
    // truncates), so "the silence reached the window" allows a 2ms band.
    assert.ok(
      details.lastUpdateAgoMs >= idleMs - 2,
      `silence ${details.lastUpdateAgoMs}ms must reach the idle window ${idleMs}ms`,
    );
    assert.ok(details.elapsedMs >= idleMs);
    assert.equal(typeof details.inFlightToolCalls, 'number');
  } finally {
    await connection.close();
  }
});

test('the absolute ceiling timeout carries mode:ceiling and its elapsed reading', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const ceilingMs = 220;
  // Chatty agent: the idle window keeps restarting, so only the ceiling fires.
  const updates = setInterval(() => transport.push(updateFrame('session-1')), 10);

  try {
    const { details } = await timeoutFailure(
      client.prompt({
        sessionId: 'session-1',
        text: 'endless turn',
        idleTimeoutMs: 60,
        ceilingMs,
      }),
    );
    console.log(
      `[watchdog] ceiling mode=${details.mode} ceilingMs=${details.ceilingMs} `
        + `elapsedMs=${details.elapsedMs} lastUpdateAgoMs=${details.lastUpdateAgoMs} `
        + `inFlightToolCalls=${details.inFlightToolCalls}`,
    );
    assert.equal(details.mode, 'ceiling');
    assert.equal(details.ceilingMs, ceilingMs, 'details.ceilingMs must equal the configured ceiling');
    // Same ~1ms timer truncation as the idle arm: allow a 2ms band.
    assert.ok(
      details.elapsedMs >= ceilingMs - 2,
      `elapsed ${details.elapsedMs}ms must reach the ceiling ${ceilingMs}ms`,
    );
    assert.ok(
      details.lastUpdateAgoMs < ceilingMs,
      'a chatty agent is never silent, so the idle reading stays under the ceiling',
    );
  } finally {
    clearInterval(updates);
    await connection.close();
  }
});

test('an explicit fixed timeout carries mode:fixed and an elapsed reading near its window', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const timeoutMs = 80;

  try {
    const { details } = await timeoutFailure(
      client.prompt({ sessionId: 'session-1', text: 'fixed', timeoutMs }),
    );
    console.log(
      `[watchdog] fixed mode=${details.mode} elapsedMs=${details.elapsedMs} `
        + `timeoutMs=${timeoutMs} inFlightToolCalls=${details.inFlightToolCalls}`,
    );
    assert.equal(details.mode, 'fixed');
    // Node timers may fire just under the nominal window (ms truncation), so
    // "near" is a small band around `timeoutMs`, not a strict lower bound.
    assert.ok(
      Math.abs(details.elapsedMs - timeoutMs) <= 50,
      `elapsed ${details.elapsedMs}ms must land near the fixed window ${timeoutMs}ms`,
    );
    assert.equal(details.idleMs, undefined, 'fixed mode names no idle window');
    assert.equal(details.ceilingMs, undefined, 'fixed mode names no ceiling');
  } finally {
    await connection.close();
  }
});

test('in-flight tool calls are counted at timeout and cleared by their completed updates', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);

  // Two tool calls announced and left running: the timeout reports 2.
  const first = client.prompt({ sessionId: 'session-1', text: 'two tools', timeoutMs: 80 });
  transport.push(toolCallFrame('session-1', 'tool-1'));
  transport.push(toolCallFrame('session-1', 'tool-2'));
  const firstFailure = await timeoutFailure(first);
  console.log(
    `[watchdog] in-flight arm1 mode=${firstFailure.details.mode} `
      + `inFlightToolCalls=${firstFailure.details.inFlightToolCalls}`,
  );
  assert.equal(firstFailure.details.inFlightToolCalls, 2, 'two un-completed tool calls are in flight');

  // A second turn announces two more and finishes them before its timeout: the
  // reading falls back to 0, proving the terminal status is what removes a call.
  const second = client.prompt({ sessionId: 'session-1', text: 'finished tools', timeoutMs: 80 });
  for (const toolCallId of ['tool-3', 'tool-4']) {
    transport.push(toolCallFrame('session-1', toolCallId));
    transport.push(toolCallFrame('session-1', toolCallId, 'completed'));
  }
  const secondFailure = await timeoutFailure(second);
  console.log(
    `[watchdog] in-flight arm2 mode=${secondFailure.details.mode} `
      + `inFlightToolCalls=${secondFailure.details.inFlightToolCalls}`,
  );
  assert.equal(secondFailure.details.inFlightToolCalls, 0, 'completed tool calls are no longer in flight');
  await connection.close();
});

// ---------------------------
//--------------- THE HOST DRIVER NO LONGER FLATTENS THE FAILURE ------------
/** A transport that answers handshakes but never answers `session/prompt`. */
function createAutoReplyTransport(): AgyAcpTransport {
  const messageHandlers = new Set<(frame: string) => void>();
  let alive = true;
  return {
    pid: 5_000,
    write(frame: string): void {
      const parsed = JSON.parse(frame) as Record<string, unknown>;
      const method = typeof parsed.method === 'string' ? parsed.method : '';
      const id = parsed.id;
      // A prompt (or a cancel) is deliberately left unanswered so the fixed
      // window is what ends the turn; every other verb gets a trivial reply.
      if (method === 'session/prompt' || method === 'session/cancel') {
        return;
      }
      if (id === undefined || id === null) {
        return;
      }
      queueMicrotask(() => {
        for (const handler of messageHandlers) {
          handler(JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: method === 'session/new' ? { sessionId: 'acp-timeout-1' } : {},
          }));
        }
      });
    },
    onMessage(handler): void {
      messageHandlers.add(handler);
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

/** A host record with this one session bound, as the manager would have built it. */
function createDriverHost(appSessionId: string): ProcessHost {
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

function createDriverSink(): IProviderHostDriverSink {
  return {
    leaseAdded(): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

function createDriverWriter(): ProviderRuntimeWriter & { frames: Array<Record<string, unknown>> } {
  const frames: Array<Record<string, unknown>> = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data as Record<string, unknown>);
    },
    setSessionId(): void {},
  };
}

test('the host driver forwards the timeout code, statusCode and details into its error frame', async () => {
  const transport = createAutoReplyTransport();
  const driver = new AgyHostDriver({
    createConnection: () => new AgyAcpConnection({ createTransport: () => transport }),
    launch: {},
  });
  const appSessionId = 'agy-timeout-frame';
  const host = createDriverHost(appSessionId);
  const sink = createDriverSink();
  const context = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;

  const previous = process.env.AGY_ACP_PROMPT_TIMEOUT_MS;
  process.env.AGY_ACP_PROMPT_TIMEOUT_MS = '40';
  try {
    await driver.startHost(host, sink);
    await driver.bind(host, [...host.bindings.values()][0]);
    const writer = createDriverWriter();
    await driver.run(appSessionId, { command: 'hang', options: { cwd: '/tmp' } }, writer, context);

    const errorFrame = writer.frames.find((frame) => frame.kind === 'error');
    assert.ok(errorFrame, 'a timed-out turn must emit one error frame');
    console.log(
      `[watchdog] driver frame content="${String(errorFrame.content)}" `
        + `code=${String(errorFrame.code)} statusCode=${String(errorFrame.statusCode)}`,
    );
    assert.equal(errorFrame.content, 'agy ACP did not answer session/prompt within 40ms');
    assert.equal(errorFrame.code, 'AGY_ACP_REQUEST_TIMEOUT');
    assert.equal(errorFrame.statusCode, 504);
    const details = errorFrame.details as AgyAcpTimeoutDetails;
    assert.equal(details.mode, 'fixed', 'the frame must carry the same details the connection produced');
    // Node timers may fire just under the nominal window (`Date.now()`
    // truncates and setTimeout is not exact), so "reached the window" is a
    // small band — the same rule the fixed-window arm above pins. Strict
    // `>= 40` redded at `elapsedMs=39` under pool load.
    assert.ok(
      details.elapsedMs >= 40 - 2,
      `elapsed ${details.elapsedMs}ms must reach the fixed window within the timer band`,
    );
    assert.equal(typeof details.inFlightToolCalls, 'number');
  } finally {
    if (previous === undefined) {
      delete process.env.AGY_ACP_PROMPT_TIMEOUT_MS;
    } else {
      process.env.AGY_ACP_PROMPT_TIMEOUT_MS = previous;
    }
    await driver.closeHost(host, 'user');
  }
});
