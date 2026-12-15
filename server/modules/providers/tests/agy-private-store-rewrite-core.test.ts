/**
 * agy private-store rewrite core — edit and fork share ONE storage transaction.
 *
 * The extraction (gap-agy-private-store-rewrite-core) must be behaviour-preserving:
 *  - `rewriteConversation(replace-user-step/in-place)` reproduces `applyEdit` surface-for-surface
 *    (both JSONL roots, both chunk streams, SQLite steps/parent_references/gen_metadata, the
 *    summary row, the FTS index and the journal bytes);
 *  - `replace-user-step` cuts AT the anchor and writes the replacement there;
 *  - `keep-through-turn` keeps the anchor's whole turn (assistant/tool rows included), cuts before
 *    the next turn's first USER_INPUT, and has no replacement row;
 *  - both cuts are produced by the same `rewriteConversation`, and `branch` retention only PLANS
 *    the cut (AC-505 materializes it) — the source store stays byte-identical.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-private-store-rewrite-core.test.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import {
  createAgySessionHistoryEditService,
  rewriteConversation as rewriteConversationExport,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.service.js';
import {
  createHistoryEditFixture,
  hashStorage,
  readChunkBytes,
  readTranscriptRows,
  type HistoryEditFixture,
} from '@/modules/providers/tests/agy-session-history-edit.fixtures.js';

const VERSION = (): string => '1.5.30';
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

async function withHomes(
  t: { after: (fn: () => Promise<void>) => void },
  count: number,
): Promise<{ homes: string[]; fixtures: HistoryEditFixture[]; services: ReturnType<typeof createAgySessionHistoryEditService>[] }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-rewrite-core-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const homes = Array.from({ length: count }, (_, index) => path.join(root, `home-${index}`));
  const fixtures = homes.map((home) => createHistoryEditFixture({ home }));
  const services = fixtures.map((fixture) => createAgySessionHistoryEditService({ roots: fixture.roots, version: VERSION }));
  return { homes, fixtures, services };
}

function dump(dbPath: string, sql: string): unknown[] {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return (db.prepare(sql).all() as Array<Record<string, unknown>>).map(
      (row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Buffer.isBuffer(value) ? value.toString('hex') : value])),
    );
  } finally { db.close(); }
}

// `readTranscriptRows` reads a path, so cut-byte helpers work from the raw buffer directly.
function rowAt(buffer: Buffer, stepIndex: number): { start: number; line: Buffer } {
  let start = 0;
  for (;;) {
    const newline = buffer.indexOf(0x0a, start);
    const end = newline < 0 ? buffer.length : newline + 1;
    const line = buffer.subarray(start, end);
    if (line.length && JSON.parse(line.toString('utf8')).step_index === stepIndex) return { start, line };
    if (newline < 0) throw new Error(`no transcript row at step ${stepIndex}`);
    start = end;
  }
}

test('(AC2/AC3) rewriteConversation(replace-user-step/in-place) is surface-for-surface applyEdit', async (t) => {
  const { fixtures, services } = await withHomes(t, 3);
  const [legacyFixture, coreFixture, exportFixture] = fixtures;
  const request = {
    conversationId: legacyFixture.conversationId,
    anchorStepIndex: legacyFixture.anchorStepIndex,
    replacementText: legacyFixture.replacementText,
    expectedAnchorText: legacyFixture.oldText,
  };

  const legacy = services[0].applyEdit(request);
  const core = services[1].rewriteConversation({ ...request, cut: 'replace-user-step', retention: 'in-place' });
  const coreViaExport = rewriteConversationExport({ ...request, cut: 'replace-user-step', retention: 'in-place' }, {
    roots: exportFixture.roots,
    version: VERSION,
  });

  assert.equal(legacy.status, 'applied');
  assert.equal(core.status, 'applied');
  assert.deepEqual(coreViaExport.status, 'applied', 'the named export drives the same core');
  assert.deepEqual(hashStorage(exportFixture.roots), hashStorage(legacyFixture.roots), 'the named export produces the same storage');

  // Both transcripts and both chunk streams are byte-identical across the two independent runs.
  for (const key of ['full', 'compact'] as const) {
    assert.deepEqual(readFileSync(legacyFixture.paths[key]), readFileSync(coreFixture.paths[key]), `${key} transcript bytes`);
  }
  for (const key of ['fullChunks', 'compactChunks'] as const) {
    assert.deepEqual(readChunkBytes(legacyFixture.paths[key]), readChunkBytes(coreFixture.paths[key]), `${key} bytes`);
  }

  // Every enumerated SQLite surface agrees byte-for-byte.
  for (const table of ['steps', 'parent_references', 'gen_metadata']) {
    assert.deepEqual(dump(legacyFixture.paths.convDb, `select * from ${table} order by rowid`), dump(coreFixture.paths.convDb, `select * from ${table} order by rowid`), table);
  }
  assert.deepEqual(dump(legacyFixture.paths.summariesDb, 'select * from conversation_summaries order by conversation_id'), dump(coreFixture.paths.summariesDb, 'select * from conversation_summaries order by conversation_id'), 'summary row');
  assert.deepEqual(dump(legacyFixture.paths.summariesDb, 'select * from conversations_fts order by chunk_index'), dump(coreFixture.paths.summariesDb, 'select * from conversations_fts order by chunk_index'), 'FTS index');

  // The journal is byte-identical too: same cut, same fingerprint, same snapshot manifest.
  assert.deepEqual(readFileSync(legacyFixture.paths.journal), readFileSync(coreFixture.paths.journal), 'journal bytes');

  // The legacy wrapper result is the core result's edit-arm projection (paths are home-relative).
  const rel = (root: string, target: string): string => path.relative(root, target);
  assert.deepEqual(
    { ...legacy, transcriptPath: rel(legacyFixture.roots.cliRoot, legacy.transcriptPath), backupDir: rel(legacyFixture.roots.cliRoot, legacy.backupDir) },
    {
      status: core.status, conversationId: core.conversationId, anchorStepIndex: core.anchorStepIndex, stepCount: core.stepCount,
      retainedPrefixSha256: core.retainedPrefixSha256, transcriptPath: rel(coreFixture.roots.cliRoot, core.transcriptPath), backupDir: rel(coreFixture.roots.cliRoot, core.backupDir),
    },
    'applyEdit is a thin projection of rewriteConversation',
  );
  assert.equal(core.cut, 'replace-user-step');
  assert.equal(core.retention, 'in-place');
  assert.equal(core.cutPlan.replacement, coreFixture.replacementText);
  assert.equal(core.cutPlan.tailStepIndex, coreFixture.anchorStepIndex);
  assert.equal(core.cutPlan.retainedStepIndex, coreFixture.anchorStepIndex - 1);
  assert.equal(core.cutPlan.retainedRows, coreFixture.anchorStepIndex, 'rows 0..anchor-1 are retained');
});

test('(AC2/AC4) keep-through-turn + branch keeps the anchor turn and cuts before the next turn', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-rewrite-keep-'));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  const anchorStepIndex = 3;
  const fixture = createHistoryEditFixture({ home, anchorStepIndex });
  const service = createAgySessionHistoryEditService({ roots: fixture.roots, version: VERSION });
  const full = readFileSync(fixture.paths.full);
  const rows = readTranscriptRows(fixture.paths.full);
  const nextTurn = rows.find((row) => row.step_index > anchorStepIndex && row.type === 'USER_INPUT');
  assert.ok(nextTurn, 'the fixture has a following turn');
  const anchorTurnStart = rowAt(full, anchorStepIndex).start;
  const nextTurnStart = rowAt(full, nextTurn.step_index).start;
  const before = hashStorage(fixture.roots);

  const result = service.rewriteConversation({
    conversationId: fixture.conversationId,
    anchorStepIndex,
    cut: 'keep-through-turn',
    retention: 'branch',
    targetConversationId: 'conv-branch-target',
  });

  assert.equal(result.status, 'planned', 'branch retention only plans; AC-505 materializes');
  assert.equal(result.cut, 'keep-through-turn');
  assert.equal(result.retention, 'branch');
  assert.equal(result.targetConversationId, 'conv-branch-target');
  assert.equal(result.cutPlan.replacement, null, 'keep-through-turn has no replacement row');
  assert.equal(result.cutPlan.fullCutByte, nextTurnStart, 'the cut sits before the next turn’s first row');
  assert.equal(result.cutPlan.tailStepIndex, nextTurn.step_index);
  assert.equal(result.cutPlan.retainedStepIndex, anchorStepIndex + 1, 'the anchor’s assistant row stays');
  assert.equal(result.cutPlan.retainedRows, rows.filter((row) => row.step_index <= anchorStepIndex + 1).length);
  assert.equal(result.stepCount, anchorStepIndex + 2);

  // The retained prefix includes the whole anchor turn (user + assistant), not just the user row.
  const prefix = full.subarray(0, result.cutPlan.fullCutByte);
  assert.deepEqual(prefix, full.subarray(0, nextTurnStart));
  assert.ok(prefix.includes(Buffer.from('reply two')), 'the anchor turn’s assistant row is retained');
  assert.ok(!prefix.includes(Buffer.from(fixture.oldText)), 'the following turn is excluded');
  assert.equal(result.retainedPrefixSha256, sha(prefix));

  // Negative control by construction: an off-by-one cut at the anchor row would exclude the turn.
  assert.notEqual(result.cutPlan.fullCutByte, anchorTurnStart, 'the cut is NOT at the anchor row');
  assert.deepEqual(hashStorage(fixture.roots), before, 'branch planning writes no byte to the source store');
});

test('(AC4) replace-user-step cuts at the anchor and carries the replacement (branch plan)', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-rewrite-replace-'));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  const fixture = createHistoryEditFixture({ home });
  const service = createAgySessionHistoryEditService({ roots: fixture.roots, version: VERSION });
  const full = readFileSync(fixture.paths.full);
  const anchor = rowAt(full, fixture.anchorStepIndex);
  const before = hashStorage(fixture.roots);

  const result = service.rewriteConversation({
    conversationId: fixture.conversationId,
    anchorStepIndex: fixture.anchorStepIndex,
    cut: 'replace-user-step',
    retention: 'branch',
    replacementText: fixture.replacementText,
  });

  assert.equal(result.status, 'planned');
  assert.equal(result.cutPlan.fullCutByte, anchor.start, 'the cut sits at the anchor row');
  assert.equal(result.cutPlan.tailStepIndex, fixture.anchorStepIndex);
  assert.equal(result.cutPlan.retainedStepIndex, fixture.anchorStepIndex - 1);
  assert.equal(result.cutPlan.replacement, fixture.replacementText);
  assert.equal(result.replacementText, fixture.replacementText);
  assert.equal(result.retainedPrefixSha256, sha(full.subarray(0, anchor.start)));
  assert.deepEqual(hashStorage(fixture.roots), before, 'a branch plan never mutates the source store');
});

test('(AC2) the shared core reserves in-place keep-through-turn for fork materialization', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-rewrite-refuse-'));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  const fixture = createHistoryEditFixture({ home });
  const service = createAgySessionHistoryEditService({ roots: fixture.roots, version: VERSION });
  const before = hashStorage(fixture.roots);
  assert.throws(
    () => service.rewriteConversation({ conversationId: fixture.conversationId, anchorStepIndex: fixture.anchorStepIndex, cut: 'keep-through-turn', retention: 'in-place' }),
    (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_UNSUPPORTED_CUT',
  );
  assert.deepEqual(hashStorage(fixture.roots), before, 'the refusal changes no byte');
});
