import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import {
  CHUNK_BYTES,
  conversationPaths,
  type AgyHistoryEditRoots,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';

/**
 * Seeded fixtures that reproduce the measured agy 1.5.30 shapes: a
 * per-conversation SQLite database (steps/parent_references/gen_metadata/...),
 * both transcript logs with their fixed-size chunk streams, and the global
 * summaries database with search schema version 3 and its 15-column FTS table.
 * All content is synthetic ASCII; no real conversation data is copied.
 */

export type FixtureRow = {
  step_index: number;
  source: string;
  type: 'USER_INPUT' | 'PLANNER_RESPONSE' | 'GENERIC';
  status: string;
  created_at: string;
  content: string;
};

export type HistoryEditFixture = {
  roots: AgyHistoryEditRoots;
  conversationId: string;
  anchorStepIndex: number;
  oldText: string;
  replacementText: string;
  rows: FixtureRow[];
  paths: ReturnType<typeof conversationPaths>;
};

const USER_STEP_TYPE = 14;
const PLANNER_STEP_TYPE = 15;
const GENERIC_STEP_TYPE = 132;

function pbVarint(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  do { let byte = rest & 0x7f; rest = Math.floor(rest / 128); if (rest) byte |= 0x80; bytes.push(byte); } while (rest);
  return Buffer.from(bytes);
}

function pbLengthDelimited(field: number, payload: Buffer): Buffer {
  return Buffer.concat([pbVarint(field * 8 + 2), pbVarint(payload.length), payload]);
}

/** The measured USER_INPUT payload: the typed text plus agy's display copy. */
function userPayload(text: string): Buffer {
  return pbLengthDelimited(1, Buffer.concat([
    pbLengthDelimited(2, Buffer.from(text)),
    pbLengthDelimited(3, Buffer.from(`\n0${text}`)),
  ]));
}

function stepPayload(row: FixtureRow): Buffer {
  if (row.type === 'USER_INPUT') return userPayload(extractTyped(row.content));
  if (row.type === 'PLANNER_RESPONSE') {
    // The measured generation link: the response id lives in the persisted
    // PLANNER_RESPONSE payload AND in one `gen_metadata` record.
    return pbLengthDelimited(1, Buffer.concat([
      pbLengthDelimited(2, Buffer.from(row.content)),
      pbLengthDelimited(3, Buffer.from(responseId(row.step_index))),
    ]));
  }
  return pbLengthDelimited(1, pbLengthDelimited(2, Buffer.from(row.content)));
}

/** A synthetic measured-shape `resp_<hex>` id for one model generation. */
function responseId(stepIndex: number): string {
  return `resp_${String(stepIndex).padStart(2, '0')}${'a1b2c3d4e5f6'.repeat(2)}`;
}

/** A measured-shape `gen_metadata.data` message carrying response ids and text leaves. */
function generationRecord(ids: string[], texts: string[] = []): Buffer {
  return pbLengthDelimited(1, Buffer.concat([
    ...ids.map((id) => pbLengthDelimited(2, Buffer.from(id))),
    ...texts.map((text) => pbLengthDelimited(3, Buffer.from(text))),
  ]));
}

function extractTyped(content: string): string {
  const match = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(content);
  return (match ? match[1] : content).trim();
}

const SUMMARY_COLUMNS = ['conversation_id', 'chunk_index', 'chunk_first_step', 'chunk_last_step', 'last_modified_time', 'step_count', 'last_step_created_at', 'archived', 'user_step_byte_offsets', 'agent_step_byte_offsets', 'title', 'workspace', 'project', 'user_body', 'agent_body'];

function writeChunkStream(dir: string, buffer: Buffer): void {
  mkdirSync(dir, { recursive: true });
  let index = 0;
  for (let at = 0; at < buffer.length; at += CHUNK_BYTES) {
    writeFileSync(path.join(dir, `${String(index).padStart(8, '0')}.jsonl`), buffer.subarray(at, Math.min(at + CHUNK_BYTES, buffer.length)));
    index += 1;
  }
}

function searchRowsFor(rows: FixtureRow[]): { userBody: string; userOffsets: Array<[number, number]>; agentBody: string; agentOffsets: Array<[number, number]> } {
  const userOffsets: Array<[number, number]> = []; const userTexts: string[] = []; let userBytes = 0;
  const agentOffsets: Array<[number, number]> = []; const agentTexts: string[] = []; let agentBytes = 0;
  for (const row of rows) {
    if (row.type === 'USER_INPUT') {
      const text = extractTyped(row.content);
      userOffsets.push([row.step_index, userBytes]); userTexts.push(text); userBytes += Buffer.byteLength(text) + 1;
    } else if (row.type === 'PLANNER_RESPONSE') {
      agentOffsets.push([row.step_index, agentBytes]); agentTexts.push(row.content.trim()); agentBytes += Buffer.byteLength(row.content.trim()) + 1;
    }
  }
  return { userBody: userTexts.join('\n'), userOffsets, agentBody: agentTexts.join('\n'), agentOffsets };
}

export function createHistoryEditFixture(options: {
  home: string;
  conversationId?: string;
  /** Injects the old prompt into protobuf metadata to exercise the park path. */
  metadataText?: string;
  subagent?: boolean;
  anchorStepIndex?: number;
  replacementText?: string;
  /** Overrides the seeded generation records (each references step indices directly). */
  generationRecords?: Array<{ steps: number[]; texts: string[] }>;
  /** Extra subagent/reference rows at the given prefix-or-tail step indices. */
  extraParentReferenceIndices?: number[];
}): HistoryEditFixture {
  const conversationId = options.conversationId ?? 'conv-history-edit';
  const oldText = 'OLD-MARKER-GAMMA';
  const rows: FixtureRow[] = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-13T10:00:00Z', content: '<USER_REQUEST>\nOLD-MARKER-ALPHA\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nfixture clock\n</ADDITIONAL_METADATA>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T10:00:01Z', content: 'reply one' },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-13T10:00:02Z', content: 'tool output' },
    { step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-13T10:00:03Z', content: '<USER_REQUEST>\nKEEP-MARKER-BETA\n</USER_REQUEST>' },
    { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T10:00:04Z', content: 'reply two' },
    { step_index: 5, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-13T10:00:05Z', content: `<USER_REQUEST>\n${oldText}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nfixture clock\n</ADDITIONAL_METADATA>` },
    { step_index: 6, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T10:00:06Z', content: 'tail reply that must disappear' },
  ];
  const roots = { cliRoot: path.join(options.home, 'antigravity-cli') };
  const paths = conversationPaths(roots, conversationId);
  const anchorStepIndex = options.anchorStepIndex ?? 5;
  const replacementText = options.replacementText ?? 'NEW-MARKER-DELTA';

  mkdirSync(path.dirname(paths.convDb), { recursive: true });
  const conversation = new Database(paths.convDb);
  conversation.exec(`
    create table steps (idx integer primary key, step_type integer not null default 0, status integer not null default 0,
      has_subtrajectory numeric not null default false, metadata blob, error_details blob, permissions blob,
      task_details blob, render_info blob, step_payload blob, step_format integer not null default 0);
    create table parent_references (idx integer primary key, data blob);
    create table gen_metadata (idx integer primary key, data blob, size integer not null default 0);
    create table executor_metadata (idx integer primary key, data blob);
    create table trajectory_metadata_blob (id text default 'main', data blob, primary key (id));
    create table battle_mode_infos (idx integer primary key, data blob);
    create table trajectory_meta (trajectory_id text, cascade_id text, trajectory_type integer, source integer, primary key (trajectory_id));
  `);
  const insertStep = conversation.prepare('insert into steps (idx, step_type, status, has_subtrajectory, metadata, step_payload) values (?, ?, ?, ?, ?, ?)');
  for (const row of rows) {
    const type = row.type === 'USER_INPUT' ? USER_STEP_TYPE : row.type === 'PLANNER_RESPONSE' ? PLANNER_STEP_TYPE : GENERIC_STEP_TYPE;
    insertStep.run(row.step_index, type, 3, 0, Buffer.from(`meta-${row.step_index}`), stepPayload(row));
  }
  if (options.subagent) {
    const insertRef = conversation.prepare('insert into parent_references (idx, data) values (?, ?)');
    insertRef.run(2, Buffer.from('reference-before-target'));
    insertRef.run(anchorStepIndex, Buffer.from('reference-in-truncated-tail'));
  }
  for (const idx of options.extraParentReferenceIndices ?? []) {
    conversation.prepare('insert into parent_references (idx, data) values (?, ?)').run(idx, Buffer.from(`reference-${idx}`));
  }
  // Measured generation metadata: one row per model generation carrying its
  // response id, plus a final context checkpoint that retains every typed
  // prompt (the real post-turn shape). The generation that follows the anchor
  // also retains the anchor prompt, so the target/suffix record is exercised.
  const insertGeneration = conversation.prepare('insert into gen_metadata (idx, data) values (?, ?)');
  const generations = rows.filter((row) => row.type === 'PLANNER_RESPONSE');
  const generationRecords = options.generationRecords ?? (() => {
    const records: Array<{ steps: number[]; texts: string[] }> = [];
    let anchorPromptAttached = false;
    for (const row of generations) {
      const texts = !anchorPromptAttached && row.step_index > anchorStepIndex
        ? ((anchorPromptAttached = true), [oldText])
        : [];
      records.push({ steps: [row.step_index], texts });
    }
    records.push({ steps: generations.map((row) => row.step_index), texts: rows.filter((row) => row.type === 'USER_INPUT').map((row) => extractTyped(row.content)) });
    return records;
  })();
  generationRecords.forEach((record, generationIdx) => {
    insertGeneration.run(generationIdx, generationRecord(record.steps.map((step) => responseId(step)), record.texts));
  });
  // An opaque record that retains the prompt but carries no resolvable response
  // id is the fail-closed arm (the writer must not guess its ownership).
  if (options.metadataText) insertGeneration.run(generationRecords.length, Buffer.from(`generation ${options.metadataText}`));
  conversation.prepare('insert into executor_metadata (idx, data) values (?, ?)').run(0, Buffer.from('executor-metadata'));
  conversation.prepare('insert into battle_mode_infos (idx, data) values (?, ?)').run(0, Buffer.from('battle-metadata'));
  conversation.prepare('insert into trajectory_metadata_blob (id, data) values (?, ?)').run('main', Buffer.from('trajectory-metadata'));
  conversation.close();

  const full = Buffer.from(`${rows.map((row) => JSON.stringify({ step_index: row.step_index, source: row.source, type: row.type, status: row.status, created_at: row.created_at, content: row.content })).join('\n')}\n`);
  mkdirSync(path.dirname(paths.full), { recursive: true });
  writeFileSync(paths.full, full);
  writeFileSync(paths.compact, full);
  writeChunkStream(paths.fullChunks, full);
  writeChunkStream(paths.compactChunks, full);

  const summaries = new Database(paths.summariesDb);
  summaries.exec(`
    create table conversation_summaries (conversation_id text primary key, title text not null default '', preview text not null default '',
      step_count integer not null default 0, last_modified_time datetime not null, workspace_uris text not null, status text not null default '',
      source text not null default '', project_id text not null default '', agent_name text not null default '', parent_conversation_id text not null default '',
      nesting_depth integer not null default 0, battle_id text not null default '', winning_conversation_id text not null default '',
      not_fully_idle numeric not null default false, killed numeric not null default false, last_user_input_time datetime not null,
      last_user_input_step_index integer not null default -1, app_data_dir text not null default '', raw_summary blob, group_id text not null default '');
    create table conversation_parents (conversation_id text primary key, parent_id text not null) without rowid;
    create table search_schema_version (version integer primary key);
    create virtual table conversations_fts using fts5(
      conversation_id UNINDEXED, chunk_index UNINDEXED, chunk_first_step UNINDEXED, chunk_last_step UNINDEXED,
      last_modified_time UNINDEXED, step_count UNINDEXED, last_step_created_at UNINDEXED, archived UNINDEXED,
      user_step_byte_offsets UNINDEXED, agent_step_byte_offsets UNINDEXED, title, workspace, project, user_body, agent_body,
      tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
  `);
  summaries.prepare('insert into search_schema_version (version) values (?)').run(3);
  const firstUser = extractTyped(rows[0].content);
  summaries.prepare(`insert into conversation_summaries (conversation_id, preview, step_count, last_modified_time, workspace_uris, status, project_id, last_user_input_time, last_user_input_step_index, app_data_dir, raw_summary)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(conversationId, firstUser, rows.length, '2026-12-13 10:00:07.000000+00:00', '["file:///fixture/project"]', 'CASCADE_RUN_STATUS_IDLE', 'default-cli-project', '2026-12-13 10:00:05.000000+00:00', anchorStepIndex, 'antigravity-cli', Buffer.from('raw-summary'));
  const body = searchRowsFor(rows);
  const insert = summaries.prepare(`insert into conversations_fts (${SUMMARY_COLUMNS.join(',')}) values (${SUMMARY_COLUMNS.map(() => '?').join(',')})`);
  insert.run(conversationId, -1, 0, 0, 0, rows.length, 0, 0, Buffer.alloc(0), Buffer.alloc(0), firstUser, 'fixture-workspace', 'CLI Project', '', '');
  insert.run(conversationId, 0, 0, rows.at(-1)!.step_index, 0, 0, 0, 0, Buffer.from(JSON.stringify(body.userOffsets)), Buffer.from(JSON.stringify(body.agentOffsets)), '', '', '', body.userBody, body.agentBody);
  summaries.close();

  return { roots, conversationId, anchorStepIndex, oldText, replacementText, rows, paths };
}

/** Every file under the agy root except the transaction journal/backup area. */
export function hashStorage(root: AgyHistoryEditRoots): Record<string, string> {
  const hashes: Record<string, string> = {};
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (rel === '' && entry.name === 'edit-transactions') continue;
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, nextRel);
      else hashes[nextRel] = createHash('sha256').update(readFileSync(full)).digest('hex');
    }
  };
  walk(root.cliRoot, '');
  return hashes;
}

/** The JSONL rows a reader sees at a transcript path. */
export function readTranscriptRows(filePath: string): FixtureRow[] {
  return readFileSync(filePath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as FixtureRow);
}

export function readChunkBytes(dir: string): Buffer {
  return Buffer.concat(readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort().map((name) => readFileSync(path.join(dir, name))));
}
