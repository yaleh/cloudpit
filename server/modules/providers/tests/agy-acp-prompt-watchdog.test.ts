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
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.JWT_SECRET ??= 'agy-acp-prompt-watchdog-test-secret';
// The watchdog is the DEFAULT; an ambient knob from the operator's shell would
// turn every case below into a fixed-window one.
delete process.env.AGY_ACP_PROMPT_TIMEOUT_MS;
delete process.env.AGY_ACP_PROMPT_IDLE_TIMEOUT_MS;
delete process.env.AGY_ACP_PROMPT_CEILING_MS;

const { AgyAcpConnection } = await import('@/modules/providers/list/agy/acp/agy-acp-connection.js');
const {
  AgyAcpClient,
  DEFAULT_AGY_ACP_PROMPT_CEILING_MS,
  DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS,
  agyAcpPromptCeilingMs,
  agyAcpPromptIdleTimeoutMs,
} = await import('@/modules/providers/list/agy/acp/agy-acp-client.js');

type AgyAcpTransport = import('@/modules/providers/list/agy/acp/agy-acp-connection.js').AgyAcpTransport;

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
