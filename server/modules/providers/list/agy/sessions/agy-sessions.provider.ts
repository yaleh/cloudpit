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
    };
  }
}
