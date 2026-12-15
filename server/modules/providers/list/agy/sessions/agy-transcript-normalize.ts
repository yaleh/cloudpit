import { agyThoughtBlockKey } from '@/modules/providers/list/agy/acp/agy-acp-normalize.js';
import {
  isAgyTranscriptRow,
  readAgyInboundMessage,
  readAgyTranscriptMessage,
  readAgyTranscriptThinking,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.js';
import type { AnyRecord, NormalizedMessage } from '@/shared/types.js';
import { createNormalizedMessage, readObjectRecord } from '@/shared/utils.js';

/**
 * How one agy transcript row becomes normalized transcript rows.
 *
 * This is the row *vocabulary*: it answers for a single row and knows nothing
 * about the file around it. `agy-transcript-reader.ts` walks
 * `transcript_full.jsonl` and pairs a tool's output with its call; both it and
 * the provider's single-row `normalizeMessage` come through
 * `normalizeAgyTranscriptRow`, so one turn cannot change shape depending on
 * which path served it.
 */

const PROVIDER = 'agy';

/** The row-local facts every reader passes in: which step, when, for whom. */
export type AgyRowContext = {
  sessionId: string | null;
  stepIndex: number;
  timestamp: string;
  /**
   * This row's block identity, when the caller knows the turn it belongs to.
   *
   * The whole-file reader supplies `<turn>-<segment>` (see
   * `agy-transcript-reader.ts`); the single-row `normalizeMessage` path never
   * does. A persisted assistant row that carries the key is addressable by its
   * turn the same way a live row is (`turnEchoMembership` reads the turn half),
   * so a page only ever read from history no longer needs a live copy to name
   * its turns.
   */
  blockKey?: string;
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
 * One `PLANNER_RESPONSE` step's thought, as a transcript row, or null.
 *
 * Emitted BEFORE the step's text/tool rows and stamped with the step's own
 * instant. Both halves matter: history is sorted by timestamp, so a second
 * clock (the live path stamps with the client's) would draw the thought after
 * the answer it explains.
 */
function createThinkingMessage(row: AnyRecord, context: AgyRowContext): NormalizedMessage | null {
  const thinking = readAgyTranscriptThinking(row);
  if (!thinking) {
    return null;
  }

  return createNormalizedMessage({
    id: `agy-thinking-${context.stepIndex}`,
    sessionId: context.sessionId,
    timestamp: thinking.timestamp ?? context.timestamp,
    provider: PROVIDER,
    kind: 'thinking',
    role: 'assistant',
    content: thinking.text,
    ...(context.blockKey ? { blockKey: agyThoughtBlockKey(context.blockKey) } : {}),
  });
}

/**
 * The rows one transcript row produces, independent of any neighbouring row.
 *
 * `GENERIC` answers nothing here even though it carries text: its output only
 * means something paired with the call before it, and that pairing is the file
 * reader's job. A caller that does not pair must not draw stdout as prose.
 *
 * Consumed by the provider's `normalizeMessage` and by the file reader.
 */
export function normalizeAgyTranscriptRow(
  row: unknown,
  context: AgyRowContext,
): NormalizedMessage[] {
  const record = readObjectRecord(row);
  if (!record || !isAgyTranscriptRow(record)) {
    return [];
  }

  const { sessionId, stepIndex, timestamp } = context;

  // A message delivered INTO the session is the person's transcript row too:
  // the sender's words arrived in this conversation. It carries its `origin`
  // so the transcript can say who sent it rather than pass it off as typing,
  // and its instant is the envelope's delivery time — not `context.timestamp`,
  // which is the row's own `created_at` and can trail the delivery.
  if (record.type === 'SYSTEM_MESSAGE') {
    const inbound = readAgyInboundMessage(record);
    return inbound
      ? [createNormalizedMessage({
          id: `agy-user-${stepIndex}`,
          sessionId,
          timestamp: inbound.timestamp,
          provider: PROVIDER,
          kind: 'text',
          role: 'user',
          content: inbound.text,
          origin: inbound.origin,
        })]
      : [];
  }

  if (record.type === 'USER_INPUT') {
    const prose = readAgyTranscriptMessage(record);
    return prose
      ? [createNormalizedMessage({
          id: `agy-user-${stepIndex}`,
          sessionId,
          timestamp: prose.timestamp ?? timestamp,
          provider: PROVIDER,
          kind: 'text',
          role: 'user',
          content: prose.text,
        })]
      : [];
  }

  if (record.type !== 'PLANNER_RESPONSE') {
    return [];
  }

  const normalized: NormalizedMessage[] = [];
  const thought = createThinkingMessage(record, context);
  if (thought) {
    normalized.push(thought);
  }

  // The step's prose comes BEFORE its tool rows, even when the step carries
  // both. A `PLANNER_RESPONSE` that says something and then acts is two rows,
  // and the reader must draw them in the order the live stream did: the driver
  // closes a text segment when a tool frame arrives, so the streamed row for
  // this prose settles before the call's row. Emitting only `tool_use` here (the
  // old shape) silently dropped the sentence a reader watched stream in.
  const prose = readAgyTranscriptMessage(record);
  if (prose) {
    normalized.push(createNormalizedMessage({
      id: `agy-assistant-${stepIndex}`,
      sessionId,
      timestamp: prose.timestamp ?? timestamp,
      provider: PROVIDER,
      kind: 'text',
      role: 'assistant',
      content: prose.text,
      ...(context.blockKey ? { blockKey: context.blockKey } : {}),
    }));
  }

  const toolCalls = readToolCalls(record);
  for (const [index, toolCall] of toolCalls.entries()) {
    const toolId = `agy-tool-${stepIndex}-${index}`;
    normalized.push(createNormalizedMessage({
      id: toolId,
      sessionId,
      timestamp,
      provider: PROVIDER,
      kind: 'tool_use',
      toolName: toolCall.name,
      toolInput: toolCall.args,
      toolId,
    }));
  }
  return normalized;
}
