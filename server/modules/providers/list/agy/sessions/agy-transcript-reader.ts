import fsSync from 'node:fs';
import readline from 'node:readline';

import { sessionsDb } from '@/modules/database/index.js';
import {
  isAgyTranscriptRow,
  readAgyInboundMessage,
  readAgyRowTimestamp,
  readAgyTranscriptMessage,
} from '@/modules/providers/list/agy/sessions/agy-transcript-format.js';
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
 * two things a whole-file read can know and a single row cannot: the pairing
 * between a `PLANNER_RESPONSE` that acted and the `GENERIC` row holding its
 * output, and the turn each step belongs to. Pairing by the
 * immediately-preceding call is the measured cadence
 * (`docs/proposals/agy-provider-integration.md` §4) — output is written as its
 * own step right after the call that produced it. The turn is what lets a
 * history-only page carry block identities of its own, instead of waiting for a
 * live copy to name its turns.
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
  /**
   * Calls the transcript ends on, with no `GENERIC` output row after them.
   *
   * A live turn has the same shape on disk while its tool is still running, so
   * the history reader withholds the meaning while the session is running. Once
   * it is idle, a trailing call with no output can only mean the turn stopped
   * there — the durable trace of a crash, abort or timeout.
   */
  openToolCalls: AgyPendingTool[];
};

/** A `tool_use` whose `tool_result` has not been read yet. */
type AgyPendingTool = {
  toolId: string;
  toolName: string;
};

/**
 * The measured outputs that mean the tool did not complete successfully.
 *
 * `exited with code <non-zero>` is the ordinary command failure. The two other
 * phrases are the cancellation readings agy writes when a turn is aborted or
 * its tool is killed: the step is recorded as `Step was canceled`, and the
 * command's own row says it was terminated by signal. Neither is a successful
 * result, so the refreshed page must draw the row as an error rather than a
 * completed call.
 */
const AGY_TOOL_ERROR_OUTPUT = /exited with code [1-9]|terminated by signal|step was canceled|permission check failed|encountered error in step execution/i;

/** The `tool_use` rows of a normalized step, so the next `GENERIC` can close them. */
const pendingToolsOf = (messages: NormalizedMessage[]): AgyPendingTool[] =>
  messages.flatMap((message) =>
    message.kind === 'tool_use' && message.toolId
      ? [{ toolId: message.toolId, toolName: message.toolName ?? '' }]
      : [],
  );

/**
 * The turn a persisted row belongs to, named exactly as the live driver names
 * it: `agy-<session>-<turn>`.
 *
 * The driver mints `agy-${appSessionId}-${++turnSerial}` at the start of every
 * turn and appends the segment (`…-<segment>`), so `turnIdentityOfBlock` reads
 * the same turn half from a live row and from a row this reader stamps. Without
 * that shared half a page read only from history carries no turn identity at
 * all, and `turnEchoMembership` can only fall back to counting user rows — a
 * premise host-opened turns (background-task receipts, cross-session messages)
 * break.
 *
 * `<turn>` is the transcript's own ordinal: the n-th turn-opening row. The
 * driver's serial is the session's own count of dispatched turns, so the two
 * agree for a conversation the driver has served from its first turn. A
 * conversation resumed into a *fresh* driver process numbers its new turns from
 * one again, while this reader keeps counting the transcript's turns from the
 * top — the earlier turns then keep the identities their own process gave them,
 * and a live turn whose serial collides with an earlier ordinal is the one case
 * this alignment cannot see.
 */
const turnIdentityOf = (sessionId: string, turn: number): string =>
  `agy-${sessionId}-${turn}`;

/**
 * Whether this row starts a turn: it delivers a person's words.
 *
 * A typed prompt does. So does a message delivered INTO the session — a
 * background-task receipt or another session's `send_message` — because the
 * reader draws that row as a `user` row of its own. Host status broadcasts
 * carry no such message and start nothing. This is the same row vocabulary the
 * normalizer applies, read here so the whole-file reader can divide steps into
 * turns; the live driver opens a turn per prompt it dispatches, including the
 * host-opened ones.
 */
const opensAgyTurn = (row: AnyRecord): boolean => {
  if (row.type === 'USER_INPUT') {
    return readAgyTranscriptMessage(row) !== null;
  }
  if (row.type === 'SYSTEM_MESSAGE') {
    return readAgyInboundMessage(row) !== null;
  }
  return false;
};

/**
 * Reads the whole transcript file for `sessionId`.
 *
 * `transcriptPath` is the reader's file seam: the default resolves the session's
 * `jsonl_path` from the store, and an explicit path lets a criterion read a
 * measured-shaped file without a database row.
 */
export async function readAgySessionTranscript(
  sessionId: string,
  transcriptPath?: string,
): Promise<AgyTranscriptRead> {
  const sessionFilePath = transcriptPath ?? sessionsDb.getSessionById(sessionId)?.jsonl_path;
  if (!sessionFilePath) {
    return { messages: [], openToolCalls: [] };
  }

  const messages: NormalizedMessage[] = [];
  let pendingTools: AgyPendingTool[] = [];
  let tokenUsage: AgyTranscriptRead['tokenUsage'];
  // The transcript's turn/segment cursors. Segment 1 is the turn's first
  // planner step, mirroring the live driver's first block key; a step that only
  // acted advances it exactly as the live tool frame does.
  let turnSerial = 0;
  let segmentSerial = 0;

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

    if (opensAgyTurn(row)) {
      turnSerial += 1;
      segmentSerial = 0;
      // A new turn's prompt is the last row of any earlier turn. Calls the
      // earlier turn left open did not end this transcript; they were simply
      // not followed by output before the person spoke again.
      pendingTools = [];
    }

    const timestamp = readAgyRowTimestamp(row) ?? new Date().toISOString();
    // The step index names rows (`agy-assistant-<step>`), so a row without one
    // falls back to its position rather than colliding with step 0.
    const stepIndex = typeof row.step_index === 'number' ? row.step_index : messages.length;

    // `SYSTEM_MESSAGE` is routed through the same vocabulary as a prompt: an
    // inbound message is a message THIS conversation received, and the row
    // reader decides which `SYSTEM_MESSAGE` rows are real deliveries.
    if (
      row.type === 'USER_INPUT'
      || row.type === 'PLANNER_RESPONSE'
      || row.type === 'SYSTEM_MESSAGE'
    ) {
      if (row.type === 'PLANNER_RESPONSE') {
        segmentSerial += 1;
      }
      const context: AgyRowContext = {
        sessionId,
        stepIndex,
        timestamp,
        ...(row.type === 'PLANNER_RESPONSE'
          ? { blockKey: `${turnIdentityOf(sessionId, turnSerial)}-${segmentSerial}` }
          : {}),
      };
      const normalized = normalizeAgyTranscriptRow(row, context);
      messages.push(...normalized);

      if (row.type === 'PLANNER_RESPONSE') {
        const calls = pendingToolsOf(normalized);
        // The step's own calls are the open set: a step that acted opens them,
        // a step that only spoke leaves nothing open. This also means a step
        // that follows an unpaired call (the transcript continued past it)
        // retires that call rather than reporting it as the turn's last one.
        pendingTools = calls;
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
            isError: AGY_TOOL_ERROR_OUTPUT.test(output),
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

  return { messages, tokenUsage, openToolCalls: pendingTools };
}
