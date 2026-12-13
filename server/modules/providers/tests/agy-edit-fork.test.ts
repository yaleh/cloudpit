/**
 * agy edit-and-resend Phase 2 — the fork that generalises past the first prompt.
 *
 * WHY THIS FILE EXISTS. Phase 1 could only replace the first prompt (empty
 * binding, no fork). Phase 2 maps ANY typed prompt row (`agy-user-<stepIndex>`)
 * to the previous turn's provider step and branches there with `session/fork`
 * (measured 1.5.30, `docs/proposals/agy-provider-integration.md` §10). This file
 * pins the contract the gateway depends on:
 *
 *  1. A non-first anchor resolves to `step-<previousUserStep>` and an edit
 *     triggers exactly ONE `session/fork` whose params carry the nested
 *     `_meta.jetbrains.air.fork.messageId` shape (the only one agy consumes).
 *  2. The new provider session id is written into the binding, the old id is
 *     retired in `superseded_provider_sessions`, and the fork source row lands
 *     in the SAME transaction (both visible, or neither).
 *  3. Every fork failure — `-32602`, a request timeout, a profile/launch failure
 *     — throws BEFORE the binding changes: the old binding and old transcript
 *     stay exactly as they were, so no run can start against a half-moved
 *     session.
 *  4. The version gate: a build whose `initialize` does not advertise
 *     `sessionCapabilities.fork` answers a non-first anchor `null`
 *     (`EDIT_NOT_SUPPORTED` at the gateway) and never sends `session/fork`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-edit-fork.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  getConnection,
  initializeDatabase,
  runMigrations,
  sessionEditForkSourcesDb,
  sessionsDb,
} from '@/modules/database/index.js';
import { AgyAcpConnection } from '@/modules/providers/list/agy/acp/agy-acp-connection.js';
import { createAgyEditForkService } from '@/modules/providers/list/agy/host/agy-edit-fork.service.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
import type { AgyResidentProfileResolution } from '@/modules/providers/list/agy/host/agy-resident-launch.js';

const SESSION_ID = 'conv-edit-fork';
const OLD_PROVIDER_ID = SESSION_ID;
const NEW_PROVIDER_ID = 'forked-conversation-1';
const FORKED_TRANSCRIPT = '/tmp/forked/transcript_full.jsonl';

/** Three typed turns; editing turn 3 forks at turn 2's user step (`step-2`). */
const TRANSCRIPT_ROWS = [
  { type: 'USER_INPUT', step_index: 0, created_at: '2026-12-13T10:00:00.000Z', content: '<USER_REQUEST>ALPHA</USER_REQUEST>' },
  { type: 'PLANNER_RESPONSE', step_index: 1, created_at: '2026-12-13T10:00:01.000Z', content: 'alpha reply' },
  { type: 'USER_INPUT', step_index: 2, created_at: '2026-12-13T10:00:02.000Z', content: '<USER_REQUEST>BETA</USER_REQUEST>' },
  { type: 'PLANNER_RESPONSE', step_index: 3, created_at: '2026-12-13T10:00:03.000Z', content: 'beta reply' },
  { type: 'USER_INPUT', step_index: 4, created_at: '2026-12-13T10:00:04.000Z', content: '<USER_REQUEST>GAMMA</USER_REQUEST>' },
  { type: 'PLANNER_RESPONSE', step_index: 5, created_at: '2026-12-13T10:00:05.000Z', content: 'gamma reply' },
];

type Frame = {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
};

type ForkBehaviour = 'success' | 'invalid-params' | 'timeout' | 'auth-failure';

type FakeAgent = {
  transport: {
    pid: number;
    write(frame: string): void;
    onMessage(handler: (line: string) => void): void;
    onExit(handler: (reason: string) => void): void;
    isAlive(): boolean;
    terminate(): Promise<void>;
  };
  written: Frame[];
};

/**
 * A 1.5.30-shaped agent stand-in at the JSON-RPC envelope level.
 *
 * `forkAdvertised` models the version gate; `behaviour` picks the fork arm.
 * `session/fork` params are recorded verbatim so the nested `_meta` shape and
 * the `step-N` message id are asserted from the wire, not from the caller.
 */
function createFakeAgent(options: {
  forkAdvertised: boolean;
  behaviour: ForkBehaviour;
  newSessionId?: string;
}): FakeAgent {
  const written: Frame[] = [];
  let messageHandler: ((line: string) => void) | null = null;
  let alive = true;

  const emit = (frame: Frame): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: Frame['id'], result: unknown): void => emit({ jsonrpc: '2.0', id, result });
  const fail = (id: Frame['id'], code: number, message: string): void =>
    emit({ jsonrpc: '2.0', id, error: { code, message } });

  const sessionCapabilities = options.forkAdvertised
    ? { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} }
    : { resume: {}, close: {}, load: {}, list: {} };

  return {
    written,
    transport: {
      pid: 515_001,
      write(raw: string): void {
        const frame = JSON.parse(raw) as Frame;
        written.push(frame);
        switch (frame.method) {
          case 'initialize':
            reply(frame.id, {
              protocolVersion: 1,
              agentInfo: { name: 'Antigravity ACP Server', version: '1.5.30' },
              authMethods: [{ id: 'oauth-personal', name: 'oauth-personal' }],
              agentCapabilities: { sessionCapabilities },
            });
            return;
          case 'authenticate': {
            if (options.behaviour === 'auth-failure') {
              fail(frame.id, -32602, 'Unsupported auth method: "gateway"');
              return;
            }
            reply(frame.id, {});
            return;
          }
          case 'session/fork': {
            if (options.behaviour === 'invalid-params') {
              fail(
                frame.id,
                -32602,
                `Failed to fork session ${String(frame.params?.sessionId)}: invalid_argument: conversation has no step 999 to fork at`,
              );
              return;
            }
            if (options.behaviour === 'timeout') {
              // Never reply: the caller's bounded window must fire.
              return;
            }
            reply(frame.id, {
              sessionId: options.newSessionId ?? NEW_PROVIDER_ID,
              models: { currentModelId: 'v4.1flash', availableModels: [] },
              modes: { currentModeId: 'default', availableModes: [] },
              configOptions: [],
            });
            return;
          }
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

/** The profile every fake launch resolves to; nothing touches the real settings. */
const TEST_PROFILE: AgyResidentProfileResolution = {
  serviceProfileId: 'test-profile',
  authMethod: 'gateway',
  gateway: true,
  environment: {},
};

type Sandbox = {
  dir: string;
  transcriptPath: string;
  dispose: () => Promise<void>;
};

async function createSandbox(): Promise<Sandbox> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-edit-fork-'));
  const workspace = path.join(dir, 'workspace');
  await mkdir(workspace, { recursive: true });
  const transcriptPath = path.join(dir, 'transcript_full.jsonl');
  await writeFile(
    transcriptPath,
    `${TRANSCRIPT_ROWS.map((row) => JSON.stringify(row)).join('\n')}\n`,
    'utf8',
  );
  return { dir, transcriptPath, dispose: () => rm(dir, { recursive: true, force: true }) };
}

/** Builds a provider whose fork service runs against `agent` and the sandbox. */
function providerWithAgent(
  agent: FakeAgent | null,
  options: {
    requestTimeoutMs?: number;
    failProfile?: Error;
    newSessionId?: string;
  } = {},
): AgySessionsProvider {
  const editFork = createAgyEditForkService({
    createConnection: () => new AgyAcpConnection({
      createTransport: () => (agent ?? createFakeAgent({ forkAdvertised: true, behaviour: 'success' })).transport,
    }),
    resolveProfileLaunch: () => {
      if (options.failProfile) {
        throw options.failProfile;
      }
      return TEST_PROFILE;
    },
    resolveTranscriptPath: () => FORKED_TRANSCRIPT,
    requestTimeoutMs: options.requestTimeoutMs ?? 5_000,
  });
  return new AgySessionsProvider({ editFork });
}

async function withDatabase<T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'auth.db');
  await initializeDatabase();

  try {
    const workspace = path.join(sandbox.dir, 'workspace');
    sessionsDb.createSession(
      SESSION_ID,
      'agy',
      workspace,
      'Edit-fork session',
      undefined,
      undefined,
      sandbox.transcriptPath,
    );
    return await run(sandbox);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await sandbox.dispose();
  }
}

const beforeBinding = () => {
  const row = sessionsDb.getSessionById(SESSION_ID);
  return {
    providerSessionId: row?.provider_session_id ?? null,
    jsonlPath: row?.jsonl_path ?? null,
  };
};

test('(1) a non-first anchor forks at the previous turn and rebinds atomically', async () => {
  const agent = createFakeAgent({ forkAdvertised: true, behaviour: 'success' });
  await withDatabase(async (sandbox) => {
    const provider = providerWithAgent(agent);

    // Turn 3's prompt; the previous turn's user step is 2.
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-4'), {
      found: true,
      resumeThroughId: 'step-2',
    });
    // Phase 2 keeps the first prompt on the empty-binding path.
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-0'), {
      found: true,
      resumeThroughId: null,
    });
    // A row that is not a typed prompt is not an anchor.
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-1'), {
      found: false,
      resumeThroughId: null,
    });

    await provider.rewindSession(SESSION_ID, 'step-2');

    const forkCalls = agent.written.filter((frame) => frame.method === 'session/fork');
    assert.equal(forkCalls.length, 1, 'exactly one session/fork');
    assert.deepEqual(forkCalls[0].params, {
      mcpServers: [],
      sessionId: OLD_PROVIDER_ID,
      cwd: path.join(sandbox.dir, 'workspace'),
      _meta: { jetbrains: { air: { fork: { messageId: 'step-2' } } } },
    });
    // The version gate's capability probe ran on its own short-lived child;
    // the fork itself then authenticated, forked and released the branch.
    assert.deepEqual(
      agent.written.filter((frame) => frame.method !== 'initialize').map((frame) => frame.method),
      ['authenticate', 'session/fork', 'session/close'],
    );

    const after = sessionsDb.getSessionById(SESSION_ID);
    assert.equal(after?.provider_session_id, NEW_PROVIDER_ID, 'the binding moved to the branch');
    assert.equal(after?.jsonl_path, FORKED_TRANSCRIPT);
    assert.equal(
      sessionsDb.isProviderSessionSuperseded(OLD_PROVIDER_ID, 'agy'),
      true,
      'the pre-edit conversation is retired',
    );
    assert.deepEqual(sessionsDb.getSupersededTranscriptPaths(SESSION_ID), [sandbox.transcriptPath]);

    // The projection source is written by the same binding transaction.
    const forkSource = sessionEditForkSourcesDb.read(SESSION_ID);
    assert.deepEqual(forkSource && {
      parentProviderSessionId: forkSource.parent_provider_session_id,
      parentJsonlPath: forkSource.parent_jsonl_path,
      forkMessageId: forkSource.fork_message_id,
    }, {
      parentProviderSessionId: OLD_PROVIDER_ID,
      parentJsonlPath: sandbox.transcriptPath,
      forkMessageId: 'step-2',
    });
  });
});

test('(2) an invalid fork point throws before the binding changes', async () => {
  const agent = createFakeAgent({ forkAdvertised: true, behaviour: 'invalid-params' });
  await withDatabase(async (sandbox) => {
    const before = beforeBinding();
    const provider = providerWithAgent(agent);

    await assert.rejects(
      () => provider.rewindSession(SESSION_ID, 'step-2'),
      /invalid_argument|Failed to fork/,
    );

    assert.deepEqual(beforeBinding(), before, 'the old binding is untouched');
    assert.equal(sessionsDb.isProviderSessionSuperseded(OLD_PROVIDER_ID, 'agy'), false);
    assert.equal(sessionEditForkSourcesDb.read(SESSION_ID), null);
    assert.equal(agent.written.filter((frame) => frame.method === 'session/fork').length, 1);
    // The transcript the session keeps is still the pre-edit one.
    assert.equal(beforeBinding().jsonlPath, sandbox.transcriptPath);
  });
});

test('(3) a fork timeout throws before the binding changes', async () => {
  const agent = createFakeAgent({ forkAdvertised: true, behaviour: 'timeout' });
  await withDatabase(async () => {
    const before = beforeBinding();
    // Bounded window so the un-answered session/fork fails quickly.
    const provider = providerWithAgent(agent, { requestTimeoutMs: 30 });

    await assert.rejects(
      () => provider.rewindSession(SESSION_ID, 'step-2'),
      /did not answer session\/fork|timed out/,
    );

    assert.deepEqual(beforeBinding(), before, 'the old binding is untouched');
    assert.equal(sessionsDb.isProviderSessionSuperseded(OLD_PROVIDER_ID, 'agy'), false);
    assert.equal(sessionEditForkSourcesDb.read(SESSION_ID), null);
  });
});

test('(4) a profile/launch failure throws before the binding changes', async () => {
  const agent = createFakeAgent({ forkAdvertised: true, behaviour: 'success' });
  await withDatabase(async () => {
    const before = beforeBinding();
    const provider = providerWithAgent(agent, {
      failProfile: new Error('agy service profile "gone" has no credential; refusing to launch.'),
    });

    await assert.rejects(() => provider.rewindSession(SESSION_ID, 'step-2'), /refusing to launch/);

    assert.deepEqual(beforeBinding(), before, 'the old binding is untouched');
    assert.equal(sessionsDb.isProviderSessionSuperseded(OLD_PROVIDER_ID, 'agy'), false);
    assert.equal(agent.written.length, 0, 'no process was spawned when the profile refused');
  });
});

test('(5) an auth failure throws before the binding changes', async () => {
  const agent = createFakeAgent({ forkAdvertised: true, behaviour: 'auth-failure' });
  await withDatabase(async () => {
    const before = beforeBinding();
    const provider = providerWithAgent(agent);

    await assert.rejects(() => provider.rewindSession(SESSION_ID, 'step-2'), /authenticate/);

    assert.deepEqual(beforeBinding(), before);
    assert.equal(sessionsDb.isProviderSessionSuperseded(OLD_PROVIDER_ID, 'agy'), false);
    assert.equal(agent.written.filter((frame) => frame.method === 'session/fork').length, 0);
  });
});

test('(6) version gate: no advertised fork means unsupported and no session/fork', async () => {
  const agent = createFakeAgent({ forkAdvertised: false, behaviour: 'success' });
  await withDatabase(async () => {
    const provider = providerWithAgent(agent);

    // The whole answer is null, which the gateway reports as EDIT_NOT_SUPPORTED.
    assert.equal(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-4'), null);
    // The first prompt is unaffected: it needs no fork.
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-0'), {
      found: true,
      resumeThroughId: null,
    });

    assert.equal(
      agent.written.filter((frame) => frame.method === 'session/fork').length,
      0,
      'no fork may be attempted on a build that does not advertise it',
    );
  });
});

test('(7) the first prompt still detaches without forking', async () => {
  const agent = createFakeAgent({ forkAdvertised: true, behaviour: 'success' });
  await withDatabase(async (sandbox) => {
    const provider = providerWithAgent(agent);

    await provider.rewindSession(SESSION_ID, null);

    const after = sessionsDb.getSessionById(SESSION_ID);
    assert.equal(after?.provider_session_id, null);
    assert.equal(after?.jsonl_path, null);
    assert.equal(sessionsDb.isProviderSessionSuperseded(OLD_PROVIDER_ID, 'agy'), true);
    assert.deepEqual(sessionsDb.getSupersededTranscriptPaths(SESSION_ID), [sandbox.transcriptPath]);
    assert.equal(agent.written.length, 0, 'the first-prompt path never spawns a fork process');
  });
});

test('(8) the fork-source migration upgrades an old database and re-runs as a no-op', async () => {
  await withDatabase(async () => {
    const db = getConnection();
    // Simulate an install that predates the table: drop it, then run the
    // migration chain twice. The second pass must not throw (duplicate table)
    // and the table must exist afterwards.
    db.exec('DROP TABLE session_edit_fork_sources');
    const exists = () => Boolean(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_edit_fork_sources'").get(),
    );
    assert.equal(exists(), false);

    runMigrations(db);
    assert.equal(exists(), true, 'the upgrade creates the table');
    runMigrations(db);
    assert.equal(exists(), true, 'the second run is idempotent');
  });
});
