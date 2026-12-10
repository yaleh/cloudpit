import type { NormalizedMessage, ProviderCommand } from '@/shared/types.js';
import { createNormalizedMessage, isRecord } from '@/shared/utils.js';

import { resolveContextWindow } from '@/modules/providers/services/runtime/launch-spec.service.js';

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
 * The statuses that mean the tool call will produce no further frames.
 *
 * `completed` is the normal end; `failed`, `cancelled` and `error` are the
 * three ways a call ends without a result the caller can use. The ACP server
 * has been measured to send any of them on a `tool_call_update`, and the same
 * terminal value on the `tool_call` frame itself when the call finished before
 * the frame was written. Both shapes must settle the row: a `cancelled`/`error`
 * call left as `tool_use` is the permanent-spinner defect.
 */
function isTerminalToolStatus(status: string | null): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'error';
}

/** Whether a terminal status is a failure (as opposed to a normal completion). */
function isFailedToolStatus(status: string | null): boolean {
  return status === 'failed' || status === 'cancelled' || status === 'error';
}

/** The text a terminal status carries when the frame itself supplied no output. */
function terminalToolStatusText(status: string | null): string {
  if (status === 'cancelled') {
    return 'Tool call cancelled';
  }
  return isFailedToolStatus(status) ? 'Tool call failed' : '';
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
 * Reads the live mode a control-plane update reports.
 *
 * Two measured frames can carry it: `current_mode_update` names the new mode
 * directly (`{currentModeId}`), and `config_option_update` repeats the
 * `session/new` `configOptions` array, whose mode option carries the current
 * value. `null` means "this is not a mode frame" (or it carried no usable
 * value), which is why the driver can call this for every update.
 */
export function readAgyAcpCurrentMode(update: AgyAcpUpdate): string | null {
  if (update.sessionUpdate === 'current_mode_update') {
    return readString(update, 'currentModeId');
  }
  if (update.sessionUpdate !== 'config_option_update') {
    return null;
  }
  const options = Array.isArray(update.configOptions) ? update.configOptions : [];
  for (const entry of options) {
    if (!isRecord(entry)) continue;
    if (entry.id !== 'mode' && entry.category !== 'mode') continue;
    const current = readString(entry, 'currentValue');
    if (current) {
      return current;
    }
  }
  return null;
}

/**
 * The live-mode frame the composer's mismatch warning reads.
 *
 * It is a `status` control frame, not a transcript row: the client compares the
 * runtime's mode with the one its page shows and warns when they differ. Both
 * halves of the identity ride the frame — the ACP id and the app's word for it
 * — so the client never has to know agy's mode vocabulary.
 */
export function createAgyPermissionModeFrame(options: {
  sessionId: string;
  modeId: string;
  permissionMode: string;
}): NormalizedMessage {
  return createNormalizedMessage({
    provider: PROVIDER,
    sessionId: options.sessionId,
    kind: 'status',
    status: 'permission_mode',
    modeId: options.modeId,
    permissionMode: options.permissionMode,
  });
}

/**
 * The context-window budget a `usage_update` frame reports.
 *
 * Same shape the composer already consumes from Claude/Codex (`token_budget`,
 * `TokenUsageSummary`), so agy adds no client vocabulary of its own.
 *
 * `used` is the measured `inputTokens + cachedReadTokens + outputTokens` (the
 * five-way reconciliation in `docs/evidence/agy-token-usage/README.md` §8.1),
 * and it equals the turn's `session/prompt` result `usage.totalTokens`. The
 * frame carries that total but no split, so the whole reading is reported under
 * `inputTokens` and `outputTokens` stays 0: the invariant consumers read is
 * `breakdown.input + breakdown.output === used`, and inventing a split the
 * provider never sent would be a fabricated reading.
 *
 * `total` prefers the frame's own `size` — measured to be per-model
 * (`200_000` for `v4.1flash`/`v4pro`/`gpt-6-sol`, `1_048_576` for the
 * `gemini-4-*` models), never a constant. Only a frame that omits `size` falls
 * back to `resolveContextWindow()`, which is the shared 160_000 default; the
 * fallback is a declared default, not a measured window, so the ratio it makes
 * is never presented as a complete occupancy.
 */
function buildAgyTokenBudget(used: number, size: number | null): Record<string, unknown> {
  const inputTokens = used;
  const outputTokens = 0;
  return {
    used,
    total: size ?? resolveContextWindow(),
    inputTokens,
    outputTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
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
    const status = readString(update, 'status');
    const toolUse = createNormalizedMessage({
      ...base,
      id: toolCallId,
      kind: 'tool_use',
      toolId: toolCallId,
      toolName: readString(update, 'name') ?? undefined,
      toolInput: update.rawInput ?? update.args,
      status: status ?? undefined,
    });
    // The measured single-frame shape: a call that already finished before its
    // `tool_call` frame was written carries the terminal status (and, for a
    // completion, the output) on that frame. Emitting only the `tool_use` row
    // would leave the call with no result forever; the pair is one call and its
    // one result, never a second result from the turn-end sweep.
    if (!isTerminalToolStatus(status)) {
      return [toolUse];
    }
    return [toolUse, createNormalizedMessage({
      ...base,
      id: toolCallId,
      kind: 'tool_result',
      toolId: toolCallId,
      toolName: readString(update, 'name') ?? undefined,
      content: readToolOutput(update) ?? terminalToolStatusText(status),
      isError: isFailedToolStatus(status),
      status: status ?? undefined,
    })];
  }

  if (kind === 'tool_call_update') {
    const toolCallId = readString(update, 'toolCallId');
    if (!toolCallId) {
      return [];
    }
    const status = readString(update, 'status');
    if (isTerminalToolStatus(status)) {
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
        content: readToolOutput(update) ?? terminalToolStatusText(status),
        isError: isFailedToolStatus(status),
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
    // The existing `status:'usage'` frame stays exactly as it was (M2's outward
    // shape, pinned by `agy-resident-acp.test.ts`): this change APPENDS the
    // composer-facing `token_budget` frame, it does not replace the old one.
    const statusFrame = createNormalizedMessage({
      ...base,
      kind: 'status',
      status: 'usage',
      tokens: used ?? undefined,
      context: { used, size },
    });
    // `used === 0` is the "no reading yet" placeholder the server sends once on
    // a session's first turn, ~5ms after `session/prompt` and before any
    // `agent_message_chunk`; the second and third turns never send it, and
    // `session/load` resumes with a real reading. Dropping it HERE (not by a
    // client-side dedupe) is what keeps the chip from flashing 0.
    if (used === null || used === 0) {
      return [statusFrame];
    }
    return [
      statusFrame,
      createNormalizedMessage({
        ...base,
        kind: 'status',
        text: 'token_budget',
        tokenBudget: buildAgyTokenBudget(used, size),
      }),
    ];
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

  // `available_commands_update` and the two mode frames describe control state.
  // `available_commands_update` is taken by `readAgyAcpAvailableCommands` and
  // the mode frames by `readAgyAcpCurrentMode`, both before this function is
  // called. None is a transcript row, so none is "dropped" as an unknown kind.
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

/**
 * The result the driver writes for a call still open when its turn ends.
 *
 * An aborted, timed-out or exited turn can stop after a `tool_call` and before
 * any `tool_call_update`; the agent will never answer that id. The row must
 * still end, so the driver settles it with this frame — an error result, which
 * is the same shape a provider-sent failure takes, so the client needs no new
 * branch. `No result recorded` is the sentence the transcript and the page
 * both show; it says exactly what is true (the tool produced no result) rather
 * than inventing one.
 */
export function createAgyInterruptedToolResult(options: {
  sessionId: string;
  toolId: string;
  toolName?: string;
}): NormalizedMessage {
  return createNormalizedMessage({
    provider: PROVIDER,
    sessionId: options.sessionId,
    id: options.toolId,
    kind: 'tool_result',
    toolId: options.toolId,
    toolName: options.toolName || undefined,
    content: 'No result recorded',
    isError: true,
    status: 'cancelled',
  });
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
