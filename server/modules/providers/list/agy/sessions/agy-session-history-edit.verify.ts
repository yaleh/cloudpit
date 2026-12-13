import fs from 'node:fs';

import Database from 'better-sqlite3';

import { extractAgyUserRequest } from '@/modules/providers/list/agy/sessions/agy-transcript-format.js';
import {
  CHUNK_BYTES,
  USER_INPUT,
  fail,
  isBuffer,
  readChunks,
  splitRows,
  stepIndex,
  type Paths,
} from '@/modules/providers/list/agy/sessions/agy-session-history-edit.formats.js';
import { verifySearchIndex } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.search.js';

/**
 * Post-mutation verification. The transaction commits only when every surface
 * agrees: both root logs, both byte-chunk streams, the SQLite maximum step and
 * step payload, `parent_references`, database integrity, the summary row and
 * the FTS index. `recover()` runs the same check for an already-committed
 * journal so "complete-after" is a verified state, not a flag.
 */
export function verifyCommitted(paths: Paths, anchorIndex: number, replacement: string, oldText: string): void {
  const full = fs.readFileSync(paths.full);
  const rows = splitRows(full);
  const target = rows.filter((row) => stepIndex(row.row) === anchorIndex && row.row.type === USER_INPUT);
  if (rows.some((row) => stepIndex(row.row) > anchorIndex) || target.length !== 1) fail('AGY_HISTORY_EDIT_VERIFY', 'the truncated transcript still has a suffix or a missing replacement row.', 500);
  if (extractAgyUserRequest(String(target[0].row.content ?? '')) !== replacement) fail('AGY_HISTORY_EDIT_VERIFY', 'the replacement row does not carry the replacement text.', 500);
  const compact = fs.readFileSync(paths.compact);
  if (splitRows(compact).some((row) => stepIndex(row.row) > anchorIndex)) fail('AGY_HISTORY_EDIT_VERIFY', 'the compact transcript still has a suffix.', 500);
  for (const [dir, source] of [[paths.fullChunks, full], [paths.compactChunks, compact]] as const) {
    const chunks = readChunks(dir);
    if (chunks.some((chunk) => chunk.length > CHUNK_BYTES) || !Buffer.concat(chunks).equals(source)) fail('AGY_HISTORY_EDIT_VERIFY', 'byte chunks do not concatenate exactly to the root transcript.', 500);
  }
  const conversation = new Database(paths.convDb, { readonly: true, fileMustExist: true });
  try {
    const steps = conversation.prepare('select idx, step_payload from steps where idx >= ?').all(anchorIndex) as Array<{ idx: number; step_payload: unknown }>;
    if (steps.length !== 1 || steps[0].idx !== anchorIndex) fail('AGY_HISTORY_EDIT_VERIFY', 'SQLite steps do not agree on the truncated maximum step.', 500);
    const payload = steps[0].step_payload;
    if (!isBuffer(payload) || !payload.includes(Buffer.from(replacement)) || payload.includes(Buffer.from(oldText))) fail('AGY_HISTORY_EDIT_VERIFY', 'the replacement step payload is inconsistent.', 500);
    if ((conversation.prepare('select count(*) c from parent_references where idx >= ?').get(anchorIndex) as { c: number }).c !== 0) fail('AGY_HISTORY_EDIT_VERIFY', 'subagent/reference rows remain in the truncated tail.', 500);
    if ((conversation.prepare('pragma integrity_check').get() as { integrity_check?: string }).integrity_check !== 'ok') fail('AGY_HISTORY_EDIT_VERIFY', 'the edited database fails integrity_check.', 500);
  } finally { conversation.close(); }
  verifySearchIndex(paths, { full, anchor: anchorIndex, replacement, oldText });
}
