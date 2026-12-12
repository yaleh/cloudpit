/**
 * Criterion for a Codex address that is actually deliverable (gap-unified-session-address-surface).
 *
 * A Codex thread id is NOT an address just because `thread/resume` answers: a
 * rollout on disk has no listener. This file drives two independent Codex
 * client/session seats over a protocol-level app-server fixture and proves the
 * only reading that makes the address publishable:
 *
 *   sender copies the address → the bridge queues a unique marker into the
 *   receiver's hosted thread → that thread starts the queued turn → the marker
 *   is replayable from Cloudpit's own session transcript.
 *
 * The negative arms cover the ways a copied string could lie: an unknown
 * thread, a thread on another app-server, a closed host, and a private
 * app-server that never negotiated the queue API. The ownership check is also
 * exercised as a named mutation: with a permissive reader the foreign-thread arm
 * flips to available, which is exactly what removing the check would do.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import {
  CodexAppServerConnection,
  type CodexAppServerTransport,
} from '@/modules/providers/list/codex/app-server/codex-app-server.connection.js';
import {
  createCodexSessionAddressStrategy,
  type CodexAddressDeliverabilityReader,
} from '@/modules/providers/list/codex/codex.provider.js';
import { CodexHostDriver } from '@/modules/providers/list/codex/host/codex-host-driver.provider.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostTurnInput,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionAddressContext,
  SessionBinding,
} from '@/shared/types.js';

const SENDER_APP = 'codex-address-sender';
const RECEIVER_APP = 'codex-address-receiver';
const RECEIVER_THREAD = 'thread-receiver-1';
const OTHER_THREAD = 'thread-other-app-server';
const MARKER = 'MARKER-from-sender-7f3a9c';

// --------------------------- fixture ---------------------------

type Call = { method: string; params: Record<string, unknown> };

type QueuedSubmission = { id: string; clientUserMessageId: string; text: string };

/**
 * One app-server process over the same JSON-RPC surface the driver speaks.
 *
 * Each instance owns its thread namespace, so two instances are two daemons:
 * a thread id present on one is unknown to the other. `autoComplete` lets a leg
 * hold the first turn open so the bridge must use the busy-input queue, and the
 * queue drains on a normal completion exactly as the measured protocol does.
 */
class FakeAppServerTransport implements CodexAppServerTransport {
  readonly pid = 616_161;
  readonly calls: Call[] = [];
  readonly queue: QueuedSubmission[] = [];
  /** The text each turn the process STARTED began with (queued or direct). */
  readonly startedTurnTexts: string[] = [];
  autoComplete = true;
  private messageHandler: ((frame: string) => void) | null = null;
  private alive = true;
  private threadSerial = 0;
  private turnSerial = 0;
  private queueSerial = 0;
  private threadId: string | null = null;
  private activeTurnId: string | null = null;
  private assistantText = '';

  constructor(private readonly threadNamespace: string, private readonly initialThreadId: string | null = null) {}

  write(frame: string): void {
    const message = JSON.parse(frame) as { id?: number | string; method?: string; params?: unknown };
    if (typeof message.method !== 'string') return;
    const params = (message.params ?? {}) as Record<string, unknown>;
    this.calls.push({ method: message.method, params });

    switch (message.method) {
      case 'initialize':
        this.reply(message.id, { userAgent: 'fake-codex/0.153.4', codexHome: '/fake' });
        return;
      case 'initialized':
        return;
      case 'thread/start': {
        const id = `${this.threadNamespace}-${++this.threadSerial}`;
        this.threadId = id;
        this.reply(message.id, { thread: { id, status: { type: 'idle' } } });
        return;
      }
      case 'thread/resume': {
        // Resume alone always succeeds: that is the arm this criterion must not
        // mistake for deliverability.
        const id = String(params.threadId ?? '');
        this.threadId = id || this.threadId;
        this.reply(message.id, { thread: { id: this.threadId, status: { type: 'idle' } } });
        return;
      }
      case 'turn/start': {
        const turnId = this.nextTurnId();
        this.reply(message.id, { turn: { id: turnId, status: 'inProgress' } });
        this.startTurn(turnId, textOf(params.input));
        return;
      }
      case 'turn/interrupt': {
        this.reply(message.id, {});
        this.finishTurn(String(params.turnId ?? this.activeTurnId ?? ''), 'interrupted');
        return;
      }
      case 'thread/queue/add': {
        const submission: QueuedSubmission = {
          id: `qs-${++this.queueSerial}`,
          clientUserMessageId: String(params.clientUserMessageId ?? `generated-${this.queueSerial}`),
          text: textOf(params.input),
        };
        this.queue.push(submission);
        this.reply(message.id, {
          queuedSubmission: {
            id: submission.id,
            input: params.input,
            clientUserMessageId: submission.clientUserMessageId,
          },
        });
        this.emit('thread/queue/changed', { threadId: this.threadId });
        return;
      }
      case 'thread/queue/list':
        this.reply(message.id, {
          data: this.queue.map((entry) => ({
            id: entry.id,
            input: [{ type: 'text', text: entry.text, text_elements: [] }],
            clientUserMessageId: entry.clientUserMessageId,
          })),
          nextCursor: null,
        });
        return;
      case 'thread/queue/start': {
        const index = this.queue.findIndex((entry) => entry.id === String(params.queuedSubmissionId ?? ''));
        this.reply(message.id, {});
        if (index === -1) return;
        const [next] = this.queue.splice(index, 1);
        this.startTurn(this.nextTurnId(), next.text);
        return;
      }
      case 'thread/queue/delete': {
        const index = this.queue.findIndex((entry) => entry.id === String(params.queuedSubmissionId ?? ''));
        if (index >= 0) this.queue.splice(index, 1);
        this.reply(message.id, { deleted: index >= 0 });
        return;
      }
      default:
        return;
    }
  }

  onMessage(handler: (frame: string) => void): void { this.messageHandler = handler; }
  onExit(): void {}
  isAlive(): boolean { return this.alive; }
  terminate(): void { this.alive = false; }

  /** The marker the receiver's queue actually accepted as a turn's text. */
  turnTexts(): string[] {
    return this.calls.filter((call) => call.method === 'turn/start').map((call) => textOf(call.params.input));
  }

  /** The thread ids any queue write named — the "queue recipient" reading. */
  queueThreadIds(): string[] {
    return this.calls.filter((call) => call.method === 'thread/queue/add')
      .map((call) => String(call.params.threadId ?? ''));
  }

  /** Ends the held turn so the fixture drains the queue. */
  completeActiveTurn(): void {
    assert.ok(this.activeTurnId, 'no turn is in flight to complete');
    this.finishTurn(this.activeTurnId, 'completed');
  }

  private nextTurnId(): string { return `turn-${++this.turnSerial}`; }

  private startTurn(turnId: string, prompt: string): void {
    this.activeTurnId = turnId;
    this.assistantText = `ack:${prompt}`;
    this.startedTurnTexts.push(prompt);
    this.emit('turn/started', { threadId: this.threadId, turn: { id: turnId, status: 'inProgress' } });
    if (this.autoComplete) {
      this.finishTurn(turnId, 'completed');
    }
  }

  private finishTurn(turnId: string, status: 'completed' | 'interrupted'): void {
    if (!this.activeTurnId) return;
    this.activeTurnId = null;
    this.emit('item/completed', {
      threadId: this.threadId,
      turnId,
      item: { type: 'agentMessage', id: `msg-${turnId}`, text: this.assistantText || `(turn ${turnId})` },
    });
    this.emit('turn/completed', { threadId: this.threadId, turn: { id: turnId, status } });
    if (status !== 'completed' || this.queue.length === 0) return;
    const [next] = this.queue.splice(0, 1);
    this.emit('thread/queue/changed', { threadId: this.threadId });
    this.startTurn(this.nextTurnId(), next.text);
  }

  private reply(id: number | string | undefined, result: unknown): void {
    this.deliver({ jsonrpc: '2.0', id, result });
  }

  private emit(method: string, params: unknown): void {
    this.deliver({ jsonrpc: '2.0', method, params });
  }

  private deliver(frame: unknown): void {
    if (this.alive) this.messageHandler?.(JSON.stringify(frame));
  }
}

function textOf(input: unknown): string {
  if (!Array.isArray(input)) return '';
  const first = input.find((part) => part && typeof part === 'object') as Record<string, unknown> | undefined;
  return first && typeof first.text === 'string' ? first.text : '';
}

function createSink(): IProviderHostDriverSink {
  return { leaseAdded: () => {}, leaseRemoved: () => {}, activity: () => {}, identity: () => {}, exited: () => {} };
}

function createHost(hostId: string): ProcessHost {
  return {
    hostId,
    provider: 'codex',
    mode: 'resident',
    state: 'starting',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map(),
    closeReason: null,
  } as ProcessHost;
}

function createBinding(appSessionId: string, providerSessionId: string | null): SessionBinding {
  return {
    appSessionId,
    providerSessionId,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
}

function createWriter(): { writer: ProviderRuntimeWriter; frames: Array<Record<string, unknown>> } {
  const frames: Array<Record<string, unknown>> = [];
  return {
    frames,
    writer: { send(data: unknown) { if (data && typeof data === 'object') frames.push(data as Record<string, unknown>); } },
  };
}

function createDriver(transport: FakeAppServerTransport, experimentalApi = true): CodexHostDriver {
  return new CodexHostDriver({
    createConnection: (launch) => new CodexAppServerConnection({
      launch,
      createTransport: () => transport,
      experimentalApi,
    }),
  });
}

/** The buffer-free wait the driver itself settles on `setImmediate`. */
async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`timed out waiting for ${label}`);
}

/** The address context the listing would hand the Codex strategy. */
function addressContext(threadId: string | null): SessionAddressContext {
  return { appSessionId: RECEIVER_APP, providerSessionId: threadId, peerName: null, hostLive: true };
}

function driverReader(driver: CodexHostDriver): CodexAddressDeliverabilityReader {
  return { isThreadDeliverable: (threadId: string) => driver.isThreadDeliverable(threadId) };
}

// --------------------------- database ---------------------------

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const previousHome = os.homedir;
  const tempDirectory = mkdtempSync(path.join(os.tmpdir(), 'codex-addressable-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  (os as unknown as { homedir: () => string }).homedir = () => tempDirectory;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    (os as unknown as { homedir: () => string }).homedir = previousHome;
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    rmSync(tempDirectory, { recursive: true, force: true });
  }
}

/** The receiver's row: provider id already recorded, so a resumed host matches it. */
function seedReceiverRow(workspacePath: string): void {
  mkdirSync(workspacePath, { recursive: true });
  sessionsDb.createAppSession(RECEIVER_APP, 'codex', workspacePath);
  sessionsDb.assignProviderSessionId(RECEIVER_APP, RECEIVER_THREAD);
  sessionsDb.createAppSession(SENDER_APP, 'codex', workspacePath);
}

const TURN: HostTurnInput = { command: 'first turn', options: {} };

// --------------------------- legs ---------------------------

test('a live hosted thread publishes an address; a queue/bridge delivery replays its marker', async () => {
  await withIsolatedDatabase(async () => {
    const workspace = path.join(os.tmpdir(), `codex-address-ws-${Date.now()}`);
    seedReceiverRow(workspace);

    const receiverTransport = new FakeAppServerTransport('receiver', RECEIVER_THREAD);
    const receiver = createDriver(receiverTransport);
    const host = createHost('receiver-host');
    await receiver.startHost(host, createSink());
    await receiver.bind(host, createBinding(RECEIVER_APP, RECEIVER_THREAD));

    // The address the sender copies, resolved by the shipped strategy over the
    // driver's own ownership/liveness reading.
    const strategy = createCodexSessionAddressStrategy(driverReader(receiver));
    const address = strategy.resolve(addressContext(RECEIVER_THREAD));
    assert.equal(address.available, true);
    assert.equal(address.value, RECEIVER_THREAD);

    // Hold the receiver busy so the bridge must take the queue path.
    receiverTransport.autoComplete = false;
    const firstWriter = createWriter();
    const firstTurn = receiver.run(RECEIVER_APP, TURN, firstWriter.writer, {} as ProviderRuntimeContext);
    await waitFor(() => receiver.readSession(RECEIVER_APP).turnStatus === 'inProgress', 'the first turn to be in flight');

    const deliveryWriter = createWriter();
    const delivery = receiver.deliverByAddress(
      address.value as string,
      MARKER,
      deliveryWriter.writer,
      {} as ProviderRuntimeContext,
    );
    await waitFor(() => receiverTransport.queue.length === 1, 'the marker to reach thread/queue/add');

    // The copied value and the queue recipient are the same string, byte for byte.
    assert.deepEqual(receiverTransport.queueThreadIds(), [address.value]);
    assert.equal(receiverTransport.queue[0]?.text, MARKER, 'the queue must carry the unique marker');

    // Resume succeeded for this thread as well, but it is the queued TURN that
    // makes the delivery real — so let the running turn finish and watch it start.
    receiverTransport.autoComplete = true;
    receiverTransport.completeActiveTurn();
    const delivered = await delivery;
    assert.deepEqual(delivered, { ok: true, appSessionId: RECEIVER_APP, address: address.value });
    await firstTurn;

    assert.ok(
      receiverTransport.startedTurnTexts.includes(MARKER),
      'the receiver hosted thread must start/queue a turn carrying the marker',
    );

    // Cloudpit's own session transcript replays the inbound marker.
    const row = sessionsDb.getSessionById(RECEIVER_APP);
    assert.ok(row?.jsonl_path, 'the resident turn must link its transcript');
    const transcript = readFileSync(row.jsonl_path, 'utf8');
    assert.match(transcript, new RegExp(`"type":"user_message"[^\\n]*${MARKER}`), 'the marker must be replayable from the transcript');
    assert.ok(
      deliveryWriter.frames.some((frame) => typeof frame.content === 'string' && String(frame.content).includes(`ack:${MARKER}`)),
      'the delivery run itself must receive the turn frames',
    );
  });
});

test('thread/resume succeeding is not enough: no queue capability means no address', async () => {
  await withIsolatedDatabase(async () => {
    const workspace = path.join(os.tmpdir(), `codex-resume-only-ws-${Date.now()}`);
    seedReceiverRow(workspace);

    const transport = new FakeAppServerTransport('resume-only', RECEIVER_THREAD);
    const driver = createDriver(transport, false);
    const host = createHost('resume-only-host');
    await driver.startHost(host, createSink());
    await driver.bind(host, createBinding(RECEIVER_APP, RECEIVER_THREAD));

    // Prove the resume path answered: the fixture records every call.
    const writer = createWriter();
    await driver.run(RECEIVER_APP, TURN, writer.writer, {} as ProviderRuntimeContext);
    assert.ok(transport.calls.some((call) => call.method === 'thread/resume'), 'resume must have succeeded for this arm to mean anything');

    const strategy = createCodexSessionAddressStrategy(driverReader(driver));
    const address = strategy.resolve(addressContext(RECEIVER_THREAD));
    assert.deepEqual(address, {
      value: null,
      available: false,
      reason: 'thread-not-deliverable',
      kind: 'queue-thread',
      lifetime: 'thread',
    }, 'resume success alone must not publish a deliverable address');
  });
});

test('unknown, foreign and closed addresses are never published, and sending does not cross sessions', async () => {
  await withIsolatedDatabase(async () => {
    const workspace = path.join(os.tmpdir(), `codex-negative-ws-${Date.now()}`);
    seedReceiverRow(workspace);

    const receiverTransport = new FakeAppServerTransport('receiver', RECEIVER_THREAD);
    const receiver = createDriver(receiverTransport);
    const host = createHost('receiver-host');
    await receiver.startHost(host, createSink());
    await receiver.bind(host, createBinding(RECEIVER_APP, RECEIVER_THREAD));
    const strategy = createCodexSessionAddressStrategy(driverReader(receiver));

    // Unknown thread: no binding anywhere.
    assert.equal(strategy.resolve(addressContext('thread-unknown')).available, false);

    // A thread that exists only on ANOTHER app-server (its own namespace):
    // this driver has no listener for it.
    const otherTransport = new FakeAppServerTransport('other-daemon', OTHER_THREAD);
    const other = createDriver(otherTransport);
    const otherHost = createHost('other-host');
    await other.startHost(otherHost, createSink());
    await other.bind(otherHost, createBinding('other-app', OTHER_THREAD));
    assert.equal(other.isThreadDeliverable(OTHER_THREAD), true);
    assert.equal(strategy.resolve(addressContext(OTHER_THREAD)).available, false, 'another daemon\'s thread is not this server\'s address');

    const refused = await receiver.deliverByAddress(OTHER_THREAD, MARKER, createWriter().writer, {} as ProviderRuntimeContext);
    assert.deepEqual(refused, { ok: false, reason: 'thread-not-hosted' });
    assert.deepEqual(otherTransport.queueThreadIds(), [], 'a refused delivery must not write into another session\'s queue');
    assert.deepEqual(otherTransport.turnTexts(), [], 'a refused delivery must not start a turn in another session');

    // Closed host: the thread was known, but no process answers now.
    receiverTransport.terminate();
    // The driver learns of the exit on its own; the liveness gate is read off
    // the connection, so a dead transport is enough to make the address absent.
    assert.equal(receiver.isThreadDeliverable(RECEIVER_THREAD), false);
    assert.equal(strategy.resolve(addressContext(RECEIVER_THREAD)).available, false);

    // NAMED MUTATION: the ownership/liveness guard is what those arms hang on.
    // With a permissive reader — what "delete the check" produces — the foreign
    // thread would be published available, so the negative arm would red.
    const permissive = createCodexSessionAddressStrategy({ isThreadDeliverable: () => true });
    assert.equal(permissive.resolve(addressContext(OTHER_THREAD)).available, true);
  });
});
