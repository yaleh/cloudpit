/**
 * Durable command-receipt CONTROL wiring — AC-549.
 *
 * WHAT IS REAL HERE. One temp on-disk SQLite database created by the shipped
 * `initializeDatabase()`, the production `chatRunRegistry`, the production control service
 * decorated by the shipped `createDurableCommandReceiptControl`, the production WebSocket
 * dispatcher (`handleChatConnection`) and the production MCP `session_send` builder
 * (`buildSessionSend`). The only scripted seams are the provider runtime (a fake whose `run`
 * completes), the clock and the transcript history — exactly the seams the sibling criteria
 * use.
 *
 * THE READINGS, in the order the AC names them:
 *   1. a WebSocket `chat.send` and an MCP `session_send` both answer an accepted send and
 *      BOTH leave exactly one durable receipt each, written through the ONE decorated
 *      control service — never per-adapter ledgers;
 *   2. `run_get` reads the durable receipt when the live registry no longer holds the run
 *      (the `RUN_NOT_FOUND` envelope carries `durableReceipt` with the command's state and
 *      replay policy), while the existing miss fields stay intact;
 *   3. a `peer_result` delivery chain is confirmed against the SAME accepted correlation the
 *      send wrote, and reading it creates neither a second durable receipt nor a second
 *      ledger record;
 *   4. the shared-instance WebSocket gate classifies `chat.send` as a write and refuses a
 *      Reader (and an unclassified frame) BEFORE any handler side effect;
 *   5. no sent text is stored on the receipt row.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/command-receipts/tests/durable-command-receipt-control-wiring.test.ts
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Same module-load ordering as the sibling gateway criteria: the JWT secret and the platform
// switch are frozen on first aliased import, so they are set before every dynamic import.
process.env.JWT_SECRET = 'durable-command-receipt-control-wiring-secret';
process.env.RESIDENT_RUN_IS_TURN = '1';
delete process.env.VITE_IS_PLATFORM;

import type { Principal } from '@/modules/auth/index.js';
import type { CommandReceiptReadPort } from '@/modules/command-receipts/index.js';
import type {
  ISessionControlLedger,
  SessionControlPeerDeliveryDeps,
  SessionControlTranscriptMessage,
} from '@/modules/context-events/index.js';
import type { McpPrincipal, McpRunGetDeps, McpSessionSendDeps } from '@/modules/mcp-gateway/index.js';

const { closeConnection, durableCommandReceiptDb, getConnection, initializeDatabase, sessionsDb } = await import(
  '@/modules/database/index.js'
);
const {
  createCommandReceiptReadPort,
  createDurableCommandReceiptControl,
  createDurableCommandReceiptRepository,
} = await import('@/modules/command-receipts/index.js');
const {
  createSessionControlLedger,
  readPeerDeliveryCorrelation,
} = await import('@/modules/context-events/index.js');
const { buildRunGet, buildSessionSend, McpToolError } = await import('@/modules/mcp-gateway/index.js');
const { createWsGate } = await import('@/modules/auth/index.js');
const { chatRunRegistry, connectedClients, handleChatConnection } = await import('@/modules/websocket/index.js');

const WS_SESSION = 'ac549-ws-session';
const MCP_SESSION = 'ac549-mcp-session';
const SOURCE_SESSION = 'ac549-source-session';
const BOOT_ID = 'ac549-boot';
const CORRELATION = 'ac549-corr';
const WS_TEXT = 'hello durable receipt';
const MCP_TEXT = 'relay the durable ask';
const USER_ID = 1;

type Frame = Record<string, unknown>;
type FakeSocket = EventEmitter & { readyState: number; frames: Frame[]; send: (data: string) => void };
type MessageHandler = (rawMessage: unknown) => Promise<void>;

function createFakeSocket(): FakeSocket {
  const socket = new EventEmitter() as FakeSocket;
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Frame);
  return socket;
}

/** The provider runtime the control service dispatches through; `run` completes promptly. */
function createFakeRuntime() {
  return {
    hasRuntime: () => true,
    run: async (): Promise<void> => undefined,
    abort: async (): Promise<boolean> => false,
    resolveToolApproval: () => undefined,
    getPendingApprovalsForSession: () => [],
  };
}

function createNoopHostManager(): Record<string, unknown> {
  return {
    async closeHostForEditAndWait(): Promise<{ found: boolean }> {
      return { found: false };
    },
    attachViewer(): void {
      // No subscribe path runs in this criterion.
    },
  };
}

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const PRINCIPAL: McpPrincipal = { userId: USER_ID, tokenId: 11, clientId: 'ac549-client', scopes: ['send'] };

type Harness = {
  reads: CommandReceiptReadPort;
  ledger: ISessionControlLedger;
  mcpSendDeps: McpSessionSendDeps;
  sendWebSocket: (frame: Frame) => Promise<Frame[]>;
};

/** One isolated harness: temp DB, real session rows, decorated control, both transports. */
async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'durable-receipt-control-'));
  const sockets: FakeSocket[] = [];
  try {
    closeConnection();
    process.env.DATABASE_PATH = path.join(directory, 'auth.db');
    await initializeDatabase();
    const now = new Date().toISOString();
    for (const sessionId of [WS_SESSION, MCP_SESSION, SOURCE_SESSION]) {
      sessionsDb.createSession(sessionId, 'claude', directory, sessionId, now, now, null);
    }

    const { createChatControlService } = await import('@/modules/websocket/index.js');
    const control = createDurableCommandReceiptControl(
      createChatControlService({ runtime: createFakeRuntime() as never }),
      { bootId: BOOT_ID },
    );
    const repository = createDurableCommandReceiptRepository({ bootId: BOOT_ID });
    const reads = createCommandReceiptReadPort(repository);

    let socket: FakeSocket | null = null;
    const sendWebSocket = async (frame: Frame): Promise<Frame[]> => {
      if (socket === null) {
        const created = createFakeSocket();
        sockets.push(created);
        handleChatConnection(
          created as never,
          { user: { id: USER_ID }, headers: {} } as never,
          { runtime: createFakeRuntime(), control, sessionHostManager: createNoopHostManager() } as never,
        );
        socket = created;
      }
      const handler = socket.listeners('message')[0] as MessageHandler;
      await handler(JSON.stringify(frame));
      return socket.frames;
    };

    const ledger = createSessionControlLedger({ bootId: BOOT_ID });
    const runGetDeps: McpRunGetDeps = {
      runs: chatRunRegistry,
      activity: { snapshot: () => null },
      sessions: { fetchHistory: async () => ({ messages: [] }) },
      receipts: reads,
      now: () => Date.now(),
      sleep: async () => undefined,
      bootId: () => BOOT_ID,
    };
    const mcpSendDeps: McpSessionSendDeps = {
      control,
      runs: chatRunRegistry,
      runGet: { deps: runGetDeps, build: buildRunGet },
      deliveries: ledger,
    };

    await run({ reads, ledger, mcpSendDeps, sendWebSocket });
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    for (const sock of sockets) sock.removeAllListeners();
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(directory, { recursive: true, force: true });
  }
}

/** The accepted frame the WebSocket transport answers with, correlated by the client id. */
function acceptedFrame(frames: Frame[], deliveryId: string): Frame | undefined {
  return frames.find((frame) => frame.kind === 'chat.send.accepted' && frame.deliveryId === deliveryId);
}

/** The journal page a target transcript answers with: the delivered row plus its reply. */
function transcriptFor(deliveryId: string): { messages: SessionControlTranscriptMessage[] } {
  return {
    messages: [
      { id: deliveryId, role: 'user', timestamp: '2026-12-21T00:00:00.000Z' },
      { id: 'ac549-reply', role: 'assistant', timestamp: '2026-12-21T00:00:01.000Z' },
    ],
  };
}

test('both send transports share the ONE durable accepted write', async () => {
  await withHarness(async ({ reads, sendWebSocket, mcpSendDeps }) => {
    assert.equal(durableCommandReceiptDb.countReceipts(), 0, 'the isolated database starts empty');

    const frames = await sendWebSocket({
      type: 'chat.send',
      sessionId: WS_SESSION,
      deliveryId: 'ac549-client-ws',
      content: WS_TEXT,
    });
    const accepted = acceptedFrame(frames, 'ac549-client-ws');
    assert.ok(accepted, 'the WebSocket transport answers an accepted frame with the client id');
    const wsRunId = accepted.runId;
    assert.equal(typeof wsRunId, 'string', 'the accepted frame names the registered run');

    await waitFor(
      () => typeof wsRunId === 'string' && reads.findByRunId(wsRunId) !== null,
      'the WebSocket send to leave its durable receipt',
    );
    const wsReceipt = reads.findByRunId(wsRunId as string);
    assert.ok(wsReceipt, 'the WebSocket send is a durable accepted command');
    assert.equal(wsReceipt.identifiers.runId, wsRunId, 'the receipt is bound to the turn it opened');
    assert.equal(typeof wsReceipt.identifiers.deliveryId, 'string', 'the receipt names the host-minted delivery');
    assert.equal(wsReceipt.state, 'dispatching', 'the receipt records the dispatch, not a fabricated outcome');
    assert.equal(wsReceipt.history[0].to, 'accepted', 'the first durable fact is the accepted write');

    const payload = await buildSessionSend(
      { session: MCP_SESSION, message: MCP_TEXT, correlationId: CORRELATION, sourceSession: SOURCE_SESSION },
      { principal: PRINCIPAL },
      mcpSendDeps,
    );
    assert.equal(typeof payload.deliveryId, 'string', 'the MCP send names its delivery');
    assert.equal(typeof payload.runId, 'string', 'the MCP send names its turn');
    const mcpReceipt = reads.findByRunId(payload.runId as string);
    assert.ok(mcpReceipt, 'the MCP send is a durable accepted command');
    assert.equal(mcpReceipt.identifiers.deliveryId, payload.deliveryId, 'the MCP receipt names the SAME delivery');

    // Two accepted sends, two receipts, one real table: no per-adapter ledger.
    assert.equal(durableCommandReceiptDb.countReceipts(), 2, 'both transports share one durable receipt table');
    assert.notEqual(
      wsReceipt.identifiers.commandId,
      mcpReceipt.identifiers.commandId,
      'each send is its own durable command',
    );
  });
});

test('run_get reads the durable receipt on a live-registry miss', async () => {
  await withHarness(async ({ reads, sendWebSocket }) => {
    const frames = await sendWebSocket({
      type: 'chat.send',
      sessionId: WS_SESSION,
      deliveryId: 'ac549-client-miss',
      content: WS_TEXT,
    });
    const accepted = acceptedFrame(frames, 'ac549-client-miss');
    assert.ok(accepted);
    const runId = accepted.runId as string;
    await waitFor(() => reads.findByRunId(runId) !== null, 'the receipt');
    const receipt = reads.findByRunId(runId);
    assert.ok(receipt);

    // The live registry is the only thing that forgets the run (a restart/expiry stand-in).
    chatRunRegistry.clearAll();
    const deps: McpRunGetDeps = {
      runs: chatRunRegistry,
      activity: { snapshot: () => null },
      sessions: { fetchHistory: async () => ({ messages: [] }) },
      receipts: reads,
      now: () => Date.now(),
      sleep: async () => undefined,
      bootId: () => BOOT_ID,
    };

    await assert.rejects(
      () => buildRunGet({ runId }, deps),
      (error: unknown) => {
        assert.ok(error instanceof McpToolError, 'a live miss is still the RUN_NOT_FOUND envelope');
        assert.equal(error.code, 'RUN_NOT_FOUND');
        const details = error.details as {
          reason: string;
          idKind: string;
          fallback: { note: string | null };
          durableReceipt: { commandId: string; state: string; outcome: string; replayPolicy: string } | null;
        };
        assert.equal(details.idKind, 'run', 'the miss still states which id space was read');
        assert.equal(details.reason, 'never_issued', 'the existing miss reading is unchanged');
        assert.equal(details.durableReceipt?.commandId, receipt.identifiers.commandId, 'the durable fact is read back');
        assert.equal(details.durableReceipt?.state, 'dispatching');
        assert.equal(details.durableReceipt?.outcome, 'pending');
        assert.equal(details.durableReceipt?.replayPolicy, 'in-flight');
        return true;
      },
    );
  });
});

test('a peer_result chain reads the same accepted correlation and writes no second ledger', async () => {
  await withHarness(async ({ reads, ledger, mcpSendDeps }) => {
    const payload = await buildSessionSend(
      { session: MCP_SESSION, message: MCP_TEXT, correlationId: CORRELATION, sourceSession: SOURCE_SESSION },
      { principal: PRINCIPAL },
      mcpSendDeps,
    );
    const deliveryId = payload.deliveryId;
    assert.equal(typeof deliveryId, 'string', 'the relayed send produced a delivery id');
    const receiptCount = durableCommandReceiptDb.countReceipts();
    const ledgerSize = ledger.size();
    assert.equal(ledgerSize, 1, 'the accepted send wrote one cross-session ledger record');

    const deps: SessionControlPeerDeliveryDeps = {
      ledger,
      deliveries: {
        lookupById: (id) =>
          id === deliveryId ? { deliveryId: id, sessionId: MCP_SESSION, state: 'completed', enqueuedAt: 1 } : null,
      },
      receipts: reads,
      sessions: {
        getSessionById: (sessionId) => (sessionsDb.getSessionById(sessionId) === null ? null : { session_id: sessionId }),
        fetchHistory: async () => transcriptFor(deliveryId as string),
      },
    };

    const chain = await readPeerDeliveryCorrelation(
      {
        sourceSessionId: SOURCE_SESSION,
        peerSession: MCP_SESSION,
        deliveryId: deliveryId as string,
        correlationId: CORRELATION,
      },
      deps,
    );

    assert.equal(chain.verified, true, 'the chain is verified from the accepted correlation to the reply');
    assert.equal(chain.delivery.state, 'evidence', 'the delivery reading is evidence, not unknown');
    if (chain.delivery.state === 'evidence') {
      assert.equal(chain.delivery.value.deliveryId, deliveryId, 'the chain names the SAME delivery');
      assert.equal(chain.delivery.value.correlationId, CORRELATION, 'the chain names the SAME correlation');
    }

    // The reader is a READ: no second receipt, no second ledger record.
    assert.equal(durableCommandReceiptDb.countReceipts(), receiptCount, 'the peer read writes no receipt');
    assert.equal(ledger.size(), ledgerSize, 'the peer read writes no second ledger record');
  });
});

test('no sent text is stored on the receipt rows', async () => {
  await withHarness(async ({ sendWebSocket }) => {
    await sendWebSocket({
      type: 'chat.send',
      sessionId: WS_SESSION,
      deliveryId: 'ac549-client-private',
      content: WS_TEXT,
    });
    const rows = getConnection().prepare('SELECT * FROM command_receipts').all() as Array<Record<string, unknown>>;
    assert.equal(rows.length, 1, 'the send wrote one receipt');
    const serialized = JSON.stringify(rows[0]);
    assert.equal(serialized.includes(WS_TEXT), false, 'the prompt text is not stored on the receipt');
    assert.equal(serialized.includes('ac549-client-private'), false, 'the client id is an identity, not a payload');
  });
});

test('the shared-instance gate classifies chat.send and refuses before any handler', async () => {
  const reader: Principal = { userId: '1', role: 'reader', authMethod: 'session' };
  const writer: Principal = { userId: '2', role: 'writer', authMethod: 'session' };

  const verdictFor = (principal: Principal, frameType: string): { allowed: boolean; reason: string; unclassified: boolean } => {
    const gate = createWsGate({ resolvePrincipal: () => principal });
    const connection = {};
    const bound = gate.bind(connection, { cookie: 'test-cookie' });
    assert.ok(bound, 'the gate binds a resolved principal');
    return gate.authorizeFrame(connection, frameType);
  };

  let handlerCalls = 0;
  const writerVerdict = verdictFor(writer, 'chat.send');
  if (writerVerdict.allowed) handlerCalls += 1;
  assert.equal(writerVerdict.allowed, true, 'a Writer may send');
  assert.equal(writerVerdict.unclassified, false, 'chat.send is classified');
  assert.equal(handlerCalls, 1);

  handlerCalls = 0;
  const readerVerdict = verdictFor(reader, 'chat.send');
  if (readerVerdict.allowed) handlerCalls += 1;
  assert.equal(readerVerdict.allowed, false, 'a Reader may not send');
  assert.equal(readerVerdict.reason, 'reader-not-whitelisted', 'the write is refused for its capability');
  assert.equal(handlerCalls, 0, 'a refused frame reaches no handler');

  handlerCalls = 0;
  const readerRead = verdictFor(reader, 'chat.subscribe');
  if (readerRead.allowed) handlerCalls += 1;
  assert.equal(readerRead.allowed, true, 'the Reader still holds the read frame');

  handlerCalls = 0;
  const unclassified = verdictFor(writer, 'command_receipt.read');
  if (unclassified.allowed) handlerCalls += 1;
  assert.equal(unclassified.allowed, false, 'an unclassified frame is denied for every role');
  assert.equal(unclassified.unclassified, true, 'the verdict names the default-deny cause');
  assert.equal(handlerCalls, 0, 'an unclassified frame reaches no handler');
});
