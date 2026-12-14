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
  replaceUserRequest,
  rewriteProtobufText,
  resolveAgyHistoryEditRoots,
  sha256,
  writeJournal,
  type AgyHistoryEditRoots,
  type AnyRecord,
  type Journal,
  type Paths,
  type RewriteCut,
  type RewriteCutPlan,
  type RewriteRequest,
  type RewriteResult,
  type RewriteRetention,
} from '@/modules/providers/list/agy/sessions/agy-session-history-edit.formats.js';
import { gateLayout, planCheckpointPrune, verifyMetadataPruned } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.gate.js';
import { writeSearchIndex } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.search.js';
import { verifyCommitted } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.verify.js';

/** The ONLY writer of agy's private conversation storage (measured 1.5.30). The read-only reader
 * and summaries-db modules never mutate; every history edit lands here, shared by edit and fork. */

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
export type AgyHistoryEditResult = { status: 'applied' | 'already-applied'; conversationId: string; anchorStepIndex: number; stepCount: number; retainedPrefixSha256: string; transcriptPath: string; backupDir: string };
export type AgyHistoryEditDeps = {
  roots?: AgyHistoryEditRoots;
  version?: () => string;
  onPhase?: (phase: AgyHistoryEditPhase) => void;
};
export type RecoveryOutcome = 'no-journal' | 'complete-before' | 'complete-after';
/** Optional cut/retention seam for recovery; legacy journals omit both. */
export type RewriteOptions = { cut?: RewriteCut; retention?: RewriteRetention };
export type AgyHistoryEditService = {
  applyEdit(request: AgyHistoryEditRequest): AgyHistoryEditResult;
  recover(conversationId: string, options?: RewriteOptions): RecoveryOutcome;
  restore(conversationId: string, options?: RewriteOptions): void;
};
/** The writer plus the shared core; the base interface stays the provider's minimal dependency. */
export type AgyHistoryRewriteService = AgyHistoryEditService & {
  rewriteConversation(request: RewriteRequest): RewriteResult;
};

export { resolveAgyHistoryEditRoots, SUPPORTED_AGY_VERSION };
export type { AgyHistoryEditRoots };

export function writeChunkStream(dir: string, buffer: Buffer): void {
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

export function createAgySessionHistoryEditService(deps: AgyHistoryEditDeps = {}): AgyHistoryRewriteService {
  const roots = deps.roots ?? resolveAgyHistoryEditRoots();
  const version = deps.version ?? (() => execFileSync('agy', ['--version'], { encoding: 'utf8' }).trim().split(/\s+/)[0]);
  const phase = (value: AgyHistoryEditPhase): void => { deps.onPhase?.(value); };
  return { rewriteConversation, applyEdit, recover, restore };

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

  /** The shared rewrite core. `replace-user-step`+`in-place` is the byte-identical edit arm; any
   * cut+`branch` plans the same boundary without touching the source store (AC-505 materializes). */
  function rewriteConversation(request: RewriteRequest): RewriteResult {
    const cut: RewriteCut = request.cut ?? 'replace-user-step';
    const retention: RewriteRetention = request.retention ?? 'in-place';
    const installed = version();
    if (installed !== SUPPORTED_AGY_VERSION) fail('AGY_HISTORY_EDIT_UNSUPPORTED_VERSION', `agy ${installed} is not the measured storage layout; only ${SUPPORTED_AGY_VERSION} is supported.`);
    const paths = conversationPaths(roots, request.conversationId);
    const replacement = cut === 'replace-user-step' ? (request.replacementText ?? null) : null;
    if (retention === 'branch') {
      const gate = gateLayout(paths, request.anchorStepIndex, undefined, cut, replacement);
      const prefix = fs.readFileSync(paths.full).subarray(0, gate.plan.fullCutByte);
      return rewriteResult(paths, request, cut, retention, sha256(prefix), 'planned', gate.plan);
    }
    if (cut !== 'replace-user-step') fail('AGY_HISTORY_EDIT_UNSUPPORTED_CUT', 'keep-through-turn is planned for branch retention only; in-place rewriting lands with fork materialization.', 422);
    if (typeof replacement !== 'string') fail('AGY_HISTORY_EDIT_REPLACEMENT_REQUIRED', 'replace-user-step requires replacement text.', 400);

    const fingerprint = sha256(Buffer.from(`${request.anchorStepIndex}\0${replacement}`));
    const prior = readJournal(paths);
    if (prior?.state === 'committed' && prior.fingerprint === fingerprint) {
      const plan = gateLayout(paths, request.anchorStepIndex, undefined, cut, replacement).plan;
      verifyCommitted(paths, prior.anchorStepIndex, prior.replacementText, prior.oldText, { cut });
      verifyMetadataPruned(paths, prior.anchorStepIndex, prior.oldText);
      return rewriteResult(paths, request, cut, retention, prior.retainedPrefixSha256, 'already-applied', plan);
    }
    if (prior && prior.state !== 'committed' && prior.state !== 'rolled-back') restoreFiles(paths, prior);

    const gate = gateLayout(paths, request.anchorStepIndex, request.expectedAnchorText, cut, replacement);
    const checkpointPlan = planCheckpointPrune(paths, gate.typed, request.anchorStepIndex, { cut, boundaryStepIndex: gate.plan.tailStepIndex });
    const full = fs.readFileSync(paths.full), compact = fs.readFileSync(paths.compact);
    const prefix = full.subarray(0, gate.anchor.start);
    const retainedPrefixSha256 = sha256(prefix);
    const oldText = gate.typed;
    const journal: Journal = {
      conversationId: request.conversationId, anchorStepIndex: request.anchorStepIndex, fingerprint,
      state: 'prepared', retainedPrefixSha256, replacementText: replacement, oldText, files: snapshot(paths),
    };
    writeJournal(paths, journal); phase('prepared');
    journal.state = 'mutating'; writeJournal(paths, journal); phase('mutating');

    const replacementFull = { ...gate.anchor.row, content: replaceUserRequest(String(gate.anchor.row.content ?? ''), replacement) };
    const replacementCompact = { ...gate.compactAnchor.row, content: replaceUserRequest(String(gate.compactAnchor.row.content ?? ''), replacement) };
    const newFull = Buffer.concat([prefix, Buffer.from(`${JSON.stringify(replacementFull)}\n`)]);
    const newCompact = Buffer.concat([compact.subarray(0, gate.compactAnchor.start), Buffer.from(`${JSON.stringify(replacementCompact)}\n`)]);
    fs.writeFileSync(paths.full, newFull); fs.writeFileSync(paths.compact, newCompact);
    writeChunkStream(paths.fullChunks, newFull); writeChunkStream(paths.compactChunks, newCompact);
    phase('write:logs');

    const oldBytes = Buffer.from(oldText), newBytes = Buffer.from(replacement);
    const expectedBufferHashes: Record<string, string> = {};
    const conversation = new Database(paths.convDb);
    try {
      const anchorRow = conversation.prepare('select * from steps where idx = ?').get(request.anchorStepIndex) as AnyRecord;
      const patched = { ...anchorRow };
      // The success invariant is "the written bytes equal the computed rewrite".
      // A replacement that contains or equals the old prompt is a legal edit, so
      // containment is never used as a rejection; an empty old prompt rewrites nothing.
      for (const [column, value] of Object.entries(patched)) {
        if (oldBytes.length === 0 || !isBuffer(value) || !value.includes(oldBytes)) continue;
        const rewritten = rewriteProtobufText(value, oldBytes, newBytes);
        if (!rewritten) fail('AGY_HISTORY_EDIT_PROTOBUF', `cannot safely rewrite steps.${column}.`, 422);
        patched[column] = rewritten;
        expectedBufferHashes[column] = sha256(rewritten);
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

    writeSearchIndex(paths, { full: newFull, anchor: request.anchorStepIndex, replacement, cut, retention });
    phase('write:search');
    journal.state = 'verifying'; writeJournal(paths, journal); phase('verifying');
    verifyCommitted(paths, request.anchorStepIndex, replacement, oldText, { cut, expectedBufferHashes });
    verifyMetadataPruned(paths, request.anchorStepIndex, oldText);
    journal.state = 'committed'; writeJournal(paths, journal); phase('committed');
    return rewriteResult(paths, request, cut, retention, retainedPrefixSha256, 'applied', gate.plan);
  }

  /** Thin wrapper: the edit-and-resend arm is exactly replace-user-step + in-place. */
  function applyEdit(request: AgyHistoryEditRequest): AgyHistoryEditResult {
    const result = rewriteConversation({ ...request, cut: 'replace-user-step', retention: 'in-place' });
    return {
      status: result.status as 'applied' | 'already-applied', conversationId: result.conversationId, anchorStepIndex: result.anchorStepIndex,
      stepCount: result.stepCount, retainedPrefixSha256: result.retainedPrefixSha256, transcriptPath: result.transcriptPath, backupDir: result.backupDir,
    };
  }

  function rewriteResult(paths: Paths, request: RewriteRequest, cut: RewriteCut, retention: RewriteRetention, retainedPrefixSha256: string, status: 'applied' | 'already-applied' | 'planned', plan: RewriteCutPlan): RewriteResult {
    return {
      status, cut, retention, conversationId: request.conversationId, anchorStepIndex: request.anchorStepIndex,
      stepCount: cut === 'replace-user-step' ? request.anchorStepIndex + 1 : plan.retainedStepIndex + 1, retainedStepIndex: plan.retainedStepIndex,
      retainedPrefixSha256, replacementText: cut === 'replace-user-step' ? (request.replacementText ?? null) : null,
      targetConversationId: request.targetConversationId ?? null, transcriptPath: paths.full, backupDir: paths.backup, cutPlan: plan,
    };
  }

  function recover(conversationId: string, options: RewriteOptions = {}): RecoveryOutcome {
    const paths = conversationPaths(roots, conversationId);
    const journal = readJournal(paths);
    if (!journal) return 'no-journal';
    if (journal.state === 'committed' || journal.state === 'rolled-back') {
      if (journal.state === 'committed') {
        verifyCommitted(paths, journal.anchorStepIndex, journal.replacementText, journal.oldText, { cut: options.cut ?? journal.cut ?? 'replace-user-step' });
        verifyMetadataPruned(paths, journal.anchorStepIndex, journal.oldText);
      }
      return 'complete-after';
    }
    restoreFiles(paths, journal);
    journal.state = 'rolled-back';
    writeJournal(paths, journal);
    return 'complete-before';
  }

  function restore(conversationId: string, options: RewriteOptions = {}): void {
    const paths = conversationPaths(roots, conversationId);
    const journal = readJournal(paths);
    if (!journal) fail('AGY_HISTORY_EDIT_NO_JOURNAL', 'there is no edit journal to restore from.', 404);
    void (options.cut ?? journal.cut); // restored bytes are cut-independent; the seam names the arm.
    restoreFiles(paths, journal);
    journal.state = 'rolled-back';
    writeJournal(paths, journal);
  }
}

/** The process-wide writer. Nothing else may open agy storage read-write. */
export const agySessionHistoryEditService: AgyHistoryRewriteService = createAgySessionHistoryEditService();

/** The shared core as a direct export; without `deps` it uses the process-wide writer. */
export function rewriteConversation(request: RewriteRequest, deps?: AgyHistoryEditDeps): RewriteResult {
  return (deps ? createAgySessionHistoryEditService(deps) : agySessionHistoryEditService).rewriteConversation(request);
}
