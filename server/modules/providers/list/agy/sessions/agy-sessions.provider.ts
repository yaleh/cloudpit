import { sessionBindingService, sessionsDb } from '@/modules/database/index.js';
import {
  type AgyRowContext,
  normalizeAgyTranscriptRow,
} from '@/modules/providers/list/agy/sessions/agy-transcript-normalize.js';
import { type AgyTranscriptRead, readAgySessionTranscript } from '@/modules/providers/list/agy/sessions/agy-transcript-reader.js';
import {
  isAgyTranscriptRow,
  readAgyRowTimestamp,
  readAgyTranscriptMessage,
} from '@/modules/providers/list/agy/sessions/agy-transcript-format.js';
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
   * Resolves the one edit anchor agy can honour today: the first prompt.
   *
   * Replacing a prompt in agy means starting the conversation over. The ACP
   * host has no resume-at-an-arbitrary-step, and the measured `session/fork`
   * face writes a transcript that omits the inherited prefix, so nothing after
   * the first prompt is addressable without the projection milestone. The first
   * prompt is the exception: nothing precedes it, so the replacement can open a
   * fresh `session/new` with no prefix to replay. Every other anchor answers
   * `found:false`, which the gateway reports instead of appending the edit as a
   * new turn at the end.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null }> {
    const session = sessionsDb.getSessionById(sessionId);
    const jsonlPath = session?.jsonl_path;
    if (!jsonlPath || !session?.provider_session_id) {
      return { found: false, resumeThroughId: null };
    }

    const { messages } = await readAgySessionTranscript(sessionId, jsonlPath);
    // The anchor `fetchHistory` stamps is the first USER_INPUT row. An inbound
    // SYSTEM_MESSAGE draws a user row too, so `origin` is what separates a
    // prompt this session's person typed from a message delivered into it.
    const firstUserInput = messages.find(
      (message) =>
        message.kind === 'text'
        && message.role === 'user'
        && message.origin === undefined,
    );
    if (!firstUserInput || firstUserInput.id !== anchorId) {
      return { found: false, resumeThroughId: null };
    }

    // Nothing is kept: the replacement starts the conversation over.
    return { found: true, resumeThroughId: null };
  }

  /**
   * Detaches the session from its current conversation so the next run opens a
   * new one.
   *
   * Only the first-prompt edit reaches here (`keepThroughId === null`): there is
   * nothing to fork and no prefix to replay. The old conversation stays on disk
   * but is recorded as superseded and the session's binding is cleared in one
   * transaction, so the next agy run starts `session/new` and the indexer
   * cannot hand the edited-away conversation back as a sidebar session after a
   * restart.
   */
  async rewindSession(sessionId: string, keepThroughId: string | null): Promise<void> {
    if (keepThroughId !== null) {
      throw new AppError(
        'Editing an agy message other than the first prompt is not supported yet.',
        { code: 'EDIT_NOT_SUPPORTED', statusCode: 409 },
      );
    }

    const session = sessionsDb.getSessionById(sessionId);
    if (!session?.provider_session_id) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'EDIT_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    sessionBindingService.detachForEdit(sessionId);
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
      result = await readAgySessionTranscript(sessionId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[AgyProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }

    // Address the one prompt agy can edit. The row id is stable across reads
    // (`agy-user-<step>`), which is exactly what an edit anchor needs to survive
    // a reload; a synthesized id would move on every read. Only the first
    // USER_INPUT qualifies — an inbound SYSTEM_MESSAGE draws a user row too, so
    // `origin` is what distinguishes a typed prompt from a delivered message.
    const firstUserInput = result.messages.find(
      (message) =>
        message.kind === 'text'
        && message.role === 'user'
        && message.origin === undefined,
    );
    if (firstUserInput) {
      firstUserInput.transcriptAnchorId = firstUserInput.id;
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
