import { execFileSync } from 'node:child_process';

import { sessionBindingService, sessionsDb } from '@/modules/database/index.js';
import { collectAgyForkAnchorIds } from '@/modules/providers/list/agy/sessions/agy-fork-anchors.js';
import {
  type AgyRowContext,
  normalizeAgyTranscriptRow,
} from '@/modules/providers/list/agy/sessions/agy-transcript-normalize.js';
import {
  type AgyTranscriptRead,
  readAgySessionTranscript,
  readAgyTranscriptPrefixSource,
} from '@/modules/providers/list/agy/sessions/agy-transcript-reader.js';
import {
  isAgyTranscriptRow,
  readAgyRowTimestamp,
  readAgyTranscriptMessage,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.js';
import {
  isSupportedAgyVersion,
  agySessionHistoryEditService,
  type AgyHistoryEditService,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.service.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import { prepareTranscriptMessages } from '@/shared/message-unification.js';
import type {
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
  ProviderTranscriptMessage,
  TurnInterruptedReading,
} from '@/shared/types.js';
import { AppError, readObjectRecord, sliceTailPage } from '@/shared/utils.js';

/** The provider id shape a persisted agy prompt row carries. */
const AGY_USER_ANCHOR = /^agy-user-(\d+)$/;

/** Reads the step index out of `agy-user-<n>`. */
function anchorStepIndex(anchorId: string): number | null {
  const match = AGY_USER_ANCHOR.exec(anchorId.trim());
  if (!match) {
    return null;
  }
  const step = Number(match[1]);
  return Number.isSafeInteger(step) && step >= 0 ? step : null;
}

/** The installed agy version; the storage layout is measured for one build. */
function installedAgyVersion(): string {
  return execFileSync('agy', ['--version'], { encoding: 'utf8' }).trim().split(/\s+/)[0];
}

/** Injected collaborators; production uses the process-wide history writer. */
export type AgySessionsProviderDeps = {
  /** The sole agy private-store writer (T1); every edit lands through it. */
  historyEdit?: AgyHistoryEditService;
  /** Installed version probe; the measured storage layout is gated on it. */
  agyVersion?: () => string;
};

/**
 * agy's history reader: the `IProviderSessions` surface over the transcript row
 * vocabulary in `agy-transcript-reader.ts`.
 *
 * This file owns the provider surface — paging, tool-result attachment, and the
 * single-row `normalizeMessage` the driver calls — while how a step becomes
 * rows lives next door. The two paths therefore share one implementation
 * instead of two copies that have to be kept in step by hand.
 */
export class AgySessionsProvider implements IProviderSessions {
  /** agy's history reader parses the session row's `transcript_full.jsonl`. */
  readonly transcriptFileBacked = true;

  /** The separately named write owner for an in-place history edit. */
  private readonly historyEdit: AgyHistoryEditService;

  /** The installed-build probe; a storage layout is only safe inside the measured version set. */
  private readonly agyVersion: () => string;

  constructor(deps: AgySessionsProviderDeps = {}) {
    this.historyEdit = deps.historyEdit ?? agySessionHistoryEditService;
    this.agyVersion = deps.agyVersion ?? installedAgyVersion;
  }

  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const row = readObjectRecord(rawMessage);
    if (!row || !isAgyTranscriptRow(row)) {
      return [];
    }

    return normalizeAgyTranscriptRow(row, {
      sessionId,
      stepIndex: typeof row.step_index === 'number' ? row.step_index : 0,
      timestamp: readAgyRowTimestamp(row) ?? new Date().toISOString(),
    });
  }

  readTranscriptMessage(row: unknown): ProviderTranscriptMessage | null {
    return readAgyTranscriptMessage(row);
  }

  /**
   * Resolves an agy prompt row to the edit anchor the gateway can replace.
   *
   * Every typed prompt is addressable: its row id is `agy-user-<stepIndex>` and
   * survives a reload. The node you see here is the persisted transcript, and
   * the anchor must resolve to EXACTLY ONE typed `USER_INPUT` row — a malformed
   * id, an inbound `SYSTEM_MESSAGE` (the other row that draws a user bubble), a
   * duplicated step, or an id no longer in the transcript is answered
   * `found:false` and never mutates anything.
   *
   * The FIRST typed prompt keeps the Phase 1 restart path (`resumeThroughId:
   * null`): nothing precedes it, so the replacement starts the conversation
   * over with a fresh provider conversation. A later prompt answers the anchor
   * id itself, which `rewindSession` hands to the storage transaction.
   *
   * VERSION GATE. The in-place transaction is measured against the private
   * layout of `SUPPORTED_AGY_VERSIONS` (1.5.30, 1.5.31, 1.6.0, 1.6.1). A different installed build, or a session whose history
   * already lives in a forked parent projection (a two-file rewrite this build
   * does not claim), answers a LATER anchor `null` — the gateway reports
   * `EDIT_NOT_SUPPORTED` and starts no run. The first-prompt restart path touches
   * no private storage and is not gated on the layout.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null } | null> {
    const session = sessionsDb.getSessionById(sessionId);
    const jsonlPath = session?.jsonl_path;
    if (!jsonlPath || !session?.provider_session_id) {
      return { found: false, resumeThroughId: null };
    }
    const step = anchorStepIndex(anchorId);
    if (step === null) {
      return { found: false, resumeThroughId: null };
    }

    // Read the live projection: a forked session's prefix lives in the parent,
    // and the first-prompt restart path below is valid for it too.
    const { messages } = await readAgySessionTranscript(sessionId, jsonlPath, {
      prefixSource: readAgyTranscriptPrefixSource(sessionId),
    });
    // The anchor `fetchHistory` stamps names a typed prompt. An inbound
    // SYSTEM_MESSAGE draws a user row too, so `origin` is what separates a
    // prompt this session's person typed from a message delivered into it.
    const typed = messages.filter(
      (message) =>
        message.kind === 'text'
        && message.role === 'user'
        && message.origin === undefined,
    );
    const matches = typed.filter((message) => message.id === anchorId);
    if (matches.length !== 1) {
      return { found: false, resumeThroughId: null };
    }
    if (typed[0].id === anchorId) {
      // Nothing is kept and no private storage is touched: the replacement
      // starts the conversation over. This path is not storage-gated.
      return { found: true, resumeThroughId: null };
    }

    // A previously forked session keeps its prefix in the parent transcript.
    // An in-place edit would have to rewrite two files; this build refuses.
    if (readAgyTranscriptPrefixSource(sessionId)) {
      return null;
    }

    let installed: string;
    try {
      installed = this.agyVersion();
    } catch {
      // A build we cannot even probe cannot be trusted with a private-store
      // rewrite; fail closed as unsupported rather than starting a run.
      return null;
    }
    if (!isSupportedAgyVersion(installed)) {
      return null;
    }
    return { found: true, resumeThroughId: anchorId };
  }

  /**
   * Rewrites agy's private storage so the anchored turn carries the
   * replacement and everything after it is gone, then leaves the session
   * bound to the SAME conversation.
   *
   * `keepThroughId === null` is the first-prompt path: nothing survives, so the
   * old conversation is retired and the binding cleared in one transaction and
   * the next run opens `session/new` (Phase 1, preserved).
   *
   * Otherwise `keepThroughId` is the anchor row id (`agy-user-<step>`). The
   * transaction is the sole writer from T1: it gates the build/layout, snapshots
   * every affected file plus a journal, replaces the anchored user step and
   * truncates the suffix from SQLite, both canonical logs, both byte-chunk
   * streams and the summary/FTS index, and verifies the exact replacement and
   * old-text exclusion before committing. A failure restores the journal so the
   * old state is recoverable; nothing here forks, and nothing falls back to a
   * plain `chat.send`.
   */
  async rewindSession(
    sessionId: string,
    keepThroughId: string | null,
    replacementText?: string,
  ): Promise<void> {
    if (keepThroughId === null) {
      sessionBindingService.detachForEdit(sessionId);
      return;
    }

    const step = anchorStepIndex(keepThroughId);
    if (step === null) {
      throw new AppError(
        `agy can only edit at a typed prompt anchor (agy-user-<step>); "${keepThroughId}" is not one.`,
        { code: 'EDIT_NOT_SUPPORTED', statusCode: 409 },
      );
    }
    if (typeof replacementText !== 'string' || !replacementText.trim()) {
      throw new AppError('The replacement message is empty.', {
        code: 'EDIT_TEXT_REQUIRED',
        statusCode: 400,
      });
    }

    const session = sessionsDb.getSessionById(sessionId);
    const conversationId = session?.provider_session_id;
    if (!conversationId) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'EDIT_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    try {
      this.historyEdit.applyEdit({
        conversationId,
        anchorStepIndex: step,
        replacementText,
      });
    } catch (error) {
      // A failed transaction that had already begun leaves its journal behind.
      // Recover to exactly the pre-edit storage so the old conversation stays
      // live; a preflight refusal has no journal and recover() reports that.
      try {
        this.historyEdit.recover(conversationId);
      } catch {
        /* the transaction either wrote nothing or its journal already decided. */
      }
      throw error;
    }
  }

  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;
    // A live turn has the same on-disk tail as an interrupted one — a call with
    // no output yet — so the marker is withheld while the session is running.
    const running = options.running === true;

    let result: AgyTranscriptRead;
    try {
      result = await readAgySessionTranscript(sessionId, undefined, {
        prefixSource: readAgyTranscriptPrefixSource(sessionId),
      });
    } catch (error) {
      // A broken fork projection (missing parent transcript, non-monotonic
      // steps) is a READABLE failure: showing only the child suffix would
      // present a half history as the whole conversation. Ordinary parse/watcher
      // races keep the old empty-page degradation.
      if (error instanceof AppError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[AgyProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }

    // Address every typed prompt for edit-and-resend. The row id is stable
    // across reads (`agy-user-<step>`), which is exactly what an edit anchor
    // needs to survive a reload; a synthesized id would move on every read. An
    // inbound SYSTEM_MESSAGE draws a user row too, so `origin` is what
    // distinguishes a typed prompt from a delivered message.
    for (const message of result.messages) {
      if (
        message.kind === 'text'
        && message.role === 'user'
        && message.origin === undefined
      ) {
        message.transcriptAnchorId = message.id;
      }
    }

    // Attach each result to the call it belongs to; the shared transcript pass
    // renders a result through its call and drops the standalone row, so an
    // unattached result would disappear from the transcript.
    const toolResultMap = new Map<string, NormalizedMessage>();
    for (const message of result.messages) {
      if (message.kind === 'tool_result' && message.toolId) {
        toolResultMap.set(message.toolId, message);
      }
    }
    for (const message of result.messages) {
      if (message.kind !== 'tool_use' || !message.toolId) {
        continue;
      }
      const toolResult = toolResultMap.get(message.toolId);
      if (toolResult) {
        message.toolResult = { content: toolResult.content, isError: toolResult.isError };
      }
    }

    // Address the branch point: the last assistant text row of every settled
    // turn, so "fork from this answer" is a field the product reads rather than
    // a literal a client reconstructs. Running drops the final turn; a turn
    // whose tool never returned is not an answer to branch from.
    const forkAnchorIds = collectAgyForkAnchorIds(result.messages, running);
    for (const message of result.messages) {
      if (forkAnchorIds.has(message.id)) {
        message.forkAnchorId = message.id;
      }
    }

    // The turn's durable tail: calls the transcript ends on with no output
    // row. While the session is idle that is the trace of a turn that stopped
    // mid-call, so each such row is settled as an error result — the same shape
    // the live driver writes for an abort — and the page names the last one as
    // the interrupted turn. A running session keeps the rows open: its tool is
    // still working, and reporting it as interrupted would replace one wrong
    // spinner with another.
    const openToolCalls = result.openToolCalls;
    const turnInterrupted: TurnInterruptedReading | null = !running && openToolCalls.length > 0
      ? {
          toolUseId: openToolCalls[openToolCalls.length - 1].toolId,
          reason: 'transcript-ended-mid-tool-call',
        }
      : null;
    if (!running && openToolCalls.length > 0) {
      const openIds = new Set(openToolCalls.map((tool) => tool.toolId));
      for (const message of result.messages) {
        if (message.kind === 'tool_use' && message.toolId && openIds.has(message.toolId)) {
          message.toolResult = { content: 'No result recorded', isError: true };
        }
      }
    }

    const transcript = prepareTranscriptMessages(result.messages);
    const total = transcript.length;
    const normalizedOffset = Math.max(0, offset);
    const normalizedLimit = limit === null ? null : Math.max(0, limit);
    const { page, hasMore } = sliceTailPage(transcript, normalizedLimit, normalizedOffset);

    return {
      messages: page,
      total,
      hasMore,
      offset: normalizedOffset,
      limit: normalizedLimit,
      tokenUsage: result.tokenUsage,
      turnInterrupted,
    };
  }
}
