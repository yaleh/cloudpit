/**
 * agy edit-and-resend Phase 2 — the read-side projection across a fork boundary.
 *
 * WHY THIS FILE EXISTS. `session/fork` keeps the retained prefix in the child
 * provider session's own store but writes ONLY the post-fork suffix to the
 * child's `transcript_full.jsonl` (measured 1.5.30,
 * `docs/proposals/agy-provider-integration.md` §10.5). Reading the child file
 * alone would silently drop the conversation the edit kept. The app therefore
 * records the parent transcript + fork point and feeds the parent's retained
 * rows and the child's rows into ONE reader pass, so the merged history has:
 *
 *  1. the retained prefix and the new turn, with the edited turn gone;
 *  2. inherited row ids (and `fetchHistory` anchors) unchanged;
 *  3. turn/block identities that continue across the boundary — not a second
 *     turn 1 — and tool call/output pairing that still closes in the child turn;
 *  4. usage = parent prefix + child;
 *  5. a READABLE failure when the parent transcript is missing, when the child
 *     renumbers onto the prefix, or when the combined steps are not strictly
 *     increasing. A half history is never presented as the whole conversation.
 *
 * The child-renumbering arm is a positive control: a child that restarts at 0 is
 * remapped onto the prefix's next step and stays unique; only an OVERLAP fails.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-transcript-projection.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  initializeDatabase,
  sessionBindingService,
  sessionEditForkSourcesDb,
  sessionsDb,
} from '@/modules/database/index.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
import { readAgySessionTranscript } from '@/modules/providers/list/agy/sessions/agy-transcript-reader.js';
import type { NormalizedMessage } from '@/shared/types.js';

const SESSION_ID = 'conv-projection';
const OLD_PROVIDER_ID = SESSION_ID;
const NEW_PROVIDER_ID = 'forked-child-1';

/** The parent: three turns. Forking at `step-2` keeps steps 0..3, drops turn 3. */
const PARENT_ROWS = [
  { type: 'USER_INPUT', step_index: 0, created_at: '2026-12-13T10:00:00.000Z', content: '<USER_REQUEST>ALPHA</USER_REQUEST>' },
  { type: 'PLANNER_RESPONSE', step_index: 1, created_at: '2026-12-13T10:00:01.000Z', content: 'ALPHA reply', input_tokens: 10, output_tokens: 5 },
  { type: 'USER_INPUT', step_index: 2, created_at: '2026-12-13T10:00:02.000Z', content: '<USER_REQUEST>BETA</USER_REQUEST>' },
  { type: 'PLANNER_RESPONSE', step_index: 3, created_at: '2026-12-13T10:00:03.000Z', content: 'BETA reply', input_tokens: 20, output_tokens: 7 },
  // The edited-away turn: the fork must not include these rows.
  { type: 'USER_INPUT', step_index: 4, created_at: '2026-12-13T10:00:04.000Z', content: '<USER_REQUEST>GAMMA</USER_REQUEST>' },
  { type: 'PLANNER_RESPONSE', step_index: 5, created_at: '2026-12-13T10:00:05.000Z', content: 'GAMMA reply', input_tokens: 30, output_tokens: 9 },
];

/** The child: starts AFTER the retained prefix (step 4) and appends the new turn. */
const CHILD_ROWS = [
  { type: 'USER_INPUT', step_index: 4, created_at: '2026-12-13T10:01:00.000Z', content: '<USER_REQUEST>DELTA</USER_REQUEST>' },
  {
    type: 'PLANNER_RESPONSE',
    step_index: 5,
    created_at: '2026-12-13T10:01:01.000Z',
    content: 'DELTA reply',
    input_tokens: 40,
    output_tokens: 11,
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'true' } }],
  },
  { type: 'GENERIC', step_index: 6, created_at: '2026-12-13T10:01:02.000Z', content: 'Command exited with code 0.' },
  { type: 'PLANNER_RESPONSE', step_index: 7, created_at: '2026-12-13T10:01:03.000Z', content: 'DELTA done', input_tokens: 50, output_tokens: 13 },
];

type Sandbox = {
  dir: string;
  parentPath: string;
  childPath: string;
  workspace: string;
  writeChild: (rows: readonly unknown[], fileName?: string) => Promise<string>;
  dispose: () => Promise<void>;
};

async function createSandbox(): Promise<Sandbox> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-projection-'));
  const workspace = path.join(dir, 'workspace');
  await mkdir(workspace, { recursive: true });
  const parentPath = path.join(dir, 'parent_full.jsonl');
  const childPath = path.join(dir, 'child_full.jsonl');
  await writeFile(parentPath, `${PARENT_ROWS.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  await writeFile(childPath, `${CHILD_ROWS.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  return {
    dir,
    parentPath,
    childPath,
    workspace,
    async writeChild(rows, fileName = 'renumbered_full.jsonl') {
      const file = path.join(dir, fileName);
      await writeFile(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
      return file;
    },
    dispose: () => rm(dir, { recursive: true, force: true }),
  };
}

async function withDatabase<T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'auth.db');
  await initializeDatabase();
  sessionsDb.createSession(
    SESSION_ID,
    'agy',
    sandbox.workspace,
    'Projection session',
    undefined,
    undefined,
    sandbox.parentPath,
  );
  try {
    return await run(sandbox);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await sandbox.dispose();
  }
}

/** Moves the session onto the child transcript and records the fork source. */
function bindForkedChild(sandbox: Sandbox, childPath = sandbox.childPath): void {
  sessionBindingService.replaceBinding({
    sessionId: SESSION_ID,
    providerSessionId: NEW_PROVIDER_ID,
    jsonlPath: childPath,
    forkSource: {
      sessionId: SESSION_ID,
      parentProviderSessionId: OLD_PROVIDER_ID,
      parentJsonlPath: sandbox.parentPath,
      forkMessageId: 'step-2',
    },
  });
}

const texts = (messages: NormalizedMessage[]): string[] =>
  messages.filter((message) => message.kind === 'text').map((message) => message.content ?? '');

test('(1) prefix + child render as one transcript, with the edited turn gone', async () => {
  await withDatabase(async (sandbox) => {
    const read = await readAgySessionTranscript(SESSION_ID, sandbox.childPath, {
      prefixSource: { parentTranscriptPath: sandbox.parentPath, forkMessageId: 'step-2' },
    });

    assert.deepEqual(texts(read.messages), [
      'ALPHA', 'ALPHA reply',
      'BETA', 'BETA reply',
      'DELTA', 'DELTA reply',
      'DELTA done',
    ]);
    // The edited-away turn is not part of the conversation any more.
    assert.equal(read.messages.some((message) => message.content === 'GAMMA'), false);

    // Inherited rows keep the ids (and therefore the anchors) they always had.
    const prompts = read.messages.filter((message) => message.kind === 'text' && message.role === 'user');
    assert.deepEqual(prompts.map((message) => message.id), ['agy-user-0', 'agy-user-2', 'agy-user-4']);

    // The child's turn continues the parent's numbering, so its block keys do
    // not collide with the prefix's turns. The turn half is the projected step
    // index of the turn-opening row (0, 2, 4 — the same durable anchor the live
    // driver reads from the file), not the transcript's turn ordinal.
    const blockKeys = read.messages
      .filter((message) => message.kind === 'text' && message.role === 'assistant')
      .map((message) => message.blockKey ?? null);
    assert.deepEqual(blockKeys, [
      `agy-${SESSION_ID}-0-1`,
      `agy-${SESSION_ID}-2-1`,
      `agy-${SESSION_ID}-4-1`,
      `agy-${SESSION_ID}-4-2`,
    ]);

    // The child's tool call/output pair closes across the child turn.
    const toolUse = read.messages.find((message) => message.kind === 'tool_use');
    const toolResult = read.messages.find((message) => message.kind === 'tool_result');
    assert.ok(toolUse && toolResult);
    assert.equal(toolUse.toolId, toolResult.toolId);
    assert.equal(toolResult.content, 'Command exited with code 0.');
    assert.equal(toolResult.isError, false);
    assert.deepEqual(read.openToolCalls, [], 'the output closed the call');
  });
});

test('(2) usage counts the parent prefix as well as the child', async () => {
  await withDatabase(async (sandbox) => {
    const read = await readAgySessionTranscript(SESSION_ID, sandbox.childPath, {
      prefixSource: { parentTranscriptPath: sandbox.parentPath, forkMessageId: 'step-2' },
    });
    const spend = read.tokenUsage?.sessionSpend;
    assert.ok(spend, 'a reading exists');
    // 10 + 20 (prefix) + 40 + 50 (child); output 5 + 7 + 11 + 13.
    assert.equal(spend?.inputTokens, 120);
    assert.equal(spend?.outputTokens, 36);
    assert.equal(spend?.totalTokens, 156);
    // The newest request is the child's last step, not a prefix step.
    assert.equal(read.tokenUsage?.lastRequest?.inputTokens, 50);
    assert.equal(read.tokenUsage?.lastRequest?.outputTokens, 13);
  });
});

test('(3) fetchHistory projects through the stored source and anchors every prompt', async () => {
  await withDatabase(async (sandbox) => {
    bindForkedChild(sandbox);

    const history = await new AgySessionsProvider().fetchHistory(SESSION_ID);
    const prompts = history.messages.filter(
      (message) => message.kind === 'text' && message.role === 'user',
    );
    assert.deepEqual(prompts.map((message) => message.content), ['ALPHA', 'BETA', 'DELTA']);
    assert.deepEqual(
      prompts.map((message) => message.transcriptAnchorId),
      ['agy-user-0', 'agy-user-2', 'agy-user-4'],
      'every typed prompt is an edit anchor after the fork',
    );
    assert.equal(
      history.messages.some((message) => message.content === 'GAMMA'),
      false,
      'the edited turn does not come back through the projection',
    );

    // The provider attaches the child's output to its call.
    const toolUse = history.messages.find((message) => message.kind === 'tool_use');
    assert.deepEqual(toolUse?.toolResult, { content: 'Command exited with code 0.', isError: false });
  });
});

test('(4) a child that renumbers from 0 is remapped and stays unique', async () => {
  await withDatabase(async (sandbox) => {
    const renumbered = await sandbox.writeChild([
      { type: 'USER_INPUT', step_index: 0, created_at: '2026-12-13T10:01:00.000Z', content: '<USER_REQUEST>DELTA</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', step_index: 1, created_at: '2026-12-13T10:01:01.000Z', content: 'DELTA reply' },
    ]);
    bindForkedChild(sandbox, renumbered);

    const history = await new AgySessionsProvider().fetchHistory(SESSION_ID);
    const prompts = history.messages.filter(
      (message) => message.kind === 'text' && message.role === 'user',
    );
    // Prefix ends at step 3, so the zero-based child resumes at step 4.
    assert.deepEqual(prompts.map((message) => message.id), ['agy-user-0', 'agy-user-2', 'agy-user-4']);
    assert.deepEqual(texts(history.messages), ['ALPHA', 'ALPHA reply', 'BETA', 'BETA reply', 'DELTA', 'DELTA reply']);
  });
});

test('(5) a missing parent transcript is a readable failure, not a truncated history', async () => {
  await withDatabase(async (sandbox) => {
    bindForkedChild(sandbox);
    await rm(sandbox.parentPath, { force: true });

    await assert.rejects(
      async () => readAgySessionTranscript(SESSION_ID, sandbox.childPath, {
        prefixSource: { parentTranscriptPath: sandbox.parentPath, forkMessageId: 'step-2' },
      }),
      /is missing; refusing to show a partial history/,
    );

    // The provider surface propagates it rather than serving the child suffix.
    await assert.rejects(
      () => new AgySessionsProvider().fetchHistory(SESSION_ID),
      /refusing to show a partial history/,
    );
  });
});

test('(6) a child that overlaps the retained prefix fails closed', async () => {
  await withDatabase(async (sandbox) => {
    const overlapping = await sandbox.writeChild([
      { type: 'USER_INPUT', step_index: 2, created_at: '2026-12-13T10:01:00.000Z', content: '<USER_REQUEST>DELTA</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', step_index: 3, created_at: '2026-12-13T10:01:01.000Z', content: 'DELTA reply' },
    ]);

    await assert.rejects(
      async () => readAgySessionTranscript(SESSION_ID, overlapping, {
        prefixSource: { parentTranscriptPath: sandbox.parentPath, forkMessageId: 'step-2' },
      }),
      /restarts at step 2|not strictly increasing/,
    );
  });
});

test('(7) an unrecorded fork point in the parent fails closed', async () => {
  await withDatabase(async (sandbox) => {
    await assert.rejects(
      async () => readAgySessionTranscript(SESSION_ID, sandbox.childPath, {
        prefixSource: { parentTranscriptPath: sandbox.parentPath, forkMessageId: 'step-99' },
      }),
      /does not contain step-99/,
    );
  });
});

test('(8) a non-forked session reads its own file with no projection', async () => {
  await withDatabase(async (sandbox) => {
    // No binding replacement: the session still points at the parent file and
    // has no fork source, so the reader returns exactly that transcript.
    const history = await new AgySessionsProvider().fetchHistory(SESSION_ID);
    assert.deepEqual(texts(history.messages), [
      'ALPHA', 'ALPHA reply',
      'BETA', 'BETA reply',
      'GAMMA', 'GAMMA reply',
    ]);
    assert.equal(sessionEditForkSourcesDb.read(SESSION_ID), null);
    // The explicit-path read without a source projects nothing either.
    const direct = await readAgySessionTranscript(SESSION_ID, sandbox.childPath);
    assert.deepEqual(texts(direct.messages), ['DELTA', 'DELTA reply', 'DELTA done']);
  });
});
