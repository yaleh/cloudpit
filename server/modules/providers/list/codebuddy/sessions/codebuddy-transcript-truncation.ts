import { readFile, rename, writeFile } from 'node:fs/promises';

import type { AnyRecord } from '@/shared/types.js';
import { AppError, isRecord } from '@/shared/utils.js';

/**
 * The on-disk half of CodeBuddy's edit path: truncating a transcript and
 * keeping the removed tail in an unindexed sidecar.
 *
 * WHY THIS IS SEPARATE FROM THE REWIND SERVICE. `codebuddy-rewind.service.ts`
 * owns the stream-json control-plane transport. This module owns what happens to
 * the file afterwards, and it has no process, no argv and no timeout — keeping
 * the two apart lets the sidecar/truncation criteria run against bytes on disk
 * without loading the transport, and leaves each file a single responsibility.
 *
 * WHY THE TAIL IS KEPT AT ALL. CodeBuddy is the only provider that destroys the
 * superseded branch at write time instead of keeping it for a reader to trim.
 * The control plane reports success and appends a `resend-fork-notice`, while a
 * plain JSONL reader (this app's history, the indexer, the next `session/load`)
 * keeps seeing the old turns until the file is rewritten. The rewrite below is
 * therefore the write that makes an edit true on disk; the sidecar is what makes
 * it recoverable afterwards.
 */

/** What one on-disk truncation did. */
export type CodebuddyTranscriptTruncation = {
  /** Rows before the edited user message that were kept. */
  keptRows: number;
  /** The edited user message and every row after it. */
  removedRows: number;
  /**
   * Whether the kept prefix still holds conversation material. `false` means
   * the edited message was the first prompt and the file is now empty.
   */
  keptConversationRows: boolean;
  /**
   * The sidecar that holds the removed tail, byte-for-byte, in the same
   * directory as the transcript. Its name ends in `.jsonl.bak`, which is NOT
   * `.jsonl`, so the transcript index never mistakes the backup for a session.
   */
  backupPath: string;
};

/**
 * Seams for the sidecar write.
 *
 * `writeBackup` exists so the failure arm can be driven deterministically: the
 * backup is written BEFORE the transcript is replaced, so a rejected write
 * aborts the edit with the original file still byte-identical. Injecting the
 * writer avoids making the criterion depend on directory permissions.
 */
export type CodebuddyTranscriptTruncationOptions = {
  /** Writes the sidecar; defaults to an exclusive create (never overwrites). */
  writeBackup?: (filePath: string, content: string) => Promise<void>;
};

/** The default sidecar write: an existing backup is an error, never an overwrite. */
const writeBackupExclusive = (filePath: string, content: string): Promise<void> =>
  writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });

/**
 * Writes the removed tail next to the transcript under a name that cannot be
 * indexed as a session.
 *
 * The timestamp/pid pair makes every call a new file; `wx` guarantees that a
 * same-millisecond collision still preserves the older backup (the retry gets a
 * numeric suffix). A rejection is propagated as `EDIT_REWIND_FAILED` by the
 * caller, before the transcript is replaced.
 */
async function writeRewindBackup(
  filePath: string,
  removedTail: string,
  options: CodebuddyTranscriptTruncationOptions,
): Promise<string> {
  const writeBackup = options.writeBackup ?? writeBackupExclusive;
  const timestamp = Date.now();
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${attempt}`;
    const backupPath = `${filePath}.rewind-${timestamp}-${process.pid}${suffix}.jsonl.bak`;
    try {
      await writeBackup(backupPath, removedTail);
      return backupPath;
    } catch (error) {
      lastError = error;
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        break;
      }
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new AppError(
    `CodeBuddy rewind could not write its sidecar backup next to ${filePath}: ${message}`,
    { code: 'EDIT_REWIND_FAILED', statusCode: 409 },
  );
}

const CONVERSATION_ROW_TYPES: readonly string[] = [
  'message',
  'reasoning',
  'function_call',
  'function_call_result',
];

const isConversationRow = (row: AnyRecord): boolean =>
  typeof row.type === 'string' && CONVERSATION_ROW_TYPES.includes(row.type);

/**
 * Truncates one CodeBuddy transcript so `userMessageId` and everything after it
 * are gone.
 *
 * The removed tail is first written to an unindexed sidecar (`.jsonl.bak`), so
 * an edit is recoverable. The transcript rewrite is still atomic (a sibling temp
 * file then `rename`), so a crash cannot leave a half-written transcript. The
 * sidecar is written BEFORE that rename: if it fails, the edit fails and the
 * transcript is left byte-identical rather than silently losing the tail. A
 * file that does not contain the edited user message is an explicit failure for
 * the same reason: the control plane reported success, and a "success" whose
 * disk state does not match is exactly the shape the criterion refuses.
 */
/** What a fork's anchor truncation kept. */
export type CodebuddyTranscriptForkTruncation = {
  /** Rows kept: every row up to and including the anchor. */
  keptRows: number;
  /** Rows dropped after the anchor (the next turn and everything later). */
  removedRows: number;
};

/**
 * Truncates a FORKED transcript so it ends at `anchorRowId` (inclusive).
 *
 * This is the fork half of the on-disk story, and it is deliberately separate
 * from the rewind truncation above: a fork is a fresh copy that has just been
 * written, so nothing is being destroyed and no sidecar is needed (the source
 * transcript is still the complete original). The copy is what makes the branch
 * a real conversation under the provider's own id; cutting it at the anchor is
 * what makes the branch start where the person pressed the button.
 *
 * The anchor is a ROW ID (the assistant answer's own `id`), not a user message:
 * the measured `--fork-session` verb copies the whole source file, so the cut
 * has to be expressed here, after the copy. Missing the anchor is a failure, not
 * a silent full-history fork — the caller would otherwise store a row claiming a
 * branch that contains turns the person did not choose.
 */
export async function truncateCodebuddyTranscriptAfterRow(
  filePath: string,
  anchorRowId: string,
): Promise<CodebuddyTranscriptForkTruncation> {
  const raw = await readFile(filePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    throw new AppError(
      `CodeBuddy fork could not read the copied transcript at ${filePath}: ${error.message}`,
      { code: 'FORK_FAILED', statusCode: 502 },
    );
  });

  const lines = raw.split('\n');
  const anchorLineIndex = lines.findIndex((line) => {
    if (!line.trim()) {
      return false;
    }
    try {
      const row = JSON.parse(line) as unknown;
      return isRecord(row) && row.id === anchorRowId;
    } catch {
      return false;
    }
  });
  if (anchorLineIndex < 0) {
    throw new AppError(
      `CodeBuddy's fork copy does not contain the anchor row ${anchorRowId}`,
      { code: 'FORK_FAILED', statusCode: 502 },
    );
  }

  const keptRows = anchorLineIndex + 1;
  const removedRows = lines.filter((line, index) => index > anchorLineIndex && line.trim() !== '').length;
  const kept = lines.slice(0, keptRows).join('\n');
  const temporaryPath = `${filePath}.fork-${process.pid}-${Date.now()}.tmp`;
  await writeFile(temporaryPath, `${kept}\n`, 'utf8');
  await rename(temporaryPath, filePath);

  return { keptRows, removedRows };
}

export async function truncateCodebuddyTranscriptAtUserMessage(
  filePath: string,
  userMessageId: string,
  options: CodebuddyTranscriptTruncationOptions = {},
): Promise<CodebuddyTranscriptTruncation> {
  const raw = await readFile(filePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    throw new AppError(
      `CodeBuddy rewind could not read the transcript at ${filePath}: ${error.message}`,
      { code: 'EDIT_REWIND_FAILED', statusCode: 409 },
    );
  });

  const rawLines = raw.split('\n');
  const lineOffsets: number[] = [];
  let cursor = 0;
  for (const rawLine of rawLines) {
    lineOffsets.push(cursor);
    cursor += rawLine.length + 1;
  }
  // Map each non-empty JSONL line back to its original line, so the removed
  // tail can be sliced from the ORIGINAL bytes instead of re-serialized JSON.
  const nonEmptyRawLineIndexes: number[] = [];
  const lines: string[] = [];
  rawLines.forEach((line, index) => {
    if (line.trim() !== '') {
      nonEmptyRawLineIndexes.push(index);
      lines.push(line);
    }
  });

  const parsed = lines.map((line) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      return null;
    }
  });

  const anchorIndex = parsed.findIndex((row) => {
    if (!isRecord(row)) {
      return false;
    }
    return row.type === 'message' && row.role === 'user' && row.id === userMessageId;
  });
  if (anchorIndex < 0) {
    throw new AppError(
      `CodeBuddy reported a conversation rewind but its transcript does not contain user message ${userMessageId}`,
      { code: 'EDIT_REWIND_FAILED', statusCode: 409 },
    );
  }

  const kept = lines.slice(0, anchorIndex);
  const keptRecords = parsed.slice(0, anchorIndex).filter(isRecord);
  const removedRows = lines.length - anchorIndex;
  // The tail from the edited row's first byte to end-of-file: the old user row,
  // its reasoning/tool rows and every later turn, exactly as they were written.
  const removedTail = raw.slice(lineOffsets[nonEmptyRawLineIndexes[anchorIndex]]);
  const backupPath = await writeRewindBackup(filePath, removedTail, options);

  const temporaryPath = `${filePath}.rewind-${process.pid}-${Date.now()}.tmp`;
  await writeFile(temporaryPath, kept.length > 0 ? `${kept.join('\n')}\n` : '', 'utf8');
  await rename(temporaryPath, filePath);

  return {
    keptRows: kept.length,
    removedRows,
    keptConversationRows: keptRecords.some(isConversationRow),
    backupPath,
  };
}
