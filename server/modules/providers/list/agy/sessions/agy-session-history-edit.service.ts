import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import {
  SUPPORTED_AGY_VERSION,
  chunkBuffer,
  conversationPaths,
  fail,
  isBuffer,
  readJournal,
  replaceProtobuf,
  replaceUserRequest,
  resolveAgyHistoryEditRoots,
  sha256,
  writeJournal,
  type AgyHistoryEditRoots,
  type AnyRecord,
  type Journal,
  type Paths,
} from '@/modules/providers/list/agy/sessions/agy-session-history-edit.formats.js';
import { gateLayout, planCheckpointPrune, verifyMetadataPruned } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.gate.js';
import { writeSearchIndex } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.search.js';
import { verifyCommitted } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.verify.js';

/**
 * The ONLY writer of agy's private conversation storage (measured 1.5.30).
 *
 * The read-only reader and summaries-db modules never mutate; every history
 * edit lands here. The transaction gates version/layout, snapshots all affected
 * files plus a journal, rewrites both JSONL logs and their 102400-byte chunk
 * streams, truncates `steps`/`parent_references`, rebuilds the summary and FTS,
 * and verifies before committing. Recovery replays the journal to exactly
 * before or exactly after. Editing chat history never touches project files.
 */

export type AgyHistoryEditRequest = {
  conversationId: string;
  /** SQLite `steps.idx` of the exact typed USER_INPUT anchor. */
  anchorStepIndex: number;
  /** Replacement prompt text (the typed body, without agy's envelopes). */
  replacementText: string;
  /** Optional exact old typed text; a mismatch refuses before any write. */
  expectedAnchorText?: string;
};

export type AgyHistoryEditPhase = 'prepared' | 'mutating' | 'write:logs' | 'write:steps' | 'write:search' | 'verifying' | 'committed';

export type AgyHistoryEditResult = {
  status: 'applied' | 'already-applied';
  conversationId: string;
  anchorStepIndex: number;
  stepCount: number;
  retainedPrefixSha256: string;
  transcriptPath: string;
  backupDir: string;
};

export type AgyHistoryEditDeps = {
  roots?: AgyHistoryEditRoots;
  /** Installed agy version; defaults to `agy --version`. */
  version?: () => string;
  /** Interruption seam: throwing here simulates a crash at that phase. */
  onPhase?: (phase: AgyHistoryEditPhase) => void;
};

export type RecoveryOutcome = 'no-journal' | 'complete-before' | 'complete-after';

export type AgyHistoryEditService = {
  applyEdit(request: AgyHistoryEditRequest): AgyHistoryEditResult;
  recover(conversationId: string): RecoveryOutcome;
  restore(conversationId: string): void;
};

export { resolveAgyHistoryEditRoots, SUPPORTED_AGY_VERSION };
export type { AgyHistoryEditRoots };

function writeChunkStream(dir: string, buffer: Buffer): void {
  const chunks = chunkBuffer(buffer);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    if (/^\d{8}\.jsonl$/.test(name) && Number(name.slice(0, 8)) >= chunks.length) fs.rmSync(path.join(dir, name), { force: true });
  }
  chunks.forEach((chunk, index) => {
    const target = path.join(dir, `${String(index).padStart(8, '0')}.jsonl`);
    fs.writeFileSync(`${target}.tmp`, chunk);
    fs.renameSync(`${target}.tmp`, target);
  });
}

export function createAgySessionHistoryEditService(deps: AgyHistoryEditDeps = {}): AgyHistoryEditService {
  const roots = deps.roots ?? resolveAgyHistoryEditRoots();
  const version = deps.version ?? (() => execFileSync('agy', ['--version'], { encoding: 'utf8' }).trim().split(/\s+/)[0]);
  const phase = (value: AgyHistoryEditPhase): void => { deps.onPhase?.(value); };
  return { applyEdit, recover, restore };

  function snapshot(paths: Paths): Journal['files'] {
    const logs = `brain/${paths.conversationId}/.system_generated/logs`;
    const relatives = [
      `conversations/${paths.conversationId}.db`, `conversations/${paths.conversationId}.db-wal`, `conversations/${paths.conversationId}.db-shm`,
      'conversation_summaries.db', 'conversation_summaries.db-wal', 'conversation_summaries.db-shm',
      `${logs}/transcript_full.jsonl`, `${logs}/transcript.jsonl`,
      ...fs.readdirSync(paths.fullChunks).filter((name) => name.endsWith('.jsonl')).map((name) => `${logs}/chunks/transcript_full/${name}`),
      ...fs.readdirSync(paths.compactChunks).filter((name) => name.endsWith('.jsonl')).map((name) => `${logs}/chunks/transcript/${name}`),
    ];
    fs.rmSync(paths.backup, { recursive: true, force: true });
    const files: Journal['files'] = [];
    for (const rel of relatives) {
      const source = path.join(roots.cliRoot, rel);
      if (!fs.existsSync(source)) continue;
      const target = path.join(paths.backup, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
      files.push({ rel, sha256: sha256(fs.readFileSync(source)) });
    }
    return files;
  }

  function restoreFiles(paths: Paths, journal: Journal): void {
    for (const rel of [`conversations/${paths.conversationId}.db-wal`, `conversations/${paths.conversationId}.db-shm`, 'conversation_summaries.db-wal', 'conversation_summaries.db-shm']) {
      fs.rmSync(path.join(roots.cliRoot, rel), { force: true });
    }
    for (const file of journal.files) {
      const source = path.join(paths.backup, file.rel);
      if (!fs.existsSync(source)) fail('AGY_HISTORY_EDIT_BACKUP_MISSING', `backup file is missing: ${file.rel}`);
      const bytes = fs.readFileSync(source);
      if (sha256(bytes) !== file.sha256) fail('AGY_HISTORY_EDIT_BACKUP_CORRUPT', `backup file does not match its manifest: ${file.rel}`);
      const target = path.join(roots.cliRoot, file.rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(`${target}.restore.tmp`, bytes);
      fs.renameSync(`${target}.restore.tmp`, target);
    }
  }

  function applyEdit(request: AgyHistoryEditRequest): AgyHistoryEditResult {
    const installed = version();
    if (installed !== SUPPORTED_AGY_VERSION) fail('AGY_HISTORY_EDIT_UNSUPPORTED_VERSION', `agy ${installed} is not the measured storage layout; only ${SUPPORTED_AGY_VERSION} is supported.`);
    const paths = conversationPaths(roots, request.conversationId);
    const fingerprint = sha256(Buffer.from(`${request.anchorStepIndex}\0${request.replacementText}`));
    const prior = readJournal(paths);
    if (prior?.state === 'committed' && prior.fingerprint === fingerprint) {
      verifyCommitted(paths, prior.anchorStepIndex, prior.replacementText, prior.oldText);
      verifyMetadataPruned(paths, prior.anchorStepIndex, prior.oldText);
      return result(paths, request, prior.retainedPrefixSha256, 'already-applied');
    }
    if (prior && prior.state !== 'committed' && prior.state !== 'rolled-back') restoreFiles(paths, prior);

    const gate = gateLayout(paths, request.anchorStepIndex, request.expectedAnchorText);
    const checkpointPlan = planCheckpointPrune(paths, gate.typed, request.anchorStepIndex);
    const full = fs.readFileSync(paths.full);
    const compact = fs.readFileSync(paths.compact);
    const prefix = full.subarray(0, gate.anchor.start);
    const retainedPrefixSha256 = sha256(prefix);
    const oldText = gate.typed;
    const journal: Journal = {
      conversationId: request.conversationId, anchorStepIndex: request.anchorStepIndex, fingerprint,
      state: 'prepared', retainedPrefixSha256, replacementText: request.replacementText, oldText, files: snapshot(paths),
    };
    writeJournal(paths, journal);
    phase('prepared');
    journal.state = 'mutating';
    writeJournal(paths, journal);
    phase('mutating');

    const replacementFull = { ...gate.anchor.row, content: replaceUserRequest(String(gate.anchor.row.content ?? ''), request.replacementText) };
    const replacementCompact = { ...gate.compactAnchor.row, content: replaceUserRequest(String(gate.compactAnchor.row.content ?? ''), request.replacementText) };
    const newFull = Buffer.concat([prefix, Buffer.from(`${JSON.stringify(replacementFull)}\n`)]);
    const newCompact = Buffer.concat([compact.subarray(0, gate.compactAnchor.start), Buffer.from(`${JSON.stringify(replacementCompact)}\n`)]);
    fs.writeFileSync(paths.full, newFull);
    fs.writeFileSync(paths.compact, newCompact);
    writeChunkStream(paths.fullChunks, newFull);
    writeChunkStream(paths.compactChunks, newCompact);
    phase('write:logs');

    const oldBytes = Buffer.from(oldText);
    const newBytes = Buffer.from(request.replacementText);
    const conversation = new Database(paths.convDb);
    try {
      const anchorRow = conversation.prepare('select * from steps where idx = ?').get(request.anchorStepIndex) as AnyRecord;
      const patched = { ...anchorRow };
      for (const [column, value] of Object.entries(patched)) {
        if (!isBuffer(value) || !value.includes(oldBytes)) continue;
        const rewritten = replaceProtobuf(value, oldBytes, newBytes);
        if (!rewritten || rewritten.includes(oldBytes)) fail('AGY_HISTORY_EDIT_PROTOBUF', `cannot safely rewrite steps.${column}.`, 422);
        patched[column] = rewritten;
      }
      const columns = Object.keys(patched);
      const deleteGeneration = conversation.prepare('delete from gen_metadata where idx = ?');
      conversation.transaction(() => {
        conversation.prepare('delete from steps where idx >= ?').run(request.anchorStepIndex);
        conversation.prepare('delete from parent_references where idx >= ?').run(request.anchorStepIndex);
        for (const generationIdx of checkpointPlan.prune) deleteGeneration.run(generationIdx);
        conversation.prepare(`insert into steps (${columns.map((column) => `"${column}"`).join(',')}) values (${columns.map((column) => `@${column}`).join(',')})`).run(patched);
      })();
      const integrity = conversation.prepare('pragma integrity_check').get() as { integrity_check?: string };
      if (integrity?.integrity_check !== 'ok') fail('AGY_HISTORY_EDIT_INTEGRITY', 'the edited agy step database failed integrity_check.', 500);
      try { conversation.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* database is not in WAL mode */ }
    } finally { conversation.close(); }
    phase('write:steps');

    writeSearchIndex(paths, { full: newFull, anchor: request.anchorStepIndex, replacement: request.replacementText });
    phase('write:search');
    journal.state = 'verifying';
    writeJournal(paths, journal);
    phase('verifying');
    verifyCommitted(paths, request.anchorStepIndex, request.replacementText, oldText);
    verifyMetadataPruned(paths, request.anchorStepIndex, oldText);
    journal.state = 'committed';
    writeJournal(paths, journal);
    phase('committed');
    return result(paths, request, retainedPrefixSha256, 'applied');
  }

  function result(paths: Paths, request: AgyHistoryEditRequest, retainedPrefixSha256: string, status: 'applied' | 'already-applied'): AgyHistoryEditResult {
    return { status, conversationId: request.conversationId, anchorStepIndex: request.anchorStepIndex, stepCount: request.anchorStepIndex + 1, retainedPrefixSha256, transcriptPath: paths.full, backupDir: paths.backup };
  }

  function recover(conversationId: string): RecoveryOutcome {
    const paths = conversationPaths(roots, conversationId);
    const journal = readJournal(paths);
    if (!journal) return 'no-journal';
    if (journal.state === 'committed' || journal.state === 'rolled-back') {
      if (journal.state === 'committed') {
        verifyCommitted(paths, journal.anchorStepIndex, journal.replacementText, journal.oldText);
        verifyMetadataPruned(paths, journal.anchorStepIndex, journal.oldText);
      }
      return 'complete-after';
    }
    restoreFiles(paths, journal);
    journal.state = 'rolled-back';
    writeJournal(paths, journal);
    return 'complete-before';
  }

  function restore(conversationId: string): void {
    const paths = conversationPaths(roots, conversationId);
    const journal = readJournal(paths);
    if (!journal) fail('AGY_HISTORY_EDIT_NO_JOURNAL', 'there is no edit journal to restore from.', 404);
    restoreFiles(paths, journal);
    journal.state = 'rolled-back';
    writeJournal(paths, journal);
  }
}

/** The process-wide writer. Nothing else may open agy storage read-write. */
export const agySessionHistoryEditService: AgyHistoryEditService = createAgySessionHistoryEditService();
