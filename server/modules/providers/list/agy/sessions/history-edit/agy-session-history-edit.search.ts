import Database from 'better-sqlite3';

import { extractAgyUserRequest } from '@/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.js';
import {
  USER_INPUT,
  PLANNER_RESPONSE,
  CHUNK_BYTES,
  chunkBuffer,
  fail,
  splitRows,
  stepIndex,
  type AnyRecord,
  type Paths,
  type RewriteCut,
  type RewriteRetention,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';

/**
 * Regenerates agy's summary row and global FTS index from the truncated
 * transcript, which is the authoritative history source.
 *
 * Measured shape (agy 1.5.30): one `conversation_summaries` row; one FTS row
 * with `chunk_index = -1` carrying title/preview and the real step count; one
 * FTS row per chunk with `user_body`/`agent_body` (typed prompts and planner
 * prose joined by newlines) and `*=step_byte_offsets` as JSON `[step, offset]`
 * pairs into the joined body. Chunk rows carry zeroed counters, as measured.
 */

type SearchInput = {
  full: Buffer; anchor: number; replacement: string;
  /** Optional cut/retention seam; the legacy edit path leaves every field defaulted. */
  cut?: RewriteCut; retention?: RewriteRetention; maxStep?: number; lastUserStepIndex?: number;
  /** Branch retention: every removed text must be unsearchable and every retained one findable. */
  tailTexts?: string[]; prefixTexts?: string[];
};

function buildRows(input: SearchInput): AnyRecord[] {
  const rows = splitRows(input.full);
  const chunks = chunkBuffer(input.full);
  const searchRows: AnyRecord[] = [];
  let chunkStart = 0;
  for (const [chunkIndex, chunk] of chunks.entries()) {
    const chunkEnd = chunkStart + chunk.length;
    const bodyRows = rows.filter((row) => row.start >= chunkStart && row.start < chunkEnd);
    const userTexts: string[] = []; const userOffsets: Array<[number, number]> = [];
    const agentTexts: string[] = []; const agentOffsets: Array<[number, number]> = [];
    let userBytes = 0; let agentBytes = 0;
    for (const row of bodyRows) {
      if (row.row.type === USER_INPUT) {
        const text = extractAgyUserRequest(String(row.row.content ?? ''));
        userOffsets.push([stepIndex(row.row), userBytes]); userTexts.push(text); userBytes += Buffer.byteLength(text) + 1;
      } else if (row.row.type === PLANNER_RESPONSE) {
        const text = String(row.row.content ?? '').trim();
        agentOffsets.push([stepIndex(row.row), agentBytes]); agentTexts.push(text); agentBytes += Buffer.byteLength(text) + 1;
      }
    }
    // The chunk's real step span covers EVERY body row, so a branch that ends on a
    // tool result (no trailing USER/PLANNER row) still reports the true last step.
    const stepsInChunk = bodyRows.map((row) => stepIndex(row.row)).filter((step) => Number.isFinite(step));
    searchRows.push({
      chunk_index: chunkIndex,
      chunk_first_step: stepsInChunk.length ? Math.min(...stepsInChunk) : input.anchor,
      chunk_last_step: stepsInChunk.length ? Math.max(...stepsInChunk) : input.anchor,
      last_modified_time: 0, step_count: 0, last_step_created_at: 0, archived: 0,
      user_step_byte_offsets: Buffer.from(JSON.stringify(userOffsets)),
      agent_step_byte_offsets: Buffer.from(JSON.stringify(agentOffsets)),
      title: '', workspace: '', project: '', user_body: userTexts.join('\n'), agent_body: agentTexts.join('\n'),
    });
    chunkStart = chunkEnd;
  }
  return searchRows;
}

/** Rewrites the summary row and the whole conversation's FTS slice. */
export function writeSearchIndex(paths: Paths, input: SearchInput): void {
  const rows = splitRows(input.full);
  const firstUser = rows.find((row) => row.row.type === USER_INPUT);
  const preview = firstUser ? extractAgyUserRequest(String(firstUser.row.content ?? '')) : input.replacement;
  const last = rows.at(-1);
  const lastAt = last ? Date.parse(String(last.row.created_at ?? '')) : Number.NaN;
  const lastNanos = Number.isNaN(lastAt) ? 0n : BigInt(Math.trunc(lastAt)) * 1_000_000n;
  const lastUser = [...rows].reverse().find((row) => row.row.type === USER_INPUT);
  const lastUserTime = lastUser && lastUser.row.created_at ? String(lastUser.row.created_at) : String(Date.now());
  const searchRows = buildRows(input);
  const maxStep = input.maxStep ?? input.anchor;
  const lastUserStepIndex = input.lastUserStepIndex ?? input.anchor;

  const summaries = new Database(paths.summariesDb);
  try {
    const prior = summaries.prepare('select title, workspace, project from conversations_fts where conversation_id = ? and chunk_index = -1').get(paths.conversationId) as AnyRecord | undefined;
    const columns = ['conversation_id', 'chunk_index', 'chunk_first_step', 'chunk_last_step', 'last_modified_time', 'step_count', 'last_step_created_at', 'archived', 'user_step_byte_offsets', 'agent_step_byte_offsets', 'title', 'workspace', 'project', 'user_body', 'agent_body'];
    summaries.transaction(() => {
      summaries.prepare('update conversation_summaries set step_count = ?, preview = ?, last_modified_time = ?, last_user_input_time = ?, last_user_input_step_index = ? where conversation_id = ?')
        .run(maxStep + 1, preview, sqliteTimeOf(lastUserTime), sqliteTimeOf(lastUserTime), lastUserStepIndex, paths.conversationId);
      summaries.prepare('delete from conversations_fts where conversation_id = ?').run(paths.conversationId);
      const insert = summaries.prepare(`insert into conversations_fts (${columns.join(',')}) values (${columns.map(() => '?').join(',')})`);
      insert.run(paths.conversationId, -1, 0, 0, lastNanos, maxStep + 1, lastNanos, 0, Buffer.alloc(0), Buffer.alloc(0), preview, String(prior?.workspace ?? ''), String(prior?.project ?? ''), '', '');
      for (const row of searchRows) {
        insert.run(paths.conversationId, row.chunk_index, row.chunk_first_step, row.chunk_last_step, row.last_modified_time, row.step_count, row.last_step_created_at, row.archived, row.user_step_byte_offsets, row.agent_step_byte_offsets, row.title, row.workspace, row.project, row.user_body, row.agent_body);
      }
    })();
    try { summaries.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* database is not in WAL mode */ }
  } finally { summaries.close(); }
}

function sqliteTimeOf(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return `${parsed.toISOString().slice(0, 19).replace('T', ' ')}.000000+00:00`;
}

function countMatches(summaries: Database.Database, conversationId: string, text: string): number {
  return (summaries.prepare('select count(*) c from conversations_fts where conversations_fts match ? and conversation_id = ?').get(`"${text.replace(/"/g, '""')}"`, conversationId) as { c: number }).c;
}

/** Search-side half of the transaction gate: exact replacement, zero old text, max step. */
export function verifySearchIndex(paths: Paths, input: SearchInput & { oldText: string }): void {
  const summaries = new Database(paths.summariesDb, { readonly: true, fileMustExist: true });
  try {
    const summary = summaries.prepare('select step_count, last_user_input_step_index from conversation_summaries where conversation_id = ?').get(paths.conversationId) as { step_count: number; last_user_input_step_index: number };
    const maxStep = input.maxStep ?? input.anchor;
    if (summary.step_count !== maxStep + 1 || summary.last_user_input_step_index !== (input.lastUserStepIndex ?? input.anchor)) fail('AGY_HISTORY_EDIT_VERIFY', 'the regenerated summary does not agree on the maximum step.', 500);
    const last = summaries.prepare('select max(chunk_last_step) m from conversations_fts where conversation_id = ? and chunk_index >= 0').get(paths.conversationId) as { m: number };
    if (last.m !== maxStep) fail('AGY_HISTORY_EDIT_VERIFY', 'the regenerated FTS chunks do not agree on the maximum step.', 500);
    // The exact invariant: the regenerated chunk rows equal the rows the rewritten
    // transcript produces. A containment/equality replacement is verified by the
    // computed bytes, not by the old text's absence.
    const expected = buildRows(input);
    const actual = summaries.prepare(`select chunk_index, chunk_first_step, chunk_last_step, user_step_byte_offsets,
      agent_step_byte_offsets, user_body, agent_body from conversations_fts
      where conversation_id = ? and chunk_index >= 0 order by chunk_index`).all(paths.conversationId) as AnyRecord[];
    if (actual.length !== expected.length) fail('AGY_HISTORY_EDIT_VERIFY', 'the regenerated FTS chunk count does not match the rewritten transcript.', 500);
    for (const [index, want] of expected.entries()) {
      const got = actual[index];
      const sameOffsets = (column: string): boolean => Buffer.compare(Buffer.from(got[column] as Buffer), want[column] as Buffer) === 0;
      if (Number(got.chunk_index) !== want.chunk_index
        || Number(got.chunk_first_step) !== want.chunk_first_step
        || Number(got.chunk_last_step) !== want.chunk_last_step
        || !sameOffsets('user_step_byte_offsets') || !sameOffsets('agent_step_byte_offsets')
        || String(got.user_body) !== want.user_body || String(got.agent_body) !== want.agent_body) {
        fail('AGY_HISTORY_EDIT_VERIFY', `the regenerated FTS chunk ${index} does not match the rewritten transcript.`, 500);
      }
    }
    // Only an edit that removes the old text must make it unsearchable; a legal
    // containment/equality replacement keeps the old text inside the new one.
    if (input.oldText && !input.replacement.includes(input.oldText)
      && countMatches(summaries, paths.conversationId, input.oldText) !== 0) fail('AGY_HISTORY_EDIT_VERIFY', 'the edited-out text is still searchable.', 500);
    if (input.cut === 'keep-through-turn') {
      // No replacement row on this arm; the branch contract is tail=0 / prefix>=1 instead.
      for (const text of input.tailTexts ?? []) {
        if (countMatches(summaries, paths.conversationId, text) !== 0) fail('AGY_HISTORY_EDIT_VERIFY', 'removed branch text is still searchable.', 500);
      }
      for (const text of input.prefixTexts ?? []) {
        if (countMatches(summaries, paths.conversationId, text) === 0) fail('AGY_HISTORY_EDIT_VERIFY', 'a retained branch text is not searchable.', 500);
      }
    } else if (countMatches(summaries, paths.conversationId, input.replacement) !== 1) fail('AGY_HISTORY_EDIT_VERIFY', 'the replacement is not indexed exactly once.', 500);
  } finally { summaries.close(); }
}

export { CHUNK_BYTES };
