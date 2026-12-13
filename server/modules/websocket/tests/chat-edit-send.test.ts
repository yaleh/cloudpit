import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  closeConnection,
  initializeDatabase,
  sessionTurnSupersessionsDb,
  sessionsDb,
} from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/index.js';
import { handleChatConnection } from '@/modules/websocket/services/dispatch/chat-websocket.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/dispatch/chat-run-registry.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

const SESSION_ID = 'edit-session';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../..');

/**
 * The agy constructors this criterion builds its in-test provider around. The
 * providers barrel does not publish these declarations, and a static deep
 * import is exactly what `boundaries/dependencies` forbids across backend
 * modules — so the specifiers are computed at runtime (the precedent the
 * debug-agent criteria documented). This file MEASURES the provider's
 * fork/rewind behaviour; it does not add a product edge to it.
 */
const AGY_MODULE_PATHS = {
  acpConnection: path.join(REPO_ROOT, 'server', 'modules', 'providers', 'list', 'agy', 'acp', 'agy-acp-connection.ts'),
  editFork: path.join(REPO_ROOT, 'server', 'modules', 'providers', 'list', 'agy', 'host', 'agy-edit-fork.service.ts'),
  sessionsProvider: path.join(
    REPO_ROOT,
    'server',
    'modules',
    'providers',
    'list',
    'agy',
    'sessions',
    'agy-sessions.provider.ts',
  ),
} as const;

/** The only provider surface the gateway seam below drives. */
type AgySessionsProviderLike = {
  resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null } | null>;
  rewindSession(sessionId: string, keepThroughId: string | null): Promise<void>;
};

type AgyProviderModules = {
  AgyAcpConnection: new (options: { createTransport: () => unknown }) => unknown;
  createAgyEditForkService: (deps: Record<string, unknown>) => unknown;
  AgySessionsProvider: new (options: { editFork: unknown }) => AgySessionsProviderLike;
};

let agyModulesPromise: Promise<AgyProviderModules> | null = null;

function loadAgyModules(): Promise<AgyProviderModules> {
  agyModulesPromise ??= (async () => {
    const [acp, editFork, sessions] = await Promise.all([
      import(pathToFileURL(AGY_MODULE_PATHS.acpConnection).href),
      import(pathToFileURL(AGY_MODULE_PATHS.editFork).href),
      import(pathToFileURL(AGY_MODULE_PATHS.sessionsProvider).href),
    ]);
    return {
      AgyAcpConnection: acp.AgyAcpConnection,
      createAgyEditForkService: editFork.createAgyEditForkService,
      AgySessionsProvider: sessions.AgySessionsProvider,
    } as AgyProviderModules;
  })();
  return agyModulesPromise;
}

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

/** Two turns and an edit of the second, which is the transcript the gateway reads. */
const TRANSCRIPT_ROWS = [
  {
    type: 'user', uuid: 'e-u1', parentUuid: null, sessionId: SESSION_ID,
    timestamp: '2026-08-23T10:00:00.000Z',
    message: { role: 'user', content: [{ type: 'text', text: 'first' }] },
  },
  {
    type: 'assistant', uuid: 'e-a1', parentUuid: 'e-u1', sessionId: SESSION_ID,
    timestamp: '2026-08-23T10:00:01.000Z',
    message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'reply' }] },
  },
  {
    type: 'user', uuid: 'e-u2', parentUuid: 'e-a1', sessionId: SESSION_ID,
    timestamp: '2026-08-23T10:00:02.000Z',
    message: { role: 'user', content: [{ type: 'text', text: 'second' }] },
  },
];

/**
 * The same two turns as a Codex rollout. Codex rows carry no id of their own,
 * so the edit anchor is the enclosing turn — which is also the unit its fork
 * endpoint cuts at.
 */
const CODEX_TRANSCRIPT_ROWS = [
  { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-a' } },
  { type: 'event_msg', payload: { type: 'user_message', message: 'first' } },
  { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-a' } },
  { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-b' } },
  { type: 'event_msg', payload: { type: 'user_message', message: 'second' } },
  { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-b' } },
];

/**
 * The same two turns as an agy transcript. agy's user rows already carry stable
 * `agy-user-<step>` ids, and only the FIRST `USER_INPUT` is an edit anchor:
 * replacing it starts the conversation over, which needs no fork or projection.
 */
const AGY_TRANSCRIPT_ROWS = [
  {
    type: 'USER_INPUT', step_index: 0, created_at: '2026-08-23T10:00:00.000Z',
    content: '<USER_REQUEST>first</USER_REQUEST>',
  },
  {
    type: 'PLANNER_RESPONSE', step_index: 1, created_at: '2026-08-23T10:00:01.000Z',
    content: 'reply',
  },
  {
    type: 'USER_INPUT', step_index: 2, created_at: '2026-08-23T10:00:02.000Z',
    content: '<USER_REQUEST>second</USER_REQUEST>',
  },
  {
    type: 'PLANNER_RESPONSE', step_index: 3, created_at: '2026-08-23T10:00:03.000Z',
    content: 'second reply',
  },
];

type RunCall = { provider: string; command: string; options: Record<string, unknown> };

const NEW_AGY_PROVIDER_ID = 'forked-provider-1';
const FORKED_TRANSCRIPT = '/tmp/agy-fork-child/transcript_full.jsonl';

type AgyFrame = {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
};

/**
 * A 1.5.30-shaped ACP stand-in for the two Phase 2 gateway arms.
 *
 * `forkAdvertised:false` models an older build (the version gate);
 * `forkFails:true` models a provider that advertises fork but refuses the point
 * (`-32602`). Both must leave the gateway with no replacement prompt.
 */
function createAgyFakeAgent(options: {
  forkAdvertised: boolean;
  forkFails?: boolean;
  /** Reads the client state at the instant the fork request lands. */
  onFork?: () => void;
}): {
  written: AgyFrame[];
  transport: {
    pid: number;
    write(frame: string): void;
    onMessage(handler: (line: string) => void): void;
    onExit(handler: (reason: string) => void): void;
    isAlive(): boolean;
    terminate(): Promise<void>;
  };
} {
  const written: AgyFrame[] = [];
  let messageHandler: ((line: string) => void) | null = null;
  let alive = true;
  const emit = (frame: AgyFrame): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: AgyFrame['id'], result: unknown): void => emit({ jsonrpc: '2.0', id, result });
  const fail = (id: AgyFrame['id'], code: number, message: string): void =>
    emit({ jsonrpc: '2.0', id, error: { code, message } });

  const sessionCapabilities = options.forkAdvertised
    ? { resume: {}, close: {}, load: {}, list: {}, fork: {} }
    : { resume: {}, close: {}, load: {}, list: {} };

  return {
    written,
    transport: {
      pid: 616_001,
      write(raw: string): void {
        const frame = JSON.parse(raw) as AgyFrame;
        written.push(frame);
        switch (frame.method) {
          case 'initialize':
            reply(frame.id, {
              protocolVersion: 1,
              agentInfo: { name: 'Antigravity ACP Server', version: '1.5.30' },
              agentCapabilities: { sessionCapabilities },
            });
            return;
          case 'authenticate':
            reply(frame.id, {});
            return;
          case 'session/fork':
            options.onFork?.();
            if (options.forkFails) {
              fail(frame.id, -32602, 'Failed to fork session: invalid_argument: conversation has no step to fork at');
              return;
            }
            reply(frame.id, {
              sessionId: NEW_AGY_PROVIDER_ID,
              models: { currentModelId: 'v4.1flash', availableModels: [] },
              modes: { currentModeId: 'default', availableModes: [] },
              configOptions: [],
            });
            return;
          case 'session/close':
            reply(frame.id, {});
            return;
          default:
            fail(frame.id, -32601, `Method not found: ${String(frame.method)}`);
        }
      },
      onMessage(handler: (line: string) => void): void {
        messageHandler = handler;
      },
      onExit(): void {},
      isAlive(): boolean {
        return alive;
      },
      async terminate(): Promise<void> {
        alive = false;
      },
    },
  };
}

/** An agy provider whose fork runs against the in-test ACP stand-in. */
async function agyProviderWithFake(
  agent: ReturnType<typeof createAgyFakeAgent>,
): Promise<AgySessionsProviderLike> {
  const { AgyAcpConnection, createAgyEditForkService, AgySessionsProvider } = await loadAgyModules();
  const editFork = createAgyEditForkService({
    createConnection: () => new AgyAcpConnection({
      createTransport: () => agent.transport,
    }),
    resolveProfileLaunch: () => ({
      serviceProfileId: 'test-profile',
      authMethod: 'gateway' as const,
      gateway: true,
      environment: {},
    }),
    resolveTranscriptPath: () => FORKED_TRANSCRIPT,
  });
  return new AgySessionsProvider({ editFork });
}

/**
 * Routes the gateway's edit lookup/rewind through `provider` for one test.
 *
 * `sessionsService` resolves the provider through the process-wide registry, and
 * that provider's fork service would launch a real `agy`. The preparation is
 * driven through this service seam (the same place the existing Codex tests
 * substitute the rewind), so the gateway's own behaviour stays real while the
 * provider's fork runs against the fake.
 */
async function withAgyProvider<T>(
  provider: AgySessionsProviderLike,
  run: () => Promise<T>,
): Promise<T> {
  const realResolve = sessionsService.resolveEditAnchor;
  const realRewind = sessionsService.rewindSessionForEdit;
  sessionsService.resolveEditAnchor = (sessionId, anchorId) => provider.resolveEditAnchor(sessionId, anchorId);
  sessionsService.rewindSessionForEdit = (sessionId, keepThroughId) =>
    provider.rewindSession(sessionId, keepThroughId);
  try {
    return await run();
  } finally {
    sessionsService.resolveEditAnchor = realResolve;
    sessionsService.rewindSessionForEdit = realRewind;
  }
}

/**
 * The host-manager seam the resident rebuild goes through, plus the ordering
 * log its criterion needs.
 *
 * `closeHostForEditAndWait` yields a microtask before it answers, so the log
 * says more than "it was called": the run only appears after `close-done`. That
 * is exactly what a fire-and-forget close cannot produce, and what makes the
 * "closed *before* the replacement starts" half of the criterion observable
 * rather than asserted by construction.
 *
 * `truncatedBeforeClose` is read at entry, mirroring the Codex case: the
 * clients have to be told to drop the superseded turns before a rebuild that
 * can be slow begins.
 */
function createFakeHostManager(socket: ReturnType<typeof createFakeSocket>, events: string[]) {
  const rewinds: string[] = [];
  const manager = {
    rewinds,
    failNextClose: null as Error | null,
    truncatedBeforeClose: false,
    async closeHostForEditAndWait(sessionId: string): Promise<{ found: boolean }> {
      events.push('close-start');
      manager.truncatedBeforeClose = socket.frames.some(
        (frame) => frame.kind === 'history_truncated',
      );
      await Promise.resolve();
      if (manager.failNextClose) {
        const error = manager.failNextClose;
        manager.failNextClose = null;
        throw error;
      }
      rewinds.push(sessionId);
      events.push('close-done');
      return { found: true };
    },
    attachViewer(): void {
      // The subscription path's verb. Nothing in this file subscribes, so a
      // no-op is the whole of it.
    },
  };
  return manager;
}

/**
 * Set by a test that needs a run to still be in flight when the next frame
 * arrives; the stub runtime returns immediately otherwise. Released when the
 * test ends, so no stub run is left pending for the rest of the file.
 */
let holdRun: Promise<void> | null = null;
let releaseHeldRun: (() => void) | null = null;

function holdTheNextRun(): void {
  holdRun = new Promise<void>((resolve) => { releaseHeldRun = resolve; });
}

async function withGateway(
  provider: string,
  runTest: (context: {
    socket: ReturnType<typeof createFakeSocket>;
    runs: RunCall[];
    hosts: ReturnType<typeof createFakeHostManager>;
    events: string[];
    sendFrame: (frame: Record<string, unknown>) => Promise<void>;
  }) => Promise<void>,
  rows: unknown[] = TRANSCRIPT_ROWS,
  options: { resident?: boolean; failRun?: Error } = {},
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'chat-edit-send-'));
  const transcriptPath = path.join(tempDirectory, `${SESSION_ID}.jsonl`);
  await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  const runs: RunCall[] = [];
  const events: string[] = [];
  const socket = createFakeSocket();
  // Installed for every case, not only the resident ones: a per-run edit that
  // never reaches the rewind has to prove it did not, and it can only prove
  // that against a seam that would have answered.
  const hosts = createFakeHostManager(socket, events);

  try {
    const now = new Date().toISOString();
    sessionsDb.createSession(SESSION_ID, provider, tempDirectory, 'Edit session', now, now, transcriptPath);
    if (options.resident) {
      sessionsDb.setSessionLifecycleMode(SESSION_ID, 'resident');
    }

    handleChatConnection(
      socket as never,
      { user: { id: 1 } } as never,
      {
        runtime: {
          hasRuntime: () => true,
          run: async (runProvider: string, command: string, runtimeOptions: Record<string, unknown>) => {
            events.push('run');
            runs.push({ provider: runProvider, command, options: runtimeOptions });
            if (options.failRun) {
              throw options.failRun;
            }
            if (holdRun) {
              await holdRun;
            }
          },
        } as never,
        sessionHostManager: hosts as never,
      },
    );

    // `emit` discards the listener's promise, so the fixture reaches for the
    // listener `handleChatConnection` just registered and awaits the turn
    // itself. Awaiting that promise is the signal the assertions need: it
    // settles exactly when the turn is over, rather than after a guess at how
    // long it takes.
    const handleMessage = socket.listeners('message')[0] as MessageHandler;
    const sendFrame = async (frame: Record<string, unknown>): Promise<void> => {
      await handleMessage(JSON.stringify(frame));
    };

    await runTest({ socket, runs, hosts, events, sendFrame });
  } finally {
    releaseHeldRun?.();
    releaseHeldRun = null;
    holdRun = null;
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

/**
 * The async listener `handleChatConnection` registers, and the promise it
 * returns for one frame. `emit` throws that promise away, so the fixture takes
 * the listener itself and awaits the turn.
 */
type MessageHandler = (rawMessage: unknown) => Promise<void>;

/**
 * Resolves only once `condition` holds, yielding to the event loop between
 * checks.
 *
 * Waiting on the condition — a run that has been registered, a frame that has
 * arrived — is the point: the wait then lasts exactly as long as the turn
 * does. A fixed sleep cannot, and this file's was the whole defect. Under load
 * the handler's own async work (reading the provider transcript, opening the
 * database) outlives any constant the fixture picks, so the assertions read the
 * state from before the turn; the still-running handler then outlives the
 * teardown and re-reads a database that no longer holds the session, which is
 * the `SESSION_NOT_FOUND` the driver's log reported.
 *
 * The deadline is a failure bound, not the synchronisation: it turns a signal
 * that never arrives into a named assertion failure instead of a hang.
 */
async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('an edit resumes through the turn before the one being replaced', async () => {
  await withGateway('claude', async ({ runs, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u2',
      content: 'a better second prompt',
    });

    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'a better second prompt');
    // Inclusive of the row it names, so this is the last turn KEPT.
    assert.equal(runs[0].options.resumeAnchorId, 'e-a1');
    assert.equal(runs[0].options.resumeFromScratch, false);
  });
});

test('editing the first prompt starts the conversation over', async () => {
  await withGateway('claude', async ({ runs, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u1',
      content: 'a better first prompt',
    });

    assert.equal(runs.length, 1);
    assert.equal(runs[0].options.resumeAnchorId, undefined);
    assert.equal(runs[0].options.resumeFromScratch, true);
  });
});

test('every subscribed client is told to drop the superseded turns', async () => {
  await withGateway('claude', async ({ socket, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u2',
      content: 'replacement',
    });

    const truncation = socket.frames.find((frame) => frame.kind === 'history_truncated');
    assert.ok(truncation, 'a history_truncated frame is emitted');
    assert.equal(truncation?.anchorId, 'e-u2');
    assert.equal(truncation?.sessionId, SESSION_ID);
    // Sequenced like every other run event, so a reconnecting tab replays it.
    assert.equal(typeof truncation?.seq, 'number');
  });
});

test('an edit without an anchor is refused', async () => {
  await withGateway('claude', async ({ socket, runs, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      content: 'no anchor',
    });

    assert.equal(runs.length, 0);
    assert.equal(socket.frames.at(-1)?.code, 'ANCHOR_REQUIRED');
  });
});

test('an anchor the transcript does not hold is refused', async () => {
  await withGateway('claude', async ({ socket, runs, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'not-in-transcript',
      content: 'replacement',
    });

    assert.equal(runs.length, 0);
    assert.equal(socket.frames.at(-1)?.code, 'ANCHOR_NOT_FOUND');
  });
});

test('a provider that cannot re-run from a point is refused rather than sending a new message', async () => {
  await withGateway('cursor', async ({ socket, runs, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u2',
      content: 'replacement',
    });

    assert.equal(runs.length, 0);
    assert.equal(socket.frames.at(-1)?.code, 'EDIT_NOT_SUPPORTED');
  });
});

test('a refused send never rewinds the conversation', async () => {
  await withGateway('codex', async ({ socket, runs, sendFrame }) => {
    // The rewind moves the session onto a different provider transcript and
    // cannot be undone, so a send the gateway is about to refuse must not
    // reach it. A run already in flight is the realistic way that happens: a
    // scheduled message, or another device.
    const realRewind = sessionsService.rewindSessionForEdit;
    let rewound = false;
    sessionsService.rewindSessionForEdit = async () => { rewound = true; };
    holdTheNextRun();

    try {
      socket.emit('message', JSON.stringify({
        type: 'chat.send',
        sessionId: SESSION_ID,
        content: 'a turn that is already running',
      }));
      // This turn is deliberately left in flight, so its handler's promise is
      // not available to await — the real signal is the run having been
      // registered, which is also what the assertion below reads.
      await waitFor(() => runs.length === 1, 'the in-flight run to be registered');
      assert.equal(runs.length, 1);

      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'turn-b',
        content: 'an edit that arrives too late',
      });
    } finally {
      sessionsService.rewindSessionForEdit = realRewind;
    }

    assert.equal(rewound, false);
    assert.equal(runs.length, 1);
    assert.equal(socket.frames.at(-1)?.code, 'RUN_IN_PROGRESS');
  }, CODEX_TRANSCRIPT_ROWS);
});

test('a provider that has to branch to rewind is rewound before the run, not during it', async () => {
  await withGateway('codex', async ({ socket, runs, sendFrame }) => {
    // The rewind itself belongs to the provider and is covered there; what
    // this asserts is the gateway's half — that a provider which reports it
    // rewound gets an ordinary run instead of one carrying a resume anchor its
    // runtime would not know what to do with.
    const realRewind = sessionsService.rewindSessionForEdit;
    const rewindCalls: unknown[] = [];
    let truncatedBeforeRewind = false;
    sessionsService.rewindSessionForEdit = async (sessionId: string, keepThroughId: string | null) => {
      truncatedBeforeRewind = socket.frames.some((frame) => frame.kind === 'history_truncated');
      rewindCalls.push({ sessionId, keepThroughId });
    };

    try {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'turn-b',
        content: 'a better second prompt',
      });
    } finally {
      sessionsService.rewindSessionForEdit = realRewind;
    }

    // Resolved from the real Codex rollout: the turn before the edited one.
    assert.deepEqual(rewindCalls, [{ sessionId: SESSION_ID, keepThroughId: 'turn-a' }]);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'a better second prompt');
    assert.equal(runs[0].options.resumeAnchorId, undefined);
    assert.equal(runs[0].options.resumeFromScratch, undefined);

    // Clients still hear about the cut; how it was made is the server's
    // business. And they hear about it first: a rewind that branches waits on
    // a spawned process, and holding the frame until it returned left the
    // replaced message on screen for about a second.
    assert.ok(socket.frames.some((frame) => frame.kind === 'history_truncated'));
    assert.equal(truncatedBeforeRewind, true);
  }, CODEX_TRANSCRIPT_ROWS);
});

// --- The resident rebuild -------------------------------------------------
//
// A resident session holds one process across turns, and that process already
// carries the conversation. Appending the replacement into it would leave the
// replaced turn and everything it produced in context and in the transcript,
// which is the defect these cases are about. The edit therefore closes the
// host and cold-starts a replacement from the same truncation point.

test('an edit on a resident session restarts the host from the truncation point', async () => {
  await withGateway('claude', async ({ socket, runs, hosts, events, sendFrame }) => {
    const before = sessionsDb.getSessionById(SESSION_ID);
    const rowsBefore = sessionsDb.getAllSessions().length;

    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u2',
      content: 'a better second prompt',
    });

    // Closed first, started after: `run` is only logged once `close-done` is.
    // A rewind that was merely fired off would log `run` in between.
    assert.deepEqual(hosts.rewinds, [SESSION_ID]);
    assert.deepEqual(events, ['close-start', 'close-done', 'run']);

    // The replacement carries the same anchor a per-run edit does — the turn
    // before the edited one — instead of being appended to the live process.
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'a better second prompt');
    assert.equal(runs[0].options.resumeAnchorId, 'e-a1');
    assert.equal(runs[0].options.resumeFromScratch, false);

    // Clients are told to drop the superseded turns before the rebuild, not
    // after it: a rebuild is slower than an append, and the edited-away
    // message must not sit on screen for that time.
    assert.ok(socket.frames.some((frame) => frame.kind === 'history_truncated'));
    assert.equal(hosts.truncatedBeforeClose, true);

    // The same conversation, not a new one: the row is the row it was, column
    // for column, and nothing was inserted beside it.
    const after = sessionsDb.getSessionById(SESSION_ID);
    assert.equal(after?.session_id, SESSION_ID);
    assert.equal(after?.provider_session_id, SESSION_ID);
    assert.equal(after?.lifecycle_mode, 'resident');
    assert.deepEqual(after, before);
    assert.equal(sessionsDb.getAllSessions().length, rowsBefore);
  }, TRANSCRIPT_ROWS, { resident: true });
});

test('editing the first prompt of a resident session still restarts the host', async () => {
  await withGateway('claude', async ({ runs, hosts, events, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u1',
      content: 'a better first prompt',
    });

    // Nothing precedes the edited turn, so the replacement starts the
    // conversation over — but the process holding the old one still has to go,
    // or the replacement would be appended into it.
    assert.deepEqual(hosts.rewinds, [SESSION_ID]);
    assert.deepEqual(events, ['close-start', 'close-done', 'run']);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].options.resumeAnchorId, undefined);
    assert.equal(runs[0].options.resumeFromScratch, true);
  }, TRANSCRIPT_ROWS, { resident: true });
});

test('an edit on a per-run session hands the anchor over and never rewinds a host', async () => {
  await withGateway('claude', async ({ runs, hosts, sendFrame }) => {
    // The seam is installed and would have answered, so an empty `rewinds`
    // says the per-run path did not take it — not that it had none to take.
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u2',
      content: 'a better second prompt',
    });

    assert.deepEqual(hosts.rewinds, []);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].options.resumeAnchorId, 'e-a1');
    assert.equal(runs[0].options.resumeFromScratch, false);
  });
});

test('a resident rebuild whose host will not close ends the run and reports it once', async () => {
  await withGateway('claude', async ({ socket, runs, hosts, sendFrame }) => {
    hosts.failNextClose = new Error('the host refused to close');
    const before = sessionsDb.getSessionById(SESSION_ID);

    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u2',
      content: 'replacement',
    });

    // The provider was never asked to continue a conversation whose host was
    // not rebuilt: appending into a half-closed process is the defect itself.
    assert.equal(runs.length, 0);

    // The run ended. A rebuild that failed and left the session processing
    // would block every later turn.
    const completions = socket.frames.filter((frame) => frame.kind === 'complete');
    assert.equal(completions.length, 1);
    assert.equal(completions[0].exitCode, 1);

    // Reported exactly once — the old host failing and the replacement failing
    // are the same thing to the person who pressed edit.
    const failures = socket.frames.filter((frame) => frame.code === 'EDIT_REWIND_FAILED');
    assert.equal(failures.length, 1);
    assert.equal(failures[0].sessionId, SESSION_ID);

    assert.deepEqual(sessionsDb.getSessionById(SESSION_ID), before);
  }, TRANSCRIPT_ROWS, { resident: true });
});

test('a resident rebuild whose replacement will not start ends the run and reports it once', async () => {
  await withGateway('claude', async ({ socket, runs, hosts, sendFrame }) => {
    const before = sessionsDb.getSessionById(SESSION_ID);

    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'e-u2',
      content: 'replacement',
    });

    // The other half of the rebuild: the old host closed, but the replacement
    // never came up. The edit still did not take.
    assert.deepEqual(hosts.rewinds, [SESSION_ID]);
    assert.equal(runs.length, 1);

    const completions = socket.frames.filter((frame) => frame.kind === 'complete');
    assert.equal(completions.length, 1);
    assert.equal(completions[0].exitCode, 1);

    const failures = socket.frames.filter((frame) => frame.code === 'EDIT_REWIND_FAILED');
    assert.equal(failures.length, 1);
    assert.equal(failures[0].sessionId, SESSION_ID);

    assert.deepEqual(sessionsDb.getSessionById(SESSION_ID), before);
  }, TRANSCRIPT_ROWS, { resident: true, failRun: new Error('the CLI would not come back up') });
});

test('agy: editing the first prompt restarts the conversation and detaches the old one', async () => {
  await withGateway('agy', async ({ socket, runs, events, sendFrame }) => {
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'agy-user-0',
      content: 'a better first prompt',
    });

    // The replacement really ran, as an ordinary run: the provider replaced its
    // own binding, so no resume anchor is handed to a runtime that never reads
    // it (the next agy run opens a fresh `session/new`).
    assert.equal(runs.length, 1, 'the replacement run must start');
    assert.equal(events.includes('run'), true);
    assert.equal(runs[0].command, 'a better first prompt');
    assert.equal(runs[0].options.resumeAnchorId, undefined);
    assert.equal(runs[0].options.resumeFromScratch, undefined);

    // Clients are told to drop the superseded turns.
    const truncation = socket.frames.find((frame) => frame.kind === 'history_truncated');
    assert.ok(truncation, 'a history_truncated frame is emitted');
    assert.equal(truncation?.anchorId, 'agy-user-0');

    // The old conversation is retired and the session detached, in one step:
    // the next run has no binding to resume, and the indexer will not hand the
    // edited-away transcript back as a sidebar session.
    const after = sessionsDb.getSessionById(SESSION_ID);
    assert.equal(after?.provider_session_id, null);
    assert.equal(after?.jsonl_path, null);
    assert.equal(
      sessionsDb.isProviderSessionSuperseded(SESSION_ID, 'agy'),
      true,
      'the old provider conversation is recorded as superseded',
    );
  }, AGY_TRANSCRIPT_ROWS);
});

test('agy: editing a later prompt truncates, forks once, and runs on the new provider id', async () => {
  let socketRef: ReturnType<typeof createFakeSocket> | null = null;
  let truncatedBeforeFork = false;
  const agent = createAgyFakeAgent({
    forkAdvertised: true,
    onFork: () => {
      // The clients must be told to drop the superseded turns BEFORE the slow
      // fork process starts — the same ordering the Codex/codebuddy paths pin.
      // Captured here, at the fork request itself, rather than inferred later.
      truncatedBeforeFork = socketRef?.frames.some((frame) => frame.kind === 'history_truncated') ?? false;
    },
  });

  await withGateway('agy', async ({ socket, runs, events, sendFrame }) => {
    socketRef = socket;
    const provider = await agyProviderWithFake(agent);
    await withAgyProvider(provider, async () => {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'agy-user-2',
        content: 'a better second prompt',
      });
    });

    assert.equal(truncatedBeforeFork, true, 'history_truncated is sent before the fork');
    assert.equal(
      socket.frames.some((frame) => frame.kind === 'history_truncated'),
      true,
      'the superseded turns are dropped',
    );
    assert.equal(
      agent.written.filter((frame) => frame.method === 'session/fork').length,
      1,
      'exactly one fork',
    );

    // The replacement prompt ran, and it ran against the branch: `runtime.run`
    // is called only after `beforeRun` (the fork/binding move) resolved.
    assert.equal(runs.length, 1);
    assert.equal(events.includes('run'), true);
    assert.equal(runs[0].command, 'a better second prompt');
    assert.equal(runs[0].options.resumeAnchorId, undefined);
    assert.equal(runs[0].options.resumeFromScratch, undefined);
    const after = sessionsDb.getSessionById(SESSION_ID);
    assert.equal(after?.provider_session_id, NEW_AGY_PROVIDER_ID);
    assert.equal(after?.jsonl_path, FORKED_TRANSCRIPT);
    assert.equal(sessionsDb.isProviderSessionSuperseded(SESSION_ID, 'agy'), true);
  }, AGY_TRANSCRIPT_ROWS);
});

test('agy: a failed fork sends no replacement prompt and keeps the old binding', async () => {
  const agent = createAgyFakeAgent({ forkAdvertised: true, forkFails: true });

  await withGateway('agy', async ({ socket, runs, events, sendFrame }) => {
    const before = sessionsDb.getSessionById(SESSION_ID);
    const provider = await agyProviderWithFake(agent);
    await withAgyProvider(provider, async () => {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'agy-user-2',
        content: 'a better second prompt',
      });
    });

    // The run was admitted and told the clients to truncate, but the provider
    // was never asked to continue a conversation whose fork failed.
    assert.equal(runs.length, 0, 'no replacement prompt may run');
    assert.equal(events.includes('run'), false);
    assert.equal(
      socket.frames.filter((frame) => frame.code === 'EDIT_REWIND_FAILED').length,
      1,
      'the failure is reported once',
    );
    assert.equal(
      socket.frames.some((frame) => frame.kind === 'history_truncated'),
      true,
      'the truncation was announced (and is repaired by the terminal re-read)',
    );
    // The negative control's other half: a failed fork touches nothing.
    assert.deepEqual(sessionsDb.getSessionById(SESSION_ID), before);
    assert.equal(sessionsDb.isProviderSessionSuperseded(SESSION_ID, 'agy'), false);
    assert.equal(agent.written.filter((frame) => frame.method === 'session/fork').length, 1);
  }, AGY_TRANSCRIPT_ROWS);
});

test('agy: repeating the same edit-send does not fork a second time', async () => {
  const agent = createAgyFakeAgent({ forkAdvertised: true });

  await withGateway('agy', async ({ socket, runs, sendFrame }) => {
    const provider = await agyProviderWithFake(agent);
    await withAgyProvider(provider, async () => {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'agy-user-2',
        content: 'a better second prompt',
      });
      assert.equal(
        agent.written.filter((frame) => frame.method === 'session/fork').length,
        1,
        'the first edit forks once',
      );

      // The edited-away turn is not in the projected transcript any more, so a
      // repeat is refused as a missing anchor instead of forking again.
      const framesBeforeRepeat = socket.frames.length;
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'agy-user-2',
        content: 'the same edit again',
      });
      assert.equal(socket.frames.at(-1)?.code, 'ANCHOR_NOT_FOUND');
      assert.equal(
        socket.frames.slice(framesBeforeRepeat).some((frame) => frame.kind === 'history_truncated'),
        false,
        'a refused repeat announces no truncation',
      );
    });

    assert.equal(runs.length, 1, 'only the first edit ran');
    assert.equal(
      agent.written.filter((frame) => frame.method === 'session/fork').length,
      1,
      'no second fork',
    );
  }, AGY_TRANSCRIPT_ROWS);
});

test('agy: a build without the fork capability refuses before any run', async () => {
  const agent = createAgyFakeAgent({ forkAdvertised: false });

  await withGateway('agy', async ({ socket, runs, events, sendFrame }) => {
    const before = sessionsDb.getSessionById(SESSION_ID);
    const provider = await agyProviderWithFake(agent);
    await withAgyProvider(provider, async () => {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'agy-user-2',
        content: 'a better second prompt',
      });
    });

    assert.equal(runs.length, 0, 'no replacement run may start');
    assert.equal(events.includes('run'), false);
    assert.equal(socket.frames.at(-1)?.code, 'EDIT_NOT_SUPPORTED');
    assert.equal(
      socket.frames.some((frame) => frame.kind === 'history_truncated'),
      false,
      'nothing may announce a truncation that did not happen',
    );
    assert.equal(
      agent.written.filter((frame) => frame.method === 'session/fork').length,
      0,
      'the version gate must not attempt a fork',
    );
    assert.deepEqual(sessionsDb.getSessionById(SESSION_ID), before);
  }, AGY_TRANSCRIPT_ROWS);
});

test('dsh refuses an edit and leaves the old transcript in place', async () => {
  for (const provider of ['dsh']) {
    await withGateway(provider, async ({ socket, runs, events, sendFrame }) => {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'e-u2',
        content: 'replacement',
      });

      assert.equal(runs.length, 0, `${provider}: the replacement run must not start`);
      assert.equal(events.includes('run'), false, `${provider}: the runtime was never asked to run`);
      assert.equal(
        socket.frames.at(-1)?.code,
        'EDIT_NOT_SUPPORTED',
        `${provider}: the refusal is visible, not a silent append`,
      );
      assert.equal(
        socket.frames.some((frame) => frame.kind === 'history_truncated'),
        false,
        `${provider}: nothing may announce a truncation that did not happen`,
      );
    });
  }
});

/**
 * CodeBuddy and the explicit-intent ledger.
 *
 * CodeBuddy keeps every superseded row in its JSONL, so its read side needs the
 * record a finished `chat.edit-send` leaves behind. These cases pin the write
 * half: only a replacement that actually finished records, and only an edit
 * records at all.
 */
const CODEBUDDY_TRANSCRIPT_ROWS = [
  {
    type: 'message', id: 'cb-u1', role: 'user', timestamp: '2026-08-23T10:00:00.000Z',
    content: [{ type: 'input_text', text: 'first' }],
  },
  {
    type: 'message', id: 'cb-a1', role: 'assistant', timestamp: '2026-08-23T10:00:01.000Z',
    content: [{ type: 'text', text: 'reply' }],
  },
  {
    type: 'message', id: 'cb-u2', role: 'user', timestamp: '2026-08-23T10:00:02.000Z',
    content: [{ type: 'input_text', text: 'second' }],
  },
];

async function withStubbedRewind<T>(run: () => Promise<T>): Promise<T> {
  const realRewind = sessionsService.rewindSessionForEdit;
  sessionsService.rewindSessionForEdit = async () => {};
  try {
    return await run();
  } finally {
    sessionsService.rewindSessionForEdit = realRewind;
  }
}

test('codebuddy: a successful edit-send records exactly one explicit supersession', async () => {
  await withGateway('codebuddy', async ({ sendFrame }) => {
    await withStubbedRewind(async () => {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'cb-u1',
        content: 'a better first prompt',
      });
      // Repeating the same replacement is the same explicit intent, not a
      // second one.
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'cb-u1',
        content: 'a better first prompt',
      });
    });

    const rows = sessionTurnSupersessionsDb.listBySession(SESSION_ID);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].superseded_user_row_id, 'cb-u1');
  }, CODEBUDDY_TRANSCRIPT_ROWS);
});

test('codebuddy: a plain chat.send is not an explicit replacement and records nothing', async () => {
  await withGateway('codebuddy', async ({ sendFrame }) => {
    await sendFrame({ type: 'chat.send', sessionId: SESSION_ID, content: 'an ordinary turn' });
    assert.deepEqual(sessionTurnSupersessionsDb.listBySession(SESSION_ID), []);
  }, CODEBUDDY_TRANSCRIPT_ROWS);
});

test('codebuddy: a refused edit records nothing', async () => {
  await withGateway('codebuddy', async ({ socket, runs, sendFrame }) => {
    // Unknown anchor: refused before any run is admitted.
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'cb-missing',
      content: 'an edit of a prompt that is gone',
    });
    assert.equal(socket.frames.at(-1)?.code, 'ANCHOR_NOT_FOUND');

    // Busy session: the replacement is refused with RUN_IN_PROGRESS.
    holdTheNextRun();
    socket.emit('message', JSON.stringify({
      type: 'chat.send',
      sessionId: SESSION_ID,
      content: 'a turn that is already running',
    }));
    await waitFor(() => runs.length === 1, 'the in-flight run to be registered');
    await sendFrame({
      type: 'chat.edit-send',
      sessionId: SESSION_ID,
      anchorId: 'cb-u1',
      content: 'an edit that arrives too late',
    });
    assert.equal(socket.frames.at(-1)?.code, 'RUN_IN_PROGRESS');

    assert.deepEqual(sessionTurnSupersessionsDb.listBySession(SESSION_ID), []);
  }, CODEBUDDY_TRANSCRIPT_ROWS);
});

test('codebuddy: a failed rewind or failed replacement run records nothing', async () => {
  await withGateway('codebuddy', async ({ socket, sendFrame }) => {
    const realRewind = sessionsService.rewindSessionForEdit;
    sessionsService.rewindSessionForEdit = async () => {
      throw new Error('rewind broke');
    };
    try {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'cb-u1',
        content: 'a replacement that never starts',
      });
    } finally {
      sessionsService.rewindSessionForEdit = realRewind;
    }
    assert.equal(socket.frames.at(-1)?.code, 'EDIT_REWIND_FAILED');
    assert.deepEqual(sessionTurnSupersessionsDb.listBySession(SESSION_ID), []);
  }, CODEBUDDY_TRANSCRIPT_ROWS);
});

test('codebuddy: a replacement run that ends in an error records nothing', async () => {
  await withGateway('codebuddy', async ({ sendFrame }) => {
    await withStubbedRewind(async () => {
      await sendFrame({
        type: 'chat.edit-send',
        sessionId: SESSION_ID,
        anchorId: 'cb-u1',
        content: 'a replacement whose run dies',
      });
    });
    assert.deepEqual(sessionTurnSupersessionsDb.listBySession(SESSION_ID), []);
  }, CODEBUDDY_TRANSCRIPT_ROWS, { failRun: new Error('provider died') });
});
