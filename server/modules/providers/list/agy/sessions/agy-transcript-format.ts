import type { MessageOrigin, ProviderTranscriptMessage } from '@/shared/types.js';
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
 *  - `SYSTEM_MESSAGE` — a message delivered INTO the session rather than typed
 *    by its person: another session's `send_message`, or a background task's
 *    completion receipt. Only an inbound `[Message] … sender=… content=…`
 *    envelope is conversation (see {@link readAgyInboundMessage}); the row
 *    otherwise carries host status broadcasts, which are not.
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
    || record.type === 'GENERIC'
    || record.type === 'SYSTEM_MESSAGE';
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
 * The one message a `SYSTEM_MESSAGE` row delivered INTO the session, read from
 * the `[Message]` envelope agy wraps a delivery in — or null for a row that
 * carries no such message.
 *
 * A message another session sent, and a background task's receipt, are the same
 * row type as the host's own status broadcasts (`[Notice] … server restart`).
 * What separates them is the envelope: the content is
 *
 *   The following is a <SYSTEM_MESSAGE> not actually sent by the user. …
 *   <SYSTEM_MESSAGE>
 *   [Message] timestamp=… sender=… priority=… content=…
 *   </SYSTEM_MESSAGE>
 *
 * The preamble sentence itself names the tag, so the body is what sits between
 * the LAST opening tag and the closing one. A row without that wrapper, or
 * without the envelope's `timestamp=`/`sender=`/`content=` fields, is not a
 * message this reader can attribute, and answers null.
 *
 * The envelope's `sender` decides the cause, and the envelope's `timestamp` is
 * the instant the message was delivered — deliberately not the row's own
 * `created_at`, which records when the host wrote the step and can trail the
 * delivery by seconds.
 */
export function readAgyInboundMessage(row: unknown): {
  text: string;
  timestamp: string;
  origin: MessageOrigin;
} | null {
  const record = readObjectRecord(row);
  if (record?.type !== 'SYSTEM_MESSAGE' || typeof record.content !== 'string') {
    return null;
  }

  const body = readWrappedSystemMessageBody(record.content);
  if (!body) {
    return null;
  }

  const envelope = INBOUND_MESSAGE_ENVELOPE.exec(body);
  if (!envelope) {
    return null;
  }

  const [, timestamp, sender, rawText] = envelope;
  const origin = readInboundOrigin(sender);
  if (!origin) {
    return null;
  }

  const text = rawText.trim();
  return text ? { text, timestamp, origin } : null;
}

const SYSTEM_MESSAGE_OPEN = '<SYSTEM_MESSAGE>';
const SYSTEM_MESSAGE_CLOSE = '</SYSTEM_MESSAGE>';

/**
 * The content between the LAST `<SYSTEM_MESSAGE>` opening tag and the closing
 * one, or null when the content carries no complete wrapper.
 *
 * The measured row opens with a sentence that names the tag inline ("The
 * following is a <SYSTEM_MESSAGE> not actually sent by the user…"), so the
 * first occurrence is prose, not the wrapper — the delivered body is the last
 * one.
 */
function readWrappedSystemMessageBody(content: string): string | null {
  const open = content.lastIndexOf(SYSTEM_MESSAGE_OPEN);
  const close = content.lastIndexOf(SYSTEM_MESSAGE_CLOSE);
  if (open === -1 || close <= open) {
    return null;
  }

  return content.slice(open + SYSTEM_MESSAGE_OPEN.length, close).trim();
}

/**
 * `[Message] timestamp=… sender=… priority=… content=…`, all on one envelope.
 *
 * Every field but `content` is a single token; `content` runs to the end and
 * may be many lines (a task receipt carries its result). A row missing any of
 * them is not attributable and does not match.
 */
const INBOUND_MESSAGE_ENVELOPE =
  /^\[Message\]\s+timestamp=(\S+)\s+sender=(\S+)\s+priority=\S+\s+content=([\s\S]*)$/;

/**
 * The conversation id shape agy names a session by (a UUID, measured across
 * every `brain/<id>` directory and every sender in a real transcript).
 */
const CONVERSATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A background task's sender: the owning conversation id followed by
 * `/task-<n>` — the id the receipt names as the task it reports on.
 */
const BACKGROUND_TASK_SENDER =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/task-\d+$/i;

/**
 * Which cause the envelope's `sender` states, or null when it states none.
 *
 * A bare conversation id is another session addressing this one. A
 * `<conversation id>/task-<n>` sender is this session's own background task
 * reporting back, and has no other conversation behind it. Anything else —
 * including the host's `sender=system` broadcasts — is not a message someone
 * sent, so it is discarded rather than guessed at.
 */
function readInboundOrigin(sender: string): MessageOrigin | null {
  if (BACKGROUND_TASK_SENDER.test(sender)) {
    return { trigger: 'background-task', sender: null };
  }

  if (CONVERSATION_ID.test(sender)) {
    return { trigger: 'cross-session', sender };
  }

  return null;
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
