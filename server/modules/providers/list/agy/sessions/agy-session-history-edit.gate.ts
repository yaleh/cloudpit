import fs from 'node:fs';

import Database from 'better-sqlite3';

import { extractAgyUserRequest } from '@/modules/providers/list/agy/sessions/agy-transcript-format.js';
import {
  FTS_COLUMNS,
  SEARCH_SCHEMA_VERSION,
  STEP_COLUMNS,
  USER_INPUT,
  USER_STEP_TYPE,
  fail,
  isBuffer,
  parsePb,
  requireColumns,
  splitRows,
  stepIndex,
  tableColumns,
  type AnyRecord,
  type Paths,
  type Row,
} from '@/modules/providers/list/agy/sessions/agy-session-history-edit.formats.js';

/**
 * The preflight gate: version/layout/anchor checks that run BEFORE any byte is
 * changed, plus the conservative metadata scan. An unsupported build or layout,
 * a non-typed anchor, or a prompt retained in protobuf metadata we cannot prove
 * is part of the edited suffix refuses with an explicit error and leaves every
 * related file untouched.
 */

export type Gate = { fullRows: Row[]; compactRows: Row[]; anchor: Row; compactAnchor: Row; typed: string };

/**
 * The validated audit of one editable conversation's generation metadata.
 *
 * `prune` are `gen_metadata.idx` values proven to belong to the edited suffix
 * (they reference a step at/after the anchor, or they are the checkpoint that
 * retains the typed prompt). `retained` are the proven pre-anchor records.
 */
export type CheckpointPrunePlan = { prune: number[]; retained: number[] };

/**
 * agy 1.5.30's response-id token.
 *
 * Measured on the operator's real checkpoints: every `gen_metadata` row is a
 * protobuf message whose string leaves carry one or more `resp_<hex>` ids, and
 * exactly one persisted `steps` payload carries the same id. That shared id is
 * the ONLY proven generation-to-step link; `gen_metadata.idx` is a generation
 * ordinal, NOT a transcript step (a row at idx 115 covers steps 280..298).
 */
const AGY_RESPONSE_ID_PATTERN = /resp_[0-9a-z]{8,}/g;

/**
 * Every ASCII string leaf of a protobuf message, in field order.
 *
 * The checkpoint records are opaque to the app, so this decoder never trusts a
 * byte offset: it walks the measured protobuf envelope and returns only string
 * leaves. A length-delimited payload that is not itself a message is returned
 * as one leaf (the measured shape embeds plain strings that way).
 */
function protobufStringLeaves(buffer: Buffer): string[] {
  const fields = parsePb(buffer);
  if (!fields) return [buffer.toString('latin1')];
  const leaves: string[] = [];
  for (const field of fields) {
    if (field.wire !== 2 || !field.sub) continue;
    if (parsePb(field.sub)) leaves.push(...protobufStringLeaves(field.sub));
    else leaves.push(field.sub.toString('latin1'));
  }
  return leaves;
}

/** The distinct response ids a generation-metadata record carries (schema-aware). */
function responseIds(buffer: Buffer): string[] {
  const ids = new Set<string>();
  for (const leaf of protobufStringLeaves(buffer)) {
    for (const match of leaf.matchAll(AGY_RESPONSE_ID_PATTERN)) ids.add(match[0]);
  }
  return [...ids];
}

function uniqueUserRow(rows: Row[], anchorIndex: number, label: string): Row {
  const matches = rows.filter((row) => stepIndex(row.row) === anchorIndex && row.row.type === USER_INPUT);
  if (matches.length !== 1) fail('AGY_HISTORY_EDIT_ANCHOR', `the anchor must map to exactly one USER_INPUT row in ${label}.`);
  return matches[0];
}

export function gateLayout(paths: Paths, anchorIndex: number, expected?: string): Gate {
  const summaries = new Database(paths.summariesDb, { readonly: true, fileMustExist: true });
  try {
    const schema = summaries.prepare('select version from search_schema_version').all() as Array<{ version: number }>;
    if (!schema.some((row) => row.version === SEARCH_SCHEMA_VERSION)) fail('AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT', 'unsupported agy search schema version.');
    requireColumns(summaries, 'conversation_summaries', ['conversation_id', 'step_count', 'last_user_input_step_index', 'preview', 'last_modified_time', 'last_user_input_time', 'raw_summary']);
    if (tableColumns(summaries, 'conversations_fts').sort().join(',') !== [...FTS_COLUMNS].sort().join(',')) fail('AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT', 'unsupported agy FTS layout.');
  } finally { summaries.close(); }

  const conversation = new Database(paths.convDb, { readonly: true, fileMustExist: true });
  let anchorRow: AnyRecord | undefined;
  try {
    requireColumns(conversation, 'steps', STEP_COLUMNS);
    requireColumns(conversation, 'parent_references', ['idx', 'data']);
    requireColumns(conversation, 'gen_metadata', ['idx', 'data']);
    requireColumns(conversation, 'executor_metadata', ['idx', 'data']);
    requireColumns(conversation, 'trajectory_metadata_blob', ['id', 'data']);
    requireColumns(conversation, 'battle_mode_infos', ['idx', 'data']);
    anchorRow = conversation.prepare('select * from steps where idx = ?').get(anchorIndex) as AnyRecord | undefined;
  } finally { conversation.close(); }
  if (!anchorRow || anchorRow.step_type !== USER_STEP_TYPE) fail('AGY_HISTORY_EDIT_ANCHOR', 'the anchor is not a typed USER_INPUT step.');
  if (anchorRow.has_subtrajectory) fail('AGY_HISTORY_EDIT_CHECKPOINT_RETAINED', 'the target step carries a checkpoint subtrajectory; refusing to guess a protobuf mutation.', 422);

  const fullRows = splitRows(fs.readFileSync(paths.full));
  const compactRows = splitRows(fs.readFileSync(paths.compact));
  const anchor = uniqueUserRow(fullRows, anchorIndex, 'transcript_full');
  const compactAnchor = uniqueUserRow(compactRows, anchorIndex, 'transcript');
  if (fullRows.some((row) => row.start < anchor.start && stepIndex(row.row) > anchorIndex)) fail('AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT', 'a retained row sits after the anchor index.');
  if (fullRows.some((row) => row.start > anchor.start && stepIndex(row.row) < anchorIndex)) fail('AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT', 'the transcript is not truncatable at a prefix boundary.');
  const typed = extractAgyUserRequest(String(anchor.row.content ?? ''));
  if (expected !== undefined && typed !== expected) fail('AGY_HISTORY_EDIT_ANCHOR', 'the anchor text no longer matches the expected prompt.');
  return { fullRows, compactRows, anchor, compactAnchor, typed };
}

/**
 * The measured generation-to-step index.
 *
 * A response id appears in exactly one persisted step's protobuf payload. Any id
 * found in two steps is ambiguous and recorded as `null`; the caller refuses
 * rather than guessing ownership.
 */
export function stepResponseIndex(conversation: Database.Database): Map<string, number | null> {
  const index = new Map<string, number | null>();
  for (const row of conversation.prepare('select * from steps').all() as AnyRecord[]) {
    const idx = Number(row.idx);
    for (const value of Object.values(row)) {
      if (!isBuffer(value)) continue;
      for (const id of responseIds(value)) {
        if (!index.has(id)) index.set(id, idx);
        else if (index.get(id) !== idx) index.set(id, null);
      }
    }
  }
  return index;
}

/** Refuses when a non-generation metadata surface retains the typed prompt. */
function assertOtherMetadataClear(conversation: Database.Database, needle: Buffer): void {
  for (const table of ['executor_metadata', 'battle_mode_infos', 'trajectory_metadata_blob']) {
    for (const row of conversation.prepare(`select data from "${table}"`).all() as Array<{ data: unknown }>) {
      if (isBuffer(row.data) && row.data.includes(needle)) fail('AGY_HISTORY_EDIT_CHECKPOINT_RETAINED', `the edited prompt is retained in ${table}; refusing a guessed metadata mutation.`, 422);
    }
  }
}

/**
 * Plans the schema-aware suffix checkpoint prune, or refuses before any write.
 *
 * The measured 1.5.30 relationship: each `gen_metadata` row is a generation
 * record whose protobuf string leaves carry `resp_<id>` tokens; the same token
 * lives in exactly one `steps` row. A row belongs to the edited suffix when a
 * referenced step is at/after the anchor. A row that retains the typed prompt is
 * necessarily a target/suffix record too (the text did not exist before the
 * anchor was typed) and is pruned as the pending-generation checkpoint. A row
 * that retains the prompt but cannot be decoded/mapped refuses: the writer never
 * infers ownership from `gen_metadata.idx` and never rewrites the opaque bytes.
 */
export function planCheckpointPrune(paths: Paths, typed: string, anchorIndex: number): CheckpointPrunePlan {
  if (Buffer.byteLength(typed) === 0) return { prune: [], retained: [] };
  const needle = Buffer.from(typed);
  const summaries = new Database(paths.summariesDb, { readonly: true, fileMustExist: true });
  try {
    const row = summaries.prepare('select raw_summary from conversation_summaries where conversation_id = ?').get(paths.conversationId) as { raw_summary: unknown } | undefined;
    if (row && isBuffer(row.raw_summary) && row.raw_summary.includes(needle)) fail('AGY_HISTORY_EDIT_CHECKPOINT_RETAINED', 'the edited prompt is retained in the agy summary blob; refusing a guessed mutation.', 422);
  } finally { summaries.close(); }
  const conversation = new Database(paths.convDb, { readonly: true, fileMustExist: true });
  try {
    assertOtherMetadataClear(conversation, needle);
    const stepOf = stepResponseIndex(conversation);
    const prune: number[] = [];
    const retained: number[] = [];
    for (const row of conversation.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: unknown }>) {
      const idx = Number(row.idx);
      if (!isBuffer(row.data)) fail('AGY_HISTORY_EDIT_CHECKPOINT_UNSUPPORTED', `generation metadata row ${idx} is not a blob.`, 422);
      const ids = responseIds(row.data);
      const retains = row.data.includes(needle);
      const mapped: number[] = [];
      let unresolved = false;
      for (const id of ids) {
        const step = stepOf.get(id);
        if (step === undefined) { unresolved = true; continue; }
        if (step === null) { unresolved = true; continue; }
        mapped.push(step);
      }
      if (retains && (ids.length === 0 || unresolved)) {
        fail('AGY_HISTORY_EDIT_CHECKPOINT_RETAINED', `the edited prompt is retained in generation metadata row ${idx}, which cannot be proven to be part of the edited suffix; refusing a guessed mutation.`, 422);
      }
      if (!retains && unresolved) {
        fail('AGY_HISTORY_EDIT_CHECKPOINT_UNSUPPORTED', `generation metadata row ${idx} references a response id with no unique persisted step; refusing an ambiguous prune.`, 422);
      }
      const maxStep = mapped.length ? Math.max(...mapped) : null;
      if (retains || (maxStep !== null && maxStep >= anchorIndex)) prune.push(idx);
      else retained.push(idx);
    }
    return { prune, retained };
  } finally { conversation.close(); }
}

/**
 * Post-mutation verification of the pruned checkpoints.
 *
 * Success requires: no generation/summary surface still carries the old text,
 * every remaining generation record references only steps that still exist and
 * sit before the anchor (pre-anchor state stayed valid), and the non-generation
 * metadata surfaces are still clear.
 */
export function verifyMetadataPruned(paths: Paths, anchorIndex: number, oldText: string): void {
  const needle = Buffer.from(oldText);
  const conversation = new Database(paths.convDb, { readonly: true, fileMustExist: true });
  try {
    assertOtherMetadataClear(conversation, needle);
    const stepOf = stepResponseIndex(conversation);
    for (const row of conversation.prepare('select idx, data from gen_metadata order by idx').all() as Array<{ idx: number; data: unknown }>) {
      if (!isBuffer(row.data)) fail('AGY_HISTORY_EDIT_VERIFY', 'a retained generation record is not a blob.', 500);
      if (row.data.includes(needle)) fail('AGY_HISTORY_EDIT_VERIFY', 'generation metadata still retains the edited prompt.', 500);
      for (const id of responseIds(row.data)) {
        const step = stepOf.get(id);
        if (step === undefined || step === null) fail('AGY_HISTORY_EDIT_VERIFY', 'a retained generation record references a step the truncation removed.', 500);
        if (step >= anchorIndex) fail('AGY_HISTORY_EDIT_VERIFY', 'a suffix generation record survived the truncation.', 500);
      }
    }
  } finally { conversation.close(); }

  const summaries = new Database(paths.summariesDb, { readonly: true, fileMustExist: true });
  try {
    const row = summaries.prepare('select raw_summary from conversation_summaries where conversation_id = ?').get(paths.conversationId) as { raw_summary: unknown } | undefined;
    if (row && isBuffer(row.raw_summary) && row.raw_summary.includes(needle)) fail('AGY_HISTORY_EDIT_VERIFY', 'the edited prompt is still retained in the agy summary blob.', 500);
  } finally { summaries.close(); }
}
