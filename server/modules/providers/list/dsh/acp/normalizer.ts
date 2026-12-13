import type { NormalizedMessage } from '@/shared/types.js';
import { createNormalizedMessage, isRecord } from '@/shared/utils.js';

import type {
  DshPermissionDecidedBy,
  DshPermissionOutcome,
} from './approval-bridge.js';
import type { DshPermissionAction } from './permission-bridge.js';

/**
 * Translation from DSH's `session/update` dialect to the app's
 * `NormalizedMessage` vocabulary, plus the permission-event shape the bridge
 * publishes.
 *
 * The measured update kinds (proposal §3, inferred from the published package
 * because a real prompt turn is not-evaluated):
 *
 *   · `tool_call`         → a `tool_use` row keyed by `toolCallId`;
 *   · `tool_call_update`  → the same row settled as `tool_result` (completed or
 *                           failed), or progressed while still pending;
 *   · `agent_message_chunk` → assistant `stream_delta` on this turn's block;
 *   · `agent_thought_chunk` → a `thinking` row on a sibling block key.
 *
 * Everything else is control state and produces no transcript row.
 *
 * The permission events are separate from the shared approval protocol's own
 * `permission_request`/`permission_resolved` frames: those say "a card was
 * raised and settled", while these carry WHERE the decision came from. A person
 * who rejected (`reject`), a client that was cancelled (`cancel`), and a request
 * nobody answered (`timeout`/`unattended`) are three different facts, and a
 * transcript that showed them identically would hide the person behind a
 * machine state.
 */

/** Separates a turn's thought identity from the key its text block uses. */
const THOUGHT_BLOCK_KEY_SUFFIX = '#thought';

/**
 * Separates the segment a turn streams after its client-side window fired.
 *
 * The original block is settled (`stream_end`) when the timeout reports, so a
 * late delta carrying the SAME key would be discarded by the client as a
 * straggler. The agent's answer is a real second segment, not a straggler, and
 * gets a key of its own so the transcript can draw it.
 */
const LATE_BLOCK_KEY_SUFFIX = '#late';

/** One `session/update` body as the agent sends it. */
export type DshAcpUpdate = {
  sessionUpdate?: string;
  [key: string]: unknown;
};

export type DshAcpNormalizeOptions = {
  /** The app session id every emitted row is addressed by. */
  sessionId: string;
  /** Identity of this turn's stream block. */
  blockKey: string;
  /** Called for an update kind this layer deliberately does not forward. */
  onDropped?: (kind: string) => void;
};

/** The stream key a turn's thought frames share (disjoint from its text block). */
export function dshThoughtBlockKey(blockKey: string): string {
  return `${blockKey}${THOUGHT_BLOCK_KEY_SUFFIX}`;
}

/**
 * The stream key for content the agent produced after the client's window fired.
 *
 * Disjoint from both the original block and its thought block, so the late
 * answer is a transcript row of its own instead of a discarded straggler.
 */
export function dshLateBlockKey(blockKey: string): string {
  return `${blockKey}${LATE_BLOCK_KEY_SUFFIX}`;
}

/** Reads a non-empty string property without widening the value to `any`. */
function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value ? value : null;
}

/** The text inside an ACP content envelope (`{type:'text', text}`). */
function readContentText(value: unknown): string | null {
  if (!isRecord(value)) return null;
  if (value.type === 'text' && typeof value.text === 'string') return value.text;
  return null;
}

/** Flattens a `tool_call_update.content[]` array into readable text. */
function readToolContent(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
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

/** The output a settled tool call produced, whichever shape carried it. */
function readToolOutput(update: Record<string, unknown>): string | null {
  const rawOutput = isRecord(update.rawOutput) ? update.rawOutput : null;
  const output = rawOutput ? readString(rawOutput, 'text') : null;
  return output ?? readToolContent(update.content);
}

/** The agent's own name for the tool, from a plain field. */
function readToolName(update: Record<string, unknown>): string | undefined {
  return readString(update, 'name') ?? readString(update, 'title') ?? undefined;
}

/**
 * Turns one `session/update` body into zero or more normalized messages.
 *
 * Zero is a real answer: control frames are not transcript rows. `onDropped`
 * names only kinds this layer does not know.
 */
export function normalizeDshAcpUpdate(
  update: DshAcpUpdate,
  options: DshAcpNormalizeOptions,
): NormalizedMessage[] {
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
  // Every frame is addressed by the APP session id: the provider-native ACP id
  // is a detail of this conversation, and addressing transcript rows with it
  // would drop them from the view the client is showing.
  const base = { provider: 'dsh' as const, sessionId: options.sessionId };

  if (kind === 'agent_message_chunk') {
    const text = readContentText(update.content);
    if (!text) return [];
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
    if (!text) return [];
    return [createNormalizedMessage({
      ...base,
      kind: 'thinking',
      blockKey: dshThoughtBlockKey(options.blockKey),
      role: 'assistant',
      content: text,
    })];
  }

  if (kind === 'tool_call') {
    const toolCallId = readString(update, 'toolCallId');
    if (!toolCallId) return [];
    return [createNormalizedMessage({
      ...base,
      id: toolCallId,
      kind: 'tool_use',
      toolId: toolCallId,
      toolName: readToolName(update),
      toolInput: update.rawInput ?? update.input ?? update.args,
      status: readString(update, 'status') ?? undefined,
    })];
  }

  if (kind === 'tool_call_update') {
    const toolCallId = readString(update, 'toolCallId');
    if (!toolCallId) return [];
    const status = readString(update, 'status');
    const failed = status === 'failed';
    if (status === 'completed' || failed) {
      return [createNormalizedMessage({
        ...base,
        id: toolCallId,
        kind: 'tool_result',
        toolId: toolCallId,
        toolName: readToolName(update),
        // The body is what the tool produced (or the agent's refusal text). It
        // is kept verbatim: a rejected tool's message is the only explanation
        // the person gets for why the turn did not do what they asked.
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
      toolName: readToolName(update),
      toolInput: update.rawInput ?? update.input ?? update.args,
      status: status ?? undefined,
    })];
  }

  (options.onDropped ?? (() => {}))(kind || '(missing sessionUpdate)');
  return [];
}

/** The `stream_end` that settles this turn's streamed block. */
export function createDshAcpStreamEnd(options: DshAcpNormalizeOptions): NormalizedMessage {
  return createNormalizedMessage({
    provider: 'dsh',
    sessionId: options.sessionId,
    kind: 'stream_end',
    blockKey: options.blockKey,
    role: 'assistant',
  });
}

export type DshPermissionResolvedMessageInput = {
  sessionId: string;
  requestId: string;
  toolCallId: string | null;
  toolName: string;
  action: DshPermissionAction;
  outcome: DshPermissionOutcome;
  decidedBy: DshPermissionDecidedBy;
  optionIds: string[];
  selectedOptionId: string | null;
};

/**
 * The provider event a settled permission owes the client.
 *
 * `permissionOutcome` is the field a consumer branches on: `reject` means a
 * person chose reject-once, `cancel` means the request was withdrawn (turn
 * closed, client aborted), `timeout`/`unattended` mean nobody answered. The
 * ACP reply itself does not separate those, so without this frame the app
 * could only guess.
 */
export function createDshPermissionResolvedMessage(
  input: DshPermissionResolvedMessageInput,
): NormalizedMessage {
  return createNormalizedMessage({
    provider: 'dsh',
    sessionId: input.sessionId,
    kind: 'permission_resolved',
    requestId: input.requestId,
    ...(input.toolCallId ? { toolCallId: input.toolCallId, toolId: input.toolCallId } : {}),
    toolName: input.toolName,
    permissionAction: input.action,
    permissionOutcome: input.outcome,
    decidedBy: input.decidedBy,
    reason: input.decidedBy,
    optionIds: input.optionIds,
    selectedOptionId: input.selectedOptionId,
  });
}
