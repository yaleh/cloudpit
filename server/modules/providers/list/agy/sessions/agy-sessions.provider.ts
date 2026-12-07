import fsSync from 'node:fs';
import readline from 'node:readline';

import { sessionsDb } from '@/modules/database/index.js';
import {
  isAgyTranscriptRow,
  readAgyRowTimestamp,
  readAgyTranscriptMessage,
} from '@/modules/providers/list/agy/sessions/agy-transcript-format.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import { prepareTranscriptMessages } from '@/shared/message-unification.js';
import type {
  AnyRecord,
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
  ProviderTranscriptMessage,
} from '@/shared/types.js';
import {
  createNormalizedMessage,
  readObjectRecord,
  sliceTailPage,
} from '@/shared/utils.js';

const PROVIDER = 'agy';

type AgyHistoryResult = {
  messages: NormalizedMessage[];
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
  };
};

type AgyPendingTool = {
  toolId: string;
  toolName: string;
};

const readToolCalls = (row: AnyRecord): Array<{ name: string; args: unknown }> => {
  if (!Array.isArray(row.tool_calls)) {
    return [];
  }

  return row.tool_calls.flatMap((entry) => {
    const record = readObjectRecord(entry);
    const name = typeof record?.name === 'string' && record.name.trim() ? record.name.trim() : null;
    if (!record || !name) {
      return [];
    }
    return [{ name, args: record.args ?? null }];
  });
};

/**
 * Turns one `transcript_full.jsonl` file into the compact normalized transcript
 * the shared history layer paginates.
 *
 * A `PLANNER_RESPONSE` row that acted rather than spoke becomes one `tool_use`
 * per `tool_calls` entry; the `GENERIC` row that follows is the tool's output,
 * so it becomes a `tool_result` paired with those call ids. Pairing by the
 * immediately-preceding call is exactly the measured cadence (§4): output is
 * written as its own step right after the call that produced it.
 */
async function readAgySessionMessages(sessionId: string): Promise<AgyHistoryResult> {
  const sessionFilePath = sessionsDb.getSessionById(sessionId)?.jsonl_path;
  if (!sessionFilePath) {
    return { messages: [] };
  }

  const messages: NormalizedMessage[] = [];
  let pendingTools: AgyPendingTool[] = [];
  let tokenUsage: AgyHistoryResult['tokenUsage'];

  const stream = fsSync.createReadStream(sessionFilePath);
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of rl) {
    if (!line.trim()) {
      continue;
    }

    let row: AnyRecord;
    try {
      row = JSON.parse(line) as AnyRecord;
    } catch {
      continue;
    }
    if (!isAgyTranscriptRow(row)) {
      continue;
    }

    const timestamp = readAgyRowTimestamp(row) ?? new Date().toISOString();
    const stepIndex = typeof row.step_index === 'number' ? row.step_index : messages.length;

    if (row.type === 'USER_INPUT') {
      const prose = readAgyTranscriptMessage(row);
      if (prose) {
        messages.push(createNormalizedMessage({
          id: `agy-user-${stepIndex}`,
          sessionId,
          timestamp: prose.timestamp ?? timestamp,
          provider: PROVIDER,
          kind: 'text',
          role: 'user',
          content: prose.text,
        }));
      }
      continue;
    }

    if (row.type === 'PLANNER_RESPONSE') {
      const toolCalls = readToolCalls(row);
      if (toolCalls.length > 0) {
        pendingTools = toolCalls.map((toolCall, index) => {
          const toolId = `agy-tool-${stepIndex}-${index}`;
          messages.push(createNormalizedMessage({
            id: toolId,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'tool_use',
            toolName: toolCall.name,
            toolInput: toolCall.args,
            toolId,
          }));
          return { toolId, toolName: toolCall.name };
        });
      } else {
        const prose = readAgyTranscriptMessage(row);
        if (prose) {
          messages.push(createNormalizedMessage({
            id: `agy-assistant-${stepIndex}`,
            sessionId,
            timestamp: prose.timestamp ?? timestamp,
            provider: PROVIDER,
            kind: 'text',
            role: 'assistant',
            content: prose.text,
          }));
        }
      }

      if (
        typeof row.input_tokens === 'number'
        || typeof row.output_tokens === 'number'
        || typeof row.cache_read_tokens === 'number'
      ) {
        tokenUsage = {
          inputTokens: Number(row.input_tokens ?? 0),
          outputTokens: Number(row.output_tokens ?? 0),
          cacheReadTokens: Number(row.cache_read_tokens ?? 0),
        };
      }
      continue;
    }

    // GENERIC: a tool's output. It closes the step that produced it.
    if (typeof row.content === 'string' && row.content.trim()) {
      const output = row.content;
      if (pendingTools.length > 0) {
        for (const tool of pendingTools) {
          messages.push(createNormalizedMessage({
            id: `${tool.toolId}-result`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'tool_result',
            toolId: tool.toolId,
            content: output,
            isError: /exited with code [1-9]/i.test(output),
          }));
        }
        pendingTools = [];
      } else {
        // A GENERIC step with no preceding call is still real output; keep it
        // addressable rather than dropping what the transcript recorded.
        const toolId = `agy-generic-${stepIndex}`;
        messages.push(createNormalizedMessage({
          id: `${toolId}-result`,
          sessionId,
          timestamp,
          provider: PROVIDER,
          kind: 'tool_result',
          toolId,
          content: output,
          isError: false,
        }));
      }
    }
  }

  return { messages, tokenUsage };
}

export class AgySessionsProvider implements IProviderSessions {
  /** agy's history reader parses the session row's `transcript_full.jsonl`. */
  readonly transcriptFileBacked = true;

  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const row = readObjectRecord(rawMessage);
    if (!row || !isAgyTranscriptRow(row)) {
      return [];
    }

    // Reuse the file reader's rules by normalizing one row at a time: the
    // messages a single row produces depend only on that row's type.
    const messages: NormalizedMessage[] = [];
    const timestamp = readAgyRowTimestamp(row) ?? new Date().toISOString();
    const stepIndex = typeof row.step_index === 'number' ? row.step_index : 0;

    if (row.type === 'USER_INPUT') {
      const prose = readAgyTranscriptMessage(row);
      if (prose) {
        messages.push(createNormalizedMessage({
          id: `agy-user-${stepIndex}`,
          sessionId,
          timestamp: prose.timestamp ?? timestamp,
          provider: PROVIDER,
          kind: 'text',
          role: 'user',
          content: prose.text,
        }));
      }
      return messages;
    }

    if (row.type === 'PLANNER_RESPONSE') {
      const toolCalls = readToolCalls(row);
      if (toolCalls.length > 0) {
        return toolCalls.map((toolCall, index) => {
          const toolId = `agy-tool-${stepIndex}-${index}`;
          return createNormalizedMessage({
            id: toolId,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'tool_use',
            toolName: toolCall.name,
            toolInput: toolCall.args,
            toolId,
          });
        });
      }
      const prose = readAgyTranscriptMessage(row);
      return prose
        ? [createNormalizedMessage({
            id: `agy-assistant-${stepIndex}`,
            sessionId,
            timestamp: prose.timestamp ?? timestamp,
            provider: PROVIDER,
            kind: 'text',
            role: 'assistant',
            content: prose.text,
          })]
        : [];
    }

    return [];
  }

  readTranscriptMessage(row: unknown): ProviderTranscriptMessage | null {
    return readAgyTranscriptMessage(row);
  }

  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;

    let result: AgyHistoryResult;
    try {
      result = await readAgySessionMessages(sessionId);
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
