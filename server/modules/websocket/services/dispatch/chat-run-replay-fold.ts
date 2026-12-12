import type { NormalizedMessage } from '@/shared/types.js';

/**
 * The tool-call identity a replay frame belongs to, or `null` when the frame is
 * not a `tool_use` lifecycle frame.
 *
 * A provider streams several `tool_use` frames for one call — a preview, then
 * progress updates — and the client renders them by upserting on this identity.
 * Folding therefore keys on `toolId` (the provider's `toolCallId`, minted per
 * call), never on `toolName`: one run routinely issues many different calls to
 * the same tool (`DeferExecuteTool` above all), and folding by name would merge
 * distinct calls into one row. A `tool_use` with no readable id is not foldable
 * and is replayed verbatim.
 */
function readToolUseCallId(event: NormalizedMessage): string | null {
  if (event.kind !== 'tool_use') {
    return null;
  }
  return typeof event.toolId === 'string' && event.toolId.length > 0 ? event.toolId : null;
}

/**
 * Folds a replay window so every tool call's `tool_use` frames collapse to the
 * one final state it settled into.
 *
 * A long tool-heavy turn buffers one `tool_use` per progress update (measured:
 * 19 frames for a single `chatcmpl-tool-…` call), and a mid-stream
 * `chat.subscribe` replays all of them — thousands of frames into a client that
 * only ever wants the last state of each call. Keeping the last `tool_use` per
 * `toolId` is behaviour-preserving for an upsert-by-id client and leaves every
 * other frame (`tool_result` included — the terminal row a tool call must not
 * lose, or it renders Running forever) exactly where it was.
 *
 * Ordering, `seq` and `runId` are untouched: the retained frame is the original
 * object at its original position, so a folded replay is a subsequence of the
 * unfolded one and the client's `lastSeq` high-water mark never moves backwards
 * (the final `tool_use` for a call is its highest-`seq` frame).
 *
 * Only the frames inside the requested replay window are considered: a call
 * whose earlier frames the client already has still replays its latest in-window
 * state, which is the upsert it needs.
 *
 * Consumer: `chat-run-registry.service.ts`'s `replayEvents`, which owns the run
 * event log and the `seq > afterSeq` window this folds.
 */
export function collapseReplayedToolUseFrames(events: NormalizedMessage[]): NormalizedMessage[] {
  const finalToolUseIndexByCallId = new Map<string, number>();
  events.forEach((event, index) => {
    const toolCallId = readToolUseCallId(event);
    if (toolCallId !== null) {
      finalToolUseIndexByCallId.set(toolCallId, index);
    }
  });

  return events.filter((event, index) => {
    const toolCallId = readToolUseCallId(event);
    return toolCallId === null || finalToolUseIndexByCallId.get(toolCallId) === index;
  });
}
