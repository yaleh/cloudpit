import type { NormalizedMessage, ProviderCommand } from '@/shared/types.js';
import { createNormalizedMessage, isRecord } from '@/shared/utils.js';

import type { AgyAcpUpdate } from './agy-acp-client.js';

/**
 * Translation from agy's `session/update` dialect to the app's
 * `NormalizedMessage` vocabulary.
 *
 * The measured update kinds are listed in
 * `docs/proposals/agy-provider-integration.md` §2.4. This module maps the ones
 * that carry transcript content and leaves the rest to the driver: there is no
 * new provider branch anywhere downstream, which is the contract every provider
 * adapter already follows.
 *
 * A chunk has no provider-supplied block id, so the caller supplies a stable
 * `blockKey` for the turn. The turn's `stream_end` carries the same key, which
 * is what lets the client settle the streamed row in place.
 */

const PROVIDER = 'agy' as const;

/** Separates a turn's thought identity from the key its text block uses. */
const THOUGHT_BLOCK_KEY_SUFFIX = '#thought';

/**
 * The stream key a turn's thought frames share.
 *
 * It names the thought's OWN accumulation, not the turn's text block: the store
 * selects a text block's row by `blockKey` and refuses to write into a row of
 * another kind, so a thought that carried the text key would swallow the whole
 * reply body (the regression `ce6f8ee9f` fixed). The suffix makes the two
 * namespaces disjoint by construction — a text key can never equal this value.
 */
export function agyThoughtBlockKey(blockKey: string): string {
  return `${blockKey}${THOUGHT_BLOCK_KEY_SUFFIX}`;
}

export type AgyAcpNormalizeOptions = {
  /** The app session id, used when the frame does not name one. */
  sessionId: string;
  /** The provider-native ACP session id, when known. */
  providerSessionId?: string | null;
  /** Identity of this turn's stream block. */
  blockKey: string;
  /** Called for an update kind this layer deliberately does not forward. */
  onDropped?: (kind: string) => void;
};

/** Reads a non-empty string property without widening the value to `any`. */
function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value ? value : null;
}

/** The text inside an ACP content envelope (`{type:'text', text}`). */
function readContentText(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.type === 'text' && typeof value.text === 'string') {
    return value.text;
  }
  return null;
}

/** Flattens the measured `tool_call_update.content[]` shapes into readable text. */
function readToolContent(value: unknown): string | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const parts: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const nested = isRecord(entry.content) ? readContentText(entry.content) : null;
    if (nested) {
      parts.push(nested);
      continue;
    }
    if (entry.type === 'diff' && typeof entry.newText === 'string') {
      parts.push(`--- ${String(entry.path ?? '')}\n${entry.newText}`);
    }
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

/** The output text a completed tool call produced, whichever measured shape carried it. */
function readToolOutput(update: Record<string, unknown>): string | null {
  const rawOutput = isRecord(update.rawOutput) ? update.rawOutput : null;
  const output = rawOutput ? readString(rawOutput, 'output') : null;
  return output ?? readToolContent(update.content);
}

/**
 * Reads the slash commands an ACP `available_commands_update` advertises.
 *
 * The frame arrives right after `session/new` — before any turn exists — so it
 * cannot ride the transcript normalization below: that path needs a turn's
 * writer. The driver calls this reader from its `onUpdate` handler BEFORE its
 * "no turn in flight" early return, which is what makes the provider's own
 * slash menu visible at all. `null` means "this is not that frame"; an empty
 * array means the frame carried no usable entries.
 */
export function readAgyAcpAvailableCommands(
  update: AgyAcpUpdate,
): ProviderCommand[] | null {
  if (update.sessionUpdate !== 'available_commands_update') {
    return null;
  }
  const raw = update.availableCommands;
  if (!Array.isArray(raw)) {
    return [];
  }
  const commands: ProviderCommand[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const name = readString(entry, 'name');
    if (!name) continue;
    const description = readString(entry, 'description');
    commands.push(description ? { name, description } : { name });
  }
  return commands;
}

/**
 * Turns one `session/update` body into zero or more normalized messages.
 *
 * Zero is a real answer: usage/config updates are housekeeping, not transcript
 * rows. `onDropped` is not called for those (they are mapped deliberately);
 * it names only kinds this layer does not know.
 */
export function normalizeAgyAcpUpdate(
  update: AgyAcpUpdate,
  options: AgyAcpNormalizeOptions,
): NormalizedMessage[] {
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
  // Every frame is addressed by the APP session id. The provider-native ACP id
  // is a detail of this conversation (`session_created` / `complete` carry it);
  // addressing transcript rows with it would drop them from the view the client
  // is actually showing.
  const sessionId = options.sessionId;
  const base = { provider: PROVIDER, sessionId };

  if (kind === 'agent_message_chunk' || kind === 'user_message_chunk') {
    const text = readContentText(update.content);
    if (!text) {
      return [];
    }
    if (kind === 'user_message_chunk') {
      return [createNormalizedMessage({ ...base, kind: 'text', role: 'user', content: text })];
    }
    return [createNormalizedMessage({
      ...base,
      kind: 'stream_delta',
      blockKey: options.blockKey,
      role: 'assistant',
      content: text,
    })];
  }

  if (kind === 'agent_thought_chunk') {
    const text = readContentText(update.content);
    if (!text) {
      return [];
    }
    // A thought carries its OWN key, disjoint from the text block's: the client
    // folds every frame of this turn's thought under it into one row, while
    // `updateStreaming` keeps selecting the text row by the text key alone. A
    // thought that carried the text key would be found when the first body
    // delta arrived, and — because it is not a `stream_delta` — the whole answer
    // body was dropped from the live view (the `ce6f8ee9f` regression).
    return [createNormalizedMessage({
      ...base,
      kind: 'thinking',
      blockKey: agyThoughtBlockKey(options.blockKey),
      role: 'assistant',
      content: text,
    })];
  }

  if (kind === 'tool_call') {
    const toolCallId = readString(update, 'toolCallId');
    if (!toolCallId) {
      return [];
    }
    return [createNormalizedMessage({
      ...base,
      id: toolCallId,
      kind: 'tool_use',
      toolId: toolCallId,
      toolName: readString(update, 'name') ?? undefined,
      toolInput: update.rawInput ?? update.args,
      status: readString(update, 'status') ?? undefined,
    })];
  }

  if (kind === 'tool_call_update') {
    const toolCallId = readString(update, 'toolCallId');
    if (!toolCallId) {
      return [];
    }
    const status = readString(update, 'status');
    const failed = status === 'failed';
    if (status === 'completed' || failed) {
      // The canonical live shape: the output rides in `content`/`isError` at
      // the top level, which is what the client folds onto the matching
      // `tool_use`. Nesting it under `toolResult` (M2 did) leaves the live
      // transcript row with no string to render.
      return [createNormalizedMessage({
        ...base,
        id: toolCallId,
        kind: 'tool_result',
        toolId: toolCallId,
        toolName: readString(update, 'name') ?? undefined,
        content: readToolOutput(update) ?? (failed ? 'Tool call failed' : ''),
        isError: failed,
        status: status ?? undefined,
      })];
    }
    return [createNormalizedMessage({
      ...base,
      id: toolCallId,
      kind: 'tool_use',
      toolId: toolCallId,
      toolName: readString(update, 'name') ?? undefined,
      toolInput: update.rawInput ?? update.args,
      status: status ?? undefined,
    })];
  }

  if (kind === 'usage_update') {
    const used = typeof update.used === 'number' ? update.used : null;
    const size = typeof update.size === 'number' ? update.size : null;
    return [createNormalizedMessage({
      ...base,
      kind: 'status',
      status: 'usage',
      tokens: used ?? undefined,
      context: { used, size },
    })];
  }

  if (kind === 'session_info_update') {
    const title = readString(update, 'title');
    if (!title) {
      return [];
    }
    return [createNormalizedMessage({
      ...base,
      kind: 'status',
      status: 'session_info',
      summary: title,
    })];
  }

  // `available_commands_update`, `current_mode_update` and
  // `config_option_update` describe control state. `available_commands_update`
  // is taken by `readAgyAcpAvailableCommands` before this function is called;
  // the others have no reader yet. None is a transcript row, so none is
  // "dropped" as an unknown kind.
  if (
    kind === 'available_commands_update'
    || kind === 'current_mode_update'
    || kind === 'config_option_update'
  ) {
    return [];
  }

  (options.onDropped ?? (() => {}))(kind || '(missing sessionUpdate)');
  return [];
}

/** The `stream_end` that settles this turn's streamed block. */
export function createAgyAcpStreamEnd(options: AgyAcpNormalizeOptions): NormalizedMessage {
  return createNormalizedMessage({
    provider: PROVIDER,
    // Same app-session addressing as every other frame in this turn.
    sessionId: options.sessionId,
    kind: 'stream_end',
    blockKey: options.blockKey,
    role: 'assistant',
  });
}
