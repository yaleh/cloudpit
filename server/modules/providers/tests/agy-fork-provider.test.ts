/**
 * agy user-facing branch facet (AC-506) — anchor fields, provider fork, app row.
 *
 * Pins the whole bridge AC-505's private-store branch needs before a person can
 * press "fork":
 *
 *   · `fetchHistory` stamps ONE `forkAnchorId` on each settled turn's last
 *     assistant text row (`agy-assistant-<step>`); user rows keep only
 *     `transcriptAnchorId`, and the running final turn / an unfinished tool turn
 *     carry no anchor;
 *   · `AgyForkProvider` maps that assistant step back to the typed prompt that
 *     opened the turn, copies the store through AC-505's shared core, sends NO
 *     ACP `session/fork`, and returns the target provider id + transcript path;
 *   · `sessionsService.forkSessionById` writes a self-contained app row that
 *     inherits model/effort/permission/lifecycle/service_profile, points
 *     `forked_from_session_id` at the source, and writes NO
 *     `session_edit_fork_sources` row;
 *   · the source row / private store / profile are unchanged, `supportsSessionForking`
 *     stays false (the frontend gate), and the facet—not the flag—is the gate;
 *   · every failure answers a readable code and creates no app row.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-fork-provider.test.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  closeConnection,
  getConnection,
  initializeDatabase,
  sessionEditForkSourcesDb,
  sessionProfileBindingDb,
  sessionsDb,
} from '@/modules/database/index.js';
import { AgyForkProvider } from '@/modules/providers/list/agy/sessions/agy-fork.provider.js';
import {
  collectAgyForkAnchorIds,
  resolveAgyForkAnchorUserStep,
} from '@/modules/providers/list/agy/sessions/agy-fork-anchors.js';
import { conversationPaths } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';
import {
  createAgyPrivateStoreForkService,
  storageSha,
  type AgyPrivateStoreForkDeps,
} from '@/modules/providers/list/agy/sessions/agy-private-store-fork.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { sessionsService } from '@/modules/providers/services/sessions/sessions.service.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import type { NormalizedMessage } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { createHistoryEditFixture, readTranscriptRows } from './agy-session-history-edit.fixtures.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIRECTORY, '../../../..');
const readRepoFile = (relative: string): string => readFileSync(path.join(REPO_ROOT, relative), 'utf8');

// ---------------------------------------------------------------------------
// Sandbox / database
// ---------------------------------------------------------------------------

type Sandbox = { dir: string };

async function withDatabase<T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-fork-provider-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  try {
    return await run({ dir });
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

type TranscriptRow = {
  step_index: number;
  type: 'USER_INPUT' | 'PLANNER_RESPONSE' | 'GENERIC';
  content?: string;
  thinking?: string;
  tool_calls?: Array<{ name: string; args: unknown }>;
};

/** Writes a measured-shape `transcript_full.jsonl` and returns its path. */
async function writeTranscript(
  dir: string,
  name: string,
  rows: readonly TranscriptRow[],
): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${name}.jsonl`);
  const lines = rows.map((row) => JSON.stringify({
    source: row.type === 'USER_INPUT' ? 'USER_EXPLICIT' : 'MODEL',
    status: 'DONE',
    created_at: new Date(Date.UTC(2026, 11, 14, 10, 0, row.step_index)).toISOString(),
    ...row,
  }));
  await writeFile(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

/** An app-owned agy row with a provider binding and a transcript path. */
function seedBoundSession(input: {
  sessionId: string;
  projectPath: string;
  customName: string;
  providerSessionId: string;
  jsonlPath: string;
}): void {
  sessionsDb.createAppSession(input.sessionId, 'agy', input.projectPath, input.customName);
  sessionsDb.assignProviderSessionId(input.sessionId, input.providerSessionId);
  getConnection()
    .prepare('UPDATE sessions SET jsonl_path = ? WHERE session_id = ?')
    .run(input.jsonlPath, input.sessionId);
}

const appSessionCount = (): number =>
  (getConnection().prepare('SELECT count(*) AS n FROM sessions').get() as { n: number }).n;

/**
 * A store whose generation records match the measured post-turn shape: the
 * anchor turn's own generation retains the prefix prompt, and the tail
 * generations retain only tail text. The materializer refuses a target whose
 * kept rows still name dropped text, so this is the same fixture the AC-505
 * criterion forks.
 */
function copyableFixture(home: string): ReturnType<typeof createHistoryEditFixture> {
  return createHistoryEditFixture({
    home,
    anchorStepIndex: 0,
    subagent: true,
    generationRecords: [
      { steps: [1], texts: [] },
      { steps: [4], texts: ['KEEP-MARKER-BETA'] },
      { steps: [6], texts: ['OLD-MARKER-GAMMA'] },
      { steps: [1], texts: ['OLD-MARKER-ALPHA'] },
    ],
    extraParentReferenceIndices: [5],
  });
}

// ---------------------------------------------------------------------------
// Anchors — AC3
// ---------------------------------------------------------------------------

const STABLE_ROWS: readonly TranscriptRow[] = [
  { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nfirst question\n</USER_REQUEST>' },
  {
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    content: 'let me look.',
    thinking: 'reasoning that is not an answer row',
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'true' } }],
  },
  { step_index: 2, type: 'GENERIC', content: 'Command exited with code 0.\nCommand output:\nok' },
  { step_index: 3, type: 'PLANNER_RESPONSE', content: 'first answer' },
  { step_index: 4, type: 'USER_INPUT', content: '<USER_REQUEST>\nsecond question\n</USER_REQUEST>' },
  { step_index: 5, type: 'PLANNER_RESPONSE', content: 'second answer' },
  { step_index: 6, type: 'USER_INPUT', content: '<USER_REQUEST>\nthird question\n</USER_REQUEST>' },
  { step_index: 7, type: 'PLANNER_RESPONSE', content: 'third answer' },
];

const INCOMPLETE_ROWS: readonly TranscriptRow[] = [
  { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nfirst question\n</USER_REQUEST>' },
  { step_index: 1, type: 'PLANNER_RESPONSE', content: 'first answer' },
  { step_index: 2, type: 'USER_INPUT', content: '<USER_REQUEST>\nsecond question\n</USER_REQUEST>' },
  { step_index: 3, type: 'PLANNER_RESPONSE', content: 'partial answer' },
  { step_index: 4, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 9' } }] },
];

const anchorsOf = (messages: readonly NormalizedMessage[]): string[] =>
  messages.filter((message) => message.forkAnchorId).map((message) => message.forkAnchorId as string);

test('(AC3) every settled turn anchors on its last assistant text row, and only that row', async () => {
  await withDatabase(async ({ dir }) => {
    const transcript = await writeTranscript(dir, 'stable', STABLE_ROWS);
    sessionsDb.createSession('conv-anchor-stable', 'agy', path.join(dir, 'workspace'), 'Anchor', undefined, undefined, transcript);

    const history = await new AgySessionsProvider().fetchHistory('conv-anchor-stable');
    assert.deepEqual(
      anchorsOf(history.messages),
      ['agy-assistant-3', 'agy-assistant-5', 'agy-assistant-7'],
      'each turn anchors on exactly its newest assistant prose row',
    );

    // The anchor rows are assistant text; reasoning/tool rows never carry one.
    for (const message of history.messages) {
      if (message.forkAnchorId) {
        assert.equal(message.kind, 'text');
        assert.equal(message.role, 'assistant');
      }
    }
    assert.ok(
      history.messages.some((message) => message.kind === 'thinking'),
      'the fixture must carry a reasoning row for the negative arm to mean anything',
    );
    assert.equal(
      history.messages.some((message) => message.kind === 'tool_use' && message.forkAnchorId),
      false,
      'tool calls are not branch points',
    );
    // User rows keep their edit anchor and never gain the fork anchor.
    const users = history.messages.filter((message) => message.kind === 'text' && message.role === 'user');
    assert.equal(users.length, 3);
    for (const user of users) {
      assert.equal(user.forkAnchorId, undefined);
      assert.ok(user.transcriptAnchorId, 'typed prompts stay addressable for editing');
    }
  });
});

test('(AC3) a running session withholds the final turn; an unfinished tool turn is never anchored', async () => {
  await withDatabase(async ({ dir }) => {
    const stable = await writeTranscript(dir, 'stable-running', STABLE_ROWS);
    sessionsDb.createSession('conv-anchor-running', 'agy', path.join(dir, 'workspace'), 'Running', undefined, undefined, stable);

    const running = await new AgySessionsProvider().fetchHistory('conv-anchor-running', { running: true });
    assert.deepEqual(
      anchorsOf(running.messages),
      ['agy-assistant-3', 'agy-assistant-5'],
      'the final turn is still being written and must not offer an anchor',
    );

    const interrupted = await writeTranscript(dir, 'interrupted', INCOMPLETE_ROWS);
    sessionsDb.createSession('conv-anchor-interrupted', 'agy', path.join(dir, 'workspace'), 'Interrupted', undefined, undefined, interrupted);

    const idle = await new AgySessionsProvider().fetchHistory('conv-anchor-interrupted');
    assert.deepEqual(
      anchorsOf(idle.messages),
      ['agy-assistant-1'],
      'a turn whose tool never returned is not an answer to branch from',
    );
    assert.ok(idle.turnInterrupted, 'the idle reading still names the unfinished call');
  });
});

test('(AC3) the anchor collector withholds the same turns from raw normalized messages', () => {
  const messages: NormalizedMessage[] = [
    { id: 'agy-user-0', sessionId: 's', timestamp: '', provider: 'agy', kind: 'text', role: 'user', content: 'q1' },
    { id: 'agy-assistant-1', sessionId: 's', timestamp: '', provider: 'agy', kind: 'text', role: 'assistant', content: 'a1' },
    { id: 'agy-user-2', sessionId: 's', timestamp: '', provider: 'agy', kind: 'text', role: 'user', content: 'q2' },
    { id: 'agy-assistant-3', sessionId: 's', timestamp: '', provider: 'agy', kind: 'text', role: 'assistant', content: 'a2' },
  ];
  assert.deepEqual([...collectAgyForkAnchorIds(messages, false)], ['agy-assistant-1', 'agy-assistant-3']);
  assert.deepEqual([...collectAgyForkAnchorIds(messages, true)], ['agy-assistant-1']);

  const openCall: NormalizedMessage[] = [
    ...messages,
    { id: 'agy-tool-4-0', sessionId: 's', timestamp: '', provider: 'agy', kind: 'tool_use', toolName: 'run_command', toolId: 'agy-tool-4-0' },
  ];
  assert.deepEqual(
    [...collectAgyForkAnchorIds(openCall, false)].filter((id) => id === 'agy-assistant-3'),
    [],
    'an open tool withholds its turn',
  );
});

// ---------------------------------------------------------------------------
// Provider fork — AC2/AC5/AC6
// ---------------------------------------------------------------------------

type FakeAcp = { methods: string[] };

/** A fake ACP connection: `session/new` answers the target id and every request is recorded. */
function fakeConnection(targetId: string, methods: string[]): unknown {
  return {
    initialize: async () => ({ agentCapabilities: {} }),
    request: async (method: string) => {
      methods.push(method);
      return method === 'session/new' ? { sessionId: targetId } : {};
    },
    close: async () => undefined,
  };
}

function realForkService(
  fixture: ReturnType<typeof createHistoryEditFixture>,
  targetId: string,
  acp: FakeAcp,
  extra: Partial<AgyPrivateStoreForkDeps> = {},
): ReturnType<typeof createAgyPrivateStoreForkService> {
  return createAgyPrivateStoreForkService({
    roots: fixture.roots,
    version: () => '1.5.30',
    createConnection: () => fakeConnection(targetId, acp.methods) as never,
    resolveProfileLaunch: (options) => ({
      serviceProfileId: typeof options.serviceProfileId === 'string' ? options.serviceProfileId : 'google-official',
      authMethod: 'oauth-personal',
      gateway: false,
      environment: {},
    }),
    ...extra,
  });
}

test('(AC2) the assistant anchor maps back to the typed prompt that opened the turn', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-fork-anchor-map-'));
  try {
    const rows = readTranscriptRows(await writeTranscript(dir, 'map', STABLE_ROWS));
    assert.equal(resolveAgyForkAnchorUserStep(rows, 'agy-assistant-3'), 0);
    assert.equal(resolveAgyForkAnchorUserStep(rows, 'agy-assistant-5'), 4);
    assert.equal(resolveAgyForkAnchorUserStep(rows, 'agy-user-4'), 4);
    assert.equal(resolveAgyForkAnchorUserStep(rows), 6, 'no anchor keeps the whole conversation (final turn)');
    assert.equal(resolveAgyForkAnchorUserStep(rows, 'not-an-anchor'), null);
    assert.equal(resolveAgyForkAnchorUserStep(rows, 'agy-assistant-99'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('(AC2/AC6) the provider copies the store, returns the target id/path, and sends no ACP session/fork', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-fork-provider-direct-'));
  try {
    const fixture = copyableFixture(path.join(dir, 'home'));
    const acp: FakeAcp = { methods: [] };
    const service = realForkService(fixture, 'target-direct', acp);
    const provider = new AgyForkProvider({ forkToNewConversation: service.forkToNewConversation });

    const result = await provider.forkSession({
      providerSessionId: fixture.conversationId,
      jsonlPath: fixture.paths.full,
      projectPath: '/workspace/agy-fork',
      upToAnchorId: 'agy-assistant-1',
      serviceProfileId: 'google-official',
    });

    assert.deepEqual(result, {
      providerSessionId: 'target-direct',
      jsonlPath: conversationPaths(fixture.roots, 'target-direct').full,
    });
    assert.ok(acp.methods.includes('session/new'), 'the target id is allocated by session/new');
    assert.equal(
      acp.methods.filter((method) => method === 'session/fork').length,
      0,
      'the private-store branch must never send the ACP fork verb',
    );
    assert.deepEqual(readTranscriptRows(result.jsonlPath).map((row) => row.step_index), [0, 1, 2]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('(AC6) readable refusals: missing transcript, malformed anchor, storage failure', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-fork-provider-refusal-'));
  try {
    const fixture = copyableFixture(path.join(dir, 'home'));
    const provider = new AgyForkProvider({
      forkToNewConversation: async () => { throw new Error('storage exploded'); },
    });

    await assert.rejects(
      () => provider.forkSession({
        providerSessionId: fixture.conversationId,
        jsonlPath: path.join(dir, 'missing.jsonl'),
        projectPath: '/workspace',
      }),
      (error: Error & { code?: string }) => error.code === 'FORK_FAILED',
    );
    await assert.rejects(
      () => provider.forkSession({
        providerSessionId: fixture.conversationId,
        jsonlPath: fixture.paths.full,
        projectPath: '/workspace',
        upToAnchorId: 'not-an-anchor',
      }),
      (error: Error & { code?: string }) => error.code === 'FORK_NOT_SUPPORTED',
    );
    await assert.rejects(
      () => provider.forkSession({
        providerSessionId: fixture.conversationId,
        jsonlPath: fixture.paths.full,
        projectPath: '/workspace',
        upToAnchorId: 'agy-assistant-1',
      }),
      (error: Error & { code?: string }) => error.code === 'FORK_FAILED',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// App row — AC4/AC5/AC6
// ---------------------------------------------------------------------------

const SOURCE_ID = 'agy-fork-source';

test('(AC4/AC5) a fork becomes a self-contained app row that inherits the whole selection', async () => {
  await withDatabase(async ({ dir }) => {
    const fixture = copyableFixture(path.join(dir, 'home'));
    const acp: FakeAcp = { methods: [] };
    const service = realForkService(fixture, 'target-conv', acp);

    seedBoundSession({
      sessionId: SOURCE_ID,
      projectPath: '/workspace/agy-fork',
      customName: 'Original agy session',
      providerSessionId: fixture.conversationId,
      jsonlPath: fixture.paths.full,
    });
    sessionsDb.setSessionEffort(SOURCE_ID, 'xhigh');
    sessionsDb.setSessionPermissionMode(SOURCE_ID, 'plan');
    sessionsDb.setSessionLifecycleMode(SOURCE_ID, 'resident');
    sessionProfileBindingDb.write(SOURCE_ID, {
      model: 'gemini-4-hydrogen-high',
      serviceProfileId: 'google-official',
    });

    const sourceBefore = sessionsDb.getSessionById(SOURCE_ID);
    const profileBefore = sessionProfileBindingDb.read(SOURCE_ID);
    const storeBefore = storageSha(fixture.paths);
    const transcriptSha = createHash('sha256').update(readFileSync(fixture.paths.full)).digest('hex');
    const rowsBefore = appSessionCount();

    const agy = providerRegistry.resolveProvider('agy') as { fork?: IProviderFork };
    const realFork = agy.fork;
    Object.defineProperty(agy, 'fork', {
      value: new AgyForkProvider({ forkToNewConversation: service.forkToNewConversation }),
      configurable: true,
      writable: true,
    });
    let result: Awaited<ReturnType<typeof sessionsService.forkSessionById>>;
    try {
      // The anchor comes from the field the product writes, not from a literal.
      const history = await new AgySessionsProvider().fetchHistory(SOURCE_ID);
      const firstAnswer = history.messages.find((message) => message.content === 'reply one');
      assert.ok(firstAnswer?.forkAnchorId, 'the first turn must offer the branch anchor');
      result = await sessionsService.forkSessionById(SOURCE_ID, {
        upToAnchorId: firstAnswer.forkAnchorId,
      });
    } finally {
      Object.defineProperty(agy, 'fork', { value: realFork, configurable: true, writable: true });
    }

    assert.equal(appSessionCount(), rowsBefore + 1, 'exactly one app row was created');
    const forked = sessionsDb.getSessionById(result.sessionId);
    assert.ok(forked);
    const target = conversationPaths(fixture.roots, 'target-conv');
    assert.equal(forked?.provider, 'agy');
    assert.equal(forked?.provider_session_id, 'target-conv');
    assert.equal(forked?.jsonl_path, target.full);
    assert.equal(forked?.forked_from_session_id, SOURCE_ID);
    assert.equal(forked?.custom_name, 'Original agy session', 'the branch keeps the topic, not a "(fork)" suffix');
    assert.equal(forked?.model, 'gemini-4-hydrogen-high');
    assert.equal(forked?.effort, 'xhigh');
    assert.equal(forked?.permission_mode, 'plan');
    assert.equal(sessionsDb.getSessionLifecycleMode(result.sessionId), 'resident');
    assert.equal(
      sessionProfileBindingDb.read(result.sessionId)?.service_profile_id,
      'google-official',
      'the branch allocates under the source gateway/profile',
    );
    // A branch is self-contained: no parent projection row is needed to read it.
    assert.equal(sessionEditForkSourcesDb.read(result.sessionId), null);
    assert.deepEqual(readTranscriptRows(target.full).map((row) => row.step_index), [0, 1, 2]);

    // The source is untouched in every dimension the fork could reach.
    const sourceAfter = sessionsDb.getSessionById(SOURCE_ID);
    assert.equal(sourceAfter?.provider_session_id, sourceBefore?.provider_session_id);
    assert.equal(sourceAfter?.jsonl_path, sourceBefore?.jsonl_path);
    assert.equal(sourceAfter?.model, sourceBefore?.model);
    assert.equal(sourceAfter?.effort, sourceBefore?.effort);
    assert.equal(sourceAfter?.permission_mode, sourceBefore?.permission_mode);
    assert.deepEqual(sessionProfileBindingDb.read(SOURCE_ID), profileBefore);
    assert.deepEqual(storageSha(fixture.paths), storeBefore, 'the source private store must be byte-identical');
    assert.equal(
      createHash('sha256').update(readFileSync(fixture.paths.full)).digest('hex'),
      transcriptSha,
      'the source transcript must be byte-identical',
    );
    console.log(
      `sourceSha=${transcriptSha} rowsBefore=${rowsBefore} rowsAfter=${appSessionCount()} `
        + `acpMethods=${acp.methods.join(',')} acpForkCalls=${acp.methods.filter((m) => m === 'session/fork').length}`,
    );
  });
});

test('(AC5/AC6) capability is true after the real acceptance; the facet—not the flag—is the gate; profile/running refusals write no row', async () => {
  await withDatabase(async ({ dir }) => {
    const capabilities = providerCapabilitiesService.getProviderCapabilities('agy');
    // AC-507's real 1.5.30 acceptance is the reading behind this bit; the
    // AC-506 facet arm below still proves the bit alone is not the mechanism.
    assert.equal(capabilities.supportsSessionForking, true, 'the real acceptance flipped the user-visible branch on');
    assert.equal(typeof providerRegistry.resolveProvider('agy').fork?.forkSession, 'function');

    // The frontend draws the fork action only from the capability bit.
    assert.match(
      readRepoFile('src/modules/chat-session/hooks/useChatProviderState.ts'),
      /const supportsSessionForking = Boolean\(providerCapabilities\?\.\[provider\]\?\.supportsSessionForking\);/,
    );
    assert.match(
      readRepoFile('src/modules/chat/ChatInterface.tsx'),
      /onForkFromMessage=\{!readOnly && supportsSessionForking \? handleForkFromMessage : undefined\}/,
    );

    const fixture = copyableFixture(path.join(dir, 'home'));
    seedBoundSession({
      sessionId: SOURCE_ID,
      projectPath: '/workspace/agy-fork',
      customName: 'Original agy session',
      providerSessionId: fixture.conversationId,
      jsonlPath: fixture.paths.full,
    });

    const agy = providerRegistry.resolveProvider('agy') as { fork?: IProviderFork };
    const realFork = agy.fork;

    // Negative control: with no facet mounted a forking provider id still
    // refuses (`FORK_NOT_SUPPORTED`), so the flag alone cannot enable it.
    Object.defineProperty(agy, 'fork', { value: undefined, configurable: true, writable: true });
    try {
      const before = appSessionCount();
      await assert.rejects(
        () => sessionsService.forkSessionById(SOURCE_ID),
        (error: Error & { code?: string }) => error.code === 'FORK_NOT_SUPPORTED',
      );
      assert.equal(appSessionCount(), before, 'a refused fork creates no row');
    } finally {
      Object.defineProperty(agy, 'fork', { value: realFork, configurable: true, writable: true });
    }

    // A running source refuses inside AC-505's gate, before allocating a target.
    const runningService = realForkService(fixture, 'target-running', { methods: [] }, {
      isSourceRunning: () => true,
    });
    Object.defineProperty(agy, 'fork', {
      value: new AgyForkProvider({ forkToNewConversation: runningService.forkToNewConversation }),
      configurable: true,
      writable: true,
    });
    try {
      const before = appSessionCount();
      await assert.rejects(
        () => sessionsService.forkSessionById(SOURCE_ID, { upToAnchorId: 'agy-assistant-1' }),
        (error: Error & { code?: string }) => error.code === 'RUN_IN_PROGRESS',
      );
      assert.equal(appSessionCount(), before);
    } finally {
      Object.defineProperty(agy, 'fork', { value: realFork, configurable: true, writable: true });
    }

    // A deleted/unavailable service profile is refused by the launch resolver.
    const profileService = realForkService(fixture, 'target-profile', { methods: [] }, {
      resolveProfileLaunch: () => {
        throw new AppError('Unknown or unavailable agy service profile "gone".', {
          code: 'AGY_SERVICE_PROFILE_UNKNOWN',
          statusCode: 409,
        });
      },
    });
    Object.defineProperty(agy, 'fork', {
      value: new AgyForkProvider({ forkToNewConversation: profileService.forkToNewConversation }),
      configurable: true,
      writable: true,
    });
    try {
      const before = appSessionCount();
      await assert.rejects(
        () => sessionsService.forkSessionById(SOURCE_ID, { upToAnchorId: 'agy-assistant-1' }),
        (error: Error & { code?: string }) => error.code === 'AGY_SERVICE_PROFILE_UNKNOWN',
      );
      assert.equal(appSessionCount(), before);
      assert.equal(readTranscriptRows(fixture.paths.full).length > 0, true);
    } finally {
      Object.defineProperty(agy, 'fork', { value: realFork, configurable: true, writable: true });
    }

    // A source that never produced a transcript is refused by the service.
    const before = appSessionCount();
    sessionsDb.createAppSession('agy-never-ran', 'agy', '/workspace/agy-fork', 'Never ran');
    await assert.rejects(
      () => sessionsService.forkSessionById('agy-never-ran'),
      (error: Error & { code?: string }) => error.code === 'FORK_SOURCE_NOT_READY',
    );
    assert.equal(appSessionCount(), before + 1, 'the source row exists; the fork adds nothing');
    await assert.rejects(
      () => sessionsService.forkSessionById('agy-no-such-session'),
      (error: Error & { code?: string }) => error.code === 'SESSION_NOT_FOUND',
    );
  });
});
