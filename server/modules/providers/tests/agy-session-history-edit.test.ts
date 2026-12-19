/**
 * agy direct-edit storage transaction — the ordinary and subagent fixtures.
 *
 * Pins the transaction's success boundary on sxynthetic measured-shape copies:
 *  - the version/schema gate rejects before a byte changes;
 *  - both root logs, both byte-chunk streams and the SQLite steps lose the old
 *    prompt and its suffix while the retained prefix stays byte-identical;
 *  - the summary and FTS index agree on the new maximum step, index the
 *    replacement exactly once and keep the old text unsearchable;
 *  - subagent/reference rows before the anchor survive and only the tail's
 *    references are removed (never a blanket deletion);
 *  - the read-only reader and summaries-db modules are proven non-mutating and
 *    the product-owned writer is the only read-write opener under the agy tree.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-session-history-edit.test.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { readAgyConversationSummaries, readAgyConversationSummary } from '@/modules/providers/list/agy/sessions/agy-summaries-db.js';
import { readAgySessionTranscript } from '@/modules/providers/list/agy/sessions/agy-transcript-reader.js';
import { createAgySessionHistoryEditService, rewriteProtobufText } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.service.js';
import { parsePb } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';
import {
  createHistoryEditFixture,
  hashStorage,
  readChunkBytes,
  readTranscriptRows,
  type HistoryEditFixture,
} from '@/modules/providers/tests/agy-session-history-edit.fixtures.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
type FixtureOptions = Omit<Parameters<typeof createHistoryEditFixture>[0], 'home'>;

async function withFixture(
  t: { after: (fn: () => Promise<void>) => void },
  options: FixtureOptions,
): Promise<{ fixture: HistoryEditFixture; home: string; service: ReturnType<typeof createAgySessionHistoryEditService> }> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-history-edit-'));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  const fixture = createHistoryEditFixture({ home, ...options });
  const service = createAgySessionHistoryEditService({ roots: fixture.roots, version: () => '1.5.30' });
  return { fixture, home, service };
}

function countMatches(summariesDbPath: string, text: string): number {
  const db = new Database(summariesDbPath, { readonly: true, fileMustExist: true });
  try {
    return (db.prepare('select count(*) c from conversations_fts where conversations_fts match ?').get(`"${text.replace(/"/g, '""')}"`) as { c: number }).c;
  } finally { db.close(); }
}

function readStepRows(dbPath: string, fromStep: number): Array<{ idx: number; payload: Buffer }> {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return (db.prepare('select idx, step_payload from steps where idx >= ? order by idx').all(fromStep) as Array<{ idx: number; step_payload: Buffer }>)
      .map((row) => ({ idx: row.idx, payload: row.step_payload }));
  } finally { db.close(); }
}

function readGenerationRows(dbPath: string): Array<{ idx: number; data: Buffer }> {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return db.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: Buffer }>;
  } finally { db.close(); }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function assertTransactionSurfaces(fixture: HistoryEditFixture): void {
  const { conversationId, anchorStepIndex, oldText, replacementText } = fixture;
  // A containment/equality replacement legitimately keeps the old text inside the
  // new one; the surfaces are then pinned to the exact replacement, not to absence.
  const containsOld = replacementText.includes(oldText);
  const full = readFileBytes(fixture.paths.full);
  const compact = readFileBytes(fixture.paths.compact);
  const rows = readTranscriptRows(fixture.paths.full);
  assert.deepEqual(rows.filter((row) => row.step_index > anchorStepIndex), [], 'no transcript row may remain after the anchor');
  const target = rows.filter((row) => row.step_index === anchorStepIndex);
  assert.equal(target.length, 1);
  assert.match(target[0].content, new RegExp(escapeRegExp(replacementText)));
  if (!containsOld) assert.doesNotMatch(target[0].content, new RegExp(escapeRegExp(oldText)));
  if (!containsOld) {
    assert.ok(!full.includes(Buffer.from(oldText)), 'the old prompt must be gone from transcript_full');
    assert.ok(!compact.includes(Buffer.from(oldText)), 'the old prompt must be gone from the compact transcript');
  }
  assert.ok(full.includes(Buffer.from(replacementText)), 'the replacement must be in transcript_full');
  assert.deepEqual(readChunkBytes(fixture.paths.fullChunks), full, 'transcript_full chunks must concatenate to the root log');
  assert.deepEqual(readChunkBytes(fixture.paths.compactChunks), compact, 'compact chunks must concatenate to the root log');

  const stepRows = readStepRows(fixture.paths.convDb, anchorStepIndex);
  assert.equal(stepRows.length, 1);
  assert.equal(stepRows[0].idx, anchorStepIndex);
  assert.ok(stepRows[0].payload.includes(Buffer.from(replacementText)), 'the SQLite step payload must carry the replacement');
  if (!containsOld) assert.ok(!stepRows[0].payload.includes(Buffer.from(oldText)), 'the SQLite step payload must not carry the old prompt');
  const db = new Database(fixture.paths.convDb, { readonly: true, fileMustExist: true });
  try {
    assert.equal((db.prepare('pragma integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
    assert.deepEqual(db.prepare('select idx from steps order by idx').all().map((row) => (row as { idx: number }).idx), [0, 1, 2, 3, 4, anchorStepIndex]);
  } finally { db.close(); }

  // Checkpoint pruning: the target/suffix generation records are gone, the
  // pre-anchor records survive, and no generation row retains the old prompt.
  const generations = readGenerationRows(fixture.paths.convDb);
  assert.deepEqual(generations.map((row) => row.idx), [0, 1], 'pre-anchor generation records survive; target/suffix records are pruned');
  for (const row of generations) assert.ok(!row.data.includes(Buffer.from(oldText)), `generation row ${row.idx} must not retain the old prompt`);

  const summary = readAgyConversationSummary(fixture.paths.summariesDb, conversationId);
  assert.ok(summary);
  assert.equal(summary.stepCount, anchorStepIndex + 1);
  assert.equal(summary.lastUserInputTime !== null, true);
  const summaries = new Database(fixture.paths.summariesDb, { readonly: true, fileMustExist: true });
  try {
    assert.equal((summaries.prepare('select step_count from conversation_summaries where conversation_id = ?').get(conversationId) as { step_count: number }).step_count, anchorStepIndex + 1);
    assert.equal((summaries.prepare('select max(chunk_last_step) m from conversations_fts where conversation_id = ? and chunk_index >= 0').get(conversationId) as { m: number }).m, anchorStepIndex);
    const header = summaries.prepare('select workspace, project from conversations_fts where conversation_id = ? and chunk_index = -1').get(conversationId) as { workspace: string; project: string };
    assert.equal(header.workspace, 'fixture-workspace');
    assert.equal(header.project, 'CLI Project');
  } finally { summaries.close(); }
  if (!containsOld) assert.equal(countMatches(fixture.paths.summariesDb, oldText), 0, 'the old prompt must not be searchable');
  assert.equal(countMatches(fixture.paths.summariesDb, replacementText), 1, 'the replacement must be searchable exactly once');
}

function readFileBytes(filePath: string): Buffer {
  return readFileSync(filePath);
}

function pbVarint(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  do { let byte = rest & 0x7f; rest = Math.floor(rest / 128); if (rest) byte |= 0x80; bytes.push(byte); } while (rest);
  return Buffer.from(bytes);
}

function pbField(field: number, payload: Buffer): Buffer {
  return Buffer.concat([pbVarint(field * 8 + 2), pbVarint(payload.length), payload]);
}

/** Every wire-2 string leaf, recursing through nested messages. */
function pbStringLeaves(buffer: Buffer): string[] {
  const leaves: string[] = [];
  for (const field of parsePb(buffer) ?? []) {
    if (field.wire !== 2 || !field.sub) continue;
    if (parsePb(field.sub)) leaves.push(...pbStringLeaves(field.sub));
    else leaves.push(field.sub.toString('utf8'));
  }
  return leaves;
}

test('(AC2/AC3) an ordinary checkpointed fixture truncates every storage surface and agrees on the maximum step', async (t) => {
  const { fixture, service, home } = await withFixture(t, {});
  const projectFile = path.join(home, 'project', 'note.txt');
  await mkdir(path.dirname(projectFile), { recursive: true });
  await writeFile(projectFile, 'workspace stays untouched');

  const originalFull = readFileBytes(fixture.paths.full);
  const originalRows = readTranscriptRows(fixture.paths.full);
  const anchorLine = originalRows.find((row) => row.step_index === fixture.anchorStepIndex)!;
  const prefix = originalFull.subarray(0, originalFull.indexOf(Buffer.from(`${JSON.stringify(anchorLine)}\n`)));
  const result = service.applyEdit({
    conversationId: fixture.conversationId,
    anchorStepIndex: fixture.anchorStepIndex,
    replacementText: fixture.replacementText,
    expectedAnchorText: fixture.oldText,
  });

  assert.equal(result.status, 'applied');
  assert.equal(result.retainedPrefixSha256, createHash('sha256').update(prefix).digest('hex'));
  assertTransactionSurfaces(fixture);
  assert.equal(readFileBytes(fixture.paths.full).subarray(0, prefix.length).equals(prefix), true, 'retained-prefix bytes must be unchanged');
  assert.equal(await readFile(projectFile, 'utf8'), 'workspace stays untouched');
});

test('(AC2) a checkpoint that retains the target prompt is pruned by the shipped path, not fixture surgery', async (t) => {
  const { fixture, service } = await withFixture(t, {});
  const before = readGenerationRows(fixture.paths.convDb);
  assert.ok(
    before.some((row) => row.data.includes(Buffer.from(fixture.oldText))),
    'the pre-edit checkpoint must retain the target prompt (the measured post-turn shape)',
  );
  const result = service.applyEdit({
    conversationId: fixture.conversationId,
    anchorStepIndex: fixture.anchorStepIndex,
    replacementText: fixture.replacementText,
    expectedAnchorText: fixture.oldText,
  });
  assert.equal(result.status, 'applied');
  const after = readGenerationRows(fixture.paths.convDb);
  assert.equal(after.some((row) => row.data.includes(Buffer.from(fixture.oldText))), false, 'the shipped path removed the retained checkpoint');
  assert.ok(after.length > 0, 'proven pre-anchor generation records remain');
});

test('(AC5) subagent fixtures keep pre-target references and remove only the truncated tail', async (t) => {
  const { fixture, service } = await withFixture(t, { subagent: true });
  const before = new Database(fixture.paths.convDb, { readonly: true, fileMustExist: true });
  const genBefore = before.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: Buffer }>;
  before.close();
  service.applyEdit({ conversationId: fixture.conversationId, anchorStepIndex: fixture.anchorStepIndex, replacementText: fixture.replacementText });
  assertTransactionSurfaces(fixture);
  const after = new Database(fixture.paths.convDb, { readonly: true, fileMustExist: true });
  try {
    const refs = after.prepare('select idx, data from parent_references order by idx').all() as Array<{ idx: number; data: Buffer }>;
    assert.deepEqual(refs.map((row) => row.idx), [2], 'the pre-target reference must survive; the tail reference must be removed');
    assert.equal(refs[0].data.toString(), 'reference-before-target');
    assert.equal((after.prepare('select max(idx) m from parent_references').get() as { m: number }).m, 2);
    // The pre-anchor generation records are byte-identical; only the
    // target/suffix records (the anchor's generation and the context
    // checkpoint) are pruned. No opaque record is rewritten in place.
    const genAfter = after.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: Buffer }>;
    assert.deepEqual(genAfter.map((row) => row.idx), [0, 1]);
    assert.deepEqual(genAfter, genBefore.filter((row) => row.idx < 2), 'pre-anchor generation records are unchanged');
    const retained = after.prepare('select step_payload from steps where idx in (0, 3) order by idx').all() as Array<{ step_payload: Buffer }>;
    assert.ok(retained[0].step_payload.includes(Buffer.from('OLD-MARKER-ALPHA')));
    assert.ok(retained[1].step_payload.includes(Buffer.from('KEEP-MARKER-BETA')));
  } finally { after.close(); }
});

test('(AC4) repeating the same anchor edit is idempotent', async (t) => {
  const { fixture, service } = await withFixture(t, {});
  const request = { conversationId: fixture.conversationId, anchorStepIndex: fixture.anchorStepIndex, replacementText: fixture.replacementText };
  assert.equal(service.applyEdit(request).status, 'applied');
  const committed = hashStorage(fixture.roots);
  assert.equal(service.applyEdit(request).status, 'already-applied');
  assert.deepEqual(hashStorage(fixture.roots), committed, 'a repeated edit must not write again');
});

test('(AC1/AC6) an unsupported agy version refuses before changing a byte', async (t) => {
  const { fixture } = await withFixture(t, {});
  const before = hashStorage(fixture.roots);
  const service = createAgySessionHistoryEditService({ roots: fixture.roots, version: () => '1.5.29' });
  assert.throws(
    () => service.applyEdit({ conversationId: fixture.conversationId, anchorStepIndex: fixture.anchorStepIndex, replacementText: fixture.replacementText }),
    (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_UNSUPPORTED_VERSION',
  );
  // A synthetic build outside the measured layout set is refused the same way;
  // only the explicit measured versions (1.5.30, 1.5.31, 1.6.0, 1.6.1) are admitted.
  const synthetic = createAgySessionHistoryEditService({ roots: fixture.roots, version: () => '9.9.9' });
  assert.throws(
    () => synthetic.applyEdit({ conversationId: fixture.conversationId, anchorStepIndex: fixture.anchorStepIndex, replacementText: fixture.replacementText }),
    (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_UNSUPPORTED_VERSION',
  );
  assert.deepEqual(hashStorage(fixture.roots), before);
});

test('(AC1/AC6) unsupported search-schema and layout refusals are byte-for-byte inert', async (t) => {
  const { fixture, service } = await withFixture(t, {});
  const summaries = new Database(fixture.paths.summariesDb);
  summaries.prepare('delete from search_schema_version').run();
  summaries.close();
  const before = hashStorage(fixture.roots);
  assert.throws(
    () => service.applyEdit({ conversationId: fixture.conversationId, anchorStepIndex: fixture.anchorStepIndex, replacementText: fixture.replacementText }),
    (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT',
  );
  assert.deepEqual(hashStorage(fixture.roots), before);

  const second = await withFixture(t, { conversationId: 'conv-missing-table' });
  const conversation = new Database(second.fixture.paths.convDb);
  conversation.exec('drop table gen_metadata');
  conversation.close();
  const secondBefore = hashStorage(second.fixture.roots);
  assert.throws(
    () => second.service.applyEdit({ conversationId: second.fixture.conversationId, anchorStepIndex: second.fixture.anchorStepIndex, replacementText: second.fixture.replacementText }),
    (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT',
  );
  assert.deepEqual(hashStorage(second.fixture.roots), secondBefore);
});

test('(AC6) a prompt retained in protobuf metadata or a checkpoint step parks without a write', async (t) => {
  const retained = await withFixture(t, { metadataText: 'OLD-MARKER-GAMMA' });
  const before = hashStorage(retained.fixture.roots);
  assert.throws(
    () => retained.service.applyEdit({ conversationId: retained.fixture.conversationId, anchorStepIndex: retained.fixture.anchorStepIndex, replacementText: retained.fixture.replacementText }),
    (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_CHECKPOINT_RETAINED',
  );
  assert.deepEqual(hashStorage(retained.fixture.roots), before);

  const checkpoint = await withFixture(t, { conversationId: 'conv-checkpoint', anchorStepIndex: 5 });
  const db = new Database(checkpoint.fixture.paths.convDb);
  db.prepare('update steps set has_subtrajectory = 1 where idx = 5').run();
  db.close();
  const checkpointBefore = hashStorage(checkpoint.fixture.roots);
  assert.throws(
    () => checkpoint.service.applyEdit({ conversationId: checkpoint.fixture.conversationId, anchorStepIndex: 5, replacementText: checkpoint.fixture.replacementText }),
    (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_CHECKPOINT_RETAINED',
  );
  assert.deepEqual(hashStorage(checkpoint.fixture.roots), checkpointBefore);
});

test('(AC4) an unresolved generation reference refuses before any byte changes', async (t) => {
  const { fixture, service } = await withFixture(t, {});
  const db = new Database(fixture.paths.convDb);
  db.prepare('update gen_metadata set data = ? where idx = 3').run(Buffer.from('resp_zzzzzzzzzzzzzzzzzzzz'));
  db.close();
  const before = hashStorage(fixture.roots);
  assert.throws(
    () => service.applyEdit({ conversationId: fixture.conversationId, anchorStepIndex: fixture.anchorStepIndex, replacementText: fixture.replacementText }),
    (error: { code?: string }) => error.code === 'AGY_HISTORY_EDIT_CHECKPOINT_UNSUPPORTED',
  );
  assert.deepEqual(hashStorage(fixture.roots), before, 'an unresolved reference must leave every byte untouched');
});

test('(AC1) the transcript reader and summaries reader stay read-only; the writer is the sole read-write opener', async (t) => {
  const { fixture } = await withFixture(t, {});
  const before = hashStorage(fixture.roots);
  await readAgySessionTranscript(fixture.conversationId, fixture.paths.full);
  assert.equal(readAgyConversationSummaries(fixture.paths.summariesDb).length, 1);
  assert.deepEqual(hashStorage(fixture.roots), before, 'reading a transcript or summary must not mutate storage');

  const agyDir = path.resolve(TEST_DIR, '../list/agy');
  const violations: string[] = [];
  const writerFiles: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!entry.name.endsWith('.ts')) continue;
      const source = await readFile(full, 'utf8');
      const readWriter = source.split('\n').filter((line) => line.includes('new Database(') && !line.includes('readonly: true'));
      if (readWriter.length) writerFiles.push(entry.name);
      if (readWriter.length && !entry.name.startsWith('agy-session-history-edit.')) violations.push(entry.name);
    }
  };
  await walk(agyDir);
  assert.deepEqual(violations, [], 'no module outside the history-edit writer may open agy storage read-write');
  assert.ok(writerFiles.some((name) => name === 'agy-session-history-edit.service.ts'));
  const readerSource = await readFile(path.join(agyDir, 'sessions/agy-transcript-reader.ts'), 'utf8');
  assert.doesNotMatch(readerSource, /writeFileSync|renameSync|rmSync|appendFileSync|createWriteStream/);
});

test('(AC1) rewriteProtobufText rewrites append/prepend/middle/equality replacements inside nested leaves', () => {
  const oldText = 'OLD-MARKER-GAMMA';
  const oldBytes = Buffer.from(oldText);
  // The measured shape: two complete string leaves (wire fields 19.2 and 19.3.1).
  const payload = pbField(19, Buffer.concat([pbField(2, oldBytes), pbField(3, oldBytes)]));
  for (const replacement of [`${oldText} APPENDED-OMEGA`, `PREPENDED-OMEGA ${oldText}`, `LEFT-OMEGA ${oldText} RIGHT-OMEGA`, oldText]) {
    const rewritten = rewriteProtobufText(payload, oldBytes, Buffer.from(replacement));
    assert.ok(rewritten, `the ${replacement} rewrite must succeed`);
    assert.ok(parsePb(rewritten), 'the rewritten bytes must stay a valid protobuf message');
    assert.deepEqual(pbStringLeaves(rewritten), [replacement, replacement], 'every affected leaf must equal the replacement');
  }
});

test('(AC1) rewriteProtobufText refuses an occurrence outside a rewritable wire-2 leaf', () => {
  // A wire-1 (fixed64) field carries raw bytes that contain the needle but can
  // never be rewritten as a string leaf.
  const fixed64 = Buffer.from('xOLDxxxx');
  assert.equal(fixed64.length, 8);
  const onlyFixed = Buffer.concat([Buffer.from([0x29]), fixed64]);
  assert.ok(onlyFixed.includes(Buffer.from('OLD')), 'the fixture really carries the needle outside a leaf');
  assert.equal(rewriteProtobufText(onlyFixed, Buffer.from('OLD'), Buffer.from('NEW')), null);
  // Even when another occurrence IS rewritable, the non-leaf copy still refuses.
  const mixed = Buffer.concat([pbField(1, Buffer.from('OLD')), Buffer.from([0x29]), fixed64]);
  assert.equal(rewriteProtobufText(mixed, Buffer.from('OLD'), Buffer.from('NEW')), null);
});

test('(AC1) rewriteProtobufText returns the input unchanged for an empty or identical edit', () => {
  const payload = pbField(1, Buffer.from('OLD-MARKER-GAMMA'));
  assert.equal(rewriteProtobufText(payload, Buffer.alloc(0), Buffer.from('NEW')), payload);
  assert.deepEqual(rewriteProtobufText(payload, Buffer.from('OLD-MARKER-GAMMA'), Buffer.from('OLD-MARKER-GAMMA')), payload);
  assert.equal(rewriteProtobufText(payload, Buffer.from('ABSENT-MARKER'), Buffer.from('NEW')), payload);
});

const CONTAINMENT_VARIANTS: Array<[string, (oldText: string) => string]> = [
  ['append', (oldText) => `${oldText} APPENDED-OMEGA`],
  ['prepend', (oldText) => `PREPENDED-OMEGA ${oldText}`],
  ['middle', (oldText) => `LEFT-OMEGA ${oldText} RIGHT-OMEGA`],
  ['equality', (oldText) => oldText],
];

for (const [name, makeReplacement] of CONTAINMENT_VARIANTS) {
  test(`(AC2/AC3/AC4/AC5) a ${name} replacement that contains the old prompt commits and retries idempotently`, async (t) => {
    const { fixture, service } = await withFixture(t, { replacementText: makeReplacement('OLD-MARKER-GAMMA') });
    const request = {
      conversationId: fixture.conversationId,
      anchorStepIndex: fixture.anchorStepIndex,
      replacementText: fixture.replacementText,
      expectedAnchorText: fixture.oldText,
    };
    assert.equal(service.applyEdit(request).status, 'applied');
    assertTransactionSurfaces(fixture);
    const committed = hashStorage(fixture.roots);
    assert.equal(service.applyEdit(request).status, 'already-applied');
    assert.deepEqual(hashStorage(fixture.roots), committed, 'a repeated containment edit must not write again');
  });
}
