import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  initializeDatabase,
  sessionBindingService,
  sessionsDb,
} from '@/modules/database/index.js';
import { chatRunRegistry } from '@/modules/websocket/services/dispatch/chat-run-registry.service.js';
import { handleChatConnection } from '@/modules/websocket/services/dispatch/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';
import type { ChatRunSource } from '@/shared/types.js';

/**
 * Exhaustive fixture over `ChatRunSource`.
 *
 * A `Record<ChatRunSource, true>` is deliberately used instead of an array so
 * that adding a value to the union without updating this fixture is a `tsc`
 * error — the coverage of the test below is guaranteed by the compiler rather
 * than by whoever remembers to extend the list.
 */
const ALL_CHAT_RUN_SOURCES: Record<ChatRunSource, true> = {
  user: true,
  scheduled: true,
  unattended: true,
  mcp: true,
  voice: true,
};

/**
 * Minimal stand-in for a websocket connection: collects every JSON frame the
 * gateway writer forwards so assertions can inspect the outbound protocol.
 */
class FakeConnection {
  readyState = 1; // WS_OPEN_STATE
  frames: Array<Record<string, unknown>> = [];

  send(data: string): void {
    this.frames.push(JSON.parse(data) as Record<string, unknown>);
  }
}

/** A socket the chat gateway can drive: an EventEmitter with the `ws` surface. */
function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    frames: Array<Record<string, unknown>>;
    send: (data: string) => void;
  };
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Record<string, unknown>);
  return socket;
}

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'chat-run-registry-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('live events are remapped to the app session id and sequenced', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-1', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-1',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: 'user-1',
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'provider-id-9', content: 'hello' });
    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'provider-id-9', content: 'hello world' });

    assert.equal(connection.frames.length, 2);
    assert.equal(connection.frames[0]?.sessionId, 'app-run-1');
    assert.equal(connection.frames[0]?.seq, 1);
    assert.equal(connection.frames[1]?.sessionId, 'app-run-1');
    assert.equal(connection.frames[1]?.seq, 2);
  });
});

test('every ChatRunSource value round-trips through startRun', async () => {
  await withIsolatedDatabase(() => {
    const values = Object.keys(ALL_CHAT_RUN_SOURCES) as ChatRunSource[];
    // Guard the loop against silently covering nothing: the fixture is the
    // compiler-checked set, and this asserts its shape at runtime too.
    assert.deepEqual([...values].sort(), ['mcp', 'scheduled', 'unattended', 'user', 'voice']);

    for (const value of values) {
      const appSessionId = `app-source-${value}`;
      sessionsDb.createAppSession(appSessionId, 'claude', '/workspace/demo');
      const run = chatRunRegistry.startRun({
        appSessionId,
        provider: 'claude',
        providerSessionId: null,
        connection: new FakeConnection(),
        userId: null,
        source: value,
      });
      assert.ok(run, `startRun must register ${value}`);
      // Each value is read back as itself — a run that ignored the explicit
      // source and fell back to the connection default would red here for every
      // value except `user`.
      assert.equal(run.source, value);
    }
  });
});

test('session_created is swallowed and persisted as the provider-id mapping', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('app-run-2', 'cursor', '/workspace/demo');
    const connection = new FakeConnection();
    connectedClients.add(connection as never);
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-2',
      provider: 'cursor',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({
      kind: 'session_created',
      provider: 'cursor',
      sessionId: 'cursor-native-7',
      newSessionId: 'cursor-native-7',
    });

    // The upsert is broadcast without blocking the run: resolving the owning
    // project's display name is async, so let that settle before asserting.
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // The provider-native event itself is never forwarded...
    const sessionUpserts = connection.frames.filter((frame) => frame.kind === 'session_upserted');
    assert.equal(sessionUpserts.length, 1);
    assert.equal(sessionUpserts[0]?.sessionId, 'app-run-2');
    assert.equal(sessionUpserts[0]?.providerSessionId, 'cursor-native-7');
    // ...but the canonical mapping is recorded and persisted in the database.
    assert.equal(run.providerSessionId, 'cursor-native-7');
    assert.equal(sessionsDb.getSessionById('app-run-2')?.provider_session_id, 'cursor-native-7');
  });
});

test('complete marks the run finished and duplicate completes are dropped', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-3', 'codex', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-3',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-3', exitCode: 0 });
    // Late duplicate from a killed runtime's exit handler.
    run.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-3', exitCode: 1 });

    const completes = connection.frames.filter((frame) => frame.kind === 'complete');
    assert.equal(completes.length, 1);
    assert.equal(completes[0]?.actualSessionId, 'app-run-3');
    assert.equal(chatRunRegistry.isProcessing('app-run-3'), false);

    // completeRun is also a no-op once the run already completed.
    chatRunRegistry.completeRun('app-run-3', { exitCode: 1 });
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 1);
  });
});

test('a finished run\'s safety net cannot complete the session\'s next run', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-9', 'codex', '/workspace/demo');
    const connection = new FakeConnection();

    const firstRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-9',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(firstRun);
    firstRun.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-9', exitCode: 0 });

    // A queued message starts the next run before the first run's runtime
    // promise settles (the chat handler's `finally` hasn't executed yet).
    const secondRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-9',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(secondRun);

    // First run's safety net fires late: it must not touch the new run.
    chatRunRegistry.completeRunIfCurrent(firstRun, { exitCode: 1 });
    assert.equal(chatRunRegistry.isProcessing('app-run-9'), true);
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 1);

    // The second run's own safety net still works while it is current.
    chatRunRegistry.completeRunIfCurrent(secondRun, { exitCode: 1 });
    assert.equal(chatRunRegistry.isProcessing('app-run-9'), false);
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 2);
  });
});

test('listRunningRuns returns only currently running app sessions', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-7', 'claude', '/workspace/demo');
    sessionsDb.createAppSession('app-run-8', 'codex', '/workspace/demo');
    const connection = new FakeConnection();

    const completedRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-7',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(completedRun);

    const runningRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-8',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(runningRun);

    chatRunRegistry.completeRun('app-run-7', { exitCode: 0 });

    const runningSessions = chatRunRegistry.listRunningRuns();
    assert.deepEqual(runningSessions.map((session) => session.sessionId), ['app-run-8']);
    assert.equal(runningSessions[0]?.provider, 'codex');
  });
});

test('replayEvents returns only events after the requested seq', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-4', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-4',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'a' });
    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'b' });
    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'c' });

    const replayed = chatRunRegistry.replayEvents('app-run-4', 1);
    assert.deepEqual(replayed.map((event) => event.content), ['b', 'c']);
    assert.deepEqual(replayed.map((event) => event.seq), [2, 3]);
  });
});

/**
 * A run whose one tool call streamed `updateCount` `tool_use` frames (the
 * provider's preview + progress updates), interleaved with non-tool frames and
 * closed by the terminal `tool_result`.
 *
 * Returns the app session id, the tool call id, the run, and the non-tool
 * frames exactly as they were buffered — the latter is the "逐字相同" arm: a
 * folded replay must return those frames unchanged, in order.
 */
function seedToolHeavyRun(options: {
  appSessionId: string;
  toolCallId: string;
  toolName?: string;
  updateCount: number;
  interleaveAt?: number;
}): { run: NonNullable<ReturnType<typeof chatRunRegistry.startRun>>; nonToolKinds: string[] } {
  const { appSessionId, toolCallId, updateCount, interleaveAt } = options;
  const run = chatRunRegistry.startRun({
    appSessionId,
    provider: 'codebuddy',
    providerSessionId: null,
    connection: null,
    userId: null,
  });
  assert.ok(run);

  const send = (frame: Record<string, unknown>) => run.writer.send({
    provider: 'codebuddy',
    sessionId: 'codebuddy-native',
    ...frame,
  });

  send({ kind: 'thinking', content: 'planning the call' });
  for (let attempt = 0; attempt < updateCount; attempt += 1) {
    send({
      kind: 'tool_use',
      id: toolCallId,
      toolId: toolCallId,
      toolName: options.toolName ?? 'DeferExecuteTool',
      toolInput: { attempt },
    });
    if (interleaveAt !== undefined && attempt === interleaveAt) {
      send({ kind: 'stream_delta', content: 'progress prose' });
    }
  }
  send({ kind: 'tool_result', id: toolCallId, toolId: toolCallId, content: 'call finished' });
  send({ kind: 'status', status: 'ready' });

  return {
    run,
    nonToolKinds: ['thinking', 'stream_delta', 'tool_result', 'status'],
  };
}

test('replayEvents folds one tool call\'s repeated tool_use frames to its final state', async () => {
  await withIsolatedDatabase(() => {
    const appSessionId = 'app-run-tool-fold';
    sessionsDb.createAppSession(appSessionId, 'codebuddy', '/workspace/demo');
    const toolCallId = 'chatcmpl-tool-8824cf57168e383c';
    const { run, nonToolKinds } = seedToolHeavyRun({
      appSessionId,
      toolCallId,
      updateCount: 19,
      interleaveAt: 9,
    });

    const replayed = chatRunRegistry.replayEvents(appSessionId, 0);

    // Exactly one `tool_use` survives for the call, and it is the final state
    // (the last progress update), not the preview.
    const toolUses = replayed.filter((event) => event.kind === 'tool_use');
    assert.equal(toolUses.length, 1, 'one tool call replays as one tool_use frame');
    assert.equal(toolUses[0]?.toolId, toolCallId);
    assert.deepEqual(toolUses[0]?.toolInput, { attempt: 18 }, 'the retained frame is the call\'s final state');
    assert.deepEqual(toolUses[0]?.toolName, 'DeferExecuteTool');

    // The terminal result is never folded away: without it the tool row would
    // render Running forever.
    assert.equal(replayed.filter((event) => event.kind === 'tool_result').length, 1);
    assert.equal(replayed.find((event) => event.kind === 'tool_result')?.content, 'call finished');

    // Every non-tool frame is untouched — same kinds, same order, same bytes.
    const replayedNonTool = replayed.filter((event) => event.kind !== 'tool_use');
    assert.deepEqual(replayedNonTool.map((event) => event.kind), nonToolKinds);
    assert.deepEqual(
      replayedNonTool.map((event) => event.content ?? event.status),
      ['planning the call', 'progress prose', 'call finished', 'ready'],
    );

    // The replay is a subsequence of the buffered log: the retained frame keeps
    // its original `seq` and `runId`, so the client's high-water mark does not
    // move backwards.
    assert.equal(toolUses[0]?.seq, 21, 'the final tool_use keeps the seq it was buffered with');
    assert.equal(toolUses[0]?.runId, run.runId);
    const replayedSeqs = replayed.map((event) => event.seq);
    assert.deepEqual(replayedSeqs, [1, 12, 21, 22, 23]);
    assert.equal(Math.max(...(replayedSeqs as number[])), run.lastSeq);
  });
});

test('tool-call folding keeps distinct calls apart and preserves the run cursor semantics', async () => {
  await withIsolatedDatabase(() => {
    const appSessionId = 'app-run-tool-fold-cursor';
    sessionsDb.createAppSession(appSessionId, 'codebuddy', '/workspace/demo');
    const run = chatRunRegistry.startRun({
      appSessionId,
      provider: 'codebuddy',
      providerSessionId: null,
      connection: null,
      userId: null,
    });
    assert.ok(run);
    const send = (frame: Record<string, unknown>) => run.writer.send({
      provider: 'codebuddy',
      sessionId: 'codebuddy-native',
      ...frame,
    });

    // Two different calls to the SAME tool: keyed by `toolId`, they must not
    // merge into one row even though `toolName` matches.
    send({ kind: 'tool_use', id: 'call-a', toolId: 'call-a', toolName: 'DeferExecuteTool', toolInput: { n: 1 } });
    send({ kind: 'tool_use', id: 'call-a', toolId: 'call-a', toolName: 'DeferExecuteTool', toolInput: { n: 2 } });
    send({ kind: 'tool_use', id: 'call-b', toolId: 'call-b', toolName: 'DeferExecuteTool', toolInput: { n: 3 } });
    send({ kind: 'tool_use', id: 'call-b', toolId: 'call-b', toolName: 'DeferExecuteTool', toolInput: { n: 4 } });
    send({ kind: 'tool_result', id: 'call-a', toolId: 'call-a', content: 'a done' });
    send({ kind: 'tool_result', id: 'call-b', toolId: 'call-b', content: 'b done' });

    const folded = chatRunRegistry.replayEvents(appSessionId, 0);
    assert.deepEqual(
      folded.filter((event) => event.kind === 'tool_use').map((event) => [event.toolId, event.toolInput]),
      [['call-a', { n: 2 }], ['call-b', { n: 4 }]],
      'each call folds to its own final state',
    );
    assert.deepEqual(folded.map((event) => event.seq), [2, 4, 5, 6]);

    // A cursor inside one call's progress still replays that call's in-window
    // final state (the upsert the client needs), not nothing.
    const midCall = chatRunRegistry.replayEvents(appSessionId, 3);
    assert.deepEqual(
      midCall.map((event) => [event.kind, event.seq]),
      [['tool_use', 4], ['tool_result', 5], ['tool_result', 6]],
    );

    // A cursor recorded against a different run ignores `afterSeq` — the folded
    // window is then the whole buffer, exactly as the unfolded rule replayed it.
    const staleRun = chatRunRegistry.replayEvents(appSessionId, 5, 'some-other-run');
    assert.deepEqual(staleRun.map((event) => event.seq), [2, 4, 5, 6]);
  });
});

test('attachConnection adds a socket without cutting off the ones already watching', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-5', 'opencode', '/workspace/demo');
    const firstConnection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-5',
      provider: 'opencode',
      providerSessionId: null,
      connection: firstConnection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'before' });

    // A second tab on the same session subscribes mid-run.
    const secondConnection = new FakeConnection();
    assert.equal(chatRunRegistry.attachConnection('app-run-5', secondConnection), true);
    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'after' });

    assert.deepEqual(firstConnection.frames.map((frame) => frame.content), ['before', 'after']);
    assert.deepEqual(secondConnection.frames.map((frame) => frame.content), ['after']);
  });
});

test('a refreshed tab stops receiving once its old socket is closed', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-5b', 'opencode', '/workspace/demo');
    const staleConnection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-5b',
      provider: 'opencode',
      providerSessionId: null,
      connection: staleConnection,
      userId: null,
    });
    assert.ok(run);

    // The page reloads: the original socket closes and the fresh one subscribes.
    staleConnection.readyState = 3;
    const reloadedConnection = new FakeConnection();
    assert.equal(chatRunRegistry.attachConnection('app-run-5b', reloadedConnection), true);

    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'after' });
    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'later' });

    assert.deepEqual(staleConnection.frames, []);
    assert.deepEqual(reloadedConnection.frames.map((frame) => frame.content), ['after', 'later']);
  });
});

test('startRun rejects a second concurrent run for the same session', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-6', 'opencode', '/workspace/demo');
    const connection = new FakeConnection();
    const first = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(first);

    const second = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.equal(second, null);

    // After the run finishes a new one is allowed again.
    chatRunRegistry.completeRun('app-run-6', { exitCode: 0 });
    const third = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(third);
  });
});

/**
 * Two turns of the same session, each with its own per-run `seq` space: run 1
 * streams five frames and completes, run 2 streams three. Returns both runs so
 * a case can replay against either one's identity.
 */
function seedTwoRuns(sessionId: string): {
  firstRun: NonNullable<ReturnType<typeof chatRunRegistry.startRun>>;
  secondRun: NonNullable<ReturnType<typeof chatRunRegistry.startRun>>;
} {
  const firstRun = chatRunRegistry.startRun({
    appSessionId: sessionId,
    provider: 'claude',
    providerSessionId: null,
    connection: null,
    userId: null,
  });
  assert.ok(firstRun);
  for (let i = 1; i <= 5; i += 1) {
    firstRun.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'native', content: `run1-${i}` });
  }
  firstRun.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'native', exitCode: 0 });

  const secondRun = chatRunRegistry.startRun({
    appSessionId: sessionId,
    provider: 'claude',
    providerSessionId: null,
    connection: null,
    userId: null,
  });
  assert.ok(secondRun);
  for (let i = 1; i <= 3; i += 1) {
    secondRun.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'native', content: `run2-${i}` });
  }

  return { firstRun, secondRun };
}

test('a cursor recorded against an earlier run replays the current run from its start', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-replay', 'claude', '/workspace/demo');
    const { firstRun, secondRun } = seedTwoRuns('app-run-replay');

    // The client's cursor is the high-water mark of run 1 (seq 5), which says
    // nothing about run 2 — whose own numbering started over at 1. Carrying it
    // over would suppress exactly the frames the client missed.
    const staleCursor = chatRunRegistry.replayEvents('app-run-replay', 5, firstRun.runId);
    assert.deepEqual(staleCursor.map((event) => event.seq), [1, 2, 3]);
    assert.deepEqual(staleCursor.map((event) => event.content), ['run2-1', 'run2-2', 'run2-3']);

    // A cursor recorded against the run actually in flight keeps the plain
    // `seq > lastSeq` rule.
    const currentCursor = chatRunRegistry.replayEvents('app-run-replay', 1, secondRun.runId);
    assert.deepEqual(currentCursor.map((event) => event.seq), [2, 3]);

    // No `runId` at all is an older client: behavior is unchanged, so a stale
    // seq of 5 replays nothing from run 2.
    assert.deepEqual(chatRunRegistry.replayEvents('app-run-replay', 5), []);
    assert.deepEqual(
      chatRunRegistry.replayEvents('app-run-replay', 0).map((event) => event.seq),
      [1, 2, 3],
    );
  });
});

test('every live frame of a run carries that run\'s id, complete included', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-identity', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-identity',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);
    assert.equal(typeof run.runId, 'string');
    assert.ok(run.runId.length > 0);

    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'native', content: 'a' });
    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'native', content: 'b' });
    run.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'native', exitCode: 0 });

    assert.equal(connection.frames.length, 3);
    // The terminal `complete` is stamped like every other frame, which is what
    // lets a client reconcile its cursor at the end of a turn.
    assert.deepEqual(connection.frames.map((frame) => frame.kind), ['stream_delta', 'text', 'complete']);
    assert.deepEqual(
      connection.frames.map((frame) => frame.runId),
      [run.runId, run.runId, run.runId],
    );

    // The session's next turn is a different run, hence a different identity.
    const nextRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-identity',
      provider: 'claude',
      providerSessionId: null,
      connection: null,
      userId: null,
    });
    assert.ok(nextRun);
    assert.notEqual(nextRun.runId, run.runId);
  });
});

test('chat.subscribe names the current run in the ack and replays from a stale run\'s first frame', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('app-run-sub', 'claude', '/workspace/demo');
    const { firstRun, secondRun } = seedTwoRuns('app-run-sub');

    const socket = createFakeSocket();
    handleChatConnection(
      socket as never,
      { user: { id: 1 } } as never,
      {
        runtime: { getPendingApprovalsForSession: () => [] } as never,
        sessionHostManager: { attachViewer: () => {} } as never,
      },
    );
    const handleMessage = socket.listeners('message')[0] as (raw: string) => Promise<void>;
    const subscribe = async (target: Record<string, unknown>) => {
      socket.frames = [];
      await handleMessage(JSON.stringify({ type: 'chat.subscribe', sessions: [target] }));
    };

    // A cursor carried over from the run before this one: the ack names run 2,
    // and the replay starts at run 2's first frame rather than honoring seq 5.
    await subscribe({ sessionId: 'app-run-sub', lastSeq: 5, runId: firstRun.runId });
    const staleAck = socket.frames.find((frame) => frame.kind === 'chat_subscribed');
    assert.equal(staleAck?.runId, secondRun.runId);
    assert.deepEqual(
      socket.frames.filter((frame) => frame.kind === 'stream_delta').map((frame) => frame.seq),
      [1, 2, 3],
    );

    // The run the cursor belongs to: plain `seq > lastSeq`.
    await subscribe({ sessionId: 'app-run-sub', lastSeq: 1, runId: secondRun.runId });
    const currentAck = socket.frames.find((frame) => frame.kind === 'chat_subscribed');
    assert.equal(currentAck?.runId, secondRun.runId);
    assert.deepEqual(
      socket.frames.filter((frame) => frame.kind === 'stream_delta').map((frame) => frame.seq),
      [2, 3],
    );

    // An older client omits `runId`: unchanged behavior, so a stale seq of 5
    // still replays nothing.
    await subscribe({ sessionId: 'app-run-sub', lastSeq: 5 });
    assert.deepEqual(socket.frames.filter((frame) => frame.kind === 'stream_delta'), []);
  });
});

/**
 * The attach/ack/replay overlap, as a contract rather than a characterization.
 *
 * `chat.subscribe` attaches the live socket and replays the buffered run log.
 * A frame produced while the ack is going out is exactly the ambiguous case:
 * the client is subscribing, so it must receive that frame, but only once. The
 * handler snapshots the replay window before it attaches the socket, so the
 * frame is replayed (in seq order) instead of being forwarded live and then
 * replayed. The frames on either side pin that the fix does not drop or reorder
 * anything: two buffered frames precede the overlap, one live frame follows it.
 */
test('a frame in the attach/ack/replay overlap is delivered exactly once, in order', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('app-subscribe-race', 'agy', '/workspace/demo');
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-subscribe-race',
      provider: 'agy',
      providerSessionId: 'agy-session',
      connection: null,
      userId: 'user-1',
    });
    assert.ok(run);

    const sendDelta = (content: string) => run.writer.send({
      kind: 'stream_delta',
      provider: 'agy',
      sessionId: 'agy-session',
      content,
      blockKey: 'turn-1:0',
    });

    // Buffered before the subscribe: nobody is watching, so these exist only on
    // the replay path.
    sendDelta('before-1');
    sendDelta('before-2');

    const socket = createFakeSocket();
    const rawSend = socket.send;
    let injected = false;
    socket.send = (data: string) => {
      rawSend(data);
      const frame = JSON.parse(data) as Record<string, unknown>;
      // The handler sends the ack, then reads the replay buffer. A frame
      // produced in that window used to reach the socket twice: once live
      // (the socket was already attached) and once in replay.
      if (frame.kind === 'chat_subscribed' && !injected) {
        injected = true;
        sendDelta('overlap');
      }
    };

    handleChatConnection(
      socket as never,
      { user: { id: 1 } } as never,
      {
        runtime: { getPendingApprovalsForSession: () => [] } as never,
        sessionHostManager: { attachViewer: () => {} } as never,
      },
    );
    const handleMessage = socket.listeners('message')[0] as (raw: string) => Promise<void>;
    await handleMessage(JSON.stringify({
      type: 'chat.subscribe',
      sessions: [{ sessionId: 'app-subscribe-race', lastSeq: 0, runId: run.runId }],
    }));

    // Produced after the replay loop: this one belongs to the live path.
    sendDelta('after');

    const deltas = socket.frames.filter((frame) => frame.kind === 'stream_delta');
    assert.deepEqual(
      deltas.map((frame) => frame.content),
      ['before-1', 'before-2', 'overlap', 'after'],
      'the overlap frame lands once, between its buffered neighbours and the live tail',
    );
    assert.deepEqual(
      deltas.map((frame) => frame.seq),
      [1, 2, 3, 4],
      'delivery preserves seq order and no logical frame is lost',
    );
    // The contract stated directly: one copy per (runId, seq).
    const identities = deltas.map((frame) => `${String(frame.runId)}:${String(frame.seq)}`);
    assert.equal(
      identities.length,
      new Set(identities).size,
      'no logical frame is delivered twice',
    );
  });
});


test('a late provider id from the pre-edit host cannot rewrite the binding', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('app-late-binding', 'codex', '/workspace/demo');
    sessionsDb.assignProviderSessionId('app-late-binding', 'thread-old');
    // The edit already moved the session onto the fork and retired the thread.
    sessionBindingService.replaceBinding({
      sessionId: 'app-late-binding',
      providerSessionId: 'thread-new',
      jsonlPath: '/workspace/rollout-thread-new.jsonl',
    });

    const connection = new FakeConnection();
    connectedClients.add(connection as never);
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-late-binding',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    // The old host announces the thread the edit retired. This is the real
    // discovery entry: the writer turns `session_created` into the registry's
    // guarded binding write.
    run.writer.send({
      kind: 'session_created',
      provider: 'codex',
      sessionId: 'thread-old',
      newSessionId: 'thread-old',
    });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const row = sessionsDb.getSessionById('app-late-binding');
    assert.equal(row?.provider_session_id, 'thread-new', 'the retired thread must not become the binding again');
    assert.equal(row?.jsonl_path, '/workspace/rollout-thread-new.jsonl');
    assert.equal(sessionsDb.isProviderSessionSuperseded('thread-old', 'codex'), true);
    assert.equal(
      connection.frames.filter((frame) => frame.kind === 'session_upserted').length,
      0,
      'a rejected write must not be broadcast as a success',
    );
    // The run's own field follows what it announced; only the stored binding
    // is guarded, which is what the next disconnected/reopened read uses.
    assert.equal(run.providerSessionId, 'thread-old');

    // A stale, non-retired id is rejected for the other reason: this run did
    // not start on the binding the row currently claims.
    run.writer.send({
      kind: 'session_created',
      provider: 'codex',
      sessionId: 'thread-late',
      newSessionId: 'thread-late',
    });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    assert.equal(sessionsDb.getSessionById('app-late-binding')?.provider_session_id, 'thread-new');
    assert.equal(
      connection.frames.filter((frame) => frame.kind === 'session_upserted').length,
      0,
    );
  });
});
