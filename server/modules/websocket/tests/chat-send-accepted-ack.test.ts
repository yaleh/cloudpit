/**
 * Criterion for the correlated send acknowledgement.
 *
 * A send used to be "acknowledged" by any frame the session emitted — a
 * heartbeat, a subscribe ack, another tab's upsert — with a 5s deadline. That
 * made a refused send look delivered whenever any such frame arrived before the
 * `protocol_error`, and a genuinely accepted send look failed whenever the model
 * took longer than the deadline to say anything. This criterion pins the
 * replacement: the server answers an accepted `chat.send` / `chat.edit-send`
 * with exactly one `chat.send.accepted` carrying the client's own
 * `deliveryId`, answers a refusal with a `protocol_error` carrying the same id,
 * and neither frame ever reaches another socket.
 *
 * Every reading is taken through the real `handleChatConnection` dispatcher
 * against a fake provider runtime whose run the test holds and releases by hand;
 * "registered" is therefore an observable state, not a sleep. The broadcast arm
 * is a falsifier: an accepting frame fanned out to connected sockets lands on
 * the eavesdrop socket and reds the zero-frames reading.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { handleChatConnection } from '@/modules/websocket/services/dispatch/chat-websocket.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/dispatch/chat-run-registry.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

const SESSION_ID = 'accepted-ack-session';

type Frame = Record<string, unknown>;

type FakeSocket = EventEmitter & {
  readyState: number;
  frames: Frame[];
  send: (data: string) => void;
};

function createFakeSocket(): FakeSocket {
  const socket = new EventEmitter() as FakeSocket;
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Frame);
  return socket;
}

type MessageHandler = (rawMessage: unknown) => Promise<void>;

type RunCall = { provider: string; command: string; options: Record<string, unknown> };

/** The transcript `chat.edit-send` anchors into: two turns, the second replaceable. */
const TRANSCRIPT_ROWS = [
  {
    type: 'user', uuid: 'aack-u1', parentUuid: null, sessionId: SESSION_ID,
    timestamp: '2026-08-23T10:00:00.000Z',
    message: { role: 'user', content: [{ type: 'text', text: 'first' }] },
  },
  {
    type: 'assistant', uuid: 'aack-a1', parentUuid: 'aack-u1', sessionId: SESSION_ID,
    timestamp: '2026-08-23T10:00:01.000Z',
    message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'reply' }] },
  },
  {
    type: 'user', uuid: 'aack-u2', parentUuid: 'aack-a1', sessionId: SESSION_ID,
    timestamp: '2026-08-23T10:00:02.000Z',
    message: { role: 'user', content: [{ type: 'text', text: 'second' }] },
  },
];

/** The host-manager seam the edit preparation touches; nothing here is resident. */
function createNoopHostManager() {
  return {
    async closeHostForEditAndWait(): Promise<{ found: boolean }> {
      return { found: false };
    },
    attachViewer(): void {
      // No subscribe path runs in this criterion.
    },
  };
}

async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Boots the gateway against an isolated database and one session.
 *
 * `holdRun` parks the fake provider so "a run is in flight" can be read while a
 * second send arrives; `release` lets it finish. The fake host manager keeps the
 * edit preparation on this file's seam.
 */
async function withHarness(
  run: (context: {
    socket: FakeSocket;
    eavesdrop: FakeSocket;
    sendFrame: (frame: Frame) => Promise<void>;
    runs: RunCall[];
    release: () => void;
  }) => Promise<void>,
  options: { withTranscript?: boolean; eavesdrop?: boolean; holdRun?: boolean } = {},
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'chat-send-accepted-ack-'));
  let releaseRun: () => void = () => undefined;
  let holdRun: Promise<void> | null = null;
  if (options.holdRun) {
    holdRun = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
  }

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  const socket = createFakeSocket();
  const eavesdrop = createFakeSocket();
  const runs: RunCall[] = [];

  try {
    const now = new Date().toISOString();
    const transcriptPath = options.withTranscript
      ? path.join(tempDirectory, `${SESSION_ID}.jsonl`)
      : null;
    if (transcriptPath) {
      await writeFile(
        transcriptPath,
        `${TRANSCRIPT_ROWS.map((row) => JSON.stringify(row)).join('\n')}\n`,
        'utf8',
      );
    }
    sessionsDb.createSession(SESSION_ID, 'claude', tempDirectory, 'Accepted ack session', now, now, transcriptPath);

    const dependencies = {
      runtime: {
        hasRuntime: () => true,
        run: async (provider: string, command: string, runtimeOptions: Record<string, unknown>) => {
          runs.push({ provider, command, options: runtimeOptions });
          if (holdRun) {
            await holdRun;
          }
        },
        getPendingApprovalsForSession: () => [],
      } as never,
      sessionHostManager: createNoopHostManager() as never,
    };

    handleChatConnection(socket as never, { user: { id: 1 } } as never, dependencies);
    if (options.eavesdrop) {
      // Connected through the same dispatcher, but never subscribed and never
      // dropped from `connectedClients`: any answer that is broadcast rather
      // than addressed to the requesting socket lands here.
      handleChatConnection(eavesdrop as never, { user: { id: 1 } } as never, dependencies);
    }

    const handleMessage = socket.listeners('message')[0] as MessageHandler;
    const sendFrame = async (frame: Frame): Promise<void> => {
      await handleMessage(JSON.stringify(frame));
    };

    await run({
      socket,
      eavesdrop,
      sendFrame,
      runs,
      release: () => releaseRun(),
    });
  } finally {
    releaseRun();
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

const acceptedFrames = (socket: FakeSocket): Frame[] =>
  socket.frames.filter((frame) => frame.kind === 'chat.send.accepted');
const protocolErrors = (socket: FakeSocket): Frame[] =>
  socket.frames.filter((frame) => frame.kind === 'protocol_error');

test('an accepted chat.send is answered by exactly one accepted frame carrying its deliveryId', async () => {
  await withHarness(async ({ socket, sendFrame }) => {
    await sendFrame({
      type: 'chat.send',
      sessionId: SESSION_ID,
      deliveryId: 'send-d-1',
      content: 'hello',
    });

    const accepted = acceptedFrames(socket);
    assert.equal(accepted.length, 1, `exactly one accepting frame (kind counts: ${socket.frames.map((f) => f.kind).join(',')})`);
    assert.equal(accepted[0].deliveryId, 'send-d-1', 'the accepting frame carries the client delivery id');
    assert.equal(accepted[0].sessionId, SESSION_ID, 'the accepting frame names the session');
    assert.equal(typeof accepted[0].runId, 'string', 'the accepting frame names the registered run');
    assert.equal(protocolErrors(socket).length, 0, 'an accepted send is never refused');
  });
});

test('a send without a correlation id keeps the pre-correlation frame stream', async () => {
  await withHarness(async ({ socket, sendFrame }) => {
    await sendFrame({ type: 'chat.send', sessionId: SESSION_ID, content: 'old client' });

    assert.equal(acceptedFrames(socket).length, 0, 'no id, nothing to correlate, no accepting frame');
    assert.equal(protocolErrors(socket).length, 0);
  });
});

test('a refused send yields zero accepting frames and one protocol_error with the same deliveryId', async () => {
  await withHarness(async ({ socket, sendFrame, release }) => {
    const first = sendFrame({
      type: 'chat.send',
      sessionId: SESSION_ID,
      deliveryId: 'send-first',
      content: 'first',
    });
    await waitFor(
      () => acceptedFrames(socket).some((frame) => frame.deliveryId === 'send-first'),
      'the first send to be accepted',
    );

    await sendFrame({
      type: 'chat.send',
      sessionId: SESSION_ID,
      deliveryId: 'send-second',
      content: 'second while busy',
    });

    const refused = protocolErrors(socket);
    assert.equal(refused.length, 1, 'exactly one refusal');
    assert.equal(refused[0].code, 'RUN_IN_PROGRESS');
    assert.equal(refused[0].deliveryId, 'send-second', 'the refusal carries the refused send’s own id');
    assert.equal(
      acceptedFrames(socket).filter((frame) => frame.deliveryId === 'send-second').length,
      0,
      'a refused send is never accepted',
    );
    assert.equal(
      acceptedFrames(socket).filter((frame) => frame.deliveryId === 'send-first').length,
      1,
      'the accepted first send still has its one acceptance',
    );

    release();
    await first;
  }, { holdRun: true });
});

test('the accepting frame reaches only the requesting socket', async () => {
  await withHarness(async ({ socket, eavesdrop, sendFrame }) => {
    await sendFrame({
      type: 'chat.send',
      sessionId: SESSION_ID,
      deliveryId: 'send-addressed',
      content: 'addressed to me only',
    });

    assert.equal(acceptedFrames(socket).length, 1, 'the sender gets its acceptance');
    assert.equal(
      acceptedFrames(eavesdrop).length,
      0,
      'another connected socket never receives an acceptance for a send it did not make',
    );
  }, { eavesdrop: true });
});

test('an accepted chat.edit-send is answered by exactly one accepted frame carrying its deliveryId', async () => {
  await withHarness(async ({ socket, sendFrame, runs }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'aack-u2',
      deliveryId: 'edit-d-1',
      content: 'a better second prompt',
    });

    assert.equal(runs.length, 1, 'the replacement run was dispatched');
    const accepted = acceptedFrames(socket);
    assert.equal(accepted.length, 1, 'exactly one accepting frame for the edit');
    assert.equal(accepted[0].deliveryId, 'edit-d-1');
    assert.equal(accepted[0].sessionId, SESSION_ID);
    assert.equal(typeof accepted[0].runId, 'string');
  }, { withTranscript: true });
});

test('a refused chat.edit-send carries the same deliveryId and sends no acceptance', async () => {
  await withHarness(async ({ socket, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      deliveryId: 'edit-refused',
      content: 'no anchor supplied',
    });

    const refused = protocolErrors(socket);
    assert.equal(refused.length, 1, 'the malformed edit is refused once');
    assert.equal(refused[0].code, 'ANCHOR_REQUIRED');
    assert.equal(refused[0].deliveryId, 'edit-refused', 'the refusal carries the send’s delivery id');
    assert.equal(acceptedFrames(socket).length, 0, 'a refused edit is never accepted');
  }, { withTranscript: true });
});
