/**
 * agy direct history edit — the product path behind `chat.edit-send`.
 *
 * TWO ARMS, ONE MECHANISM. The gateway's edit preparation resolves an anchor and
 * then asks the provider to rewrite its own storage before the replacement run.
 * This file pins that seam at the provider level:
 *
 *  1. `resolveEditAnchor` admits EXACTLY ONE persisted typed `USER_INPUT`; a
 *     malformed id, a non-prompt row, a stale id, or an unsupported build fails
 *     without touching a byte. A later anchor resolves to itself (the storage
 *     transaction's address); the first prompt keeps the Phase 1 restart path.
 *  2. `rewindSession` runs T1's gated private-store transaction: the anchored
 *     turn is replaced, the suffix is truncated from SQLite, both logs, both
 *     byte-chunk streams and the summary/FTS index, and the session stays bound
 *     to the SAME provider conversation. No `session/fork` is ever sent.
 *  3. The replacement run's ACP seam is driven for real against an in-test
 *     transport: a fresh `session/load` (which answers agy's `qwen` default),
 *     then `session/set_mode` and `session/set_model` with the saved model
 *     (`v4.1flash`), and only then `session/prompt` with the replacement.
 *
 * The subagent fixture preserves pre-target references and removes only the
 * tail; a repeated edit at one anchor replaces the replacement, not a stale old
 * turn. The gateway's frame-level ordering (truncation → close → write → run)
 * lives in `server/modules/websocket/tests/chat-edit-send.test.ts`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-direct-edit-send.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import {
  createHistoryEditFixture,
  hashStorage,
  readChunkBytes,
  readTranscriptRows,
} from './agy-session-history-edit.fixtures.js';

process.env.JWT_SECRET ??= 'agy-direct-edit-send-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { closeConnection, initializeDatabase, sessionsDb } = await import('@/modules/database/index.js');
const { createAgySessionHistoryEditService } = await import(
  '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.service.js'
);
const { AgySessionsProvider } = await import(
  '@/modules/providers/list/agy/sessions/agy-sessions.provider.js'
);
const { AgyAcpConnection } = await import('@/modules/providers/list/agy/acp/agy-acp-connection.js');
const { AgyAcpClient } = await import('@/modules/providers/list/agy/acp/agy-acp-client.js');
const { ensureAgyProviderSession, applyAgyTurnSettings } = await import(
  '@/modules/providers/list/agy/host/turn/agy-host-model-mode.js'
);
const { createAgyResidentSession } = await import(
  '@/modules/providers/list/agy/host/resident/agy-resident-state.js'
);

const SESSION_ID = 'conv-direct-edit-send';
const WORKSPACE = '/tmp/agy-direct-edit-workspace';

type Fixture = ReturnType<typeof createHistoryEditFixture>;

type StorageRig = {
  fixture: Fixture;
  provider: InstanceType<typeof AgySessionsProvider>;
  home: string;
  dispose: () => Promise<void>;
};

/**
 * One isolated agy root + app database for the storage arms.
 *
 * The fixture is synthetic (no real conversation is opened), and the session row
 * binds the app session to the fixture conversation's provider id and transcript
 * path — exactly the two facts the provider resolves an anchor from.
 */
async function withStorage(
  options: {
    subagent?: boolean;
    anchorStepIndex?: number;
    replacementText?: string;
    metadataText?: string;
    conversationId?: string;
  },
  run: (rig: StorageRig) => Promise<void>,
  version = '1.5.30',
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-direct-edit-send-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(home, 'auth.db');
  await initializeDatabase();
  const fixture = createHistoryEditFixture({ ...options, home });
  try {
    sessionsDb.createSession(
      fixture.conversationId,
      'agy',
      WORKSPACE,
      'Direct edit session',
      undefined,
      undefined,
      fixture.paths.full,
    );
    const historyEdit = createAgySessionHistoryEditService({
      roots: fixture.roots,
      version: () => version,
    });
    const provider = new AgySessionsProvider({ historyEdit, agyVersion: () => version });
    await run({ fixture, provider, home, dispose: async () => undefined });
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(home, { recursive: true, force: true });
  }
}

function ftsMatches(summariesPath: string, text: string): number {
  const db = new Database(summariesPath, { readonly: true });
  try {
    return (db.prepare('select count(*) c from conversations_fts where conversations_fts match ?')
      .get(`"${text.replace(/"/g, '""')}"`) as { c: number }).c;
  } finally {
    db.close();
  }
}

function stepIndexes(convDbPath: string): number[] {
  const db = new Database(convDbPath, { readonly: true });
  try {
    return (db.prepare('select idx from steps order by idx').all() as Array<{ idx: number }>)
      .map((row) => row.idx);
  } finally {
    db.close();
  }
}

function referenceIndexes(convDbPath: string): number[] {
  const db = new Database(convDbPath, { readonly: true });
  try {
    return (db.prepare('select idx from parent_references order by idx').all() as Array<{ idx: number }>)
      .map((row) => row.idx);
  } finally {
    db.close();
  }
}

function generationRows(convDbPath: string): Array<{ idx: number; data: Buffer }> {
  const db = new Database(convDbPath, { readonly: true });
  try {
    return db.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: Buffer }>;
  } finally {
    db.close();
  }
}

test('resolveEditAnchor admits exactly one persisted typed USER_INPUT and never writes', async () => {
  await withStorage({}, async ({ fixture, provider }) => {
    const before = hashStorage(fixture.roots);

    assert.deepEqual(await provider.resolveEditAnchor(fixture.conversationId, 'agy-user-5'), {
      found: true,
      resumeThroughId: 'agy-user-5',
    });
    // The first typed prompt keeps the Phase 1 restart path (nothing to keep).
    assert.deepEqual(await provider.resolveEditAnchor(fixture.conversationId, 'agy-user-0'), {
      found: true,
      resumeThroughId: null,
    });
    // Non-user row (a planner step), stale id, and malformed id are all refused.
    for (const anchorId of ['agy-user-1', 'agy-user-99', 'not-an-anchor']) {
      assert.deepEqual(
        await provider.resolveEditAnchor(fixture.conversationId, anchorId),
        { found: false, resumeThroughId: null },
        `${anchorId} is not a typed prompt anchor`,
      );
    }

    assert.deepEqual(hashStorage(fixture.roots), before, 'a lookup changes no byte');
  });
});

test('rewindSession replaces the anchored turn through the storage transaction and keeps the binding', async () => {
  await withStorage({ subagent: true }, async ({ fixture, provider }) => {
    const before = sessionsDb.getSessionById(fixture.conversationId);
    const result = await provider.rewindSession(
      fixture.conversationId,
      'agy-user-5',
      fixture.replacementText,
    );
    assert.equal(result, undefined);

    // Both logs and their byte chunks end at the replacement; the old anchor and
    // the whole suffix are gone.
    for (const file of [fixture.paths.full, fixture.paths.compact]) {
      const rows = readTranscriptRows(file);
      assert.deepEqual(
        rows.map((row) => row.step_index),
        [0, 1, 2, 3, 4, fixture.anchorStepIndex],
        `${file} keeps the prefix and the replacement only`,
      );
      assert.equal(
        JSON.stringify(rows).includes(fixture.oldText),
        false,
        `${file} contains no old text`,
      );
    }
    for (const chunks of [fixture.paths.fullChunks, fixture.paths.compactChunks]) {
      const bytes = readChunkBytes(chunks).toString('utf8');
      assert.equal(bytes.includes(fixture.oldText), false, 'no old text in the byte chunks');
      assert.equal(bytes.includes(fixture.replacementText), true, 'the replacement is chunked');
    }

    // SQLite agrees on the maximum step and drops only the truncated tail's
    // child/reference rows; the pre-target reference survives.
    assert.deepEqual(stepIndexes(fixture.paths.convDb), [0, 1, 2, 3, 4, fixture.anchorStepIndex]);
    assert.deepEqual(referenceIndexes(fixture.paths.convDb), [2], 'pre-target reference retained; tail removed');

    // The gen_metadata checkpoint that retained the anchor prompt is pruned by
    // the shipped path itself (no test-side deletion): only the pre-anchor
    // generation records survive and none of them carries the old text.
    const generations = generationRows(fixture.paths.convDb);
    assert.deepEqual(generations.map((row) => row.idx), [0, 1], 'pre-anchor generation records survive; target/suffix records are pruned');
    for (const row of generations) {
      assert.equal(row.data.includes(Buffer.from(fixture.oldText)), false, `generation row ${row.idx} must not retain the old prompt`);
    }

    // Search is part of success: the old text is unsearchable and the
    // replacement is indexed exactly once.
    assert.equal(ftsMatches(fixture.paths.summariesDb, fixture.oldText), 0);
    assert.equal(ftsMatches(fixture.paths.summariesDb, fixture.replacementText), 1);

    // Editing history is not a binding change: the same provider conversation is
    // still the session's, and nothing was retired.
    assert.deepEqual(sessionsDb.getSessionById(fixture.conversationId), before);
    assert.equal(sessionsDb.isProviderSessionSuperseded(fixture.conversationId, 'agy'), false);
  });
});

test('repeating the edit at the same anchor replaces the replacement without stale resurrection', async () => {
  await withStorage({}, async ({ fixture, provider }) => {
    await provider.rewindSession(fixture.conversationId, 'agy-user-5', fixture.replacementText);
    const second = 'NEW-MARKER-EPSILON';
    await provider.rewindSession(fixture.conversationId, 'agy-user-5', second);

    const rows = readTranscriptRows(fixture.paths.full);
    assert.deepEqual(rows.map((row) => row.step_index), [0, 1, 2, 3, 4, 5]);
    assert.equal(JSON.stringify(rows).includes(fixture.oldText), false);
    assert.equal(JSON.stringify(rows).includes(fixture.replacementText), false);
    assert.equal(JSON.stringify(rows).includes(second), true);
    assert.equal(ftsMatches(fixture.paths.summariesDb, second), 1);
    assert.equal(ftsMatches(fixture.paths.summariesDb, fixture.replacementText), 0);
  });
});

test('an unsupported build refuses before any byte changes', async () => {
  await withStorage({}, async ({ fixture, provider }) => {
    const before = hashStorage(fixture.roots);
    assert.equal(await provider.resolveEditAnchor(fixture.conversationId, 'agy-user-5'), null);
    await assert.rejects(
      () => provider.rewindSession(fixture.conversationId, 'agy-user-5', 'NEW-MARKER-DELTA'),
      /agy 1\.5\.29 is not a measured storage layout; measured: 1\.5\.30, 1\.5\.31/,
    );
    assert.deepEqual(hashStorage(fixture.roots), before, 'the refusal is byte-for-byte a no-op');
  }, '1.5.29');
});

test('an empty replacement is refused before the storage transaction', async () => {
  await withStorage({}, async ({ fixture, provider }) => {
    const before = hashStorage(fixture.roots);
    await assert.rejects(
      () => provider.rewindSession(fixture.conversationId, 'agy-user-5', '   '),
      /replacement message is empty/,
    );
    assert.deepEqual(hashStorage(fixture.roots), before);
  });
});

// ---------------------------------------------------------------------------
// The replacement run's ACP order: fresh load → saved mode → saved model →
// prompt. A fake transport answers agy 1.5.30's measured shapes.
// ---------------------------------------------------------------------------

type Frame = {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
};

/** The qwen default agy's `session/load` reports, with v4.1flash advertised. */
const GATEWAY_MODELS = {
  currentModelId: 'qwen3.8-omni-flash',
  availableModels: [
    { modelId: 'v4.1flash', name: 'v4.1flash' },
    { modelId: 'qwen3.8-omni-flash', name: 'qwen3.8-omni-flash' },
  ],
};
const MODES = {
  currentModeId: 'default',
  availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }],
};

function createOrderAgent(): {
  written: Frame[];
  transport: {
    pid: number;
    write(frame: string): void;
    onMessage(handler: (line: string) => void): void;
    onExit(handler: (reason: string) => void): void;
    isAlive(): boolean;
    terminate(): Promise<void>;
  };
} {
  const written: Frame[] = [];
  let messageHandler: ((line: string) => void) | null = null;
  let alive = true;
  const emit = (frame: Frame): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: Frame['id'], result: unknown): void => emit({ jsonrpc: '2.0', id, result });
  const fail = (id: Frame['id'], code: number, message: string): void =>
    emit({ jsonrpc: '2.0', id, error: { code, message } });

  return {
    written,
    transport: {
      pid: 919_001,
      write(raw: string): void {
        const frame = JSON.parse(raw) as Frame;
        written.push(frame);
        switch (frame.method) {
          case 'initialize':
            reply(frame.id, {
              protocolVersion: 1,
              agentInfo: { name: 'Antigravity ACP Server', version: '1.5.30' },
              authMethods: [{ id: 'oauth-personal' }, { id: 'gateway' }],
              agentCapabilities: { sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} } },
            });
            return;
          case 'authenticate':
            reply(frame.id, { mode: 'gateway' });
            return;
          case 'session/load':
            reply(frame.id, {
              sessionId: frame.params?.sessionId,
              models: GATEWAY_MODELS,
              modes: MODES,
              configOptions: [],
            });
            return;
          case 'session/set_mode':
            reply(frame.id, {});
            return;
          case 'session/set_model':
            reply(frame.id, {});
            return;
          case 'session/prompt':
            reply(frame.id, { stopReason: 'end_turn' });
            return;
          case 'session/close':
            reply(frame.id, {});
            return;
          case 'session/fork':
            fail(frame.id, -32602, 'session/fork is not the direct-edit path');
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

test('the replacement run loads fresh, restores the saved mode and v4.1flash, then prompts — with no fork', async () => {
  const agent = createOrderAgent();
  const connection = new AgyAcpConnection({ createTransport: () => agent.transport });
  const client = new AgyAcpClient(connection);
  await client.initialize();
  await client.authenticate('gateway');

  const session = createAgyResidentSession({
    appSessionId: SESSION_ID,
    hostId: 'agy-host-direct-edit',
    sessionId: 'agy-provider-conversation',
    cwd: WORKSPACE,
  });
  const frames: Array<Record<string, unknown>> = [];
  const writer = {
    send(data: unknown): void {
      frames.push(data as Record<string, unknown>);
    },
    setSessionId(): void {},
  };
  const turn = {
    command: 'NEW-MARKER-DELTA',
    options: { cwd: WORKSPACE, model: 'v4.1flash', permissionMode: 'plan' },
  };

  const acpSessionId = await ensureAgyProviderSession(client, session, turn, writer, () => undefined);
  const applied = await applyAgyTurnSettings({
    client,
    session,
    acpSessionId,
    turn,
    writer: writer as never,
    appSessionId: SESSION_ID,
    gateway: true,
    serviceProfileId: 'direct-edit-profile',
    resolveBuiltinModel: () => null,
    recordResolvedModel: null,
    invalidateProfileCatalog: null,
  });
  assert.equal(applied, true, 'the saved settings were accepted');
  await client.prompt({ sessionId: acpSessionId, text: turn.command });

  const methods = agent.written.map((frame) => String(frame.method));
  const at = (method: string): number => methods.indexOf(method);
  assert.ok(at('session/load') >= 0, 'a fresh load restores the conversation');
  assert.ok(at('session/set_mode') > at('session/load'), 'the saved mode is applied after the load');
  assert.ok(at('session/set_model') > at('session/set_mode'), 'the saved model is applied after the mode');
  assert.ok(at('session/prompt') > at('session/set_model'), 'the prompt is last');
  assert.equal(at('session/fork'), -1, 'the direct-edit path never forks');

  const setModel = agent.written.find((frame) => frame.method === 'session/set_model');
  assert.equal(setModel?.params?.modelId, 'v4.1flash', 'the qwen load default is corrected to the saved model');
  const setMode = agent.written.find((frame) => frame.method === 'session/set_mode');
  assert.equal(setMode?.params?.modeId, 'plan', 'the saved mode is applied');
  const prompt = agent.written.find((frame) => frame.method === 'session/prompt');
  assert.deepEqual(prompt?.params?.prompt, [{ type: 'text', text: 'NEW-MARKER-DELTA' }]);

  // Read back: the live session reports the restored model and mode, not the
  // defaults `session/load` answered.
  assert.equal(session.modelId, 'v4.1flash');
  assert.equal(session.modeId, 'plan');
  assert.equal(session.permissionMode, 'plan');
  assert.equal(acpSessionId, 'agy-provider-conversation', 'the same conversation is reloaded');
});
