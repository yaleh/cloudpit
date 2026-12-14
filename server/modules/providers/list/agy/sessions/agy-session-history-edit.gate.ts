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
 * a non-typed anchor, or a prompt retained in protobuf metadata refuses with an
 * explicit error and leaves every related file untouched.
 */

export type Gate = { fullRows: Row[]; compactRows: Row[]; anchor: Row; compactAnchor: Row; typed: string };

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

/** Parks when the edited prompt is retained in protobuf metadata we refuse to rewrite. */
export function scanRetained(paths: Paths, typed: string): void {
  const needle = Buffer.from(typed);
  const conversation = new Database(paths.convDb, { readonly: true, fileMustExist: true });
  try {
    for (const table of ['gen_metadata', 'executor_metadata', 'battle_mode_infos', 'trajectory_metadata_blob']) {
      for (const row of conversation.prepare(`select data from "${table}"`).all() as Array<{ data: unknown }>) {
        if (isBuffer(row.data) && row.data.includes(needle)) fail('AGY_HISTORY_EDIT_CHECKPOINT_RETAINED', `the edited prompt is retained in ${table}; refusing a guessed metadata mutation.`, 422);
      }
    }
  } finally { conversation.close(); }
  const summaries = new Database(paths.summariesDb, { readonly: true, fileMustExist: true });
  try {
    const row = summaries.prepare('select raw_summary from conversation_summaries where conversation_id = ?').get(paths.conversationId) as { raw_summary: unknown } | undefined;
    if (row && isBuffer(row.raw_summary) && row.raw_summary.includes(needle)) fail('AGY_HISTORY_EDIT_CHECKPOINT_RETAINED', 'the edited prompt is retained in the agy summary blob; refusing a guessed mutation.', 422);
  } finally { summaries.close(); }
}
