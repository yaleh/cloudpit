import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { extractAgyUserRequest } from '@/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.js';
import {
  FTS_COLUMNS,
  PLANNER_RESPONSE,
  SUMMARY_COLUMNS,
  USER_INPUT,
  conversationPaths,
  fail,
  isBuffer,
  sha256,
  splitRows,
  stepIndex,
  type AnyRecord,
  type Paths,
  type RewriteCutPlan,
  type Row,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';
import { gateLayout, responseIds, stepResponseIndex, verifyMetadataPruned } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.gate.js';
import { writeSearchIndex } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.search.js';
import { writeChunkStream } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.service.js';
import { verifyCommitted } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.verify.js';

/**
 * The branch-materialization half of the agy private-store writer (AC-505).
 *
 * The shared core plans a `keep-through-turn` cut without touching the source store. This module
 * materializes that plan onto a NEW provider id: a consistent per-conversation SQLite copy, a copy
 * of the transcript log tree, then the cut (steps/parent_references/generation records, both root
 * logs and both chunk streams) and a rebuilt summary/FTS row. The source store is only ever read.
 *
 * It lives beside the history-edit writer (not in the fork facade) so the product-owned writer
 * remains the single read-write opener of agy storage.
 */

export type TargetCut = {
  plan: RewriteCutPlan;
  cutStepIndex: number;
  retainedStepIndex: number;
  lastUserStepIndex: number;
  tailTexts: string[];
  prefixTexts: string[];
  retainedPrefixSha256: string;
};

/** The text a row contributes to search/metadata: the typed prompt or the planner prose. */
function rowText(row: Row): string {
  return row.row.type === USER_INPUT
    ? extractAgyUserRequest(String(row.row.content ?? ''))
    : row.row.type === PLANNER_RESPONSE ? String(row.row.content ?? '').trim() : '';
}

function textsOf(rows: Row[]): string[] {
  return [...new Set(rows.map(rowText).filter((text) => text.length > 0))];
}

/** Plans the keep-through-turn boundary against the SOURCE store, read-only. */
export function planForkCut(sourcePaths: Paths, anchorStepIndex: number): TargetCut {
  const gate = gateLayout(sourcePaths, anchorStepIndex, undefined, 'keep-through-turn', null);
  const plan = gate.plan;
  const cutStepIndex = plan.tailStepIndex;
  const sourceFull = fs.readFileSync(sourcePaths.full);
  const rows = splitRows(sourceFull);
  const finite = (row: Row): boolean => Number.isFinite(stepIndex(row.row));
  const removed = rows.filter((row) => finite(row) && stepIndex(row.row) >= cutStepIndex);
  const retained = rows.filter((row) => finite(row) && stepIndex(row.row) < cutStepIndex);
  const lastUserStepIndex = retained
    .filter((row) => row.row.type === USER_INPUT)
    .reduce((max, row) => Math.max(max, stepIndex(row.row)), -1);
  return {
    plan, cutStepIndex, retainedStepIndex: plan.retainedStepIndex, lastUserStepIndex,
    tailTexts: textsOf(removed), prefixTexts: textsOf(retained),
    retainedPrefixSha256: sha256(sourceFull.subarray(0, plan.fullCutByte)),
  };
}

/** Removes every artifact a target id owns. Safe when nothing was created yet. */
export function removeTargetStorage(targetPaths: Paths): void {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${targetPaths.convDb}${suffix}`, { force: true });
  fs.rmSync(path.resolve(path.dirname(targetPaths.full), '../..'), { recursive: true, force: true });
  fs.rmSync(targetPaths.txDir, { recursive: true, force: true });
}

/** Drops the target's shared summary/FTS rows too (used on both success cleanup and failure). */
export function cleanupTarget(targetPaths: Paths): void {
  removeTargetStorage(targetPaths);
  if (!fs.existsSync(targetPaths.summariesDb)) return;
  const db = new Database(targetPaths.summariesDb);
  try {
    db.prepare('delete from conversation_summaries where conversation_id = ?').run(targetPaths.conversationId);
    db.prepare('delete from conversations_fts where conversation_id = ?').run(targetPaths.conversationId);
  } finally { db.close(); }
}

/** A consistent SQLite copy plus the whole measured transcript-log tree. */
function copyConversationStore(sourcePaths: Paths, targetPaths: Paths): void {
  if (!fs.existsSync(sourcePaths.convDb)) fail('AGY_HISTORY_FORK_SOURCE_MISSING', `the source store is missing: ${sourcePaths.conversationId}`, 404);
  removeTargetStorage(targetPaths);
  fs.mkdirSync(path.dirname(targetPaths.convDb), { recursive: true });
  const temp = `${targetPaths.convDb}.fork.tmp`;
  fs.rmSync(temp, { force: true });
  const source = new Database(sourcePaths.convDb, { readonly: true, fileMustExist: true });
  try { source.prepare('VACUUM INTO ?').run(temp); } finally { source.close(); }
  fs.renameSync(temp, targetPaths.convDb);
  const targetLogs = path.dirname(targetPaths.full);
  fs.mkdirSync(path.dirname(targetLogs), { recursive: true });
  fs.cpSync(path.dirname(sourcePaths.full), targetLogs, { recursive: true });
}

/**
 * Generation rows that belong to the removed suffix.
 *
 * Two proofs, in order:
 *  1. the record's retained text names a removed tail prompt — a live agy
 *     checkpoint consolidates every typed prompt into one record and carries
 *     no `resp_` ids, so text is the only evidence it covers the suffix, and a
 *     record carrying tail text can never be prefix-only;
 *  2. otherwise the record's response ids map to a removed step.
 *
 * An unresolvable response id on a record that does NOT name a tail prompt is
 * still an ambiguity the branch refuses; it is never guessed away.
 */
function pruneGeneration(
  db: Database.Database,
  stepOf: Map<string, number | null>,
  cutStepIndex: number,
  tailTexts: string[],
): number[] {
  const needles = tailTexts.map((text) => Buffer.from(text)).filter((needle) => needle.length > 0);
  const doomed: number[] = [];
  for (const row of db.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: unknown }>) {
    const data = row.data;
    if (!isBuffer(data)) fail('AGY_HISTORY_FORK_UNSUPPORTED', `generation metadata row ${row.idx} is not a blob.`, 422);
    if (needles.some((needle) => data.includes(needle))) { doomed.push(row.idx); continue; }
    for (const id of responseIds(data)) {
      const step = stepOf.get(id);
      if (step === undefined || step === null) fail('AGY_HISTORY_FORK_UNSUPPORTED', `generation metadata row ${row.idx} references an unresolvable response id; refusing an ambiguous branch.`, 422);
      if (step >= cutStepIndex) { doomed.push(row.idx); break; }
    }
  }
  return doomed;
}

/**
 * The trajectory identity agy minted for the freshly allocated target id.
 *
 * `session/new` writes `trajectory_meta` (its `cascade_id` IS the provider id)
 * and a `trajectory_metadata_blob` carrying the target's executor id. Copying
 * the source database over that file would replace both with the SOURCE's
 * trajectory/executor, and agy's `session/load` then answers
 * `trajectory … loaded but executor not found in map` — the branch is not
 * loadable. These rows are captured before the copy and restored after it, so
 * the target keeps its own identity while carrying the copied conversation.
 */
type TargetIdentity = {
  trajectoryMeta: AnyRecord[];
  metadataBlob: Array<{ id: string; data: Buffer }>;
};

function readTargetIdentity(targetPaths: Paths): TargetIdentity | null {
  // A hand-supplied target id (a unit fixture) has no allocated database; that
  // path keeps the pure-copy behavior because it never loads the target.
  if (!fs.existsSync(targetPaths.convDb)) return null;
  const db = new Database(targetPaths.convDb, { readonly: true, fileMustExist: true });
  try {
    return {
      trajectoryMeta: db.prepare('select * from trajectory_meta').all() as AnyRecord[],
      metadataBlob: (db.prepare('select id, data from trajectory_metadata_blob').all() as Array<{ id: string; data: unknown }>)
        .filter((row) => isBuffer(row.data))
        .map((row) => ({ id: row.id, data: Buffer.from(row.data as Buffer) })),
    };
  } finally { db.close(); }
}

function restoreTargetIdentity(db: Database.Database, identity: TargetIdentity): void {
  db.prepare('delete from trajectory_meta').run();
  const insertMeta = db.prepare('insert into trajectory_meta (trajectory_id, cascade_id, trajectory_type, source) values (?,?,?,?)');
  for (const row of identity.trajectoryMeta) {
    insertMeta.run(row.trajectory_id, row.cascade_id, row.trajectory_type, row.source);
  }
  db.prepare('delete from trajectory_metadata_blob').run();
  const insertBlob = db.prepare('insert into trajectory_metadata_blob (id, data) values (?,?)');
  for (const row of identity.metadataBlob) insertBlob.run(row.id, row.data);
}

/** Rewrites every mutable surface on the target to the source's retained prefix. */
function cutTargetStore(sourcePaths: Paths, targetPaths: Paths, cut: TargetCut, identity: TargetIdentity | null): { full: Buffer } {
  const full = fs.readFileSync(sourcePaths.full).subarray(0, cut.plan.fullCutByte);
  const compact = fs.readFileSync(sourcePaths.compact).subarray(0, cut.plan.compactCutByte);
  fs.writeFileSync(targetPaths.full, full);
  fs.writeFileSync(targetPaths.compact, compact);
  writeChunkStream(targetPaths.fullChunks, full);
  writeChunkStream(targetPaths.compactChunks, compact);
  const db = new Database(targetPaths.convDb, { fileMustExist: true });
  try {
    const stepOf = stepResponseIndex(db);
    const doomed = pruneGeneration(db, stepOf, cut.cutStepIndex, cut.tailTexts);
    const deleteGeneration = db.prepare('delete from gen_metadata where idx = ?');
    db.transaction(() => {
      db.prepare('delete from steps where idx >= ?').run(cut.cutStepIndex);
      db.prepare('delete from parent_references where idx >= ?').run(cut.cutStepIndex);
      for (const idx of doomed) deleteGeneration.run(idx);
      if (identity) restoreTargetIdentity(db, identity);
    })();
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* not in WAL mode */ }
    if ((db.prepare('pragma integrity_check').get() as { integrity_check?: string }).integrity_check !== 'ok') {
      fail('AGY_HISTORY_FORK_INTEGRITY', 'the branch database failed integrity_check.', 500);
    }
  } finally { db.close(); }
  return { full };
}

/** No tail text may survive anywhere on the target: opaque metadata nor any copied log file. */
function assertTargetClear(targetPaths: Paths, tailTexts: string[], cutStepIndex: number): void {
  const needles = tailTexts.map((text) => Buffer.from(text)).filter((needle) => needle.length > 0);
  const db = new Database(targetPaths.convDb, { readonly: true, fileMustExist: true });
  try {
    const stepOf = stepResponseIndex(db);
    for (const table of ['executor_metadata', 'battle_mode_infos', 'trajectory_metadata_blob']) {
      for (const row of db.prepare(`select data from "${table}"`).all() as Array<{ data: unknown }>) {
        const data = row.data;
        if (isBuffer(data) && needles.some((needle) => data.includes(needle))) {
          fail('AGY_HISTORY_FORK_METADATA_RETAINED', `a branch tail prompt is retained in ${table}.`, 422);
        }
      }
    }
    for (const row of db.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: unknown }>) {
      const data = row.data;
      if (!isBuffer(data)) continue;
      for (const id of responseIds(data)) {
        const step = stepOf.get(id);
        if (step !== undefined && step !== null && step >= cutStepIndex) fail('AGY_HISTORY_FORK_METADATA_RETAINED', `generation row ${row.idx} still references a removed step.`, 422);
      }
      if (needles.some((needle) => data.includes(needle))) fail('AGY_HISTORY_FORK_METADATA_RETAINED', `generation row ${row.idx} still carries branch tail text.`, 422);
    }
  } finally { db.close(); }
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(target); continue; }
      const bytes = fs.readFileSync(target);
      if (needles.some((needle) => bytes.includes(needle))) fail('AGY_HISTORY_FORK_TAIL_RETAINED', `branch tail text is retained in ${entry.name}.`, 422);
    }
  };
  walk(path.dirname(targetPaths.full));
}

/** Seeds the target's summary + FTS header so writeSearchIndex preserves title/workspace/project. */
function seedTargetSummary(sourcePaths: Paths, targetPaths: Paths): void {
  const db = new Database(targetPaths.summariesDb);
  try {
    const source = db.prepare('select * from conversation_summaries where conversation_id = ?').get(sourcePaths.conversationId) as AnyRecord | undefined;
    if (!source) fail('AGY_HISTORY_FORK_SOURCE_MISSING', 'the source summary row is missing.', 404);
    const values = SUMMARY_COLUMNS.map((column) => column === 'conversation_id' ? targetPaths.conversationId : column === 'raw_summary' ? null : source[column]);
    const header = db.prepare('select title, workspace, project from conversations_fts where conversation_id = ? and chunk_index = -1').get(sourcePaths.conversationId) as AnyRecord | undefined;
    db.transaction(() => {
      db.prepare('delete from conversation_summaries where conversation_id = ?').run(targetPaths.conversationId);
      db.prepare('delete from conversations_fts where conversation_id = ?').run(targetPaths.conversationId);
      db.prepare(`insert into conversation_summaries (${SUMMARY_COLUMNS.join(',')}) values (${SUMMARY_COLUMNS.map(() => '?').join(',')})`).run(...values);
      db.prepare(`insert into conversations_fts (${FTS_COLUMNS.join(',')}) values (${FTS_COLUMNS.map(() => '?').join(',')})`).run(
        targetPaths.conversationId, -1, 0, 0, 0, 0, 0, 0, Buffer.alloc(0), Buffer.alloc(0),
        String(header?.title ?? ''), String(header?.workspace ?? ''), String(header?.project ?? ''), '', '',
      );
    })();
  } finally { db.close(); }
}

/** Called only for the target id; the source paths are never passed to a mutator. */
export function materializeFork(input: { sourcePaths: Paths; targetPaths: Paths; anchorStepIndex: number }): TargetCut {
  const cut = planForkCut(input.sourcePaths, input.anchorStepIndex);
  // Read the allocated target's identity BEFORE the source copy overwrites it.
  const identity = readTargetIdentity(input.targetPaths);
  copyConversationStore(input.sourcePaths, input.targetPaths);
  const { full } = cutTargetStore(input.sourcePaths, input.targetPaths, cut, identity);
  assertTargetClear(input.targetPaths, cut.tailTexts, cut.cutStepIndex);
  seedTargetSummary(input.sourcePaths, input.targetPaths);
  writeSearchIndex(input.targetPaths, {
    full, anchor: input.anchorStepIndex, replacement: '', cut: 'keep-through-turn', retention: 'branch',
    maxStep: cut.retainedStepIndex, lastUserStepIndex: cut.lastUserStepIndex,
  });
  const oldText = cut.tailTexts[0] ?? '';
  verifyCommitted(input.targetPaths, input.anchorStepIndex, '', oldText, {
    cut: 'keep-through-turn', retention: 'branch', cutStepIndex: cut.cutStepIndex,
    maxStep: cut.retainedStepIndex, lastUserStepIndex: cut.lastUserStepIndex,
    tailTexts: cut.tailTexts, prefixTexts: cut.prefixTexts,
  });
  if (oldText) verifyMetadataPruned(input.targetPaths, cut.cutStepIndex, oldText);
  return cut;
}
