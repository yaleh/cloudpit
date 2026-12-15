/**
 * agy direct-edit storage transaction — interruption, restore and cross-process
 * reload.
 *
 * Every mutation phase is interrupted by throwing from the service's phase
 * seam. Recovery must land on exactly one of the transaction's two legal
 * states: complete-before (all touched files byte-identical to the snapshot)
 * or complete-after (the committed replacement, verified end to end). Backup
 * restore is exercised explicitly, and a separate process reloads the edited
 * storage to prove the commit is visible beyond the writing process.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-session-history-edit-recovery.test.ts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import {
  createAgySessionHistoryEditService,
  type AgyHistoryEditPhase,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.service.js';
import {
  createHistoryEditFixture,
  hashStorage,
  readChunkBytes,
  readTranscriptRows,
  type HistoryEditFixture,
} from '@/modules/providers/tests/agy-session-history-edit.fixtures.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../..');

type FixtureOptions = Omit<Parameters<typeof createHistoryEditFixture>[0], 'home'>;

async function withFixture(
  t: { after: (fn: () => Promise<void>) => void },
  options: FixtureOptions = {},
): Promise<HistoryEditFixture> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-history-recovery-'));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  return createHistoryEditFixture({ home, ...options });
}

const requestFor = (fixture: HistoryEditFixture) => ({ conversationId: fixture.conversationId, anchorStepIndex: fixture.anchorStepIndex, replacementText: fixture.replacementText });

function assertOldState(fixture: HistoryEditFixture): void {
  const rows = readTranscriptRows(fixture.paths.full);
  assert.ok(rows.some((row) => row.step_index === 6 && row.content.includes('tail reply')), 'the pre-edit suffix must be back');
  assert.ok(rows.some((row) => row.step_index === fixture.anchorStepIndex && row.content.includes(fixture.oldText)));
  const db = new Database(fixture.paths.convDb, { readonly: true, fileMustExist: true });
  try {
    assert.equal((db.prepare('pragma integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
    assert.equal((db.prepare('select max(idx) m from steps').get() as { m: number }).m, 6);
  } finally { db.close(); }
}

const INTERRUPTIBLE: AgyHistoryEditPhase[] = ['prepared', 'mutating', 'write:logs', 'write:steps', 'write:search', 'verifying'];

for (const interruptAt of INTERRUPTIBLE) {
  test(`(AC4) interruption at ${interruptAt} recovers to exactly complete-before`, async (t) => {
    const fixture = await withFixture(t);
    const before = hashStorage(fixture.roots);
    const service = createAgySessionHistoryEditService({
      roots: fixture.roots,
      version: () => '1.5.30',
      onPhase: (phase) => { if (phase === interruptAt) throw new Error(`interrupted at ${phase}`); },
    });
    assert.throws(() => service.applyEdit(requestFor(fixture)), new RegExp(`interrupted at ${interruptAt}`));
    const recovery = createAgySessionHistoryEditService({ roots: fixture.roots, version: () => '1.5.30' });
    assert.equal(recovery.recover(fixture.conversationId), 'complete-before');
    assert.deepEqual(hashStorage(fixture.roots), before, 'complete-before must be byte-identical to the snapshot');
    assertOldState(fixture);
    const journal = JSON.parse(readFileSync(fixture.paths.journal, 'utf8')) as { state: string };
    assert.equal(journal.state, 'rolled-back');
  });
}

test('(AC4) interruption at committed recovers to exactly complete-after', async (t) => {
  const fixture = await withFixture(t);
  const service = createAgySessionHistoryEditService({
    roots: fixture.roots,
    version: () => '1.5.30',
    onPhase: (phase) => { if (phase === 'committed') throw new Error('interrupted after commit'); },
  });
  assert.throws(() => service.applyEdit(requestFor(fixture)), /interrupted after commit/);
  const recovery = createAgySessionHistoryEditService({ roots: fixture.roots, version: () => '1.5.30' });
  assert.equal(recovery.recover(fixture.conversationId), 'complete-after');
  const rows = readTranscriptRows(fixture.paths.full);
  assert.equal(rows.some((row) => row.step_index > fixture.anchorStepIndex), false);
  assert.ok(rows.some((row) => row.step_index === fixture.anchorStepIndex && row.content.includes(fixture.replacementText)));
  const db = new Database(fixture.paths.convDb, { readonly: true, fileMustExist: true });
  try {
    assert.equal((db.prepare('select max(idx) m from steps').get() as { m: number }).m, fixture.anchorStepIndex);
    assert.equal((db.prepare('pragma integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  } finally { db.close(); }
});

test('(AC6) an explicit backup/restore returns the pre-edit bytes without workspace rollback', async (t) => {
  const fixture = await withFixture(t);
  const before = hashStorage(fixture.roots);
  const service = createAgySessionHistoryEditService({ roots: fixture.roots, version: () => '1.5.30' });
  service.applyEdit(requestFor(fixture));
  assert.notDeepEqual(hashStorage(fixture.roots), before);
  service.restore(fixture.conversationId);
  assert.deepEqual(hashStorage(fixture.roots), before, 'restore must reproduce the pre-edit bytes');
  assertOldState(fixture);
});

test('(AC6) a separate process reloads the committed edit', async (t) => {
  const fixture = await withFixture(t);
  const service = createAgySessionHistoryEditService({ roots: fixture.roots, version: () => '1.5.30' });
  service.applyEdit(requestFor(fixture));
  const script = `
    import Database from 'better-sqlite3';
    import fs from 'node:fs';
    import path from 'node:path';
    const cli = process.env.FX_ROOT;
    const id = process.env.FX_ID;
    const logs = path.join(cli, 'brain', id, '.system_generated', 'logs');
    const read = (file) => fs.readFileSync(file, 'utf8').split('\\n').filter(Boolean).map((line) => JSON.parse(line));
    const rows = read(path.join(logs, 'transcript_full.jsonl'));
    const chunks = fs.readdirSync(path.join(logs, 'chunks', 'transcript_full')).filter((n) => n.endsWith('.jsonl')).sort()
      .map((n) => fs.readFileSync(path.join(logs, 'chunks', 'transcript_full', n)));
    const conversation = new Database(path.join(cli, 'conversations', id + '.db'), { readonly: true, fileMustExist: true });
    const steps = conversation.prepare('select idx, step_payload from steps order by idx').all();
    const integrity = conversation.prepare('pragma integrity_check').get().integrity_check;
    conversation.close();
    const summaries = new Database(path.join(cli, 'conversation_summaries.db'), { readonly: true, fileMustExist: true });
    const count = (text) => summaries.prepare('select count(*) c from conversations_fts where conversations_fts match ?').get('"' + text.replace(/"/g, '""') + '"').c;
    const summary = summaries.prepare('select step_count from conversation_summaries where conversation_id = ?').get(id);
    const lastStep = summaries.prepare('select max(chunk_last_step) m from conversations_fts where conversation_id = ? and chunk_index >= 0').get(id);
    const oldCount = count(process.env.FX_OLD);
    const newCount = count(process.env.FX_NEW);
    summaries.close();
    console.log(JSON.stringify({
      maxStep: Math.max(...rows.map((row) => row.step_index)),
      target: rows.find((row) => row.step_index === Number(process.env.FX_ANCHOR)),
      oldCount,
      newCount,
      chunkConcat: Buffer.concat(chunks).toString('base64') === fs.readFileSync(path.join(logs, 'transcript_full.jsonl')).toString('base64'),
      stepMax: Math.max(...steps.map((row) => row.idx)),
      stepCarriesNew: steps.at(-1).step_payload.includes(Buffer.from(process.env.FX_NEW)),
      integrity, summaryStepCount: summary.step_count, ftsLastStep: lastStep.m,
    }));
  `;
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: REPO_ROOT,
    env: { ...env, FX_ROOT: fixture.roots.cliRoot, FX_ID: fixture.conversationId, FX_ANCHOR: String(fixture.anchorStepIndex), FX_OLD: fixture.oldText, FX_NEW: fixture.replacementText },
    encoding: 'utf8',
  });
  const reading = JSON.parse(output.trim().split('\n').at(-1)!) as Record<string, unknown>;
  assert.equal(reading.maxStep, fixture.anchorStepIndex);
  assert.equal((reading.target as { content: string }).content.includes(fixture.replacementText), true);
  assert.equal(reading.oldCount, 0);
  assert.equal(reading.newCount, 1);
  assert.equal(reading.chunkConcat, true);
  assert.equal(reading.stepMax, fixture.anchorStepIndex);
  assert.equal(reading.stepCarriesNew, true);
  assert.equal(reading.integrity, 'ok');
  assert.equal(reading.summaryStepCount, fixture.anchorStepIndex + 1);
  assert.equal(reading.ftsLastStep, fixture.anchorStepIndex);
  assert.deepEqual(readChunkBytes(fixture.paths.fullChunks), readFileSync(fixture.paths.full));
});
