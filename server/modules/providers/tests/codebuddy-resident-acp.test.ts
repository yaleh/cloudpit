/**
 * codebuddy provider M2 — resident ACP host driver (AC-489).
 *
 * The fake arm is hermetic: a throwaway HOME/PATH and the committed
 * `fake-codebuddy.mjs`. It drives the PRODUCT spawn path
 * (`codebuddy-acp-transport.ts`), so the detached process group the residue
 * assertion reads is the same one a real `codebuddy --acp` would lead.
 *
 * This file pins the four boundaries the milestone names:
 *
 *   1. two turns on ONE pid and one ACP session id (spawn counted);
 *   2. `session/load` replay stays on the history channel — the live writer
 *      gains nothing, and the captured history equals `historyReplayTotalItems`;
 *   3. a live turn's echoed `user_message_chunk` (history mode) is not drawn a
 *      second time — the turn's user-message count stays 1;
 *   4. `session/cancel` is a notification with no id, the pid survives it, and
 *      the next turn runs; a second prompt while one is in flight is a visible
 *      busy error and never reaches the fake; `closeHost` leaves no process
 *      group behind.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-resident-acp.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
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

import { createFakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

// A provider construction can reach modules that resolve their environment at
// module load, so the environment is set before the aliased imports below are
// evaluated — the same ordering the sibling provider criteria use.
process.env.JWT_SECRET ??= 'codebuddy-resident-acp-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { CodebuddyHostDriver } = await import(
  '@/modules/providers/list/codebuddy/host/codebuddy-host-driver.js'
);
const {
  CodebuddyAcpConnection,
  spawnCodebuddyAcpTransport,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js');
const {
  requestCodebuddyConversationRewind,
  truncateCodebuddyTranscriptAtUserMessage,
} = await import('@/modules/providers/list/codebuddy/sessions/codebuddy-rewind.service.js');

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

async function waitForGroupGone(pid: number, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (groupAlive(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`process group ${pid} still has members after close`);
    }
    await wait(20);
  }
}

/** A recording sink; the driver's reports are the criterion's readings. */
function createSink(): IProviderHostDriverSink & {
  leases: Array<{ appSessionId: string; lease: HostLease }>;
  activityCount: number;
  exits: Array<{ hostId: string; detail: string }>;
} {
  const leases: Array<{ appSessionId: string; lease: HostLease }> = [];
  const exits: Array<{ hostId: string; detail: string }> = [];
  let activityCount = 0;
  return {
    leases,
    exits,
    get activityCount(): number {
      return activityCount;
    },
    leaseAdded(appSessionId: string, lease: HostLease): void {
      leases.push({ appSessionId, lease });
    },
    leaseRemoved(): void {},
    activity(): void {
      activityCount += 1;
    },
    identity(): void {},
    exited(event: { hostId: string; detail: string }): void {
      exits.push(event);
    },
  };
}

/** A host record with this one session bound, as the manager would have built it. */
function createHost(
  appSessionId: string,
  providerSessionId: string | null = null,
): ProcessHost {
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

/** One fake-backed driver with its host and sandbox. */
async function createFakeRig(options: {
  appSessionId?: string;
  providerSessionId?: string | null;
  /** Reuse an existing sandbox (the edit criterion starts two hosts on one HOME). */
  sandbox?: Awaited<ReturnType<typeof createFakeCodebuddySandbox>>;
} = {}): Promise<{
  driver: InstanceType<typeof CodebuddyHostDriver>;
  host: ProcessHost;
  appSessionId: string;
  sink: ReturnType<typeof createSink>;
  sandbox: Awaited<ReturnType<typeof createFakeCodebuddySandbox>>;
  written: string[];
  spawnCount: () => number;
  dispose: () => Promise<void>;
}> {
  const appSessionId = options.appSessionId ?? 'codebuddy-m2-session';
  const ownsSandbox = options.sandbox === undefined;
  const sandbox = options.sandbox ?? await createFakeCodebuddySandbox({ authenticated: true });
  const written: string[] = [];
  let transports = 0;
  const driver = new CodebuddyHostDriver({
    launch: { command: sandbox.executable, args: ['--acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    createConnection: (launch) => new CodebuddyAcpConnection({
      launch,
      // Records every byte the driver writes and every process it spawns; the
      // cancel-shape and single-spawn assertions read this.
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
    }),
  });
  const host = createHost(appSessionId, options.providerSessionId ?? null);
  const sink = createSink();
  await driver.startHost(host, sink);
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    appSessionId,
    sink,
    sandbox,
    written,
    spawnCount: () => transports,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      if (ownsSandbox) {
        await sandbox.dispose();
      }
    },
  };
}

const turn = (text: string, cwd: string) => ({ command: text, options: { cwd } });

/** Parses the frames the driver wrote to the child's stdin. */
function writtenFrames(written: string[]): Frame[] {
  return written.map((line) => JSON.parse(line) as Frame);
}

// ---------------------------
//--------------- (a) TWO TURNS, ONE PROCESS, ONE ACP SESSION ------------
test('(a) fake codebuddy completes two turns on one pid and one session, spawning once', async () => {
  const rig = await createFakeRig();
  try {
    const context = createContext();
    const firstWriter = createWriter();
    await rig.driver.run(rig.appSessionId, turn('Say exactly: CB_M2_ONE', rig.sandbox.dir), firstWriter, context);
    const first = rig.driver.readSession(rig.appSessionId);

    const secondWriter = createWriter();
    await rig.driver.run(rig.appSessionId, turn('Say exactly: CB_M2_TWO', rig.sandbox.dir), secondWriter, context);
    const second = rig.driver.readSession(rig.appSessionId);

    assert.ok(first.sessionId, 'the first turn must have created an ACP session');
    assert.equal(second.sessionId, first.sessionId, 'two turns must share one ACP session id');
    assert.equal(second.pid, first.pid, 'two turns must share one process');
    assert.equal(rig.host.pid, first.pid, 'the host records the process the driver reports');
    assert.equal(rig.spawnCount(), 1, 'the transport must be spawned exactly once');
    assert.equal(first.lastStopReason, 'end_turn');
    assert.equal(second.lastStopReason, 'end_turn');

    for (const writer of [firstWriter, secondWriter]) {
      const chunks = writer.frames.filter((frame) => frame.kind === 'stream_delta');
      assert.equal(chunks.length, 1, 'one agent_message_chunk normalizes to one stream_delta');
      assert.equal(chunks[0].content, 'FAKE_CODEBUDDY_OK');
      assert.ok(writer.frames.some((frame) => frame.kind === 'stream_end'));
      assert.ok(writer.frames.some((frame) => frame.kind === 'complete' && frame.success === true));
    }
    assert.ok(
      firstWriter.frames.some(
        (frame) => frame.kind === 'session_created' && frame.newSessionId === first.sessionId,
      ),
      'the first run must announce the provider-native session id',
    );

    // The live usage chain, end to end: the fake sends the measured `used:0`
    // placeholder and then a nonzero `usage_update`; exactly one composer-facing
    // token_budget frame may reach the wire, and it carries the nonzero reading.
    for (const writer of [firstWriter, secondWriter]) {
      const budgets = writer.frames.filter((frame) => frame.kind === 'status' && frame.text === 'token_budget');
      assert.equal(budgets.length, 1, 'the used:0 placeholder must not emit a budget frame');
      const budget = budgets[0].tokenBudget as Record<string, unknown>;
      assert.equal(budget.used, 58_344);
      assert.equal(budget.total, 960_000);
      assert.equal(
        (budget.breakdown as Record<string, number>).input + (budget.breakdown as Record<string, number>).output,
        budget.used,
      );
      assert.equal(
        writer.frames.filter((frame) => frame.kind === 'status' && frame.status === 'usage').length,
        2,
        'both usage_updates keep the legacy status:usage frame',
      );
    }

    console.log(
      `[codebuddy-resident] two turns pid=${String(first.pid)} sessionId=${String(first.sessionId)} `
        + `stop=${String(second.lastStopReason)} spawns=${rig.spawnCount()}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (b) session/load REPLAY STAYS OFF THE LIVE CHANNEL ------------
test('(b) session/load replay is captured as history and adds no live messages', async () => {
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-m2-replay',
    providerSessionId: 'restored-codebuddy-conversation',
  });
  try {
    const writer = createWriter();
    await rig.driver.run(
      rig.appSessionId,
      turn('Reply with only the word LIVEREPLY', rig.sandbox.dir),
      writer,
      createContext(),
    );

    // The fake's `session/load` replay carries exactly two items (proposal §2.7):
    // a user chunk and an agent chunk, plus the title/phase control frames.
    const replay = rig.driver.readReplay(rig.appSessionId);
    assert.equal(replay.totalItems, 2, 'the bracket must report the history size it replayed');
    assert.equal(
      replay.messages.length,
      replay.totalItems,
      'rendered history must equal the history that already existed — no additions',
    );
    assert.ok(
      replay.messages.some(
        (message) => message.kind === 'text' && message.role === 'user'
          && message.content === 'Reply with only the word PLAIN',
      ),
      'the replayed user message belongs on the history channel',
    );
    assert.ok(
      replay.messages.some(
        (message) => message.kind === 'stream_delta' && message.content === 'PLAIN',
      ),
      'the replayed agent message belongs on the history channel',
    );

    // Nothing from the replay may reach the live writer: treating either the
    // boundary flag or the history marker as an ordinary frame draws the old
    // answer and the user's input a second time, which is exactly what this
    // test goes red on.
    assert.equal(
      writer.frames.filter((frame) => frame.content === 'PLAIN' || frame.content === 'Reply with only the word PLAIN').length,
      0,
      'replayed content must not be forwarded to the live writer',
    );
    assert.equal(
      writer.frames.filter((frame) => frame.role === 'user').length,
      0,
      'the replayed user message must not become a live user row',
    );
    // The live turn's own answer still renders, so the test is not vacuously green.
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'stream_delta' && frame.content === 'LIVEREPLY'),
      'the live turn after the replay must still render its own answer',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');

    console.log(
      `[codebuddy-resident] replay captured=${replay.messages.length}/${String(replay.totalItems)} `
        + `liveUserRows=${writer.frames.filter((frame) => frame.role === 'user').length}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c) LIVE-TURN user_message_chunk IS NOT DRAWN TWICE ------------
test('(c) a live turn echoing the user message in history mode yields one user message', async () => {
  const rig = await createFakeRig({ appSessionId: 'codebuddy-m2-echo' });
  try {
    const prompt = 'FAKE_CODEBUDDY_REPLAY Reply with only the word DEDUPE';
    const writer = createWriter();
    // The app records the user's own prompt before the run; that is the one
    // user row the transcript must show.
    writer.frames.push({
      kind: 'text',
      role: 'user',
      content: prompt,
      provider: 'codebuddy',
      sessionId: rig.appSessionId,
    });

    await rig.driver.run(rig.appSessionId, turn(prompt, rig.sandbox.dir), writer, createContext());

    const userRows = writer.frames.filter((frame) => frame.role === 'user');
    assert.equal(
      userRows.length,
      1,
      'the echoed history user_message_chunk must not create a second user message',
    );
    assert.equal(userRows[0].content, prompt, 'the surviving user row is the one the app recorded');
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'stream_delta' && frame.content === 'DEDUPE'),
      'the turn answer still renders after the echoed history frame',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');

    console.log(
      `[codebuddy-resident] echoedUserFrames=${userRows.length} answer=DEDUPE`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (d) CANCEL IS A NOTIFICATION; THE PID SURVIVES ------------
test('(d) cancel is a notification, the pid survives, and the next turn completes', async () => {
  const rig = await createFakeRig({ appSessionId: 'codebuddy-m2-cancel' });
  try {
    const context = createContext();
    await rig.driver.run(rig.appSessionId, turn('Say exactly: CB_BEFORE_CANCEL', rig.sandbox.dir), createWriter(), context);
    const before = rig.driver.readSession(rig.appSessionId);
    const pid = before.pid;
    const sessionId = before.sessionId;
    assert.ok(pid && Number.isInteger(pid), 'the host must have a real pid before the cancel leg');
    assert.equal(groupAlive(pid), true, 'the process group must be alive before the cancel leg');

    const slowWriter = createWriter();
    const slowRun = rig.driver.run(
      rig.appSessionId,
      turn('FAKE_CODEBUDDY_SLOW count for a while', rig.sandbox.dir),
      slowWriter,
      context,
    );
    await waitFor(
      () => writtenFrames(rig.written).some(
        (frame) => frame.method === 'session/prompt'
          && JSON.stringify(frame.params).includes('FAKE_CODEBUDDY_SLOW'),
      ),
      'the slow prompt to reach the fake',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).busy, true);

    const stopped = await rig.driver.interrupt(rig.host, rig.appSessionId);
    assert.equal(stopped, true, 'interrupt must report a turn was stopped');
    await slowRun;

    const cancelFrames = writtenFrames(rig.written).filter((frame) => frame.method === 'session/cancel');
    assert.equal(cancelFrames.length, 1, 'exactly one cancel is written');
    assert.equal(
      Object.prototype.hasOwnProperty.call(cancelFrames[0], 'id'),
      false,
      'the cancel must be a notification — a request-shaped cancel is -32601 and cancels nothing',
    );

    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'cancelled');
    assert.doesNotThrow(() => process.kill(pid, 0), 'the cancel must not kill the process');
    assert.equal(groupAlive(pid), true, 'the process group must survive a cancelled turn');
    assert.ok(
      slowWriter.frames.some((frame) => frame.kind === 'complete' && frame.aborted === true),
      'a user-cancelled turn reports an aborted complete',
    );

    await rig.driver.run(rig.appSessionId, turn('Say exactly: CB_AFTER_CANCEL', rig.sandbox.dir), createWriter(), context);
    const after = rig.driver.readSession(rig.appSessionId);
    assert.equal(after.lastStopReason, 'end_turn', 'the turn after a cancel must succeed');
    assert.equal(after.pid, pid, 'the turn after a cancel must run on the same process');
    assert.equal(after.sessionId, sessionId, 'the turn after a cancel must reuse the conversation');
    assert.equal(rig.spawnCount(), 1, 'cancel and the next turn must not spawn another process');

    console.log(
      `[codebuddy-resident] cancel pid=${pid} sessionId=${String(sessionId)} stopped=true `
        + `nextTurn=end_turn cancelId=${String((cancelFrames[0] as { id?: unknown }).id)}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (e) A SECOND PROMPT IS REFUSED, NOT QUEUED OR DROPPED ------------
test('(e) a concurrent prompt gets a busy error and never reaches the fake', async () => {
  const rig = await createFakeRig({ appSessionId: 'codebuddy-m2-busy' });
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

    await assert.rejects(
      () => rig.driver.run(
        rig.appSessionId,
        turn('Say exactly: CB_SECOND', rig.sandbox.dir),
        createWriter(),
        context,
      ),
      (error: unknown) => (error as { code?: string }).code === 'CODEBUDDY_ACP_BUSY',
      'the second prompt must be refused with the explicit busy code',
    );
    // The assertion that matters: the fake never received a second prompt.
    // "It did not crash" would pass even if the prompt were silently dropped.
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
    assert.equal(
      firstWriter.frames.filter((frame) => frame.kind === 'error').length,
      0,
      'the first turn must complete without an error frame',
    );

    console.log(
      `[codebuddy-resident] busy=CODEBUDDY_ACP_BUSY promptsSeen=1 `
        + `firstFrames=${firstWriter.frames.length}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (f) CLOSE LEAVES NO PROCESS GROUP ------------
test('(f) closeHost stops the whole process group within the 3 s budget', async () => {
  const rig = await createFakeRig({ appSessionId: 'codebuddy-m2-close' });
  try {
    await rig.driver.run(
      rig.appSessionId,
      turn('Say exactly: CB_BEFORE_CLOSE', rig.sandbox.dir),
      createWriter(),
      createContext(),
    );
    const pid = rig.driver.readSession(rig.appSessionId).pid;
    assert.ok(pid && Number.isInteger(pid), 'the host must have a real pid before close');
    assert.equal(groupAlive(pid), true);

    await rig.driver.closeHost(rig.host, 'user');
    await waitForGroupGone(pid);

    assert.equal(groupAlive(pid), false, 'no member of the process group may survive close');
    assert.throws(
      () => process.kill(-pid, 0),
      (error: unknown) => (error as NodeJS.ErrnoException).code === 'ESRCH',
      'the group probe must answer ESRCH',
    );
    assert.throws(
      () => rig.driver.readSession(rig.appSessionId),
      /No codebuddy resident session is bound/,
      'a closed host must forget its session',
    );

    console.log(`[codebuddy-resident] close pid=${pid} groupAfterClose=empty`);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (g) EDIT REOPENS THE CONVERSATION ON A NEW HOST ------------
test('(g) an edit closes the old host, truncates the transcript and reopens on a new pid', async () => {
  const appSessionId = 'codebuddy-m2-edit';
  const providerSessionId = 'cb-edit-resident-session';
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const workDir = path.join(sandbox.dir, 'work');
  await mkdir(workDir, { recursive: true });
  const transcriptDirectory = path.join(sandbox.homeDir, '.codebuddy', 'projects', 'tmp-cb-edit-resident');
  await mkdir(transcriptDirectory, { recursive: true });
  const transcriptPath = path.join(transcriptDirectory, `${providerSessionId}.jsonl`);
  const rows = [
    { type: 'session-meta', id: 'meta', sessionId: providerSessionId },
    { type: 'message', id: 'u1', role: 'user', content: [{ type: 'input_text', text: 'first question' }] },
    { type: 'file-history-snapshot', messageId: 'u1', snapshot: { messageId: 'u1' } },
    { type: 'message', id: 'a1', role: 'assistant', content: [{ type: 'output_text', text: 'first answer' }] },
    { type: 'message', id: 'u2', role: 'user', content: [{ type: 'input_text', text: 'superseded question' }] },
    { type: 'file-history-snapshot', messageId: 'u2', snapshot: { messageId: 'u2' } },
    { type: 'message', id: 'a2', role: 'assistant', content: [{ type: 'output_text', text: 'superseded answer' }] },
  ];
  await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

  const first = await createFakeRig({ appSessionId, providerSessionId, sandbox });
  try {
    await first.driver.run(appSessionId, turn('first prompt', sandbox.dir), createWriter(), createContext());
    const pid1 = first.driver.readSession(appSessionId).pid;
    assert.ok(pid1 && Number.isInteger(pid1), 'the old host must have a real pid');

    // The pre-edit `session/load` replays the seeded two-turn history.
    assert.deepEqual(
      first.driver.readReplay(appSessionId).messages.map((message) => message.content),
      ['first question', 'first answer', 'superseded question', 'superseded answer'],
    );

    // The edit's two side effects, in the shipped order: the host first …
    await first.driver.closeHost(first.host, 'user');
    await waitForGroupGone(pid1);
    assert.equal(groupAlive(pid1), false, 'the pre-edit host is gone before the rewind');

    // … then the provider's rewind and its on-disk truncation.
    await requestCodebuddyConversationRewind({
      sessionId: providerSessionId,
      userMessageId: 'u2',
      cwd: workDir,
      launch: { command: sandbox.executable, env: sandbox.env },
      requestTimeoutMs: 20_000,
    });
    await truncateCodebuddyTranscriptAtUserMessage(transcriptPath, 'u2');

    // The replacement run opens a NEW resident host on the same session id.
    const second = await createFakeRig({ appSessionId, providerSessionId, sandbox });
    try {
      await second.driver.run(appSessionId, turn('replacement turn', sandbox.dir), createWriter(), createContext());
      const pid2 = second.driver.readSession(appSessionId).pid;
      assert.ok(pid2 && Number.isInteger(pid2));
      assert.notEqual(pid2, pid1, 'an edit must reopen the conversation on a new process');
      assert.equal(groupAlive(pid1), false, 'the old process group must not come back');
      assert.deepEqual(
        second.driver.readReplay(appSessionId).messages.map((message) => message.content),
        ['first question', 'first answer'],
        'session/load after the edit replays only the truncated history',
      );

      // A normal send after the edit still runs.
      const nextWriter = createWriter();
      await second.driver.run(appSessionId, turn('next normal send', sandbox.dir), nextWriter, createContext());
      assert.ok(
        nextWriter.frames.some((frame) => frame.kind === 'complete' && frame.success === true),
        'the turn after the edit must complete',
      );
      console.log(`[codebuddy-resident] edit pidBefore=${pid1} pidAfter=${pid2} replay=truncated`);
    } finally {
      await second.dispose();
    }
  } finally {
    await first.dispose();
    await sandbox.dispose();
  }
});
