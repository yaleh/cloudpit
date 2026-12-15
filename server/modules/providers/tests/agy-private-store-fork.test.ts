/**
 * agy branch private-store fork — copied store, anchor-turn cut, self-contained target (AC-505).
 *
 * Pins the branch contract on synthetic measured-shape copies: a new provider id is allocated by
 * `session/new`; the source's whole private store (per-conversation SQLite + transcript log tree)
 * is copied under it; the copy keeps the anchor's whole turn (assistant reply and tool result
 * included) and drops everything from the next turn on across root/compact logs, both chunk
 * streams, steps/parent_references/gen_metadata and the summary/FTS index; the source's files and
 * logical rows are byte-identical afterwards; the target reloads as a prefix-only transcript and
 * can itself be forked once more.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-private-store-fork.test.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import type { AgyAcpConnection } from '@/modules/providers/list/agy/acp/agy-acp-connection.js';
import {
  conversationPaths,
  type Paths,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';
import { readAgySessionTranscript } from '@/modules/providers/list/agy/sessions/agy-transcript-reader.js';
import {
  createAgyPrivateStoreForkService,
  storageSha,
  type AgyPrivateStoreForkDeps,
} from '@/modules/providers/list/agy/sessions/agy-private-store-fork.js';
import {
  createHistoryEditFixture,
  readChunkBytes,
  readTranscriptRows,
  type HistoryEditFixture,
} from '@/modules/providers/tests/agy-session-history-edit.fixtures.js';

const TAIL_BETA = 'KEEP-MARKER-BETA';
const TAIL_GAMMA = 'OLD-MARKER-GAMMA';
const TAIL_PROSE = 'tail reply that must disappear';
const PREFIX_ALPHA = 'OLD-MARKER-ALPHA';

/** The anchor (ALPHA, step 0) turn is steps 0..2: user + assistant reply + tool result. */
function forkFixture(home: string): HistoryEditFixture {
  return createHistoryEditFixture({
    home,
    anchorStepIndex: 0,
    subagent: true,
    generationRecords: [
      { steps: [1], texts: [] },
      { steps: [4], texts: [TAIL_BETA] },
      { steps: [6], texts: [TAIL_GAMMA] },
      { steps: [1], texts: [PREFIX_ALPHA] },
    ],
    extraParentReferenceIndices: [5],
  });
}

function fakeConnection(targetId: string, methods: string[]): AgyAcpConnection {
  return {
    initialize: async () => ({ agentCapabilities: {} }),
    request: async (method: string) => {
      methods.push(method);
      return method === 'session/new' ? { sessionId: targetId } : {};
    },
    close: async () => undefined,
  } as unknown as AgyAcpConnection;
}

function serviceFor(fixture: HistoryEditFixture, targetId: string, methods: string[]): ReturnType<typeof createAgyPrivateStoreForkService> {
  const deps: AgyPrivateStoreForkDeps = {
    roots: fixture.roots,
    version: () => '1.5.30',
    createConnection: () => fakeConnection(targetId, methods),
    resolveProfileLaunch: () => ({ serviceProfileId: 'google', authMethod: 'oauth-personal', gateway: false, environment: {} }),
  };
  return createAgyPrivateStoreForkService(deps);
}

function openDb(filePath: string): Database.Database {
  return new Database(filePath, { readonly: true, fileMustExist: true });
}

function maxStep(paths: Paths): number {
  const db = openDb(paths.convDb);
  try { return (db.prepare('select max(idx) m from steps').get() as { m: number }).m; } finally { db.close(); }
}

function searchCount(summariesDb: string, conversationId: string, text: string): number {
  const db = openDb(summariesDb);
  try {
    return (db.prepare('select count(*) c from conversations_fts where conversations_fts match ? and conversation_id = ?').get(`"${text.replace(/"/g, '""')}"`, conversationId) as { c: number }).c;
  } finally { db.close(); }
}

test('(AC2/AC3/AC4) session/new allocates the target, the copied store keeps the anchor turn and drops the tail, the source is untouched', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-private-store-fork-'));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  const fixture = forkFixture(home);
  const sourceRows = readTranscriptRows(fixture.paths.full);
  const sourceFull = readFileSync(fixture.paths.full);
  const anchorRow = sourceRows.find((row) => row.step_index === 0)!;
  const nextTurn = sourceRows.find((row) => row.step_index === 3)!;
  const prefix = sourceFull.subarray(0, sourceFull.indexOf(Buffer.from(`${JSON.stringify(nextTurn)}\n`)));
  const before = storageSha(fixture.paths);
  const methods: string[] = [];

  const result = await serviceFor(fixture, 'target-conv', methods).forkToNewConversation({
    sourceConversationId: fixture.conversationId,
    anchorStepIndex: 0,
    cutStepIndex: 3,
  });

  assert.ok(methods.includes('session/new'), 'the target id must be allocated by session/new');
  assert.equal(result.status, 'created');
  assert.equal(result.targetConversationId, 'target-conv');
  assert.equal(result.cutStepIndex, 3);
  assert.equal(result.retainedStepIndex, 2);
  assert.equal(result.stepCount, 3);
  assert.equal(result.lastUserInputStepIndex, 0);
  assert.equal(result.retainedPrefixSha256, createHash('sha256').update(prefix).digest('hex'));

  // Source: every file and logical row is byte-identical after the copy.
  assert.deepEqual(storageSha(fixture.paths), before, 'the source store must not change');
  assert.deepEqual(result.sourceSha256, before);
  assert.ok(readTranscriptRows(fixture.paths.full).some((row) => row.content === anchorRow.content));

  const target = conversationPaths(fixture.roots, 'target-conv');
  assert.equal(result.targetTranscriptPath, target.full);
  const targetRows = readTranscriptRows(target.full);
  assert.deepEqual(targetRows.map((row) => row.step_index), [0, 1, 2], 'the anchor turn (user + answer + tool result) must survive; the next turn and its tail must not');
  assert.equal(targetRows[1].content, 'reply one');
  assert.equal(targetRows[2].content, 'tool output');
  const targetFull = readFileSync(target.full);
  const targetCompact = readFileSync(target.compact);
  for (const removed of [TAIL_BETA, TAIL_GAMMA, TAIL_PROSE]) {
    assert.equal(targetFull.includes(Buffer.from(removed)), false, `${removed} must be gone from the root log`);
    assert.equal(targetCompact.includes(Buffer.from(removed)), false, `${removed} must be gone from the compact log`);
  }
  assert.ok(targetFull.includes(Buffer.from(PREFIX_ALPHA)));
  assert.deepEqual(readChunkBytes(target.fullChunks), targetFull, 'root chunks must concatenate to the root log');
  assert.deepEqual(readChunkBytes(target.compactChunks), targetCompact, 'compact chunks must concatenate to the compact log');

  // SQLite: no tail step, reference or generation record; prefix rows survive.
  const db = openDb(target.convDb);
  try {
    assert.deepEqual(db.prepare('select idx from steps order by idx').all().map((row) => (row as { idx: number }).idx), [0, 1, 2]);
    assert.deepEqual(db.prepare('select idx from parent_references order by idx').all().map((row) => (row as { idx: number }).idx), [0, 2], 'only prefix subagent references survive');
    const generations = db.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: Buffer }>;
    assert.deepEqual(generations.map((row) => row.idx), [0, 3], 'only prefix generation records survive');
    for (const row of generations) assert.equal([TAIL_BETA, TAIL_GAMMA].some((text) => row.data.includes(Buffer.from(text))), false);
    assert.equal(generations.at(-1)!.data.includes(Buffer.from(PREFIX_ALPHA)), true, 'the retained context checkpoint keeps the prefix prompt');
    assert.equal((db.prepare('pragma integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  } finally { db.close(); }
  assert.equal(maxStep(target), 2);

  // Summary/FTS: rebuilt on the target id, tail unsearchable, prefix searchable.
  const summaries = openDb(target.summariesDb);
  try {
    const summary = summaries.prepare('select step_count, last_user_input_step_index from conversation_summaries where conversation_id = ?').get('target-conv') as { step_count: number; last_user_input_step_index: number };
    assert.equal(summary.step_count, 3);
    assert.equal(summary.last_user_input_step_index, 0);
    assert.equal((summaries.prepare('select max(chunk_last_step) m from conversations_fts where conversation_id = ? and chunk_index >= 0').get('target-conv') as { m: number }).m, 2);
    const header = summaries.prepare('select workspace, project from conversations_fts where conversation_id = ? and chunk_index = -1').get('target-conv') as { workspace: string; project: string };
    assert.equal(header.workspace, 'fixture-workspace');
    assert.equal(header.project, 'CLI Project');
  } finally { summaries.close(); }
  for (const removed of [TAIL_BETA, TAIL_GAMMA, TAIL_PROSE]) assert.equal(searchCount(target.summariesDb, 'target-conv', removed), 0, `${removed} must not be searchable`);
  assert.ok(searchCount(target.summariesDb, 'target-conv', PREFIX_ALPHA) >= 1, 'the retained first prompt stays indexed');

  // The target's copied log tree carries no tail bytes anywhere (not just the four known files).
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(file); continue; }
      const bytes = readFileSync(file);
      for (const removed of [TAIL_BETA, TAIL_GAMMA, TAIL_PROSE]) assert.equal(bytes.includes(Buffer.from(removed)), false);
    }
  };
  walk(path.dirname(target.full));

  // Reload: the target transcript presents the prefix only, and any usage reading is
  // derived from the target store alone (these synthetic rows carry no usage).
  const reading = await readAgySessionTranscript('target-conv', target.full);
  const serialized = JSON.stringify(reading.messages);
  assert.ok(serialized.includes(PREFIX_ALPHA));
  for (const removed of [TAIL_BETA, TAIL_GAMMA, TAIL_PROSE]) assert.equal(serialized.includes(removed), false);
  assert.equal(reading.tokenUsage, undefined, 'the target carries only its own rows; no source tail can supply usage');

  // One-level restriction is gone: the target can itself be forked.
  const second = await serviceFor(fixture, 'target-conv-2', []).forkToNewConversation({ sourceConversationId: 'target-conv', anchorStepIndex: 0 });
  assert.equal(second.targetConversationId, 'target-conv-2');
  assert.equal(second.stepCount, 3);
  assert.deepEqual(readTranscriptRows(conversationPaths(fixture.roots, 'target-conv-2').full).map((row) => row.step_index), [0, 1, 2]);
});

test('(AC6) version, running and missing-source gates refuse before allocating or writing; failure leaves no half target', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-private-store-fork-gates-'));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  const fixture = forkFixture(home);
  const snapshot = storageSha(fixture.paths);

  const wrongVersion = createAgyPrivateStoreForkService({ roots: fixture.roots, version: () => '1.5.29' });
  await assert.rejects(() => wrongVersion.forkToNewConversation({ sourceConversationId: fixture.conversationId, anchorStepIndex: 0, targetConversationId: 'nope' }), (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_UNSUPPORTED_VERSION');

  // A synthetic build outside the measured layout set is refused the same way.
  const syntheticVersion = createAgyPrivateStoreForkService({ roots: fixture.roots, version: () => '9.9.9' });
  await assert.rejects(() => syntheticVersion.forkToNewConversation({ sourceConversationId: fixture.conversationId, anchorStepIndex: 0, targetConversationId: 'nope' }), (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_UNSUPPORTED_VERSION');

  const running = createAgyPrivateStoreForkService({ roots: fixture.roots, version: () => '1.5.30', isSourceRunning: () => true });
  await assert.rejects(() => running.forkToNewConversation({ sourceConversationId: fixture.conversationId, anchorStepIndex: 0, targetConversationId: 'nope' }), (error: { code?: string }) => error.code === 'RUN_IN_PROGRESS');

  const missing = createAgyPrivateStoreForkService({ roots: fixture.roots, version: () => '1.5.30' });
  await assert.rejects(() => missing.forkToNewConversation({ sourceConversationId: 'missing-conv', anchorStepIndex: 0, targetConversationId: 'nope' }), (error: { code?: string }) => error.code === 'AGY_HISTORY_FORK_SOURCE_MISSING');

  // A materialization failure (bad anchor) removes every target artifact and leaves the source unchanged.
  await assert.rejects(() => missing.forkToNewConversation({ sourceConversationId: fixture.conversationId, anchorStepIndex: 99, targetConversationId: 'half' }));
  const half = conversationPaths(fixture.roots, 'half');
  assert.equal(existsSync(half.convDb), false, 'no half target database may remain');
  assert.equal(existsSync(path.dirname(half.full)), false, 'no half target log tree may remain');
  assert.equal(existsSync(conversationPaths(fixture.roots, 'nope').convDb), false);
  assert.deepEqual(storageSha(fixture.paths), snapshot, 'refusals and cleanup must leave the source unchanged');
});
