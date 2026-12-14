import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type Database from 'better-sqlite3';

import { AppError } from '@/shared/utils.js';

/** Pure format/layout helpers for the agy private-store history transaction
 * (measured 1.5.30). Nothing here writes: the writer service owns every mutation. */

export type AgyHistoryEditRoots = { cliRoot: string };
export type AnyRecord = Record<string, unknown>;
export type Row = { row: AnyRecord; start: number; end: number };

export const SUPPORTED_AGY_VERSION = '1.5.30';
export const SEARCH_SCHEMA_VERSION = 3;
export const CHUNK_BYTES = 102_400;
export const USER_STEP_TYPE = 14;
export const USER_INPUT = 'USER_INPUT';
export const PLANNER_RESPONSE = 'PLANNER_RESPONSE';
export const STEP_COLUMNS = ['idx', 'step_type', 'status', 'has_subtrajectory', 'metadata', 'error_details', 'permissions', 'task_details', 'render_info', 'step_payload', 'step_format'];
export const SUMMARY_COLUMNS = ['conversation_id', 'title', 'preview', 'step_count', 'last_modified_time', 'workspace_uris', 'status', 'source', 'project_id', 'agent_name', 'parent_conversation_id', 'nesting_depth', 'battle_id', 'winning_conversation_id', 'not_fully_idle', 'killed', 'last_user_input_time', 'last_user_input_step_index', 'app_data_dir', 'raw_summary', 'group_id'];
export const FTS_COLUMNS = ['conversation_id', 'chunk_index', 'chunk_first_step', 'chunk_last_step', 'last_modified_time', 'step_count', 'last_step_created_at', 'archived', 'user_step_byte_offsets', 'agent_step_byte_offsets', 'title', 'workspace', 'project', 'user_body', 'agent_body'];

export type Paths = ReturnType<typeof conversationPaths>;

export type Journal = {
  conversationId: string;
  anchorStepIndex: number;
  fingerprint: string;
  state: 'prepared' | 'mutating' | 'verifying' | 'committed' | 'rolled-back';
  retainedPrefixSha256: string;
  replacementText: string;
  oldText: string;
  files: Array<{ rel: string; sha256: string }>;
  /** Present only on non-edit rewrites; the legacy edit journal stays byte-identical. */
  cut?: RewriteCut;
  retention?: RewriteRetention;
};

/** Which side of the anchor the rewrite cuts: replace the anchor row or keep its whole turn. */
export type RewriteCut = 'replace-user-step' | 'keep-through-turn';
/** Where the rewritten store lands: in the authored store, or planned for a new branch. */
export type RewriteRetention = 'in-place' | 'branch';
/** The computed cut boundary every retention mode shares. */
export type RewriteCutPlan = {
  cut: RewriteCut; anchorStepIndex: number; tailStepIndex: number; retainedStepIndex: number;
  fullCutByte: number; compactCutByte: number; retainedRows: number; replacement: string | null;
};
/** One rewrite request; edit-and-resend is replace-user-step + in-place. */
export type RewriteRequest = {
  conversationId: string; anchorStepIndex: number; cut?: RewriteCut; retention?: RewriteRetention;
  replacementText?: string; expectedAnchorText?: string; targetConversationId?: string;
};
/** A committed edit or a branch plan (materialized by the fork task). */
export type RewriteResult = {
  status: 'applied' | 'already-applied' | 'planned'; cut: RewriteCut; retention: RewriteRetention;
  conversationId: string; anchorStepIndex: number; stepCount: number; retainedStepIndex: number;
  retainedPrefixSha256: string; replacementText: string | null; targetConversationId: string | null;
  transcriptPath: string; backupDir: string; cutPlan: RewriteCutPlan;
};

export function fail(code: string, message: string, statusCode = 409): never {
  throw new AppError(message, { code, statusCode });
}

export const sha256 = (value: Buffer): string => createHash('sha256').update(value).digest('hex');
export const isBuffer = (value: unknown): value is Buffer => Buffer.isBuffer(value);

export function resolveAgyHistoryEditRoots(homeDir: string = os.homedir()): AgyHistoryEditRoots {
  return { cliRoot: path.join(homeDir, '.gemini', 'antigravity-cli') };
}

export function conversationPaths(root: AgyHistoryEditRoots, conversationId: string): {
  conversationId: string;
  convDb: string;
  summariesDb: string;
  full: string;
  compact: string;
  fullChunks: string;
  compactChunks: string;
  txDir: string;
  journal: string;
  backup: string;
} {
  const brain = path.join(root.cliRoot, 'brain', conversationId, '.system_generated', 'logs');
  const txDir = path.join(root.cliRoot, 'edit-transactions', conversationId);
  return {
    conversationId,
    convDb: path.join(root.cliRoot, 'conversations', `${conversationId}.db`),
    summariesDb: path.join(root.cliRoot, 'conversation_summaries.db'),
    full: path.join(brain, 'transcript_full.jsonl'),
    compact: path.join(brain, 'transcript.jsonl'),
    fullChunks: path.join(brain, 'chunks', 'transcript_full'),
    compactChunks: path.join(brain, 'chunks', 'transcript'),
    txDir,
    journal: path.join(txDir, 'journal.json'),
    backup: path.join(txDir, 'backup'),
  };
}

/** Parses a JSONL buffer into rows plus each row's byte start/end. */
export function splitRows(buffer: Buffer): Row[] {
  const rows: Row[] = [];
  let start = 0;
  while (start < buffer.length) {
    const newline = buffer.indexOf(0x0a, start);
    const end = newline < 0 ? buffer.length : newline + 1;
    const text = buffer.subarray(start, newline < 0 ? buffer.length : newline).toString('utf8');
    if (text.trim()) {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { fail('AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT', 'agy transcript contains a non-JSON line.'); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT', 'agy transcript row is not an object.');
      rows.push({ row: parsed as AnyRecord, start, end });
    }
    start = end;
  }
  return rows;
}

export const stepIndex = (row: AnyRecord): number => Number(row.step_index);

function pbVarint(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  do { let byte = rest & 0x7f; rest = Math.floor(rest / 128); if (rest) byte |= 0x80; bytes.push(byte); } while (rest);
  return Buffer.from(bytes);
}

const pbKey = (field: number, wire: number): Buffer => pbVarint(field * 8 + wire);

export type PbField = { start: number; end: number; field: number; wire: number; sub?: Buffer };

export function parsePb(buffer: Buffer): PbField[] | null {
  const fields: PbField[] = [];
  let at = 0;
  const readVarint = (): number => {
    let value = 0; let shift = 0;
    for (;;) {
      if (at >= buffer.length || shift > 56) throw new Error('bad varint');
      const byte = buffer[at++];
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return value;
      shift += 7;
    }
  };
  try {
    while (at < buffer.length) {
      const start = at;
      const key = readVarint();
      const field = Math.floor(key / 8);
      const wire = key & 7;
      if (field === 0) return null;
      if (wire === 2) {
        const length = readVarint();
        if (at + length > buffer.length) return null;
        const sub = buffer.subarray(at, at + length);
        at += length;
        fields.push({ start, end: at, field, wire, sub });
      } else {
        if (wire === 0) readVarint();
        else if (wire === 1) at += 8;
        else if (wire === 5) at += 4;
        else return null;
        if (at > buffer.length) return null;
        fields.push({ start, end: at, field, wire });
      }
    }
  } catch { return null; }
  return fields;
}

function replaceAll(buffer: Buffer, from: Buffer, to: Buffer): Buffer {
  if (!from.length) return buffer;
  const parts: Buffer[] = [];
  let at = 0;
  for (;;) {
    const hit = buffer.indexOf(from, at);
    if (hit < 0) { parts.push(buffer.subarray(at)); break; }
    parts.push(buffer.subarray(at, hit), to);
    at = hit + from.length;
  }
  return Buffer.concat(parts);
}

/**
 * Replaces `from` inside protobuf string leaves and re-encodes every enclosing
 * length prefix. Returns null when the bytes cannot be rewritten safely (the
 * caller parks instead of guessing a protobuf mutation).
 */
export function replaceProtobuf(buffer: Buffer, from: Buffer, to: Buffer): Buffer | null {
  const fields = parsePb(buffer);
  if (!fields) return null;
  let changed = false;
  const parts: Buffer[] = [];
  for (const field of fields) {
    if (field.wire === 2 && field.sub && field.sub.includes(from)) {
      const nested = replaceProtobuf(field.sub, from, to);
      const out = nested && !nested.includes(from) ? nested : replaceAll(field.sub, from, to);
      if (out.includes(from)) return null;
      parts.push(pbKey(field.field, 2), pbVarint(out.length), out);
      changed = true;
    } else {
      parts.push(buffer.subarray(field.start, field.end));
    }
  }
  return changed ? Buffer.concat(parts) : buffer;
}

const SENTINEL_PREFIX = '\u0000agy-history-edit-sentinel-';

/** An opaque byte run guaranteed absent from the payload and both texts. */
function uniqueSentinel(buffer: Buffer, from: Buffer, to: Buffer): Buffer {
  for (let counter = 0; ; counter += 1) {
    const candidate = Buffer.from(`${SENTINEL_PREFIX}${counter}\u0000`);
    if (!buffer.includes(candidate) && !from.includes(candidate) && !to.includes(candidate)) return candidate;
  }
}

/**
 * Rewrites every occurrence of `from` inside rewritable protobuf string leaves
 * to `to`, where `to` is allowed to contain (or equal) `from`.
 *
 * The success invariant is "the output equals the computable rewrite", never
 * "the old text disappeared". A two-phase sentinel keeps containment safe:
 * phase 1 swaps each occurrence for an opaque sentinel and strictly requires
 * that no `from` byte run survives anywhere (a copy outside a rewritable wire-2
 * leaf refuses); phase 2 swaps the sentinel for `to`. Returns null when the
 * bytes cannot be rewritten safely; `from` empty or `from.equals(to)` returns
 * the input unchanged.
 */
export function rewriteProtobufText(buffer: Buffer, from: Buffer, to: Buffer): Buffer | null {
  if (!from.length || from.equals(to) || !buffer.includes(from)) return buffer;
  const sentinel = uniqueSentinel(buffer, from, to);
  const staged = replaceProtobuf(buffer, from, sentinel);
  if (!staged || staged.includes(from)) return null;
  const rewritten = replaceProtobuf(staged, sentinel, to);
  if (!rewritten || rewritten.includes(sentinel)) return null;
  return parsePb(rewritten) ? rewritten : null;
}

export function replaceUserRequest(content: string, replacement: string): string {
  return content.includes('<USER_REQUEST>')
    ? content.replace(/<USER_REQUEST>[\s\S]*?<\/USER_REQUEST>/, `<USER_REQUEST>\n${replacement}\n</USER_REQUEST>`)
    : replacement;
}

export function chunkBuffer(buffer: Buffer): Buffer[] {
  const chunks: Buffer[] = [];
  for (let at = 0; at < buffer.length; at += CHUNK_BYTES) chunks.push(buffer.subarray(at, Math.min(at + CHUNK_BYTES, buffer.length)));
  return chunks.length ? chunks : [Buffer.alloc(0)];
}

export function readChunks(dir: string): Buffer[] {
  return fs.readdirSync(dir).filter((name) => /^\d{8}\.jsonl$/.test(name)).sort().map((name) => fs.readFileSync(path.join(dir, name)));
}

export function tableColumns(db: Database.Database, table: string): string[] {
  return (db.prepare(`pragma table_info("${table}")`).all() as Array<{ name: string }>).map((column) => column.name);
}

export function requireColumns(db: Database.Database, table: string, required: string[]): void {
  const actual = tableColumns(db, table);
  if (required.some((column) => !actual.includes(column))) {
    fail('AGY_HISTORY_EDIT_UNSUPPORTED_LAYOUT', `agy storage layout is unsupported: ${table} is missing measured columns.`);
  }
}

/** Formats an ISO instant as agy's `YYYY-MM-DD HH:MM:SS.ffffff+00:00` column text. */
export function sqliteTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const base = parsed.toISOString().slice(0, 19).replace('T', ' ');
  return `${base}.000000+00:00`;
}

export function readJournal(paths: Paths): Journal | null {
  if (!fs.existsSync(paths.journal)) return null;
  try { return JSON.parse(fs.readFileSync(paths.journal, 'utf8')) as Journal; } catch { return null; }
}

export function writeJournal(paths: Paths, journal: Journal): void {
  fs.mkdirSync(paths.txDir, { recursive: true });
  const temp = `${paths.journal}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(journal, null, 2)}\n`);
  fs.renameSync(temp, paths.journal);
}
