/**
 * Freshness/comparison helpers and the pure row reductions that stand beside
 * them: token-usage equality, the resident pending row builder, the
 * `command_lifecycle` fold, and the pass that prunes realtime rows the server
 * page already owns.
 */

import type { CommandLifecycleState, NormalizedMessage } from '@/shared/types';
import { createLiveRowId, isLiveRowId } from '@/modules/chat-transcript';
import {
  findAssistantTextEchoInSameTurnOnServer,
  isAssistantTextEchoedInSameTurnOnServer,
  isThinkingEchoedInSameTurnOnServer,
} from '@/modules/chat-session/utils/session/history/turnEchoMembership';
import { removeOptimisticUserEchoes } from '@/modules/chat-session/utils/session/history/sessionMessageReconciliation';
import { retireDeliveredResidentPending } from '@/modules/chat-session/store/core/sessionStoreSlot';
import { withBlockKeysCarriedOntoServer } from '@/modules/chat-session/store/session/sessionStoreWindow';
import { blockIdentityOf, type TranscriptMergeTelemetry } from '@/modules/chat-session/store/core/sessionStoreJoin';

// Token usage is JSON response data, so compare its serialized value instead
// of treating each freshly parsed response object as a state change.
export function hasEquivalentTokenUsage(left: unknown, right: unknown): boolean {
  return Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Builds the resident pending row for a busy send.
 *
 * Extracted from {@link addResidentPending} so the row's shape has ONE
 * definition: the pure scenario surface mints the same row to drive the same
 * reduction, and a drift between the two would show up as a scenario that
 * passes while the composer's own row behaves differently.
 *
 * `timestamp` is injectable so a scenario can pin it; production leaves it at
 * the send instant.
 */
export function residentPendingRow(
  sessionId: string,
  text: string,
  timestamp: string = new Date().toISOString(),
): NormalizedMessage {
  return {
    id: createLiveRowId(sessionId),
    sessionId,
    timestamp,
    provider: 'claude',
    // See `addResidentPending`: the uuid is left to the host's first `queued`.
    commandState: 'queued',
    kind: 'command_lifecycle',
    role: 'user',
    content: text,
  } as NormalizedMessage;
}

/**
 * Folds one `command_lifecycle` event into a realtime row list, purely.
 *
 * Extracted from the {@link applyCommandLifecycle} callback so the reduction the
 * transcript depends on is testable without a store: the scenario surface
 * replays a timeline through this same function, and a scenario failure is then
 * a statement about this function rather than about a re-implementation of it.
 * Returns the SAME array reference when the event names no row (the caller's
 * change-guard relies on that), and a new array otherwise.
 */
export function applyCommandLifecycleToRows(
  rows: readonly NormalizedMessage[],
  event: { commandUuid: string; state: CommandLifecycleState },
): NormalizedMessage[] {
  let index = rows.findIndex(
    (row) => row.kind === 'command_lifecycle' && row.commandUuid === event.commandUuid,
  );
  if (index < 0 && event.commandUuid) {
    index = rows.findIndex((row) => row.kind === 'command_lifecycle' && !row.commandUuid);
  }
  if (index < 0) return rows as NormalizedMessage[];

  if (event.state === 'completed') {
    return rows.filter((_row, at) => at !== index);
  }

  const next = [...rows];
  next[index] = {
    ...rows[index],
    // Only the withdrawn state empties the text; `queued` and `started` both
    // keep the message on screen until the turn's own rows replace it.
    content: event.state === 'cancelled' ? '' : rows[index].content,
    commandUuid: event.commandUuid || rows[index].commandUuid,
    commandState: event.state,
  };
  return next;
}

/**
 * After a server refresh, drop only the realtime rows the persisted transcript
 * already owns. Anything not yet on disk (common right after `complete`, while
 * JSONL indexing lags) stays in `realtimeMessages` so the chat pane never
 * flashes the empty "Continue your conversation" state.
 *
 * `blockKeyByRowId` is both read and written here: a realtime row that is about
 * to be dropped is the last place its block's identity exists, so it is
 * recorded before the drop and carried onto the server row that superseded it.
 */
export function pruneRealtimeSupersededByServer(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
  blockKeyByRowId: Map<string, string>,
  serverWindowStart = 0,
  telemetry?: TranscriptMergeTelemetry,
): { serverMessages: NormalizedMessage[]; realtimeMessages: NormalizedMessage[] } {
  for (const message of realtimeMessages) {
    if (message.blockKey && !blockKeyByRowId.has(message.id)) {
      blockKeyByRowId.set(message.id, message.blockKey);
    }
  }

  // A page whose provider stamps block identity (Claude) is labelled when it
  // arrives; a provider without one leaves it unlabelled, and the labels this
  // store already owns are what name a turn. Apply them BEFORE the membership
  // pass decides which turn a live row belongs to — a turn's earlier rows are
  // labelled from ITS refresh, and that label is the boundary the next
  // (host-opened, user-row-less) turn is located against.
  // Applying them only on the way out would hand the pass a page on which the
  // earlier turn is indistinguishable from the one now streaming.
  const labelledServerMessages = withBlockKeysCarriedOntoServer(serverMessages, blockKeyByRowId);

  if (realtimeMessages.length === 0) {
    return { serverMessages: labelledServerMessages, realtimeMessages };
  }

  const serverIds = new Set(labelledServerMessages.map((message) => message.id));
  // The page's own block identities. A live row naming one of these is another
  // state of a block the page owns; the persisted row keeps the reply.
  const serverBlockIdentities = new Set(
    labelledServerMessages
      .map(blockIdentityOf)
      .filter((identity): identity is string => identity !== null),
  );
  const reconciledRealtimeMessages = removeOptimisticUserEchoes(
    labelledServerMessages,
    realtimeMessages,
    serverWindowStart,
  );
  // A server page that now carries the turn a resident pending row stands for
  // reclaims that row here, exactly as it reclaims an optimistic echo above —
  // the message is on disk, so the client's own copy of it is done.
  const deliveredRealtimeMessages = retireDeliveredResidentPending(labelledServerMessages, reconciledRealtimeMessages);

  const nextRealtimeMessages = deliveredRealtimeMessages.filter((message) => {
    if (serverIds.has(message.id)) {
      return false;
    }

    // The reply the page persisted, found by the identity the provider put on
    // the block. This is the rule the merge's own join uses; the text search
    // below is only reached when the persisted side carries no such identity.
    const blockIdentity = blockIdentityOf(message);
    if (blockIdentity !== null && serverBlockIdentities.has(blockIdentity)) {
      if (telemetry) telemetry.keyedIdentityJoins += 1;
      return false;
    }

    if (isLiveRowId(message.id)) {
      // A settled, block-keyed row is different from the unkeyed live row the
      // paragraph below is about. A keyed block publishes no settled record of
      // its own on agy (only `stream_end`), so the persisted page IS the
      // block's record; and the persisted row of a step can sit more than one
      // row away from the live copy (the step's own Think row, or a tool row
      // sharing the step's instant), where the adjacency collapse can never
      // reach them. Keeping the live copy there draws the same prose twice for
      // the rest of the tab's life. Retire it and hand its block identity to
      // the row that supersedes it, so the transcript keys the survivor
      // exactly as it keyed the live row (`getIntrinsicMessageKey` leads with
      // `blockKey`) and the refresh is not a re-key.
      if (message.blockKey && message.kind === 'text' && message.role === 'assistant') {
        const echo = findAssistantTextEchoInSameTurnOnServer(message, labelledServerMessages, realtimeMessages);
        if (echo) {
          blockKeyByRowId.set(echo.id, message.blockKey);
          // The persisted side carried no block identity of its own; the match
          // is the scheduled unkeyed fallback and is counted as such.
          if (telemetry) telemetry.unkeyedTextEqualityJoins += 1;
          return false;
        }
      }
      // Otherwise: the row this client streamed the turn into. It is what the
      // transcript keys that turn by, and the server's echo of the same reply
      // does not supersede it — the two are collapsed into one row, the
      // client's, by `joinTranscriptRows`. Pruning it here would take the
      // turn's identity with it and re-key the row on the refresh.
      return true;
    }

    if (message.kind === 'stream_delta') {
      if (isAssistantTextEchoedInSameTurnOnServer(message, labelledServerMessages, realtimeMessages)) {
        if (telemetry) telemetry.unkeyedTextEqualityJoins += 1;
        return false;
      }
      return true;
    }

    if (message.kind === 'text' && message.role === 'assistant') {
      if (isAssistantTextEchoedInSameTurnOnServer(message, labelledServerMessages, realtimeMessages)) {
        if (telemetry) telemetry.unkeyedTextEqualityJoins += 1;
        return false;
      }
      return true;
    }

    if (message.kind === 'thinking') {
      // The history now owns this thought, drawn at the step's own instant.
      if (isThinkingEchoedInSameTurnOnServer(message, labelledServerMessages, realtimeMessages)) {
        if (telemetry) telemetry.unkeyedTextEqualityJoins += 1;
        return false;
      }
      return true;
    }

    if (message.kind === 'text' && message.role === 'user') {
      return true;
    }

    if (message.kind === 'tool_use' && message.toolId) {
      if (labelledServerMessages.some((serverMessage) => serverMessage.kind === 'tool_use' && serverMessage.toolId === message.toolId)) {
        return false;
      }
    }

    return true;
  });

  return {
    serverMessages: withBlockKeysCarriedOntoServer(labelledServerMessages, blockKeyByRowId),
    realtimeMessages: nextRealtimeMessages,
  };
}

/** True when two derived row lists state the same thing, so the older one can be kept. */
export function sameDeliveryRows(left: readonly NormalizedMessage[], right: readonly NormalizedMessage[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((row, at) => {
    const other = right[at];
    return row.id === other.id
      && row.commandState === other.commandState
      && row.content === other.content
      && row.timestamp === other.timestamp;
  });
}
