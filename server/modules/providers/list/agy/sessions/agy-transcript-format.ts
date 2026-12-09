import type { ProviderTranscriptMessage } from '@/shared/types.js';
import { readObjectRecord } from '@/shared/utils.js';

/**
 * agy's `transcript_full.jsonl` row format (measured against agy 1.5.25,
 * `docs/proposals/agy-provider-integration.md` §4).
 *
 * The file is one step per line. A step is one of:
 *
 *  - `USER_INPUT` — a user prompt. The measured `content` wraps the prompt in
 *    `<USER_REQUEST>…</USER_REQUEST>` plus `<ADDITIONAL_METADATA>` and
 *    `<USER_SETTINGS_CHANGE>` envelopes; only the request text is conversation.
 *  - `PLANNER_RESPONSE` — the model's turn. Either a text `content`, or a
 *    `tool_calls` array (`[{name,args}]`) when the model acted rather than
 *    spoke; the token counts live on the same row.
 *  - `GENERIC` — a tool's output, written as a step of its own. It is the
 *    result half of the `PLANNER_RESPONSE` tool call immediately before it.
 *
 * `transcript.jsonl` (no `_full`) is the compact variant and is deliberately
 * not read: it drops `content`/`tool_calls`, which is the whole reason the full
 * file is the history source.
 */

/** The only row type this reader treats as prose. */
const USER_REQUEST_TAG = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/;

/**
 * Extracts the prompt out of agy's `<USER_REQUEST>` envelope.
 *
 * The envelope is the documented carrier, but the rest of the row (metadata,
 * settings-change notices) is not conversation. A row that does not carry the
 * envelope falls back to the whole content, so a future agy that stops wrapping
 * prompts still reads as a user turn rather than disappearing.
 */
export function extractAgyUserRequest(content: string): string {
  const match = USER_REQUEST_TAG.exec(content);
  return (match ? match[1] : content).trim();
}

/** Whether a raw value is a transcript row this reader understands. */
export function isAgyTranscriptRow(row: unknown): row is Record<string, unknown> {
  const record = readObjectRecord(row);
  if (!record) {
    return false;
  }

  return record.type === 'USER_INPUT'
    || record.type === 'PLANNER_RESPONSE'
    || record.type === 'GENERIC';
}

/** The row's own instant, or null when it carries none / an unreadable one. */
export function readAgyRowTimestamp(row: unknown): string | null {
  const record = readObjectRecord(row);
  const value = record?.created_at;
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }

  return Number.isNaN(new Date(value).getTime()) ? null : value;
}

/**
 * The user/assistant PROSE one transcript row carries, or null.
 *
 * `GENERIC` rows are tool output, not conversation, so they answer null: a
 * prose consumer must not mistake a command's stdout for something a person or
 * the assistant said. `PLANNER_RESPONSE` rows that only acted (no `content`)
 * also answer null for the same reason — their `tool_calls` are not prose.
 */
export function readAgyTranscriptMessage(row: unknown): ProviderTranscriptMessage | null {
  const record = readObjectRecord(row);
  if (!record) {
    return null;
  }

  const timestamp = readAgyRowTimestamp(record);

  if (record.type === 'USER_INPUT') {
    if (typeof record.content !== 'string') {
      return null;
    }
    const text = extractAgyUserRequest(record.content);
    return text ? { role: 'user', text, timestamp } : null;
  }

  if (record.type === 'PLANNER_RESPONSE') {
    if (typeof record.content !== 'string') {
      return null;
    }
    const text = record.content.trim();
    return text ? { role: 'assistant', text, timestamp } : null;
  }

  return null;
}

/**
 * The thought a `PLANNER_RESPONSE` row records alongside the step it produced.
 *
 * The row keeps its own `thinking` field next to `content`/`tool_calls`, and the
 * reader used to drop it: the live stream appended a `thinking` row per
 * `agent_thought_chunk`, while a reloaded turn had none, so the same turn looked
 * different before and after a refresh. Only `PLANNER_RESPONSE` can think; every
 * other row type (and a blank/missing field) answers null rather than an empty
 * row, because an empty thinking row renders as an empty accordion.
 */
export function readAgyTranscriptThinking(
  row: unknown,
): { text: string; timestamp: string | null } | null {
  const record = readObjectRecord(row);
  if (record?.type !== 'PLANNER_RESPONSE' || typeof record.thinking !== 'string') {
    return null;
  }

  const text = record.thinking.trim();
  return text ? { text, timestamp: readAgyRowTimestamp(record) } : null;
}
