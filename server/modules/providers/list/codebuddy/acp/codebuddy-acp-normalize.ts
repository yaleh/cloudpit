import type { NormalizedMessage, ProviderCommand, SubagentInfo } from '@/shared/types.js';
import { createNormalizedMessage, isRecord, type NormalizedMessageInput } from '@/shared/utils.js';
import {
  readAcpAvailableCommands,
  readAcpContentText,
  readAcpToolContent,
} from '@/modules/providers/shared/base/acp-update.js';
import { parseCodebuddyTeammateMessage } from '@/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.js';

/**
 * Translation from CodeBuddy's `session/update` dialect to the app's
 * `NormalizedMessage` vocabulary.
 *
 * The measured 2.190.0 update kinds (proposal §2.4): `agent_message_chunk`,
 * `agent_thought_chunk`, `tool_call`, `tool_call_update`, `usage_update`,
 * `session_info_update`, `available_commands_update`, `current_mode_update`,
 * `config_option_update` and `user_message_chunk`. Content-bearing kinds map
 * to the existing vocabulary; control kinds are consumed by the driver instead
 * of becoming transcript rows.
 *
 * Two measured quirks are handled here:
 *
 *   · `tool_call` arrives TWICE for one `toolCallId` — first a preview with
 *     `kind:"other"` and empty input, then the real kind/title. Both frames are
 *     emitted with `id = toolCallId`, so the client upserts one row instead of
 *     appending a second. `tool_call_update` progresses the same id.
 *   · `user_message_chunk` is normally a history replay. The driver never calls
 *     this mapper for a replay frame; the kind is still mapped so a caller that
 *     only reads the wire can render it if it decides to.
 */

const PROVIDER = 'codebuddy' as const;

/** Separates a turn's thought identity from the key its text block uses. */
const THOUGHT_BLOCK_KEY_SUFFIX = '#thought';

/** One `session/update` body as the agent sends it. */
export type CodebuddyAcpUpdate = {
  sessionUpdate?: string;
  [key: string]: unknown;
};

export type CodebuddyAcpNormalizeOptions = {
  /** The app session id, used when the frame does not name one. */
  sessionId: string;
  /** The provider-native ACP session id, when known. */
  providerSessionId?: string | null;
  /** Identity of this turn's stream block. */
  blockKey: string;
  /**
   * The selected model's context window, when the caller knows it.
   *
   * A `usage_update` normally carries `size` itself; this reading is the
   * declared fallback for a frame that omits it. The model catalog records it
   * as the model entry's `_meta.maxInputTokens`; when neither the frame nor the
   * caller has one, {@link CODEBUDDY_DEFAULT_CONTEXT_WINDOW} is the measured
   * default rather than an invented occupancy.
   */
  contextWindow?: number | null;
  /** Called for an update kind this layer deliberately does not forward. */
  onDropped?: (kind: string) => void;
  /**
   * The team container a forwarded frame belongs to.
   *
   * A member's tool/text/thinking frames are stamped with the `Agent` tool call
   * that spawned it, so the existing live fold groups them under one container
   * instead of drawing them as the lead's own work.
   */
  parentToolUseId?: string | null;
  /** The agent identity to attach when this frame IS the spawning tool call. */
  subagent?: SubagentInfo | null;
};

/** Spreads the turn's parent identity onto one normalized frame. */
function withParent<T extends NormalizedMessageInput>(
  message: T,
  options: CodebuddyAcpNormalizeOptions,
): T {
  return options.parentToolUseId
    ? { ...message, parentToolUseId: options.parentToolUseId }
    : message;
}

/**
 * The measured CodeBuddy context window (proposal §2.4: every 2.190.0
 * `usage_update` frame measured so far reports `size:960000`).
 *
 * Only a fallback for a frame that omits `size`; when the model catalog has
 * recorded the selected model's `_meta.maxInputTokens`, the caller passes it
 * through {@link CodebuddyAcpNormalizeOptions.contextWindow} instead.
 */
export const CODEBUDDY_DEFAULT_CONTEXT_WINDOW = 960_000;

/**
 * The stream key a turn's thought frames share.
 *
 * Disjoint from the text block key by construction, for the same reason the
 * agy adapter's key is: the store selects a text block's row by `blockKey` and
 * refuses to write into a row of another kind, so a thought carrying the text
 * key would swallow the reply body.
 */
export function codebuddyThoughtBlockKey(blockKey: string): string {
  return `${blockKey}${THOUGHT_BLOCK_KEY_SUFFIX}`;
}

/** Reads a non-empty string property without widening the value to `any`. */
function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value ? value : null;
}

/** The `_meta` object of one update, when it has one. */
function readMeta(update: Record<string, unknown>): Record<string, unknown> | null {
  return isRecord(update._meta) ? (update._meta as Record<string, unknown>) : null;
}

/**
 * The `historyReplay` bracket marker, or null when the frame carries none.
 *
 * Measured ordering (proposal §2.7): `start` (with `historyReplayTotalItems`) →
 * title → replayed user/agent/thought chunks → `end`. This pair is the ONLY
 * reliable way to separate replay from a new turn.
 */
export type CodebuddyHistoryReplayMarker =
  | { kind: 'start'; totalItems: number | null }
  | { kind: 'end' };

export function readCodebuddyHistoryReplay(
  update: CodebuddyAcpUpdate,
): CodebuddyHistoryReplayMarker | null {
  const meta = readMeta(update);
  if (!meta) {
    return null;
  }
  const marker = meta['codebuddy.ai/historyReplay'];
  if (marker === 'start') {
    const total = meta['codebuddy.ai/historyReplayTotalItems'];
    return { kind: 'start', totalItems: typeof total === 'number' ? total : null };
  }
  if (marker === 'end') {
    return { kind: 'end' };
  }
  return null;
}

/**
 * Whether this frame says it is history rather than live output.
 *
 * The live-turn echo measured in probe16 carries
 * `_meta["codebuddy.ai"].mode === "history"`; a `session/load` replay uses the
 * same marker. Either way the user's own input must not be rendered a second
 * time (the app already recorded it when the turn was sent).
 */
export function isCodebuddyHistoryFrame(update: CodebuddyAcpUpdate): boolean {
  const meta = readMeta(update);
  if (!meta) {
    return false;
  }
  const inner = isRecord(meta['codebuddy.ai']) ? (meta['codebuddy.ai'] as Record<string, unknown>) : null;
  return inner?.mode === 'history';
}

/** The output a completed tool call produced, whichever measured shape carried it. */
function readToolOutput(update: Record<string, unknown>): string | null {
  const rawOutput = isRecord(update.rawOutput) ? update.rawOutput : null;
  const output = rawOutput ? readString(rawOutput, 'text') : null;
  return output ?? readAcpToolContent(update.content);
}

/** The agent's own name for the tool, from the measured `_meta` or a plain field. */
function readToolName(update: Record<string, unknown>): string | undefined {
  const meta = readMeta(update);
  const metaName = meta ? readString(meta, 'codebuddy.ai/toolName') : null;
  return metaName ?? readString(update, 'name') ?? undefined;
}

/**
 * Reads the slash commands an ACP `available_commands_update` advertises.
 *
 * The frame arrives right after `session/new`, before any turn exists, so it
 * cannot ride the transcript normalization: the driver reads it from its
 * `onUpdate` handler before the active-turn guard. `null` means "not that
 * frame"; an empty array means the frame carried no usable entries.
 */
export function readCodebuddyAvailableCommands(
  update: CodebuddyAcpUpdate,
): ProviderCommand[] | null {
  return readAcpAvailableCommands(update);
}

/**
 * Reads the live permission mode a control-plane update reports.
 *
 * Two measured 2.190.0 frames can carry it (§2.4): `current_mode_update` names
 * the new mode directly (`{currentModeId}`), and `config_option_update` repeats
 * the `session/new` `configOptions` array whose mode option carries the current
 * value. `session/set_mode` itself is answered with `{}`, so these frames — not
 * the verb's reply — are the authority on which mode the ACP session really
 * holds; the same reading is what a mismatch warning is derived from.
 *
 * `null` means "this is not a mode frame" (or it carried no usable value), so
 * the driver can call it for every update. Consumed by
 * `codebuddy-host-driver.ts` (recording the live reading) and
 * `codebuddy-model-recording.ts` (confirming a turn's `set_mode`).
 */
export function readCodebuddyAcpCurrentMode(update: CodebuddyAcpUpdate): string | null {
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
 * The live-mode frame the client's mismatch warning reads.
 *
 * Shape-identical to agy's `createAgyPermissionModeFrame`: a `status` control
 * frame (never a transcript row) carrying both halves of the identity — the ACP
 * id and the app's word for it — so the page can compare the runtime's mode
 * with the one it displays and explain a disagreement instead of silently
 * showing the recorded mode. CodeBuddy uses one vocabulary for both fields, but
 * the two fields stay separate to match the shared frame shape.
 *
 * Emitted by `codebuddy-host-driver.ts` when an unsolicited readback changes the
 * live reading, and by `codebuddy-model-recording.ts` when a turn's requested
 * mode was not the one the runtime confirmed.
 */
export function createCodebuddyPermissionModeFrame(options: {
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

/** One model id a `session/new` / `session/load` reply advertises. */
export type CodebuddyAdvertisedModel = { id: string; name?: string };

/** What one `session/new` / `session/load` reply said the conversation runs on. */
export type CodebuddySessionSelectionReading = {
  /** The ids `set_model` may be handed, or null when the reply omitted `models`. */
  availableModels: CodebuddyAdvertisedModel[] | null;
  /** The model the reply says is current; the fallback target for an unadvertised id. */
  currentModelId: string | null;
  /** The mode ids the reply advertises, or null when it omitted `modes`. */
  availableModes: string[] | null;
  /** The mode the reply says is current. */
  currentModeId: string | null;
};

/**
 * Reads the selection a session-result reply carries.
 *
 * Both `session/new` and `session/load` answer this shape (the load reply omits
 * only `sessionId`). A missing array answers null (catalog unknown), never `[]`
 * (catalog empty), because the two call for different decisions: an unknown list
 * is not permission to hand `set_model` an id the session never named.
 */
export function readCodebuddySessionSelection(result: unknown): CodebuddySessionSelectionReading {
  const record = isRecord(result) ? result : {};
  const models = isRecord(record.models) ? record.models : null;
  const modes = isRecord(record.modes) ? record.modes : null;

  let availableModels: CodebuddyAdvertisedModel[] | null = null;
  if (Array.isArray(models?.availableModels)) {
    const seen = new Set<string>();
    availableModels = [];
    for (const entry of models.availableModels) {
      if (!isRecord(entry)) continue;
      const id = readString(entry, 'modelId');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = readString(entry, 'name');
      availableModels.push(name ? { id, name } : { id });
    }
  }

  let availableModes: string[] | null = null;
  if (Array.isArray(modes?.availableModes)) {
    const seen = new Set<string>();
    availableModes = [];
    for (const entry of modes.availableModes) {
      if (!isRecord(entry)) continue;
      const id = readString(entry, 'id');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      availableModes.push(id);
    }
  }

  return {
    availableModels,
    currentModelId: models ? readString(models, 'currentModelId') : null,
    availableModes,
    currentModeId: modes ? readString(modes, 'currentModeId') : null,
  };
}

/**
 * The visible warning an unadvertised model rides.
 *
 * A resident turn still runs — on the model the session already holds — so this
 * is a `status` row, not an error: the user sees that their pick was not
 * applied instead of silently running (and billing) on another model.
 */
export function codebuddyModelFallbackFrame(input: {
  sessionId: string;
  requestedModel: string;
  resolvedModel: string;
}): NormalizedMessage {
  return createNormalizedMessage({
    kind: 'status',
    status: 'model_fallback',
    provider: PROVIDER,
    sessionId: input.sessionId,
    content: `Model "${input.requestedModel}" is not advertised by the live CodeBuddy ACP session; using "${input.resolvedModel}".`,
    requestedModel: input.requestedModel,
    resolvedModel: input.resolvedModel,
  });
}

/**
 * The context-window budget a `usage_update` frame reports.
 *
 * Same shape the composer already consumes from Claude/Codex/agy
 * (`text:'token_budget'`, `TokenUsageSummary`), so CodeBuddy adds no client
 * vocabulary of its own.
 *
 * The frame measured from 2.190.0 carries one total (`used`) and no
 * input/output split, so the whole reading is reported under `inputTokens` and
 * `outputTokens` stays 0: the invariant consumers read is
 * `breakdown.input + breakdown.output === used`, and inventing a split the
 * provider never sent would be a fabricated reading.
 *
 * `total` prefers the frame's own `size` — measured per model (`960_000` in
 * every 2.190.0 frame so far), never a constant when the frame says otherwise.
 * Only a frame that omits `size` falls back to the caller's model window
 * (`_meta.maxInputTokens`) and finally to the measured default. The fallback is
 * a declared default, not a measured occupancy, so the ratio it makes is never
 * presented as a complete reading.
 */
function buildCodebuddyTokenBudget(
  used: number,
  size: number | null,
  fallbackContextWindow: number,
): Record<string, unknown> {
  return {
    used,
    total: size !== null && size > 0 ? size : fallbackContextWindow,
    inputTokens: used,
    outputTokens: 0,
    breakdown: {
      input: used,
      output: 0,
    },
  };
}

/**
 * Turns one `session/update` body into zero or more normalized messages.
 *
 * Zero is a real answer: usage/config/phase updates are housekeeping, not
 * transcript rows. `onDropped` names only kinds this layer does not know.
 */
export function normalizeCodebuddyAcpUpdate(
  update: CodebuddyAcpUpdate,
  options: CodebuddyAcpNormalizeOptions,
): NormalizedMessage[] {
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
  // Every frame is addressed by the APP session id: the provider-native ACP id
  // is a detail of this conversation, and addressing transcript rows with it
  // would drop them from the view the client is showing.
  const base = { provider: PROVIDER, sessionId: options.sessionId };

  if (kind === 'agent_message_chunk' || kind === 'user_message_chunk') {
    const text = readAcpContentText(update.content);
    if (!text) {
      return [];
    }
    if (kind === 'user_message_chunk') {
      // A teammate waking the lead writes its message into the lead's inbox as
      // a user chunk. Left as a plain user row it would look typed; the origin
      // marker makes the transcript draw it as a cross-session turn instead.
      const teammate = parseCodebuddyTeammateMessage(text);
      if (teammate) {
        return [createNormalizedMessage(withParent({
          ...base,
          kind: 'text',
          role: 'user',
          content: teammate.content,
          origin: { trigger: 'cross-session', sender: teammate.from },
          teammateFrom: teammate.from,
          ...(teammate.summary ? { teammateSummary: teammate.summary } : {}),
        }, options))];
      }
      return [createNormalizedMessage(withParent(
        { ...base, kind: 'text', role: 'user', content: text },
        options,
      ))];
    }
    return [createNormalizedMessage(withParent({
      ...base,
      kind: 'stream_delta',
      blockKey: options.blockKey,
      role: 'assistant',
      content: text,
    }, options))];
  }

  if (kind === 'agent_thought_chunk') {
    const text = readAcpContentText(update.content);
    if (!text) {
      return [];
    }
    return [createNormalizedMessage(withParent({
      ...base,
      kind: 'thinking',
      blockKey: codebuddyThoughtBlockKey(options.blockKey),
      role: 'assistant',
      content: text,
    }, options))];
  }

  if (kind === 'tool_call') {
    const toolCallId = readString(update, 'toolCallId');
    if (!toolCallId) {
      return [];
    }
    // The second frame for the same id lands here too; `id = toolCallId` makes
    // the client update that row rather than append a second one. Later fields
    // win because the frames arrive in measured order (preview → real kind).
    //
    // The frame's `status` is deliberately NOT carried onto the row. CodeBuddy
    // never updates it: the opening frame says `in_progress` and the tool's
    // END arrives as a separate terminal `tool_call_update`/result. A projected
    // lifecycle would therefore pin the row Running even after its result
    // arrived (the field bug), and the row's own result is the authoritative
    // reading — the same one a history read derives.
    return [createNormalizedMessage(withParent({
      ...base,
      id: toolCallId,
      kind: 'tool_use',
      toolId: toolCallId,
      toolName: readToolName(update),
      toolInput: update.rawInput ?? update.input ?? update.args,
      // Only the spawning `Agent` call carries the identity; a member's own
      // tool call is stamped with its parent instead.
      ...(options.subagent ? { subagent: options.subagent } : {}),
    }, options))];
  }

  if (kind === 'tool_call_update') {
    const toolCallId = readString(update, 'toolCallId');
    if (!toolCallId) {
      return [];
    }
    const status = readString(update, 'status');
    // A terminal update is the tool's own account of how it ended. `failed` is
    // the measured ACP spelling; `error` and `cancelled` are the two other
    // terminal spellings an agent may use, and each owes a failed result row
    // rather than another `tool_use` (which would leave the row Running).
    const failed = status === 'failed' || status === 'error';
    const cancelled = status === 'cancelled' || status === 'canceled';
    if (status === 'completed' || failed || cancelled) {
      return [createNormalizedMessage(withParent({
        ...base,
        id: toolCallId,
        kind: 'tool_result',
        toolId: toolCallId,
        toolName: readToolName(update),
        content: readToolOutput(update)
          ?? (cancelled ? 'Tool call cancelled' : failed ? 'Tool call failed' : ''),
        isError: failed || cancelled,
        status: status ?? undefined,
      }, options))];
    }
    return [createNormalizedMessage(withParent({
      ...base,
      id: toolCallId,
      kind: 'tool_use',
      toolId: toolCallId,
      toolName: readToolName(update),
      toolInput: update.rawInput ?? update.input ?? update.args,
      // Same reasoning as the `tool_call` branch: a non-terminal update is a
      // progress frame, not a lifecycle the row should keep painting.
    }, options))];
  }

  if (kind === 'usage_update') {
    const used = typeof update.used === 'number' ? update.used : null;
    const size = typeof update.size === 'number' ? update.size : null;
    // The existing `status:'usage'` frame stays exactly as it was: this change
    // APPENDS the composer-facing `token_budget` frame, it does not replace the
    // old one.
    const statusFrame = createNormalizedMessage({
      ...base,
      kind: 'status',
      status: 'usage',
      tokens: used ?? undefined,
      context: { used, size },
    });
    // `used === 0` is the "no reading yet" placeholder the server sends once on
    // a session's first turn, before any real `usage_update`. Forwarding it as
    // a budget frame is what made the chip flash 0; dropping it HERE (not by a
    // client-side dedupe) keeps the chip on its previous reading.
    if (used === null || used === 0) {
      return [statusFrame];
    }
    return [
      statusFrame,
      createNormalizedMessage({
        ...base,
        kind: 'status',
        text: 'token_budget',
        tokenBudget: buildCodebuddyTokenBudget(
          used,
          size,
          options.contextWindow ?? CODEBUDDY_DEFAULT_CONTEXT_WINDOW,
        ),
      }),
    ];
  }

  if (kind === 'session_info_update') {
    const title = readString(update, 'title');
    if (!title) {
      // The dominant measured shape: an `agentPhase` heartbeat. Control, not
      // a transcript row.
      return [];
    }
    return [createNormalizedMessage({
      ...base,
      kind: 'status',
      status: 'session_info',
      summary: title,
    })];
  }

  // `available_commands_update` is taken by `readCodebuddyAvailableCommands`
  // before this function is called; `current_mode_update` and
  // `config_option_update` describe control state. None is a transcript row,
  // so none is "dropped" as an unknown kind.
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
export function createCodebuddyAcpStreamEnd(
  options: CodebuddyAcpNormalizeOptions,
): NormalizedMessage {
  return createNormalizedMessage({
    provider: PROVIDER,
    // Same app-session addressing as every other frame in this turn.
    sessionId: options.sessionId,
    kind: 'stream_end',
    blockKey: options.blockKey,
    role: 'assistant',
  });
}

/**
 * The failed result row a rejected permission owes the transcript.
 *
 * Measured (`proposal §2.4`): a user reject ends the turn `cancelled` and the
 * turn AFTER it is also `cancelled` but says `CANCELLED` with a COMPLETE body.
 * The verifiable fact is the DECISION, not the turn's final `stopReason` — a
 * real reject measured in the field came back as `CANCELLED`, so a row keyed on
 * `PERMISSION_DENIED` never appeared and the tool kept Running. The bridge
 * writes this row the moment the reject is settled, keyed by the tool call the
 * request named, so the row cannot depend on which spelling the turn ends with.
 */
export function createCodebuddyDeniedToolResult(input: {
  sessionId: string;
  toolCallId: string | null;
  toolName: string | null;
}): NormalizedMessage {
  const toolName = input.toolName ?? 'unknown';
  return createNormalizedMessage({
    provider: PROVIDER,
    sessionId: input.sessionId,
    ...(input.toolCallId ? { id: input.toolCallId, toolId: input.toolCallId } : {}),
    kind: 'tool_result',
    toolName: input.toolName ?? undefined,
    content: `Permission denied for tool: ${toolName}`,
    isError: true,
  });
}

/**
 * The failed result row the turn-end sweep writes for a tool that never
 * answered — an aborted turn, a dead process, or an agent that simply stopped
 * after opening a call.
 *
 * A tool call with no result is indistinguishable from a live one while the
 * session is running, but once the turn is over it can only mean the call will
 * never return. Writing this row is what stops the spinner and the elapsed
 * timer; the content names the absence rather than inventing an outcome.
 */
export function createCodebuddyUnsettledToolResult(input: {
  sessionId: string;
  toolId: string;
  toolName: string;
}): NormalizedMessage {
  return createNormalizedMessage({
    provider: PROVIDER,
    sessionId: input.sessionId,
    id: input.toolId,
    kind: 'tool_result',
    toolId: input.toolId,
    toolName: input.toolName,
    content: `No result recorded for tool ${input.toolName} before the turn ended.`,
    isError: true,
  });
}
