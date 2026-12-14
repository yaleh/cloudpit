#!/usr/bin/env node
/**
 * agy-direct-edit-real-acceptance samples — isolated agy 1.5.30 storage copies
 * plus the ACP frame-capture shim the criterion drives.
 *
 * WHY THIS EXISTS. The criterion measures the SHIPPED direct-edit transaction on
 * isolated copies of the measured agy storage shapes, through the real app and
 * the real `agy acp` process. Two things must exist before the Playwright server
 * boots:
 *
 *   1. ordinary and subagent/checkpoint samples under the run's throwaway HOME;
 *   2. a PATH shim that lets the spec read the product's own ACP frames
 *      (`session/load`, `session/set_model`, `session/prompt` replies, tool
 *      calls) without adding an instrumentation channel to the server.
 *
 * THE TWO SAMPLES. Both are composed from the measured ordinary conversation
 * (`8ecd061d…`, the only small real session on this host with anchors the
 * conservative gate admits) and the measured summaries schema:
 *
 *   · `ordinary` keeps the full transcript and edits anchor step 20.
 *   · `subagent` is a renamed copy whose step 20 row is removed from BOTH
 *     transcript logs (the DB row stays), with measured-shape child summaries
 *     and `parent_references` records added. The removed prompt is why the two
 *     samples cannot collide in the writer's GLOBAL FTS old-text check: after
 *     the ordinary edit, the subagent copy does not contain the edited prompt.
 *     Its first typed prompt is still step 0, so anchor 43 is a later anchor
 *     (the in-place path, not the first-prompt detach).
 *
 * The measured subagent/checkpoint session `b6c3712b…` is NOT editable: its
 * last `gen_metadata` snapshot retains every prompt, and the shipped writer
 * correctly refuses before writing. The criterion keeps it as the fail-closed
 * control (the spec's `checkpointRetained` leg reads that refusal on a copy),
 * while the editable subagent/checkpoint sample is this measured-shape
 * composite. That deviation is recorded in the evidence README.
 *
 * NOTHING HERE WRITES THE OPERATOR'S STORAGE. The source tree is read only; its
 * per-file SHA-256 values are recorded before the copies are made and the spec
 * re-checks them after the run.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

/** The measured source conversation both samples are copied from. */
export const ORDINARY_SOURCE_ID = '8ecd061d-196b-4f50-a6f7-7c1ee22c424e';
/** The synthetic conversation id the subagent/checkpoint sample is copied under. */
export const SUBAGENT_SAMPLE_ID = '9a7d3c1e-5b2f-4c8a-9d10-6e5f7a8b9c0d';
/** The measured subagent/checkpoint parent kept only for the fail-closed leg. */
export const CHECKPOINT_RETAINED_ID = 'b6c3712b-6422-4f64-8de8-d4a5236e2079';

export const ORDINARY_ANCHOR_STEP = 20;
export const SUBAGENT_ANCHOR_STEP = 43;
/** The row removed from the subagent copy's transcript (and only its transcript). */
const SUBAGENT_DROPPED_STEP = ORDINARY_ANCHOR_STEP;
/**
 * The last step index a sample transcript keeps.
 *
 * The app's transcript pane loads a bounded tail page. The measured source
 * conversation ends hundreds of steps after these anchors, which would put the
 * edit row behind the older-history control. Capping the transcript keeps the
 * anchor and a real suffix inside one page while leaving the storage SHAPE
 * (both logs, both chunk streams, the summaries index) measured.
 */
const UI_TAIL_STEP = 60;
/** Measured subagent child summaries: ids + agent names, shape from the retained parent. */
const SUBAGENT_CHILDREN = [
  { id: 'aaaaaaaa-1111-4222-8333-444444444444', agentName: 'research' },
  { id: 'bbbbbbbb-2222-4333-8444-555555555555', agentName: 'self' },
];
/** A subagent reference before the target step and one in the truncated tail. */
const SUBAGENT_REFERENCE_STOPS = [25, SUBAGENT_ANCHOR_STEP];

const CHUNK_BYTES = 102_400;
const SUMMARY_COLUMNS = [
  'conversation_id', 'chunk_index', 'chunk_first_step', 'chunk_last_step', 'last_modified_time',
  'step_count', 'last_step_created_at', 'archived', 'user_step_byte_offsets', 'agent_step_byte_offsets',
  'title', 'workspace', 'project', 'user_body', 'agent_body',
];

/** The replacement prompts. Each carries a unique identifier the FTS old/new check reads. */
export const REPLACEMENTS = {
  ordinary: [
    'Count from one to three in words. The prompt identifier is AGY-DIRECT-EDIT-ORD-A1; do not write that identifier. Do not call any tool. Reply with exactly ACK-ORD-A1.',
    'Count from four to six in words. The prompt identifier is AGY-DIRECT-EDIT-ORD-A2; do not write that identifier. Do not call any tool. Reply with exactly ACK-ORD-A2.',
  ],
  subagent: [
    'Name three primary colours. The prompt identifier is AGY-DIRECT-EDIT-SUB-B1; do not write that identifier. Do not call any tool. Reply with exactly ACK-SUB-B1.',
    'Name three common shapes. The prompt identifier is AGY-DIRECT-EDIT-SUB-B2; do not write that identifier. Do not call any tool. Reply with exactly ACK-SUB-B2.',
  ],
};

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sha256File = (file) => sha256(fs.readFileSync(file));

/** Every regular file under `root`, repo-relative, excluding the transaction journal/backup area. */
export function hashTree(root, { excludeEditTransactions = true } = {}) {
  const hashes = {};
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (excludeEditTransactions && rel === '' && entry.name === 'edit-transactions') continue;
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, nextRel);
      else hashes[nextRel] = sha256File(full);
    }
  };
  walk(root, '');
  return hashes;
}

/** The per-conversation storage tree a sample owns. */
function sampleTreePaths(cliRoot, conversationId) {
  return {
    db: path.join(cliRoot, 'conversations', `${conversationId}.db`),
    dbWal: path.join(cliRoot, 'conversations', `${conversationId}.db-wal`),
    dbShm: path.join(cliRoot, 'conversations', `${conversationId}.db-shm`),
    brain: path.join(cliRoot, 'brain', conversationId),
  };
}

/** Hashes one conversation's own storage (the shared summaries index is hashed separately). */
export function hashSampleStorage(cliRoot, conversationId) {
  const hashes = {};
  for (const file of [sampleTreePaths(cliRoot, conversationId).db, sampleTreePaths(cliRoot, conversationId).dbWal, sampleTreePaths(cliRoot, conversationId).dbShm]) {
    if (fs.existsSync(file)) hashes[path.relative(cliRoot, file)] = sha256File(file);
  }
  const brain = sampleTreePaths(cliRoot, conversationId).brain;
  if (fs.existsSync(brain)) {
    for (const [rel, value] of Object.entries(hashTree(brain))) hashes[path.relative(cliRoot, path.join(brain, rel))] = value;
  }
  return hashes;
}

/** Copies one conversation's DB (+wal/shm) and brain tree. */
function copyConversation(sourceCliRoot, targetCliRoot, sourceId, targetId) {
  const source = sampleTreePaths(sourceCliRoot, sourceId);
  const target = sampleTreePaths(targetCliRoot, targetId);
  fs.mkdirSync(path.dirname(target.db), { recursive: true });
  fs.mkdirSync(path.dirname(target.brain), { recursive: true });
  fs.copyFileSync(source.db, target.db);
  for (const [from, to] of [[source.dbWal, target.dbWal], [source.dbShm, target.dbShm]]) {
    if (fs.existsSync(from)) fs.copyFileSync(from, to);
  }
  fs.cpSync(source.brain, target.brain, { recursive: true });
}

/** Reads a JSONL transcript into rows plus each row's byte start/end. */
function readRows(buffer) {
  const rows = [];
  let start = 0;
  while (start < buffer.length) {
    const newline = buffer.indexOf(0x0a, start);
    const end = newline < 0 ? buffer.length : newline + 1;
    const text = buffer.subarray(start, newline < 0 ? buffer.length : newline).toString('utf8');
    if (text.trim()) rows.push({ row: JSON.parse(text), start, end });
    start = end;
  }
  return rows;
}

const typedText = (content) => {
  const match = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(String(content ?? ''));
  return (match ? match[1] : String(content ?? '')).trim();
};

/** Writes both transcript logs and their fixed-size chunk streams from kept rows. */
function writeTranscripts(logsDir, buffer) {
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(logsDir, 'transcript_full.jsonl'), buffer);
  fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), buffer);
  for (const dirName of ['transcript_full', 'transcript']) {
    const dir = path.join(logsDir, 'chunks', dirName);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (let at = 0, index = 0; at < buffer.length; at += CHUNK_BYTES, index += 1) {
      fs.writeFileSync(
        path.join(dir, `${String(index).padStart(8, '0')}.jsonl`),
        buffer.subarray(at, Math.min(at + CHUNK_BYTES, buffer.length)),
      );
    }
  }
}

function pbVarint(value) {
  const bytes = [];
  let rest = value;
  do {
    let byte = rest & 0x7f;
    rest = Math.floor(rest / 128);
    if (rest) byte |= 0x80;
    bytes.push(byte);
  } while (rest);
  return Buffer.from(bytes);
}

const pbLengthDelimited = (field, payload) =>
  Buffer.concat([pbVarint(field * 8 + 2), pbVarint(payload.length), payload]);

/** A measured-shape `parent_references.data` row (two UUID references + fixed fields). */
function parentReferenceBlob(seed) {
  const uuid = (suffix) => Buffer.from(`${seed}-${suffix}`);
  return Buffer.concat([
    pbLengthDelimited(1, uuid('aaaa-bbbb-cccc-dddddddddddd')),
    Buffer.from([0x10, 3, 0x18, 4, 0x20, 0x11, 0x28, 2]),
    pbLengthDelimited(6, uuid('eeee-ffff-0000-111111111111')),
  ]);
}

/**
 * Builds the minimal measured-shape summaries index (schema v3 + the 15-column
 * FTS table) for exactly the acceptance samples.
 *
 * A MINIMAL INDEX, NOT A COPY. The operator's summaries database is live (other
 * agy hosts write it), and its rows would make the writer's global FTS
 * old-text check answer about unrelated conversations. This file holds only the
 * two samples (plus the measured subagent child rows), so every FTS reading is
 * attributable.
 */
function writeSummariesIndex(cliRoot, samples) {
  const file = path.join(cliRoot, 'conversation_summaries.db');
  fs.rmSync(`${file}-wal`, { force: true });
  fs.rmSync(`${file}-shm`, { force: true });
  fs.rmSync(file, { force: true });
  const db = new Database(file);
  db.exec(`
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
  db.prepare('insert into search_schema_version (version) values (3)').run();
  const insertSummary = db.prepare(`insert into conversation_summaries
    (conversation_id,title,preview,step_count,last_modified_time,workspace_uris,status,project_id,last_user_input_time,last_user_input_step_index,app_data_dir,raw_summary)
    values (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertFts = db.prepare(`insert into conversations_fts (${SUMMARY_COLUMNS.join(',')}) values (${SUMMARY_COLUMNS.map(() => '?').join(',')})`);

  for (const sample of samples) {
    const logs = path.join(cliRoot, 'brain', sample.conversationId, '.system_generated', 'logs');
    const full = fs.readFileSync(path.join(logs, 'transcript_full.jsonl'));
    const rows = readRows(full);
    const userSteps = rows.filter((entry) => entry.row.type === 'USER_INPUT').map((entry) => Number(entry.row.step_index));
    const maxStep = Math.max(...rows.map((entry) => Number(entry.row.step_index)));
    const timestamp = '2026-12-13 10:00:00.000000+00:00';
    const rawSummary = Buffer.from(`acceptance-${sample.role}-summary`);
    insertSummary.run(
      sample.conversationId,
      `agy direct edit ${sample.role} sample`,
      '',
      maxStep + 1,
      timestamp,
      JSON.stringify([`file://${sample.workspace}`]),
      'CASCADE_RUN_STATUS_IDLE',
      'default-cli-project',
      timestamp,
      userSteps.at(-1) ?? -1,
      'antigravity-cli',
      rawSummary,
    );
    insertFts.run(
      sample.conversationId, -1, 0, 0, 0, maxStep + 1, 0, 0, Buffer.alloc(0), Buffer.alloc(0),
      `agy direct edit ${sample.role} sample`, 'acceptance-workspace', 'CLI Project', '', '',
    );
    // Chunk rows, exactly the measured `buildRows` shape: offsets are byte
    // offsets into the joined bodies and only USER_INPUT / PLANNER_RESPONSE
    // rows contribute body text.
    let chunkStart = 0;
    for (let chunkIndex = 0; chunkStart < full.length; chunkIndex += 1) {
      const chunkEnd = Math.min(chunkStart + CHUNK_BYTES, full.length);
      const bodyRows = rows.filter((entry) => entry.start >= chunkStart && entry.start < chunkEnd);
      const userTexts = [];
      const userOffsets = [];
      let userBytes = 0;
      const agentTexts = [];
      const agentOffsets = [];
      let agentBytes = 0;
      for (const entry of bodyRows) {
        if (entry.row.type === 'USER_INPUT') {
          const text = typedText(entry.row.content);
          userOffsets.push([Number(entry.row.step_index), userBytes]);
          userTexts.push(text);
          userBytes += Buffer.byteLength(text) + 1;
        } else if (entry.row.type === 'PLANNER_RESPONSE') {
          const text = String(entry.row.content ?? '').trim();
          agentOffsets.push([Number(entry.row.step_index), agentBytes]);
          agentTexts.push(text);
          agentBytes += Buffer.byteLength(text) + 1;
        }
      }
      const bodySteps = bodyRows
        .filter((entry) => entry.row.type === 'USER_INPUT' || entry.row.type === 'PLANNER_RESPONSE')
        .map((entry) => Number(entry.row.step_index));
      const stepsInChunk = bodySteps.length ? bodySteps : bodyRows.map((entry) => Number(entry.row.step_index));
      insertFts.run(
        sample.conversationId, chunkIndex,
        stepsInChunk.length ? Math.min(...stepsInChunk) : 0,
        stepsInChunk.length ? Math.max(...stepsInChunk) : 0,
        0, 0, 0, 0,
        Buffer.from(JSON.stringify(userOffsets)),
        Buffer.from(JSON.stringify(agentOffsets)),
        '', '', '', userTexts.join('\n'), agentTexts.join('\n'),
      );
      chunkStart = chunkEnd;
    }
  }

  // Measured subagent child summaries + parent references. The children have no
  // brain directory, so the app's synchronizer skips them; they exist to prove
  // the transaction never deletes subagent history as a blanket fork bypass.
  const sample = samples.find((entry) => entry.role === 'subagent');
  const insertChild = db.prepare(`insert into conversation_summaries
    (conversation_id,title,preview,step_count,last_modified_time,workspace_uris,status,agent_name,parent_conversation_id,nesting_depth,last_user_input_time,last_user_input_step_index,app_data_dir,raw_summary)
    values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const child of SUBAGENT_CHILDREN) {
    insertChild.run(
      child.id, '', '', 0, '2026-12-13 10:00:00.000000+00:00', JSON.stringify([`file://${sample.workspace}`]),
      'CASCADE_RUN_STATUS_IDLE', child.agentName, sample.conversationId, 1,
      '2026-12-13 10:00:00.000000+00:00', -1, 'antigravity-cli', Buffer.from('acceptance-subagent-child'),
    );
    db.prepare('insert into conversation_parents (conversation_id,parent_id) values (?,?)').run(child.id, sample.conversationId);
  }
  db.close();
}

/** The checked-in ACP shim source the seed materialises under the run's HOME. */
function acpShimSource(realAgyPath, frameLogPath) {
  return [
    '#!/usr/bin/env node',
    '// Generated per run by e2e/support/agy-direct-edit-samples.mjs; never committed.',
    'const { spawn } = require("node:child_process");',
    'const fs = require("node:fs");',
    'const { StringDecoder } = require("node:string_decoder");',
    `const REAL = ${JSON.stringify(realAgyPath)};`,
    `const LOG = ${JSON.stringify(frameLogPath)};`,
    'let seq = 0;',
    'const append = (record) => {',
    '  try { fs.appendFileSync(LOG, JSON.stringify(record) + "\\n"); } catch { /* the run is over; a lost line is not a product failure */ }',
    '};',
    'const child = spawn(REAL, process.argv.slice(2), { stdio: ["pipe", "pipe", "pipe"], env: process.env });',
    'const pid = child.pid;',
    'append({ seq: ++seq, ts: Date.now(), pid, dir: "argv", argv: process.argv.slice(2) });',
    'const pump = (source, sink, dir) => {',
    '  const decoder = new StringDecoder("utf8");',
    '  let buffer = "";',
    '  source.on("data", (chunk) => {',
    '    sink.write(chunk);',
    '    buffer += decoder.write(chunk);',
    '    let index;',
    '    while ((index = buffer.indexOf("\\n")) >= 0) {',
    '      const line = buffer.slice(0, index).trim();',
    '      buffer = buffer.slice(index + 1);',
    '      if (line) append({ seq: ++seq, ts: Date.now(), pid, dir, line });',
    '    }',
    '  });',
    '  source.on("end", () => { const rest = (buffer + decoder.end()).trim(); if (rest) append({ seq: ++seq, ts: Date.now(), pid, dir, line: rest }); });',
    '};',
    'pump(child.stdout, process.stdout, "out");',
    'pump(child.stderr, process.stderr, "err");',
    '// The app-side ACP requests are logged too: the criterion reads the product\'s',
    '// own `session/load`, `session/set_model` and `session/prompt` frames.',
    'const decoderIn = new StringDecoder("utf8");',
    'let bufferIn = "";',
    'process.stdin.on("data", (chunk) => {',
    '  child.stdin.write(chunk);',
    '  bufferIn += decoderIn.write(chunk);',
    '  let index;',
    '  while ((index = bufferIn.indexOf("\\n")) >= 0) {',
    '    const line = bufferIn.slice(0, index).trim();',
    '    bufferIn = bufferIn.slice(index + 1);',
    '    if (line) append({ seq: ++seq, ts: Date.now(), pid, dir: "in", line });',
    '  }',
    '});',
    'process.stdin.on("end", () => {',
    '  const rest = (bufferIn + decoderIn.end()).trim();',
    '  if (rest) append({ seq: ++seq, ts: Date.now(), pid, dir: "in", line: rest });',
    '  try { child.stdin.end(); } catch { /* already closed */ }',
    '});',
    'process.stdin.on("error", () => { try { child.stdin.end(); } catch { /* already closed */ } });',
    'child.stdin.on("error", () => { /* the agent closed its stdin */ });',
    'for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {',
    '  process.on(signal, () => { try { child.kill(signal); } catch { /* already gone */ } });',
    '}',
    'child.on("exit", (code, signal) => {',
    '  append({ seq: ++seq, ts: Date.now(), pid, dir: "exit", code, signal });',
    '  if (signal) process.kill(process.pid, signal);',
    '  else process.exit(code ?? 1);',
    '});',
    '',
  ].join('\n');
}

/**
 * The control script the spec runs through `tsx` for the two non-UI arms.
 *
 * Modes:
 *   `unsupported` — apply the product transaction with a synthetic 1.5.29
 *                   version; it must refuse before writing a byte.
 *   `restore`     — apply once, then `restore()`; storage hashes and the old
 *                   prompt's searchability must return to the pre-edit values.
 */
function controlScriptSource() {
  return `
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { createAgySessionHistoryEditService } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.service.js';

const [cliRoot, conversationId, anchorArg, replacement, mode] = process.argv.slice(2);
const anchor = Number(anchorArg);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const hashTree = (root) => {
  const out = {};
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (rel === '' && entry.name === 'edit-transactions') continue;
      const next = rel ? rel + '/' + entry.name : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full, next); continue; }
      // SQLite's transient sidecars are created by ANY reader; they are not
      // storage content and must not make a read-only refusal look like a write.
      if (/-shm$|-wal$|-journal$/.test(entry.name)) continue;
      out[next] = sha(fs.readFileSync(full));
    }
  };
  walk(root, '');
  return out;
};
const typed = (content) => {
  const match = /<USER_REQUEST>([\\s\\S]*?)<\\/USER_REQUEST>/.exec(String(content ?? ''));
  return (match ? match[1] : String(content ?? '')).trim();
};
const oldText = (() => {
  const file = path.join(cliRoot, 'brain', conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
  const rows = fs.readFileSync(file, 'utf8').split('\\n').filter(Boolean).map((line) => JSON.parse(line));
  const row = rows.find((entry) => Number(entry.step_index) === anchor && entry.type === 'USER_INPUT');
  return typed(row?.content);
})();
const ftsCount = (text) => {
  const db = new Database(path.join(cliRoot, 'conversation_summaries.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare('select count(*) c from conversations_fts where conversations_fts match ?').get('"' + text.replace(/"/g, '""') + '"').c;
  } finally { db.close(); }
};
const before = hashTree(cliRoot);
const beforeOld = ftsCount(oldText);
const beforeNew = ftsCount(replacement);
const svc = createAgySessionHistoryEditService({
  roots: { cliRoot },
  version: () => (mode === 'unsupported' ? '1.5.29' : '1.5.30'),
});
let applied = false;
let error = null;
let restored = false;
try {
  svc.applyEdit({ conversationId, anchorStepIndex: anchor, replacementText: replacement });
  applied = true;
  if (mode === 'restore') { svc.restore(conversationId); restored = true; }
} catch (caught) {
  error = { code: caught && caught.code ? caught.code : null, message: String(caught && caught.message ? caught.message : caught).slice(0, 300) };
}
const after = hashTree(cliRoot);
const afterOld = ftsCount(oldText);
const afterNew = ftsCount(replacement);
const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((file) => before[file] !== after[file]);
console.log(JSON.stringify({
  mode,
  applied,
  restored,
  error,
  changed,
  unchanged: changed.length === 0,
  beforeOld,
  afterOld,
  beforeNew,
  afterNew,
  transactionDir: fs.existsSync(path.join(cliRoot, 'edit-transactions', conversationId)),
}));
`;
}

/**
 * Seeds the two isolated samples, the summaries index, the isolated agy surface,
 * the ACP shim and the control trees. Returns the metadata the spec reads.
 */
export function seedAgyDirectEditSamples({
  dataDir,
  workspace,
  sourceCliRoot,
  realAgyPath,
  repoRoot,
}) {
  const cliRoot = path.join(dataDir, '.gemini', 'antigravity-cli');
  const frameLog = path.join(dataDir, 'agy-direct-edit-frames.jsonl');
  fs.mkdirSync(cliRoot, { recursive: true });
  fs.rmSync(frameLog, { force: true });

  // The operator's storage is read only. Record the originals' per-file hashes
  // before any copy is made.
  const sourceHashes = {
    db: fs.existsSync(sampleTreePaths(sourceCliRoot, ORDINARY_SOURCE_ID).db)
      ? sha256File(sampleTreePaths(sourceCliRoot, ORDINARY_SOURCE_ID).db)
      : null,
    brain: fs.existsSync(sampleTreePaths(sourceCliRoot, ORDINARY_SOURCE_ID).brain)
      ? hashTree(sampleTreePaths(sourceCliRoot, ORDINARY_SOURCE_ID).brain)
      : {},
  };
  if (!sourceHashes.db) {
    throw new Error(`the measured ordinary agy conversation ${ORDINARY_SOURCE_ID} is not present under the isolated source root`);
  }

  // Copy the ordinary sample unchanged; copy the subagent sample under its own id
  // and drop the ordinary anchor's transcript row from it.
  copyConversation(sourceCliRoot, cliRoot, ORDINARY_SOURCE_ID, ORDINARY_SOURCE_ID);
  copyConversation(sourceCliRoot, cliRoot, ORDINARY_SOURCE_ID, SUBAGENT_SAMPLE_ID);
  const subagentDb = new Database(path.join(cliRoot, 'conversations', `${SUBAGENT_SAMPLE_ID}.db`));
  subagentDb.prepare('update trajectory_meta set cascade_id = ? where cascade_id = ?').run(SUBAGENT_SAMPLE_ID, ORDINARY_SOURCE_ID);
  subagentDb.prepare('delete from steps where idx = ?').run(SUBAGENT_DROPPED_STEP);
  subagentDb.prepare('delete from parent_references where idx >= ?').run(0);
  const insertReference = subagentDb.prepare('insert into parent_references (idx, data) values (?, ?)');
  for (const [index, stop] of SUBAGENT_REFERENCE_STOPS.entries()) {
    insertReference.run(stop, parentReferenceBlob(index === 0 ? '11111111' : '22222222'));
  }
  subagentDb.close();

  /**
   * Trims one sample's transcript to the measured UI tail and rewrites both
   * chunk streams.
   *
   * WHY THE TAIL IS CAPPED. The app's transcript pane loads a bounded tail page;
   * a saved conversation that ends hundreds of steps after the anchor would hide
   * the anchor behind the older-history control and the criterion could not
   * click "Edit and resend" on the row it names. The storage SHAPE (both logs,
   * both chunk streams, the summaries index, the measured step rows) is
   * unchanged; only the tail length is reduced to keep the anchor and its
   * suffix inside one page. The DB keeps its measured rows; the transaction
   * deletes the real suffix at the anchor exactly as before.
   */
  const truncateSampleTranscript = (conversationId, dropStep) => {
    const logs = path.join(cliRoot, 'brain', conversationId, '.system_generated', 'logs');
    for (const file of ['transcript_full.jsonl', 'transcript.jsonl']) {
      const target = path.join(logs, file);
      const kept = fs.readFileSync(target, 'utf8').split('\n').filter(Boolean)
        .filter((line) => {
          const step = Number(JSON.parse(line).step_index);
          return step <= UI_TAIL_STEP && step !== dropStep;
        });
      fs.writeFileSync(target, `${kept.join('\n')}${kept.length ? '\n' : ''}`);
    }
    for (const [dirName, file] of [['transcript_full', 'transcript_full.jsonl'], ['transcript', 'transcript.jsonl']]) {
      const dir = path.join(logs, 'chunks', dirName);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const buffer = fs.readFileSync(path.join(logs, file));
      for (let at = 0, index = 0; at < buffer.length; at += CHUNK_BYTES, index += 1) {
        fs.writeFileSync(path.join(dir, `${String(index).padStart(8, '0')}.jsonl`), buffer.subarray(at, Math.min(at + CHUNK_BYTES, buffer.length)));
      }
    }
  };
  truncateSampleTranscript(ORDINARY_SOURCE_ID, null);
  truncateSampleTranscript(SUBAGENT_SAMPLE_ID, SUBAGENT_DROPPED_STEP);

  const samples = [
    { role: 'ordinary', conversationId: ORDINARY_SOURCE_ID, anchorStepIndex: ORDINARY_ANCHOR_STEP, workspace },
    { role: 'subagent', conversationId: SUBAGENT_SAMPLE_ID, anchorStepIndex: SUBAGENT_ANCHOR_STEP, workspace },
  ];
  writeSummariesIndex(cliRoot, samples);

  // The isolated agy credential + settings + gateway profile, copied (never
  // linked) so no write can reach the operator's tree.
  for (const file of ['antigravity-oauth-token', 'installation_id']) {
    const from = path.join(sourceCliRoot, file);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(cliRoot, file));
  }
  const operatorSettings = path.join(sourceCliRoot, 'settings.json');
  let settings = { model: 'Gemini 4 Hydrogen (High)', trustedWorkspaces: [workspace] };
  try {
    const parsed = JSON.parse(fs.readFileSync(operatorSettings, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) settings = { ...parsed, trustedWorkspaces: [...new Set([workspace, ...(Array.isArray(parsed.trustedWorkspaces) ? parsed.trustedWorkspaces : [])])] };
  } catch { /* use the measured shape */ }
  fs.writeFileSync(path.join(cliRoot, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);

  const cloudConfig = path.join(dataDir, '.config', 'cloudpit');
  const sourceCloudConfig = path.join(path.dirname(sourceCliRoot), '..', '.config', 'cloudpit');
  fs.mkdirSync(cloudConfig, { recursive: true });
  const copyCloud = (from, to) => { if (fs.existsSync(from)) fs.copyFileSync(from, to); };
  copyCloud(path.join(sourceCloudConfig, 'agy.settings.json'), path.join(cloudConfig, 'agy.settings.json'));
  const sourceSecrets = path.join(sourceCloudConfig, 'agy.secrets');
  if (fs.existsSync(sourceSecrets)) {
    fs.mkdirSync(path.join(cloudConfig, 'agy.secrets'), { recursive: true });
    for (const entry of fs.readdirSync(sourceSecrets)) fs.copyFileSync(path.join(sourceSecrets, entry), path.join(cloudConfig, 'agy.secrets', entry));
  }

  // The ACP frame-capture shim: first on the server's PATH, transparent, and
  // only a recorder. It logs the argv, every newline-delimited frame in each
  // direction and the real child's pid.
  const shimDir = path.join(dataDir, 'agy-direct-edit-bin');
  fs.mkdirSync(shimDir, { recursive: true });
  const shim = path.join(shimDir, 'agy');
  fs.writeFileSync(shim, acpShimSource(realAgyPath, frameLog));
  fs.chmodSync(shim, 0o755);

  // Per-sample metadata: the anchor text and prefix/suffix markers are needed at
  // runtime for the UI/DB/FTS assertions. The evidence writer records hashes and
  // counts, never the text.
  const sampleMetadata = samples.map((sample) => {
    const logs = path.join(cliRoot, 'brain', sample.conversationId, '.system_generated', 'logs');
    const rows = fs.readFileSync(path.join(logs, 'transcript_full.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const anchorRow = rows.find((row) => Number(row.step_index) === sample.anchorStepIndex && row.type === 'USER_INPUT');
    if (!anchorRow) throw new Error(`${sample.role}: anchor step ${sample.anchorStepIndex} is not a USER_INPUT row`);
    const anchorText = typedText(anchorRow.content);
    const suffixRow = rows.find((row) => Number(row.step_index) > sample.anchorStepIndex && row.type === 'PLANNER_RESPONSE' && String(row.content ?? '').trim().length > 40);
    const prefixPool = sample.role === 'subagent'
      ? rows.filter((row) => Number(row.step_index) > 0 && Number(row.step_index) < sample.anchorStepIndex)
      : rows.filter((row) => Number(row.step_index) < sample.anchorStepIndex);
    const prefixRow = prefixPool.find((row) => row.type === 'PLANNER_RESPONSE' && String(row.content ?? '').trim().length > 80);
    const marker = (row) => {
      // The transcript pane renders Markdown, so backticks/emphasis markers in
      // the stored text never reach its innerText. Strip them here so the
      // reading compares rendered text with rendered text.
      const text = String(row?.content ?? '').replace(/[`*_#>]/g, '').replace(/\s+/g, ' ').trim();
      if (!text) return null;
      const start = text.length > 120 ? 30 : 0;
      return text.slice(start, start + 60).trim();
    };
    // The pre-turn metadata high-water marks. The criterion removes the rows
    // agy appends after a replacement turn between two edits, because the
    // shipped conservative gate correctly refuses to mutate a checkpoint that
    // retains the anchor. The baseline is what makes that removal exact.
    const conversation = new Database(path.join(cliRoot, 'conversations', `${sample.conversationId}.db`), { readonly: true, fileMustExist: true });
    const maxIdx = (table) => Number(conversation.prepare(`select coalesce(max(idx), -1) as m from ${table}`).get().m);
    const metadataBaseline = {
      genMetadata: maxIdx('gen_metadata'),
      executorMetadata: maxIdx('executor_metadata'),
      battleMode: maxIdx('battle_mode_infos'),
    };
    conversation.close();
    return {
      ...sample,
      anchorText,
      anchorTextSha256: sha256(Buffer.from(anchorText)),
      prefixMarker: marker(prefixRow),
      prefixMarkerSha256: prefixRow ? sha256(Buffer.from(marker(prefixRow))) : null,
      suffixMarker: marker(suffixRow),
      suffixMarkerSha256: suffixRow ? sha256(Buffer.from(marker(suffixRow))) : null,
      replacements: REPLACEMENTS[sample.role],
      isolatedBeforeHashes: hashSampleStorage(cliRoot, sample.conversationId),
      metadataBaseline,
      children: sample.role === 'subagent' ? SUBAGENT_CHILDREN.map((child) => child.id) : [],
      referenceStops: sample.role === 'subagent' ? SUBAGENT_REFERENCE_STOPS : [],
    };
  });

  // Control trees. The version gate and the backup/restore leg operate on their
  // own copy of the ordinary sample, so neither disturbs the live acceptance run.
  const controlsRoot = path.join(dataDir, 'agy-direct-edit-controls');
  fs.rmSync(controlsRoot, { recursive: true, force: true });
  // The control script imports the shipped writer (and `better-sqlite3`), so it
  // lives under this checkout's gitignored `tmp/`: Node resolves both packages
  // upward from there, and tsx applies the server tsconfig's `@/` paths. A
  // script under `node_modules/` is skipped by the path-alias resolver, and one
  // in the throwaway data dir has no node_modules ancestor at all.
  const controlDir = path.join(repoRoot ?? process.cwd(), 'tmp');
  fs.mkdirSync(controlDir, { recursive: true });
  const controlScript = path.join(controlDir, `agy-direct-edit-control-${path.basename(dataDir)}.mts`);
  fs.writeFileSync(controlScript, controlScriptSource());
  const controls = {};
  for (const mode of ['unsupported', 'restore']) {
    const root = path.join(controlsRoot, mode, '.gemini', 'antigravity-cli');
    fs.mkdirSync(path.join(root, 'conversations'), { recursive: true });
    fs.mkdirSync(path.join(root, 'brain'), { recursive: true });
    copyConversation(cliRoot, root, ORDINARY_SOURCE_ID, ORDINARY_SOURCE_ID);
    fs.copyFileSync(path.join(cliRoot, 'conversation_summaries.db'), path.join(root, 'conversation_summaries.db'));
    controls[mode] = root;
  }

  const metadata = {
    version: { expected: '1.5.30', admitted: true },
    workspace,
    cliRoot,
    frameLog,
    sourceCliRoot,
    sourceHashes,
    samples: sampleMetadata,
    controls: { root: controlsRoot, script: controlScript, unsupported: controls.unsupported, restore: controls.restore },
    checkpointRetained: { conversationId: CHECKPOINT_RETAINED_ID },
    generatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dataDir, 'agy-direct-edit-samples.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  return metadata;
}

/** Recomputes the operator's original source hashes (the spec's after-run reading). */
export function readSourceHashes(sourceCliRoot) {
  const db = sampleTreePaths(sourceCliRoot, ORDINARY_SOURCE_ID).db;
  const brain = sampleTreePaths(sourceCliRoot, ORDINARY_SOURCE_ID).brain;
  return {
    db: fs.existsSync(db) ? sha256File(db) : null,
    brain: fs.existsSync(brain) ? hashTree(brain) : {},
  };
}

/** Recomputes one sample's isolated storage hashes (excluding the transaction area). */
export function readSampleHashes(cliRoot, conversationId) {
  return hashSampleStorage(cliRoot, conversationId);
}

/** The FTS count for one phrase, optionally scoped to one conversation. */
export function ftsCount(cliRoot, text, conversationId = null) {
  const db = new Database(path.join(cliRoot, 'conversation_summaries.db'), { readonly: true, fileMustExist: true });
  try {
    const phrase = `"${text.replace(/"/g, '""')}"`;
    const row = conversationId
      ? db.prepare('select count(*) c from conversations_fts where conversations_fts match ? and conversation_id = ?').get(phrase, conversationId)
      : db.prepare('select count(*) c from conversations_fts where conversations_fts match ?').get(phrase);
    return Number(row.c);
  } finally {
    db.close();
  }
}

/** Finds the checkpoint-retained parent copy the fail-closed leg reads. */
export function copyCheckpointRetained(sourceCliRoot, targetCliRoot) {
  copyConversation(sourceCliRoot, targetCliRoot, CHECKPOINT_RETAINED_ID, CHECKPOINT_RETAINED_ID);
  const summaries = new Database(path.join(sourceCliRoot, 'conversation_summaries.db'), { readonly: true, fileMustExist: true });
  try {
    const row = summaries.prepare('select * from conversation_summaries where conversation_id = ?').get(CHECKPOINT_RETAINED_ID);
    if (row) {
      const target = new Database(path.join(targetCliRoot, 'conversation_summaries.db'));
      try {
        const columns = Object.keys(row);
        target.prepare(`insert or replace into conversation_summaries (${columns.map((column) => `"${column}"`).join(',')}) values (${columns.map((column) => `@${column}`).join(',')})`).run(row);
      } finally { target.close(); }
    }
  } finally { summaries.close(); }
}

/** A tiny measured-shape pb blob helper the checkpoint leg can reuse if needed. */
export const __internals = { parentReferenceBlob, writeTranscripts, readRows };
