import { existsSync } from 'node:fs';

import { sessionsDb } from '@/modules/database/index.js';
import {
  conversationIdFromTranscriptPath,
  normalizeAgyTimestamp,
  readAgyConversationSummaries,
  readAgyConversationSummary,
  resolveAgyDataRoots,
  resolveAgyTranscriptPath,
  type AgyConversationSummary,
  type AgyDataRoots,
} from '@/modules/providers/list/agy/sessions/agy-summaries-db.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';
import { normalizeSessionName, readFileTimestamps } from '@/shared/utils.js';

const PROVIDER = 'agy';
const UNTITLED = 'Untitled Antigravity Session';

type IndexedSummary = {
  summary: AgyConversationSummary;
  transcriptPath: string;
};

/**
 * Session indexer for agy.
 *
 * index source is `conversation_summaries.db`; history source is
 * `brain/<id>/.system_generated/logs/transcript_full.jsonl`. Nothing else under
 * `~/.gemini/antigravity-cli` is opened — in particular agy's per-conversation
 * SQLite files (protobuf step payloads) are deliberately never read (§5, and
 * the M1 acceptance criterion).
 */
export class AgySessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly roots: AgyDataRoots;

  private readonly now: () => Date;

  constructor(roots: AgyDataRoots = resolveAgyDataRoots(), now: () => Date = () => new Date()) {
    this.roots = roots;
    this.now = now;
  }

  /**
   * Scans every summarized conversation and upserts the ones whose transcript
   * exists. `since` filters on the summary's last change so a watcher-triggered
   * scan does not re-read the whole index.
   */
  async synchronize(since?: Date): Promise<number> {
    const sinceMs = since ? since.getTime() : null;
    let processed = 0;

    for (const summary of readAgyConversationSummaries(this.roots.summariesDbPath)) {
      if (sinceMs !== null) {
        const changedAt = summary.lastModifiedTime ? Date.parse(summary.lastModifiedTime) : Number.NaN;
        if (Number.isNaN(changedAt) || changedAt < sinceMs) {
          continue;
        }
      }

      if (await this.indexSummary(summary)) {
        processed += 1;
      }
    }

    return processed;
  }

  /**
   * Indexes one transcript file without scanning the summaries index.
   *
   * Only `transcript_full.jsonl` resolves to a conversation; the compact
   * `transcript.jsonl` sits in the same tree and must not be indexed.
   */
  async synchronizeFile(filePath: string): Promise<string | null> {
    const conversationId = conversationIdFromTranscriptPath(filePath);
    if (!conversationId || !existsSync(filePath)) {
      return null;
    }

    const summary = readAgyConversationSummary(this.roots.summariesDbPath, conversationId);
    if (summary) {
      return (await this.indexSummary(summary, filePath)) ? conversationId : null;
    }

    // A transcript with no summary row yet (agy writes the index row after the
    // first turn): index the file with what its own timestamps and directory
    // name provide. The title stays empty until the summary lands.
    return this.indexTranscript(filePath, conversationId, null);
  }

  private async indexSummary(summary: AgyConversationSummary, transcriptPath?: string): Promise<boolean> {
    const resolvedTranscript = transcriptPath
      ?? resolveAgyTranscriptPath(this.roots.brainRoot, summary.conversationId);
    if (!existsSync(resolvedTranscript)) {
      return false;
    }

    return (await this.indexTranscript(resolvedTranscript, summary.conversationId, summary)) !== null;
  }

  private async indexTranscript(
    transcriptPath: string,
    conversationId: string,
    summary: AgyConversationSummary | null,
  ): Promise<string | null> {
    // A conversation this app edited away is nobody's session any more. It
    // stays on disk on purpose, but re-indexing it — on a watcher tick or the
    // full scan after a restart — would add a sidebar entry for the version the
    // person replaced.
    if (sessionsDb.isProviderSessionSuperseded(conversationId, PROVIDER)) {
      return null;
    }

    const projectPath = summary?.workspaceUris[0] ?? '';
    if (!projectPath) {
      return null;
    }

    const timestamps = await readFileTimestamps(transcriptPath);
    // The summary's own instants are the conversation's activity, not the
    // file's mtime: a copy or backup restore must not look like a turn. The
    // file timestamps are the fallback for a transcript whose summary row has
    // not been written yet.
    const createdAt = summary?.lastUserInputTime
      ?? normalizeAgyTimestamp(timestamps.createdAt)
      ?? timestamps.createdAt;
    const updatedAt = summary?.lastModifiedTime
      ?? normalizeAgyTimestamp(timestamps.updatedAt)
      ?? timestamps.updatedAt;

    const rawName = summary?.title?.trim() || summary?.preview?.trim() || '';
    return sessionsDb.createSession(
      conversationId,
      PROVIDER,
      projectPath,
      normalizeSessionName(rawName, UNTITLED),
      createdAt,
      updatedAt,
      transcriptPath,
    );
  }
}
