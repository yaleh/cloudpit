import fsSync from 'node:fs';
import readline from 'node:readline';

import { sessionsDb } from '@/modules/database/index.js';
import { isAgyTranscriptRow, readAgyRowTimestamp } from '@/modules/providers/list/agy/sessions/agy-transcript-format.js';
import {
  type AgyRowContext,
  normalizeAgyTranscriptRow,
} from '@/modules/providers/list/agy/sessions/agy-transcript-normalize.js';
import type { AnyRecord, NormalizedMessage } from '@/shared/types.js';
import { createNormalizedMessage } from '@/shared/utils.js';

/**
 * Walks agy's `transcript_full.jsonl` and returns the compact normalized
 * transcript the shared history layer paginates.
 *
 * The row vocabulary lives in `agy-transcript-normalize.ts`. This file adds the
 * one thing a whole-file read can know and a single row cannot: the pairing
 * between a `PLANNER_RESPONSE` that acted and the `GENERIC` row holding its
 * output. Pairing by the immediately-preceding call is the measured cadence
 * (`docs/proposals/agy-provider-integration.md` §4) — output is written as its
 * own step right after the call that produced it.
 */

const PROVIDER = 'agy';

/** The transcript a history read produces, plus the last step's token counts. */
export type AgyTranscriptRead = {
  messages: NormalizedMessage[];
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
  };
};

/** A `tool_use` whose `tool_result` has not been read yet. */
type AgyPendingTool = {
  toolId: string;
  toolName: string;
};

/** The `tool_use` rows of a normalized step, so the next `GENERIC` can close them. */
const pendingToolsOf = (messages: NormalizedMessage[]): AgyPendingTool[] =>
  messages.flatMap((message) =>
    message.kind === 'tool_use' && message.toolId
      ? [{ toolId: message.toolId, toolName: message.toolName ?? '' }]
      : [],
  );

/** Reads the whole transcript file for `sessionId`. */
export async function readAgySessionTranscript(sessionId: string): Promise<AgyTranscriptRead> {
  const sessionFilePath = sessionsDb.getSessionById(sessionId)?.jsonl_path;
  if (!sessionFilePath) {
    return { messages: [] };
  }

  const messages: NormalizedMessage[] = [];
  let pendingTools: AgyPendingTool[] = [];
  let tokenUsage: AgyTranscriptRead['tokenUsage'];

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
    // The step index names rows (`agy-assistant-<step>`), so a row without one
    // falls back to its position rather than colliding with step 0.
    const stepIndex = typeof row.step_index === 'number' ? row.step_index : messages.length;
    const context: AgyRowContext = { sessionId, stepIndex, timestamp };

    // `SYSTEM_MESSAGE` is routed through the same vocabulary as a prompt: an
    // inbound message is a message THIS conversation received, and the row
    // reader decides which `SYSTEM_MESSAGE` rows are real deliveries.
    if (
      row.type === 'USER_INPUT'
      || row.type === 'PLANNER_RESPONSE'
      || row.type === 'SYSTEM_MESSAGE'
    ) {
      const normalized = normalizeAgyTranscriptRow(row, context);
      messages.push(...normalized);

      if (row.type === 'PLANNER_RESPONSE') {
        const calls = pendingToolsOf(normalized);
        if (calls.length > 0) {
          pendingTools = calls;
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
