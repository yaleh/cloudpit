/**
 * agy — the model's `thinking` is a transcript row, drawn BEFORE the step it belongs to.
 *
 * WHY THIS FILE EXISTS. A `PLANNER_RESPONSE` row carries the thought that produced the
 * step in its own `thinking` field, and the reader used to drop it: only `content` was
 * read. The chat therefore had no thinking row for a persisted turn, while the live
 * stream kept appending one per `agent_thought_chunk` — stamped with the CLIENT clock,
 * which is always later than the row's `created_at`, so the block sorted AFTER the body
 * it explains.
 *
 * THE READINGS, each a property of the row order this file pins:
 *
 *  1. A step that both thought and spoke yields `thinking` then `text`, both stamped with
 *     the step's own instant — a tie the stable order resolves in the array's favour, so
 *     the thought precedes the reply it produced.
 *  2. A step that thought and then ACTED yields `thinking` then its `tool_use` rows: a
 *     thought before a tool call is still a thought, and the call-only branch cannot be
 *     allowed to swallow it (it has no `content`, so the prose reader answers null).
 *  3. The single-row `normalizeMessage` path mirrors the file reader exactly — one step,
 *     the same rows in the same order — because the driver and the history read share one
 *     vocabulary.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-transcript-thinking.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
import { readAgyTranscriptThinking } from '@/modules/providers/list/agy/sessions/agy-transcript-format.js';
import type { NormalizedMessage } from '@/shared/types.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const THINKING_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'agy-transcript-thinking.jsonl');

/** The step's thought, exactly as the fixture records it (no envelope, no trimming). */
const FIRST_THOUGHT = 'The user asked about the fixture directory, so I should list it before answering.';
const SECOND_THOUGHT = 'Reading the file is cheaper than guessing, so run tail on it.';

type Sandbox = { dir: string; dispose: () => Promise<void> };

async function createSandbox(): Promise<Sandbox> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-thinking-rows-'));
  return { dir, dispose: () => rm(dir, { recursive: true, force: true }) };
}

async function withDatabase<T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  try {
    return await run(sandbox);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await sandbox.dispose();
  }
}

/** The row shape every assertion reads: `kind:role-or-tool → …`, ids included. */
const describeRows = (messages: NormalizedMessage[]): string[] =>
  messages.map((message) => `${message.kind}:${message.id}`);

const indexOfRow = (messages: NormalizedMessage[], id: string): number =>
  messages.findIndex((message) => message.id === id);

test('a planner row that thought and spoke yields its thinking row before its text row', async () => {
  await withDatabase(async (sandbox) => {
    const workspace = path.join(sandbox.dir, 'workspace');
    await mkdir(workspace, { recursive: true });
    sessionsDb.createSession(
      'conv-thinking',
      'agy',
      workspace,
      'Thinking session',
      undefined,
      undefined,
      THINKING_FIXTURE,
    );

    const history = await new AgySessionsProvider().fetchHistory('conv-thinking');
    const rows = history.messages;

    assert.ok(
      describeRows(rows).includes('thinking:agy-thinking-1'),
      `the step's thought must be a row, got: ${describeRows(rows).join(' → ')}`,
    );
    assert.ok(
      describeRows(rows).includes('text:agy-assistant-1'),
      `the step's reply must still be a row, got: ${describeRows(rows).join(' → ')}`,
    );
    assert.ok(
      indexOfRow(rows, 'agy-thinking-1') < indexOfRow(rows, 'agy-assistant-1'),
      `the thought must precede the reply it produced, got: ${describeRows(rows).join(' → ')}`,
    );

    const thought = rows[indexOfRow(rows, 'agy-thinking-1')];
    assert.equal(thought.content, FIRST_THOUGHT);
    assert.equal(thought.role, 'assistant');
    // Same step instant: the ordering is the array's, not a second clock.
    assert.equal(
      thought.timestamp,
      rows[indexOfRow(rows, 'agy-assistant-1')].timestamp,
      'thinking and the reply are one step and share its instant',
    );
  });
});

test('a planner row that thought and then acted yields its thinking row before the tool rows', async () => {
  await withDatabase(async (sandbox) => {
    const workspace = path.join(sandbox.dir, 'workspace');
    await mkdir(workspace, { recursive: true });
    sessionsDb.createSession(
      'conv-thinking',
      'agy',
      workspace,
      'Thinking session',
      undefined,
      undefined,
      THINKING_FIXTURE,
    );

    const history = await new AgySessionsProvider().fetchHistory('conv-thinking');
    const rows = history.messages;

    assert.ok(
      describeRows(rows).includes('thinking:agy-thinking-3'),
      `a thought before a tool call is still a thought, got: ${describeRows(rows).join(' → ')}`,
    );
    assert.ok(
      indexOfRow(rows, 'agy-thinking-3') < indexOfRow(rows, 'agy-tool-3-0'),
      `the thought must precede the call it produced, got: ${describeRows(rows).join(' → ')}`,
    );
    assert.equal(rows[indexOfRow(rows, 'agy-thinking-3')].content, SECOND_THOUGHT);
  });
});

test('normalizeMessage mirrors the file reader for the same step', () => {
  const provider = new AgySessionsProvider();
  const step = {
    step_index: 1,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: '2026-12-08T16:00:05Z',
    thinking: FIRST_THOUGHT,
    content: 'Three fixture files.',
  };

  const normalized = provider.normalizeMessage(step, 'conv-thinking');
  assert.deepEqual(describeRows(normalized), ['thinking:agy-thinking-1', 'text:agy-assistant-1']);
  assert.deepEqual(
    normalized.map((message) => message.timestamp),
    ['2026-12-08T16:00:05Z', '2026-12-08T16:00:05Z'],
  );
});

test('readAgyTranscriptThinking reads the field and answers null when a row has none', () => {
  const withThought = { type: 'PLANNER_RESPONSE', thinking: `  ${FIRST_THOUGHT}  `, content: 'ok' };
  assert.equal(readAgyTranscriptThinking(withThought)?.text, FIRST_THOUGHT);
  assert.equal(
    readAgyTranscriptThinking(withThought)?.timestamp,
    null,
    'a row without created_at carries no instant',
  );

  assert.equal(readAgyTranscriptThinking({ type: 'PLANNER_RESPONSE', content: 'ok' }), null);
  assert.equal(readAgyTranscriptThinking({ type: 'USER_INPUT', thinking: 'nope' }), null);
  assert.equal(readAgyTranscriptThinking({ type: 'PLANNER_RESPONSE', thinking: '   ' }), null);
  assert.equal(readAgyTranscriptThinking(null), null);
});
