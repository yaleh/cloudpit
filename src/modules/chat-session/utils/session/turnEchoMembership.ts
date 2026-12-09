/**
 * Whether a live row is already carried by the persisted transcript of ITS OWN turn.
 *
 * The question is asked by `useSessionStore` while pruning realtime rows the history read
 * has superseded. Text alone cannot answer it: two turns of one session routinely repeat the
 * same words ("yes", "continue", the same reply to a retried prompt), so a match has to be
 * scoped to the turn the live row belongs to. Membership is therefore read in two steps —
 * how many user turns precede the row in a chronologically merged view, then the server rows
 * between that turn's user row and the next one.
 *
 * Getting this wrong is visible rather than theoretical: retiring too little draws the same
 * reply twice, and retiring too much drops a turn that the page never reached (a paged
 * history whose newest rows belong to the previous turn).
 */
import type { NormalizedMessage } from '@/shared/types';
import { epochMsFromIso } from '@/shared/utils';

/**
 * How many user turns precede `message` when server and realtime rows are merged in time
 * order. This is the turn index the persisted rows are then searched in.
 *
 * The walk stops at the row itself, or at the first candidate stamped after it: rows that
 * arrived later must not inflate the index of a row that is being read now. A row with no
 * parseable timestamp sorts as epoch 0 and therefore keeps its position rather than throwing
 * the merge off.
 */
function userTurnOrdinalBefore(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): number {
  const messageTime = messageTimeOf(message);
  let userCount = 0;

  for (const candidate of [...serverMessages, ...realtimeMessages].sort(byTime)) {
    if (candidate.id === message.id) {
      break;
    }

    const candidateTime = messageTimeOf(candidate);
    if (messageTime !== null && candidateTime !== null && candidateTime > messageTime) {
      break;
    }

    if (isUserText(candidate)) {
      userCount++;
    }
  }

  return Math.max(0, userCount - 1);
}

/**
 * The server rows of one turn: from its user row (exclusive) to the next user row
 * (exclusive), or to the end of the page. `null` when this page does not carry that turn.
 */
function findServerTurnRangeByOrdinal(
  serverMessages: NormalizedMessage[],
  turnOrdinal: number,
): { start: number; end: number } | null {
  let userCount = -1;
  let start = -1;

  for (let index = 0; index < serverMessages.length; index++) {
    if (isUserText(serverMessages[index])) {
      userCount++;
      if (userCount === turnOrdinal) {
        start = index;
        break;
      }
    }
  }

  if (start < 0) {
    return null;
  }

  let end = serverMessages.length;
  for (let index = start + 1; index < serverMessages.length; index++) {
    if (isUserText(serverMessages[index])) {
      end = index;
      break;
    }
  }

  return { start, end };
}

/** The assistant rows a live row's own turn produced, in transcript order. */
function serverRowsOfSameTurn(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] | null {
  const turnOrdinal = userTurnOrdinalBefore(message, serverMessages, realtimeMessages);
  const turnRange = findServerTurnRangeByOrdinal(serverMessages, turnOrdinal);
  return turnRange === null ? null : serverMessages.slice(turnRange.start + 1, turnRange.end);
}

function isUserText(message: NormalizedMessage): boolean {
  return message.kind === 'text' && message.role === 'user';
}

function messageTimeOf(message: NormalizedMessage): number | null {
  return epochMsFromIso(message.timestamp);
}

function byTime(left: NormalizedMessage, right: NormalizedMessage): number {
  return (messageTimeOf(left) ?? 0) - (messageTimeOf(right) ?? 0);
}

/**
 * The persisted row of the SAME turn that already carries this live assistant reply, or null.
 *
 * Text alone cannot answer it: two turns of one session routinely repeat the same words, so
 * the search is scoped to the turn the live row belongs to. The row itself is returned — not
 * just a yes/no — because the caller that retires the live copy needs to hand the block
 * identity to the row that survives it (see `pruneRealtimeSupersededByServer`). A blank
 * reply never matches: an empty assistant row is a stream placeholder, not content.
 */
export function findAssistantTextEchoInSameTurnOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage | null {
  const assistantText = (message.content || '').trim();
  if (!assistantText) {
    return null;
  }

  const rows = serverRowsOfSameTurn(message, serverMessages, realtimeMessages);
  return (rows ?? []).find(
    (serverMessage) =>
      serverMessage.kind === 'text'
      && serverMessage.role === 'assistant'
      && (serverMessage.content || '').trim() === assistantText,
  ) ?? null;
}

/**
 * Whether the persisted transcript already carries this live assistant reply.
 *
 * Used by `useSessionStore` for both the streaming `stream_delta` row and the finalized
 * `text` one: the echo may arrive on the socket before the stream settles, so both kinds ask
 * the same question.
 */
export function isAssistantTextEchoedInSameTurnOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): boolean {
  return findAssistantTextEchoInSameTurnOnServer(message, serverMessages, realtimeMessages) !== null;
}

/**
 * Whether the persisted transcript now carries this live turn's thought.
 *
 * A `thinking` row is minted by the client per `agent_thought_chunk`, while the history read
 * emits the step's own `thinking` immediately before the reply it produced. Both exist at
 * once after a refresh, and because the live row is stamped with the client clock it lands
 * AFTER the body — so the turn drew its thought twice, the second time in the wrong place.
 * Retiring the client's copy here leaves exactly one row, the server's, in the server's
 * order. Membership is read by turn for the same reason as the reply above.
 */
export function isThinkingEchoedInSameTurnOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): boolean {
  const thought = (message.content || '').trim();
  if (!thought) {
    return false;
  }

  const rows = serverRowsOfSameTurn(message, serverMessages, realtimeMessages);
  return (rows ?? []).some(
    (serverMessage) =>
      serverMessage.kind === 'thinking' && (serverMessage.content || '').trim() === thought,
  );
}
