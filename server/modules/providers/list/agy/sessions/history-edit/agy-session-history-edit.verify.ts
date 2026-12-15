import fs from 'node:fs';

import Database from 'better-sqlite3';

import { extractAgyUserRequest } from '@/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.js';
import {
  CHUNK_BYTES,
  USER_INPUT,
  fail,
  isBuffer,
  readChunks,
  sha256,
  splitRows,
  stepIndex,
  type AnyRecord,
  type Paths,
  type RewriteCut,
  type RewriteRetention,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';
import { verifySearchIndex } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.search.js';

/**
 * Post-mutation verification. The transaction commits only when every surface agrees: both root
 * logs, both byte-chunk streams, the SQLite maximum step and payload, `parent_references`,
 * integrity, the summary row and FTS. `recover()` runs the same check for an already-committed
 * journal so "complete-after" is a verified state, not a flag.
 */
export type VerifyOptions = {
  cut?: RewriteCut; retention?: RewriteRetention; cutStepIndex?: number; maxStep?: number;
  lastUserStepIndex?: number; tailTexts?: string[]; prefixTexts?: string[];
  /** The fresh-write arm: the exact sha256 of every patched step column, keyed by column. */
  expectedBufferHashes?: Record<string, string>;
};

export function verifyCommitted(paths: Paths, anchorIndex: number, replacement: string, oldText: string, options: VerifyOptions = {}): void {
  const cut = options.cut ?? 'replace-user-step';
  const cutStepIndex = options.cutStepIndex ?? anchorIndex;
  const maxStep = options.maxStep ?? anchorIndex;
  const pastCut = (step: number): boolean => (cut === 'replace-user-step' ? step > anchorIndex : step >= cutStepIndex);
  const full = fs.readFileSync(paths.full);
  const rows = splitRows(full);
  if (cut === 'replace-user-step') {
    const target = rows.filter((row) => stepIndex(row.row) === anchorIndex && row.row.type === USER_INPUT);
    if (rows.some((row) => pastCut(stepIndex(row.row))) || target.length !== 1) fail('AGY_HISTORY_EDIT_VERIFY', 'the truncated transcript still has a suffix or a missing replacement row.', 500);
    if (extractAgyUserRequest(String(target[0].row.content ?? '')) !== replacement) fail('AGY_HISTORY_EDIT_VERIFY', 'the replacement row does not carry the replacement text.', 500);
  } else if (rows.some((row) => pastCut(stepIndex(row.row)))) fail('AGY_HISTORY_EDIT_VERIFY', 'the truncated transcript still has a suffix.', 500);
  const compact = fs.readFileSync(paths.compact);
  if (splitRows(compact).some((row) => pastCut(stepIndex(row.row)))) fail('AGY_HISTORY_EDIT_VERIFY', 'the compact transcript still has a suffix.', 500);
  for (const [dir, source] of [[paths.fullChunks, full], [paths.compactChunks, compact]] as const) {
    const chunks = readChunks(dir);
    if (chunks.some((chunk) => chunk.length > CHUNK_BYTES) || !Buffer.concat(chunks).equals(source)) fail('AGY_HISTORY_EDIT_VERIFY', 'byte chunks do not concatenate exactly to the root transcript.', 500);
  }
  const conversation = new Database(paths.convDb, { readonly: true, fileMustExist: true });
  try {
    if (cut === 'replace-user-step') {
      const steps = conversation.prepare('select * from steps where idx >= ?').all(anchorIndex) as AnyRecord[];
      if (steps.length !== 1 || Number(steps[0].idx) !== anchorIndex) fail('AGY_HISTORY_EDIT_VERIFY', 'SQLite steps do not agree on the truncated maximum step.', 500);
      const row = steps[0];
      if (options.expectedBufferHashes) {
        // Fresh write: the byte-exact rewrite is the invariant, so a replacement
        // that contains (or equals) the old prompt is verified by hash, not absence.
        for (const [column, expectedHash] of Object.entries(options.expectedBufferHashes)) {
          const written = row[column];
          if (!isBuffer(written) || sha256(written) !== expectedHash) fail('AGY_HISTORY_EDIT_VERIFY', `the replacement step column ${column} does not match the computed rewrite.`, 500);
        }
      } else {
        // Legacy/already-applied/recover journals carry no hashes: keep the
        // substring check, but only demand the old text be gone when the
        // replacement does not legitimately contain it.
        const payload = row.step_payload;
        if (!isBuffer(payload) || !payload.includes(Buffer.from(replacement))) fail('AGY_HISTORY_EDIT_VERIFY', 'the replacement step payload is inconsistent.', 500);
        if (!replacement.includes(oldText) && payload.includes(Buffer.from(oldText))) fail('AGY_HISTORY_EDIT_VERIFY', 'the replacement step payload is inconsistent.', 500);
      }
    } else if ((conversation.prepare('select count(*) c from steps where idx > ?').get(maxStep) as { c: number }).c !== 0) {
      fail('AGY_HISTORY_EDIT_VERIFY', 'SQLite steps still carry the removed suffix.', 500);
    }
    if ((conversation.prepare('select count(*) c from parent_references where idx >= ?').get(cutStepIndex) as { c: number }).c !== 0) fail('AGY_HISTORY_EDIT_VERIFY', 'subagent/reference rows remain in the truncated tail.', 500);
    if ((conversation.prepare('pragma integrity_check').get() as { integrity_check?: string }).integrity_check !== 'ok') fail('AGY_HISTORY_EDIT_VERIFY', 'the edited database fails integrity_check.', 500);
  } finally { conversation.close(); }
  verifySearchIndex(paths, { full, anchor: anchorIndex, replacement, oldText, cut, retention: options.retention, maxStep, lastUserStepIndex: options.lastUserStepIndex, tailTexts: options.tailTexts, prefixTexts: options.prefixTexts });
}
