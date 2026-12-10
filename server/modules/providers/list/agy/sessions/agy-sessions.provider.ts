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
import { readObjectRecord, sliceTailPage } from '@/shared/utils.js';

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
