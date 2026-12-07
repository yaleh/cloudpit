import { readObjectRecord } from '@/shared/utils.js';
import type { AnyRecord } from '@/shared/types.js';

/**
 * The measured headless `stream-json` dialect, normalized into typed events.
 *
 * Consumers: `agy-runtime.provider.ts` (the per-run fallback) turns these into
 * the app's `NormalizedMessage` frames. Keeping the parsing here rather than in
 * the runtime makes the dialect testable on its own and keeps the runtime file
 * about process ownership.
 *
 * Measured 2026-12-08 against agy 1.5.25 (one process per turn with
 * `--output-format stream-json`, plus `--conversation <id>` to resume):
 *
 *   · `init` carries `conversation_id` and the model/cwd/permission mode;
 *   · `step_update` carries `step_type` (`user_input` / `system_message` /
 *     `agent_response` / `tool`), `state` (`ACTIVE` / `DONE` / `ERROR`) and,
 *     for agent text, an incremental `text_delta`;
 *   · tool steps carry `tool_name` and `tool_info.parameters`; a completed tool
 *     carries `tool_info.output`, and a permission failure carries
 *     `tool_info.error.{}` with `state: "ERROR"`;
 *   · `result` carries `status`, `response`, `num_turns`, optionally `error`,
 *     and `denied_actions` when the default (non-interactive) permission mode
 *     auto-denied a tool.
 *
 * The last point is load-bearing: a soft denial still reports
 * `result.status: "SUCCESS"` with an empty `response`, so success MUST NOT be
 * read from `status` alone. {@link isAgySoftDenial} is the only reader of that
 * distinction, and the runtime turns it into a visible failure.
 */

/** One turn's provider session facts, read from the headless `init` event. */
export type AgyHeadlessSessionEvent = {
  type: 'session';
  conversationId: string;
  model: string | null;
  cwd: string | null;
  permissionMode: string | null;
};

/** An `agent_response` text fragment. The runtime accumulates per step index. */
export type AgyHeadlessAssistantDeltaEvent = {
  type: 'assistant-delta';
  stepIndex: number;
  text: string;
};

/** Marks the end of one `agent_response` step, so the runtime flushes its text. */
export type AgyHeadlessAssistantDoneEvent = {
  type: 'assistant-done';
  stepIndex: number;
};

/** A tool call the agent started (`step_type: "tool"`, `state: "ACTIVE"`). */
export type AgyHeadlessToolUseEvent = {
  type: 'tool-use';
  stepIndex: number;
  toolName: string;
  toolInput: unknown;
};

/** A tool call that finished or failed (`state: "DONE"` / `state: "ERROR"`). */
export type AgyHeadlessToolResultEvent = {
  type: 'tool-result';
  stepIndex: number;
  toolName: string;
  content: string;
  isError: boolean;
};

/** The terminal `result` event. See {@link isAgySoftDenial}. */
export type AgyHeadlessResultEvent = {
  type: 'result';
  status: 'SUCCESS' | 'ERROR';
  conversationId: string | null;
  response: string;
  error: string | null;
  numTurns: number | null;
  /** Formatted `denied_actions` entries (`"command (Bash)"`); empty when none. */
  deniedActions: string[];
};

/** A line that claimed to be a stream event but could not be read. */
export type AgyHeadlessErrorEvent = { type: 'error'; message: string };

export type AgyHeadlessStreamEvent =
  | AgyHeadlessSessionEvent
  | AgyHeadlessAssistantDeltaEvent
  | AgyHeadlessAssistantDoneEvent
  | AgyHeadlessToolUseEvent
  | AgyHeadlessToolResultEvent
  | AgyHeadlessResultEvent
  | AgyHeadlessErrorEvent;

/** Reads a string field, or null when it is absent or another type. */
function readString(record: AnyRecord, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

/** Reads a finite numeric field, or null. */
function readNumber(record: AnyRecord, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Formats the measured `denied_actions` array.
 *
 * Each measured entry is `{ action: "command", display_name: "Bash" }`; a
 * missing display name still names the action, because the error the user sees
 * must say WHAT was refused.
 */
function readDeniedActions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const actions: string[] = [];
  for (const entry of value) {
    const record = readObjectRecord(entry);
    if (!record) continue;
    const action = readString(record, 'action');
    const displayName = readString(record, 'display_name');
    if (action) {
      actions.push(displayName ? `${action} (${displayName})` : action);
    } else if (displayName) {
      actions.push(displayName);
    }
  }
  return actions;
}

/** Renders a tool's own output as the text a tool-result row shows. */
function readToolOutput(toolInfo: AnyRecord): string {
  const output = toolInfo.output;
  if (typeof output === 'string') return output;
  if (output === undefined || output === null) return '';
  try {
    return JSON.stringify(output);
  } catch {
    return String(output);
  }
}

/** The `init` event: one session's conversation id and launch facts. */
function normalizeInit(record: AnyRecord): AgyHeadlessStreamEvent[] {
  const conversationId = readString(record, 'conversation_id');
  if (!conversationId) {
    return [{ type: 'error', message: 'agy headless init is missing the "conversation_id" field' }];
  }
  const init = readObjectRecord(record.init) ?? {};
  return [{
    type: 'session',
    conversationId,
    model: readString(init, 'model'),
    cwd: readString(init, 'cwd'),
    permissionMode: readString(init, 'permission_mode'),
  }];
}

/** One `step_update` event, split into the shapes the runtime reacts to. */
function normalizeStepUpdate(record: AnyRecord): AgyHeadlessStreamEvent[] {
  const update = readObjectRecord(record.step_update);
  if (!update) {
    return [];
  }
  const stepIndex = readNumber(update, 'step_index') ?? 0;
  const state = readString(update, 'state');
  const stepType = readString(update, 'step_type');

  if (stepType === 'agent_response') {
    const events: AgyHeadlessStreamEvent[] = [];
    const delta = readString(update, 'text_delta');
    // A DONE step can carry the turn's last fragment, so the delta is read on
    // every state and the flush is a separate event.
    if (delta !== null) events.push({ type: 'assistant-delta', stepIndex, text: delta });
    if (state === 'DONE') events.push({ type: 'assistant-done', stepIndex });
    return events;
  }

  if (stepType === 'tool') {
    const toolInfo = readObjectRecord(update.tool_info) ?? {};
    const toolName = readString(update, 'tool_name') ?? readString(toolInfo, 'name') ?? 'tool';
    if (state === 'ACTIVE') {
      return [{
        type: 'tool-use',
        stepIndex,
        toolName,
        toolInput: toolInfo.parameters ?? {},
      }];
    }
    if (state === 'DONE' || state === 'ERROR') {
      const error = readObjectRecord(toolInfo.error);
      const isError = state === 'ERROR' || error !== null;
      return [{
        type: 'tool-result',
        stepIndex,
        toolName,
        content: isError
          ? (readString(error ?? {}, 'message') ?? 'The tool failed.')
          : readToolOutput(toolInfo),
        isError,
      }];
    }
  }

  // `user_input` and `system_message` steps are bookkeeping: the turn's own
  // frames already carry the prompt, and neither has a row to draw.
  return [];
}

/** The terminal `result` event. */
function normalizeResult(record: AnyRecord): AgyHeadlessStreamEvent[] {
  const result = readObjectRecord(record.result);
  if (!result) {
    return [{ type: 'error', message: 'agy headless result is missing the "result" field' }];
  }
  return [{
    type: 'result',
    status: readString(result, 'status') === 'SUCCESS' ? 'SUCCESS' : 'ERROR',
    conversationId: readString(result, 'conversation_id'),
    response: readString(result, 'response') ?? '',
    error: readString(result, 'error'),
    numTurns: readNumber(result, 'num_turns'),
    deniedActions: readDeniedActions(result.denied_actions),
  }];
}

/** Dispatches one already-parsed stream event. */
export function normalizeAgyHeadlessEvent(raw: unknown): AgyHeadlessStreamEvent[] {
  const record = readObjectRecord(raw);
  if (!record) {
    return [];
  }
  const eventName = readString(record, 'event');
  if (!eventName) {
    return [{ type: 'error', message: 'agy headless event is missing the "event" field' }];
  }
  if (eventName === 'init') return normalizeInit(record);
  if (eventName === 'step_update') return normalizeStepUpdate(record);
  if (eventName === 'result') return normalizeResult(record);
  // Unknown events are ignored, not failed: the measured CLI adds event types
  // over time and a turn must not fail because one is unrecognized.
  return [];
}

/**
 * Parses one NDJSON stdout line.
 *
 * A non-JSON line yields no events: stderr is where the CLI says why, and a
 * turn that never produced a `result` is failed by the runtime's close handler
 * rather than by treating display noise as protocol.
 */
export function normalizeAgyHeadlessLine(line: string): AgyHeadlessStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  return normalizeAgyHeadlessEvent(parsed);
}

/**
 * Whether a `result` is the default mode's SOFT DENIAL rather than a real answer.
 *
 * Measured 2026-12-08 on agy 1.5.25: asking for a `run_command` turn with no
 * `--dangerously-skip-permissions` produced `status: "SUCCESS"`,
 * `response: ""`, `denied_actions: [{ action: "command", display_name: "Bash" }]`
 * and a `tool` step in `state: "ERROR"`. The CLI exits 0, so nothing in the
 * process outcome says the turn failed — only this field does. A writer that
 * read success from `status` alone would show an empty, "successful" answer.
 */
export function isAgySoftDenial(result: AgyHeadlessResultEvent): boolean {
  return result.status === 'SUCCESS' && result.deniedActions.length > 0;
}
