/**
 * The row algebra: ordering and adjacent-echo dedupe, the merge projection,
 * verbose lifecycle rows filtering, and the thought-segment fold. These are the
 * pure reductions `sessionStore.ts` re-runs whenever a slot's inputs change.
 */

import type { NormalizedMessage } from '@/shared/types';
import { groupThinkingBursts, isLiveRowId } from '@/modules/chat-transcript';
import { removeOptimisticUserEchoes, foldUnkeyedAssistantEchoesAcrossToolRows } from '@/modules/chat-session/utils/session/history/sessionMessageReconciliation';
import { serverHasLiveToolRow } from '@/modules/chat-session/utils/session/liveToolRowUpsert';
import { readMessageTime, retireDeliveredResidentPending } from '@/modules/chat-session/store/sessionStoreSlot';
import { withoutDeliveryRowsRepresentedByOptimisticTurn } from '@/modules/chat-session/store/sessionStoreDelivery';

/**
 * The time a row sorts by, which is its own except for one case.
 *
 * The optimistic echo of an edited message is the row whose clock cannot be
 * trusted against the rows around it. Providers that rewind by branching —
 * Codex has no way to resume a transcript partway, so an edit copies the kept
 * history into a new one — write the copy with the timestamps of the copy. So
 * every turn that survived the cut comes back from the next refresh stamped a
 * moment *after* the replacement was typed, and the message the user just sent
 * jumps to the top of the conversation.
 *
 * A replacement is by definition the newest thing in the conversation, so it
 * is sorted as such instead of by what the clock said when it was typed.
 */
export function readSortTime(message: NormalizedMessage, replacementFloor: number): number {
  const time = readMessageTime(message) ?? 0;
  return message.replacesAnchorId ? Math.max(time, replacementFloor) : time;
}

/**
 * Keeps a `command_lifecycle` row out of the transcript unless this client is
 * the one drawing it.
 *
 * The dialect's lifecycle rows are the process's account of a queued command —
 * `queued`, `started`, `cancelled` — and the artifact keeps them, so they come
 * back over REST with every other row. They are not turns: a transcript that
 * rendered them would show "command started" as a message, and would show the
 * withdrawn command that the user already watched disappear. The one such row
 * the transcript does draw is this client's own live row (see
 * `addResidentPending`), which is the user's message plus the host's state for
 * it — and `isLiveRowId` is exactly the "this client made it" mark, because no
 * server row is ever minted with that id.
 */
export function withoutServedLifecycleRows(messages: NormalizedMessage[]): NormalizedMessage[] {
  const kept = messages.filter(
    (message) => message.kind !== 'command_lifecycle' || isLiveRowId(message.id),
  );
  return kept.length === messages.length ? messages : kept;
}

/**
 * After `finalizeStreaming`, the client holds its own assistant `text` row while
 * the sessions API soon returns the same reply with a different id. Those sit
 * back-to-back in merged order and look like duplicate bubbles until a
 * persisted-tail refresh reconciles realtime. Collapse same-text assistant rows
 * and stream_placeholder → text when content matches.
 *
 * The collapse keeps the client's row of the pair, which is the whole point of
 * doing it here rather than letting the echo replace it — see the comment on the
 * survivor below.
 */
export function dedupeAdjacentAssistantEchoes(merged: NormalizedMessage[]): NormalizedMessage[] {
  const out: NormalizedMessage[] = [];
  for (const m of merged) {
    const prev = out[out.length - 1];
    if (prev) {
      const streamsIntoEcho = prev.kind === 'stream_delta' && m.kind === 'text' && m.role === 'assistant';
      // The same pair with the sides swapped: a persisted echo that already
      // landed, followed by the row still streaming the very segment it echoes.
      // This is the direction merged order actually produces — see the sort in
      // `computeMerged`, where the live row carries the newest flush time and so
      // can only ever come second. Both sides are pinned to the shape that means
      // one reply drawn twice: `m` is a live row (`updateStreaming` is the only
      // minter of `stream_delta`), and `prev` is not, because a live id on the
      // left is a previous turn that settled in place — a different reply that
      // merely reads the same, which must stay a row of its own.
      const echoesIntoStream = prev.kind === 'text'
        && prev.role === 'assistant'
        && m.kind === 'stream_delta'
        && isLiveRowId(m.id)
        && !isLiveRowId(prev.id);
      const echoesSettled = prev.kind === 'text'
        && m.kind === 'text'
        && prev.role === 'assistant'
        && m.role === 'assistant';
      const sameReply = (() => {
        const ps = (prev.content || '').trim();
        return ps.length > 0 && ps === (m.content || '').trim();
      })();
      // Two rows the server named are two blocks, however alike they read: a
      // turn that says the same words twice is two segments, and folding them
      // would silently delete one. Only a row the server did not name (a
      // provider with no block identity, live or persisted) falls back to text
      // equality.
      const sameBlock = !prev.blockKey || !m.blockKey || prev.blockKey === m.blockKey;

      if ((streamsIntoEcho || echoesIntoStream || echoesSettled) && sameReply && sameBlock) {
        // One reply drawn twice: the row this client streamed the turn into,
        // and the server's persisted echo of it. Which of the two survives is
        // not a detail — the transcript keys a row by the store id it carries
        // (`getIntrinsicMessageKey`), so dropping the client's row re-keys that
        // turn, and a re-key is an unmount. The frame the two meet on is the one
        // the turn settles on, where the pane is pinned to the bottom and the
        // freshly inserted row is measured at its `content-visibility` intrinsic
        // height for that frame: the pane's content collapses under the viewport,
        // the browser clamps the offset, and the reader sees the transcript jump.
        // The client's row is therefore the survivor — the echo still supplies
        // its fields, being the persisted record, but not its identity.
        //
        // The block identity rides along with the survivor whatever else it
        // takes from the other side: it is the transcript's key, and a collapse
        // that dropped it would re-key the row on the very refresh this exists
        // to keep the row through.
        const carryingBlockKey = (survivor: NormalizedMessage, source: NormalizedMessage): NormalizedMessage =>
          survivor.blockKey || !source.blockKey ? survivor : { ...survivor, blockKey: source.blockKey };

        if (isLiveRowId(prev.id)) {
          // A row still streaming is not settled by the echo; its own
          // `stream_end` settles it, and settling it here would leave
          // `updateStreaming` with no row to find and a second one to mint.
          out[out.length - 1] = streamsIntoEcho ? prev : carryingBlockKey({ ...m, id: prev.id }, prev);
          continue;
        }
        if (isLiveRowId(m.id)) {
          out[out.length - 1] = carryingBlockKey(m, prev);
          continue;
        }
        if (streamsIntoEcho) {
          out[out.length - 1] = carryingBlockKey(m, prev);
          continue;
        }
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

/**
 * Compute merged messages: server + realtime, deduped by id and adjacent
 * assistant echo (same trimmed text), so finalized stream rows do not stack
 * on top of the persisted copy before realtime is cleared.
 */
export function computeMerged(
  serverSource: NormalizedMessage[],
  realtimeSource: NormalizedMessage[],
  serverWindowStart = 0,
): NormalizedMessage[] {
  const server = withoutServedLifecycleRows(serverSource);
  // Retire a pending row before the branches below, so a realtime list that is
  // nothing but a now-delivered pending row falls through to the server rows
  // instead of short-circuiting on a row that no longer renders.
  //
  // The suppression runs first and applies even while the history is empty: an
  // idle resident send's optimistic row and its delivery row can both arrive
  // before any server page does, and that is exactly the window the duplicate
  // was seen in.
  const realtime = retireDeliveredResidentPending(
    server,
    withoutDeliveryRowsRepresentedByOptimisticTurn(withoutServedLifecycleRows(realtimeSource)),
  );
  if (realtime.length === 0) {
    return groupThinkingBursts(dedupeAdjacentAssistantEchoes(server));
  }
  if (server.length === 0) {
    return groupThinkingBursts(dedupeAdjacentAssistantEchoes(removeOptimisticUserEchoes(server, realtime, serverWindowStart)));
  }

  const serverIds = new Set(server.map((message) => message.id));
  const reconciledRealtime = removeOptimisticUserEchoes(server, realtime, serverWindowStart);
  const extra = reconciledRealtime.filter((message) => {
    if (serverIds.has(message.id)) {
      return false;
    }
    // A live tool row and its persisted copy never share an `id`: the frame's
    // is the provider's tool-call id, the transcript row's is its own. Drop the
    // live copy so one call draws one group across a refresh (see
    // `serverHasLiveToolRow` for the identity both sides agree on).
    return !serverHasLiveToolRow(server, message);
  });

  if (extra.length === 0) {
    return groupThinkingBursts(dedupeAdjacentAssistantEchoes(server));
  }

  // Interleave by timestamp so live rows stay with their turn instead of
  // piling up at the bottom after every refresh. Sorting is stable and the
  // live rows come second, so a replacement that ties with the newest server
  // row still lands after it.
  const newestServerTime = server.reduce(
    (newest, message) => Math.max(newest, readMessageTime(message) ?? 0),
    0,
  );
  return groupThinkingBursts(
    foldUnkeyedAssistantEchoesAcrossToolRows(
      dedupeAdjacentAssistantEchoes(
        [...server, ...extra].sort(
          (a, b) => readSortTime(a, newestServerTime) - readSortTime(b, newestServerTime),
        ),
      ),
    ),
  );
}

/**
 * Whether a row kind ends a thought's accumulation even when the next frame
 * carries the same block key.
 *
 * A turn may think, act, then think again (a tool call between the two
 * segments). Those are two blocks, not one: folding the second into the first
 * would delete the boundary the tool row draws between them. Every other row
 * kind (a body `stream_delta` flush, an optimistic echo) does not end a thought:
 * the frames of one thought are delivered back to back, and a render flush that
 * lands between two of them is not a new thought.
 */
export function breaksThoughtSegment(kind: NormalizedMessage['kind']): boolean {
  return kind === 'tool_use' || kind === 'tool_result';
}

/**
 * The live thought row the given thought frame continues, or -1.
 *
 * Selected by block key, from the end: the newest row minted under the same
 * thought key. A tool row after it starts a new segment; anything else between
 * two frames is a render-side row and does not. The row keeps its own id and
 * timestamp — it is the transcript's React key — and each frame's text is
 * appended onto it, so N frames of one thought are drawn as one block.
 */
export function liveThoughtRowToExtend(
  messages: NormalizedMessage[],
  blockKey: string,
): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.kind !== 'thinking' || message.blockKey !== blockKey) {
      continue;
    }
    for (let later = index + 1; later < messages.length; later++) {
      if (breaksThoughtSegment(messages[later].kind)) {
        return -1;
      }
    }
    return index;
  }
  return -1;
}
