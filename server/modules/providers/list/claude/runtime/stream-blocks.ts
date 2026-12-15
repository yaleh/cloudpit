import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';

/**
 * Transforms SDK messages to WebSocket format expected by frontend
 * @param {Object} sdkMessage - SDK message object
 * @returns {Object} Transformed message ready for WebSocket
 */
export function transformMessage(sdkMessage: AnyRecord): AnyRecord {
  // Extract parent_tool_use_id for subagent tool grouping
  if (sdkMessage.parent_tool_use_id) {
    return {
      ...sdkMessage,
      parentToolUseId: sdkMessage.parent_tool_use_id
    };
  }
  return sdkMessage;
}

/**
 * True for the user bubble the SDK echoes for a subagent's own prompt.
 *
 * Subagent traffic carries `parent_tool_use_id`, so this echo lands in the main
 * thread and stacks a second copy of the prompt right below the Agent tool card
 * that already displays it. It also disappears on reload, because the transcript
 * keeps that turn in the subagent's sidechain rather than the session file.
 * @param {Object} message - Normalized message about to be sent to the client
 * @returns {boolean}
 */
export function isSubagentPromptEcho(message: AnyRecord): boolean {
  return Boolean(message?.parentToolUseId) && message.role === 'user' && message.kind === 'text';
}

/**
 * Per-writer bookkeeping for the block a live stream is currently inside.
 *
 * The live frames of one assistant message carry no identity that connects them
 * to the transcript row they settle into: a `stream_delta` is keyed only by the
 * SDK's random frame id, and the settled block-level `assistant` record names no
 * index at all. The join key is assembled here — `<message.id>:<index>` — out of
 * the Anthropic streaming envelope the normalizer throws away:
 * `message_start` names the message id, `content_block_start` names the index of
 * the block being opened, `content_block_stop` closes it, and `message_stop` ends
 * the message.
 *
 * Keyed by the *writer*, not stored on the provider, because
 * `forwardNormalizedFrames` is the one exit the per-run and resident paths share
 * and the writer is the only handle both reach that also bounds the state's
 * lifetime. Keeping it off `ClaudeSessionsProvider` is required, not stylistic:
 * a tracker living there would carry whatever block a concurrent live run
 * happened to have open. (The normalizer does stamp history rows — but
 * statelessly, from the row's own `apiBlockIndex`, so a history read never
 * reads another run's open block.)
 *
 * Scope is `(sessionId, parentToolUseId)`: a subagent's stream events travel with
 * a `parent_tool_use_id`, and one session's frames must never read another's open
 * block.
 */
/** The block one writer's stream is currently inside, under one scope key. */
type OpenStreamBlock = { messageId: string | null; index: number | null };

const streamBlockTrackerState = { byWriter: new WeakMap<ProviderRuntimeWriter, Map<string, OpenStreamBlock>>() };

/** The scope key one session + subagent pair's open block is tracked under. */
function blockScopeKey(sessionId: string | null | undefined, parentToolUseId: string | null | undefined): string {
  return `${sessionId ?? ''}\u0000${parentToolUseId ?? ''}`;
}

/** The open-block tracker for one writer, created on first use. */
function blockTrackerFor(writer: ProviderRuntimeWriter): Map<string, OpenStreamBlock> {
  let tracker = streamBlockTrackerState.byWriter.get(writer);
  if (!tracker) {
    tracker = new Map<string, OpenStreamBlock>();
    streamBlockTrackerState.byWriter.set(writer, tracker);
  }
  return tracker;
}

/** The Anthropic streaming event inside an SDK frame, or null for a settled record. */
function readStreamingEvent(rawMessage: AnyRecord | null | undefined): AnyRecord | null {
  return rawMessage?.type === 'stream_event' ? rawMessage.event : null;
}

/**
 * Folds one SDK frame into a writer's open-block state and returns the
 * `blockKey` the frames it normalizes to should carry, if any.
 *
 * The key is read before the frame's own close takes effect on purpose: the
 * settled `assistant` record that ends a block arrives *before* the
 * `content_block_stop` that closes it (measured against SDK 0.3.165), so the
 * block those frames belong to is still the open one when they are ranked.
 *
 * @param {Object} params
 * @param {Object} params.writer - Run writer the state is scoped to
 * @param {string|null} params.sessionId - Session the event belongs to
 * @param {string|null} params.parentToolUseId - Subagent the event belongs to, when any
 * @param {Object} params.rawMessage - SDK frame, after transformMessage
 * @returns {string|null} `"<message.id>:<index>"`, or null when no block is open
 */
export function trackStreamBlock({ writer, sessionId, parentToolUseId, rawMessage }: {
  writer: ProviderRuntimeWriter | null | undefined;
  sessionId: string | null | undefined;
  parentToolUseId: string | null | undefined;
  rawMessage: AnyRecord | null | undefined;
}): string | null {
  // The tracker is keyed by the writer, so a caller with no writer (a headless
  // replay, say) simply gets no key rather than a shared global one.
  if (!writer || (typeof writer !== 'object' && typeof writer !== 'function')) {
    return null;
  }

  const tracker = blockTrackerFor(writer);
  const scopeKey = blockScopeKey(sessionId, parentToolUseId);
  const open = tracker.get(scopeKey) || null;
  const keyFor = (index: unknown) => (
    open && typeof open.messageId === 'string' && Number.isInteger(index)
      ? `${open.messageId}:${index}`
      : null
  );

  const event = readStreamingEvent(rawMessage);

  // A settled record is not a streaming event: only the block-level `assistant`
  // message is a candidate, and it is assigned to whichever block is still open.
  // An `assistant` arriving with nothing open is a record this state knows no
  // block for, so it carries no key rather than inheriting the last one.
  if (!event) {
    return rawMessage?.type === 'assistant' ? keyFor(open?.index) : null;
  }

  switch (event.type) {
    case 'message_start': {
      const messageId = event.message?.id;
      tracker.set(scopeKey, {
        messageId: typeof messageId === 'string' ? messageId : null,
        index: null,
      });
      return null;
    }
    case 'content_block_start': {
      if (open) {
        open.index = Number.isInteger(event.index) ? event.index : null;
      }
      return null;
    }
    case 'content_block_delta':
      return keyFor(open?.index);
    case 'content_block_stop': {
      const key = keyFor(open?.index);
      // Close only after the closing `stream_end` has been ranked with this
      // block's key.
      if (open) {
        open.index = null;
      }
      return key;
    }
    case 'message_stop': {
      // The message is over; drop its entry so a finished conversation leaves
      // nothing behind for the next one — or the next test — to read.
      tracker.delete(scopeKey);
      return null;
    }
    default:
      return null;
  }
}

/**
 * The frame kinds that carry a block's identity: the streaming fragments, the
 * `stream_end` that closes the block, and the settled record the block becomes.
 * Anything else a normalizer may emit for the same event stays unkeyed.
 */
export const BLOCK_KEYED_KINDS: readonly string[] = ['stream_delta', 'stream_end', 'text', 'thinking', 'tool_use'];

/**
 * Counts the sessions/subagents a writer still has an open block tracked for.
 *
 * Exposed for the providers module's tests: "the state does not leak" is a claim
 * about this bookkeeping, and the only way a case can assert it directly is to
 * read the bookkeeping — a tracker that kept every finished message's entry
 * would still hand out correct keys and look green from the wire alone.
 *
 * @param {Object} writer - Run writer whose tracker is inspected
 * @returns {number} Number of live scope entries, zero once every message has stopped
 */
export function countOpenStreamBlocks(writer: ProviderRuntimeWriter): number {
  const tracker = streamBlockTrackerState.byWriter.get(writer);
  return tracker ? tracker.size : 0;
}
