/**
 * The row algebra: one identity join, verbose lifecycle rows filtering, and the
 * thought-segment fold. These are the pure reductions `sessionStore.ts` re-runs
 * whenever a slot's inputs change.
 */

import type { NormalizedMessage } from '@/shared/types';
import { groupThinkingBursts, isLiveRowId } from '@/modules/chat-transcript';
import { removeOptimisticUserEchoes } from '@/modules/chat-session/utils/session/history/sessionMessageReconciliation';
import { blockIdentityOf, joinTranscriptRows, rejectDuplicateServerRowIds, type TranscriptMergeTelemetry } from '@/modules/chat-session/store/sessionStoreJoin';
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
 * Compute merged messages: server + realtime reduced by one identity join.
 *
 * A persisted page that names a row twice is reduced first (the later copy is a
 * duplicate id, not a second block). Realtime rows are then retired where the
 * page already owns them — by id, by the provider's block identity, or by the
 * tool call id both sides agree on — and what remains joins the page in time
 * order. `joinTranscriptRows` collapses every state of one named block into one
 * row; text equality survives only as the counted unkeyed fallback.
 *
 * `telemetry` is optional because most call sites are projections that do not
 * read the counts; passing one makes the join report its identity and fallback
 * readings for the caller that does.
 */
export function computeMerged(
  serverSource: NormalizedMessage[],
  realtimeSource: NormalizedMessage[],
  serverWindowStart = 0,
  telemetry?: TranscriptMergeTelemetry,
): NormalizedMessage[] {
  const server = withoutServedLifecycleRows(rejectDuplicateServerRowIds(serverSource, telemetry));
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
    return groupThinkingBursts(joinTranscriptRows(server, telemetry));
  }
  if (server.length === 0) {
    return groupThinkingBursts(joinTranscriptRows(removeOptimisticUserEchoes(server, realtime, serverWindowStart), telemetry));
  }

  const serverIds = new Set(server.map((message) => message.id));
  // The persisted page's own block identities. A live row naming one of these
  // is another state of a block the page owns, however far apart the two sort.
  const serverBlockIdentities = new Set(
    server.map(blockIdentityOf).filter((identity): identity is string => identity !== null),
  );
  const reconciledRealtime = removeOptimisticUserEchoes(server, realtime, serverWindowStart);
  let keyedJoins = 0;
  const extra = reconciledRealtime.filter((message) => {
    if (serverIds.has(message.id)) {
      return false;
    }
    const identity = blockIdentityOf(message);
    if (identity !== null && serverBlockIdentities.has(identity)) {
      keyedJoins += 1;
      return false;
    }
    // A live tool row and its persisted copy never share an `id`: the frame's
    // is the provider's tool-call id, the transcript row's is its own. Drop the
    // live copy so one call draws one group across a refresh (see
    // `serverHasLiveToolRow` for the identity both sides agree on).
    return !serverHasLiveToolRow(server, message);
  });

  if (telemetry) telemetry.keyedIdentityJoins += keyedJoins;

  if (extra.length === 0) {
    return groupThinkingBursts(joinTranscriptRows(server, telemetry));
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
    joinTranscriptRows(
      [...server, ...extra].sort(
        (a, b) => readSortTime(a, newestServerTime) - readSortTime(b, newestServerTime),
      ),
      telemetry,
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
