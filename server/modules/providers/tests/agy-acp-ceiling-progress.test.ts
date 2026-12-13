/**
 * agy ACP prompt ceiling: a NO-PROGRESS bound, not a wall clock.
 *
 * Why this criterion exists. The prompt ceiling used to be one `setTimeout`
 * over the whole turn, so it measured WALL CLOCK: a 1921-step turn that
 * completed a tool call every second was cut 6 s after its last step, while
 * the agent was still working (`acp-server-20261209_135044-29851.log`:
 * `session/cancel` → `ForceStopCascadeTree` at 16:31:40, last step 16:31:34).
 * The reading that tells a working long turn from a wedged one is TIME SINCE
 * LAST PROGRESS — a completed/failed `tool_call` — so the ceiling must re-arm
 * on every such call and only fire on silence in that progress stream.
 *
 * These criteria drive a REAL `AgyAcpConnection` over an injected transport, so
 * the timer arithmetic under test is the production one, not a stub's. The
 * negative arm (AC3) keeps the ceiling from being deleted: a turn that produces
 * no tool call is still cut at `ceilingMs`, exactly as before.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-acp-ceiling-progress.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.JWT_SECRET ??= 'agy-acp-ceiling-progress-test-secret';
// An ambient knob from the operator's shell would turn every case below into a
// fixed-window one.
delete process.env.AGY_ACP_PROMPT_TIMEOUT_MS;
delete process.env.AGY_ACP_PROMPT_IDLE_TIMEOUT_MS;
delete process.env.AGY_ACP_PROMPT_CEILING_MS;

type AgyAcpTransport = import('@/modules/providers/list/agy/acp/agy-acp-connection.js').AgyAcpTransport;
type AgyAcpTimeoutDetails = import('@/modules/providers/list/agy/acp/agy-acp-connection.js').AgyAcpTimeoutDetails;
type AppErrorType = InstanceType<typeof import('@/shared/utils.js').AppError>;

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

/** One `session/update` frame of a given kind — the liveness signal the idle window acts on. */
function updateFrame(
  sessionId: string,
  sessionUpdate: string,
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate, content: { type: 'text', text: '.' } },
    },
  };
}

/** One `session/update` carrying a tool call — a completed one is PROGRESS. */
function toolCallFrame(
  sessionId: string,
  toolCallId: string,
  status: string,
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'tool_call', toolCallId, status },
    },
  };
}

/** The seven details keys a cut must carry (AC4). */
const SEVEN_DETAIL_KEYS = [
  'mode',
  'elapsedMs',
  'lastUpdateAgoMs',
  'inFlightToolCalls',
  'ceilingMs',
  'progressCount',
  'lastProgressAgoMs',
] as const;

/** Awaits a prompt that must time out, returning its `AppError` and details. */
async function timeoutFailure(
  start: Promise<unknown>,
): Promise<{ error: AppErrorType; details: AgyAcpTimeoutDetails }> {
  try {
    await start;
  } catch (error) {
    assert.ok(error instanceof Error, 'the timeout path must reject with an error');
    const details = (error as { details?: AgyAcpTimeoutDetails }).details;
    assert.ok(details, 'the timeout error must carry structured details');
    return { error: error as AppErrorType, details };
  }
  throw new Error('expected the prompt to time out');
}

const { AgyAcpConnection } = await import('@/modules/providers/list/agy/acp/agy-acp-connection.js');
const { AgyAcpClient } = await import('@/modules/providers/list/agy/acp/agy-acp-client.js');

/**
 * AC1 (red arm) + AC2 (green arm): the SAME case.
 *
 * `{ idleMs: 60_000, ceilingMs: 300 }`, the transport answers a `session/update`
 * every 50 ms and a completed `tool_call` every 100 ms, and the prompt reply
 * lands at t≈650 ms. BEFORE the fix the 300 ms WALL-CLOCK ceiling cut the turn
 * mid-work (`code: AGY_ACP_REQUEST_TIMEOUT`, `details.mode: 'ceiling'`); the
 * RED-arm branch below prints those details verbatim when run against the old
 * connection. AFTER the fix the turn resolves — it outlived the old wall.
 */
test('AC1+AC2: a turn completing a tool call every 100ms outlives the 300ms wall clock', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const sessionId = 'ceiling-progress';
  const startedAt = Date.now();
  let toolSeq = 0;

  const updates = setInterval(() => transport.push(updateFrame(sessionId, 'agent_message_chunk')), 50);
  const tools = setInterval(
    () => transport.push(toolCallFrame(sessionId, `tool-${toolSeq++}`, 'completed')),
    100,
  );
  const reply = setTimeout(
    () => transport.push({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } }),
    650,
  );

  try {
    let result;
    try {
      result = await client.prompt({
        sessionId,
        text: 'working turn',
        idleTimeoutMs: 60_000,
        ceilingMs: 300,
      });
    } catch (error) {
      // RED ARM (pre-change): the wall-clock ceiling cut a turn that was
      // completing a tool call every 100 ms. Print the details verbatim.
      console.log(
        `[ceiling-progress] RED arm rejected: code=${String((error as { code?: string }).code)} `
          + `details=${JSON.stringify((error as { details?: unknown }).details)}`,
      );
      throw error;
    }

    const elapsedMs = Date.now() - startedAt;
    console.log(
      `[ceiling-progress] GREEN arm resolved: elapsedMs=${elapsedMs} ceilingMs=300 `
        + `stopReason=${String(result.stopReason)}`,
    );
    assert.equal(result.stopReason, 'end_turn', 'the prompt reply is returned unchanged');
    assert.ok(elapsedMs >= 600, `the turn must outlive the old ceiling (elapsed ${elapsedMs}ms)`);
    assert.ok(elapsedMs > 300, `elapsed ${elapsedMs}ms must exceed ceilingMs 300ms`);
  } finally {
    clearInterval(updates);
    clearInterval(tools);
    clearTimeout(reply);
    await connection.close();
  }
});

/**
 * AC3 (negative arm): the ceiling is not deleted.
 *
 * Same `ceilingMs: 300`, but the transport streams only `agent_thought_chunk`
 * and not a single `tool_call`. With no progress at all the turn must still be
 * cut at `elapsedMs >= 300` with `details.mode: 'ceiling'` and
 * `details.progressCount === 0` — a silent turn is still a dead turn.
 */
test('AC3: a turn with no tool call at all is still cut at the 300ms ceiling', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const sessionId = 'ceiling-idle';
  // Streaming thoughts keep the idle window open, so only the ceiling can fire.
  const thoughts = setInterval(
    () => transport.push(updateFrame(sessionId, 'agent_thought_chunk')),
    20,
  );
  const startedAt = Date.now();

  try {
    const { error, details } = await timeoutFailure(
      client.prompt({
        sessionId,
        text: 'idle turn',
        idleTimeoutMs: 60_000,
        ceilingMs: 300,
      }),
    );
    const elapsedMs = Date.now() - startedAt;
    console.log(`[ceiling-progress] AC3 cut: ${JSON.stringify(details)}`);

    assert.equal((error as { code?: string }).code, 'AGY_ACP_REQUEST_TIMEOUT');
    assert.equal(details.mode, 'ceiling', 'only the ceiling can fire on a stream with no progress');
    assert.equal(details.progressCount, 0, 'no tool call was ever completed');
    assert.ok(details.elapsedMs >= 300, `elapsed ${details.elapsedMs}ms must reach 300ms`);
    assert.ok(elapsedMs >= 300, `wall clock ${elapsedMs}ms must reach 300ms`);
    assert.deepEqual(
      transport.outbound.map((frame) => frame.method),
      ['session/prompt', 'session/cancel'],
      'the dead turn must still be cancelled',
    );
    for (const key of SEVEN_DETAIL_KEYS) {
      assert.ok(key in details, `AC4: details must carry ${key}`);
    }
  } finally {
    clearInterval(thoughts);
    await connection.close();
  }
});

/**
 * AC4 (extended error body): a cut AFTER real progress.
 *
 * One completed tool call at t≈50 ms, then silence. The re-armed ceiling fires
 * at 50 + 300 ≈ 350 ms and the details report `progressCount >= 1` and a
 * `lastProgressAgoMs` at least the ceiling — the reading that separates "cut
 * off while working" from AC3's "cut off while idle". All seven keys are
 * present and printed.
 */
test('AC4: a cut after real progress reports progressCount > 0 and all seven keys', async () => {
  const transport = createFakeTransport();
  const connection = new AgyAcpConnection({ createTransport: () => transport });
  const client = new AgyAcpClient(connection);
  const sessionId = 'ceiling-progress-then-silence';
  setTimeout(() => transport.push(toolCallFrame(sessionId, 'tool-1', 'completed')), 50);

  try {
    const { details } = await timeoutFailure(
      client.prompt({
        sessionId,
        text: 'progress then silence',
        idleTimeoutMs: 60_000,
        ceilingMs: 300,
      }),
    );
    console.log(`[ceiling-progress] AC4 cut: ${JSON.stringify(details)}`);

    assert.equal(details.mode, 'ceiling');
    assert.ok(details.progressCount >= 1, `progressCount ${details.progressCount} must be >= 1`);
    assert.ok(
      details.lastProgressAgoMs >= 300 - 10,
      `lastProgressAgoMs ${details.lastProgressAgoMs} must reach the 300ms ceiling`,
    );
    for (const key of SEVEN_DETAIL_KEYS) {
      assert.ok(key in details, `AC4: details must carry ${key}`);
    }
  } finally {
    await connection.close();
  }
});
