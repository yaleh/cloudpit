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
 * That user-row count is a fallback, not the rule. It assumes every turn opens with a
 * `USER_INPUT` row, and the turns a host opens on its own behalf do not: a background-task
 * completion arrives as a `SYSTEM_MESSAGE` and persists as assistant rows only, so the
 * count-of-user-rows walk borrows the preceding user turn's ordinal and searches ITS range
 * (observed in `fa7c8f24…`: 2 of 22 turns have no user row). The rule is the turn identity
 * the server puts on a live row's block (`<turn><separator><segment>`; the turn half is the
 * same for every block the turn streams) and, for the first refresh that does not yet label
 * the current turn, the rows after the last page row labelled for a DIFFERENT, earlier turn.
 * Both read identity, never wording: two adjacent turns may say exactly the same thing.
 *
 * Getting this wrong is visible rather than theoretical: retiring too little draws the same
 * reply twice, and retiring too much drops a turn that the page never reached (a paged
 * history whose newest rows belong to the previous turn).
 */
import type { NormalizedMessage } from '@/shared/types';
import { epochMsFromIso } from '@/shared/utils';

/** Suffix a live `thinking` block adds to its text block's key (agy names it `#thought`). */
const THOUGHT_BLOCK_SUFFIX = '#thought';

/**
 * The turn a block-keyed row belongs to, read off the key the server assigned it.
 *
 * A block claims one `<turn><separator><segment>` identity: agy names blocks
 * `agy-<session>-<turn>-<segment>` (and a thought `…-<segment>#thought`), Claude
 * names them `<message-id>:<segment>`. The turn half is what every block of one
 * turn shares, so it is the key to scope a reply to. The value is documented as
 * opaque, but this is the one place that needs its two-level shape, and it is the
 * owner of that shape (the driver) that defines it.
 *
 * A key with NO segment half carries no turn identity: `null`, not "its own
 * turn". Opaque block ids exist (codex names a block by its item id alone), and
 * reading each of those as a separate turn would both miss every same-turn row
 * (they never share an id) and degenerate the boundary below — the last row of
 * the page is always "a different turn", so the range would be empty and the
 * user-ordinal fallback that correctly folds an echo for those providers would
 * never be reached. Only a structural `<separator><digits>` suffix is evidence
 * that a key names a turn and a segment within it.
 */
export function turnIdentityOfBlock(blockKey: string | undefined): string | null {
  if (!blockKey) {
    return null;
  }

  const withoutThought = blockKey.endsWith(THOUGHT_BLOCK_SUFFIX)
    ? blockKey.slice(0, -THOUGHT_BLOCK_SUFFIX.length)
    : blockKey;

  const colon = withoutThought.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(withoutThought.slice(colon + 1))) {
    return withoutThought.slice(0, colon);
  }

  const dash = /^(.*)-\d+$/.exec(withoutThought);
  return dash ? dash[1] : null;
}

/** How the turn range below was found — the probe's reading, and the falsification arm's. */
export type ServerTurnRangeBasis = 'block-identity' | 'after-previous-turn' | 'user-ordinal';

export type ServerTurnRange = {
  /** First row of the turn in `serverMessages` (inclusive), or the page length when absent. */
  start: number;
  /** One past the last row of the turn (exclusive). */
  end: number;
  basis: ServerTurnRangeBasis;
};

/**
 * The rows of one turn's blocks, by the turn identity the page rows already carry.
 *
 * Rows of a turn are labelled with its block key either by the provider's own
 * history read (Claude stamps the persisted row from its API block index) or,
 * for a provider that does not, once that turn's own refresh has superseded its
 * live copy (`pruneRealtimeSupersededByServer` hands the key to the surviving
 * row). This is the exact answer when it exists; `null` when the page carries
 * no row of this turn yet.
 */
function serverRowsByBlockIdentity(
  turnIdentity: string,
  serverMessages: NormalizedMessage[],
): { start: number; end: number } | null {
  let first = -1;
  let last = -1;
  for (let index = 0; index < serverMessages.length; index++) {
    if (turnIdentityOfBlock(serverMessages[index].blockKey) !== turnIdentity) {
      continue;
    }
    if (first < 0) {
      first = index;
    }
    last = index;
  }

  return first < 0 ? null : { start: first, end: last + 1 };
}

/**
 * The rows of the current turn on its FIRST refresh, before any of its own rows
 * are labelled: everything after the last page row whose label names a different,
 * earlier turn.
 *
 * This is what makes a turn with no user row its own turn. The earlier turn's
 * rows were labelled when ITS refresh landed, so the boundary between the two is
 * known even though the page has no marker for the host-opened turn. When the
 * page's newest labelled row is the current turn's predecessor's last row, there
 * is nothing of the current turn on the page yet — the returned range is empty,
 * and the caller retires nothing, which is the correct page-not-reached answer.
 *
 * `null` when the page carries no earlier labelled row to anchor on (a page read
 * into a tab that never streamed the earlier turns); the user-ordinal fallback
 * takes over there. The row being located is the turn now streaming, so no LATER
 * turn is on the page and everything past the anchor is this turn's.
 */
function serverRowsAfterPreviousKnownTurn(
  turnIdentity: string,
  serverMessages: NormalizedMessage[],
): { start: number; end: number } | null {
  let anchor = -1;
  for (let index = 0; index < serverMessages.length; index++) {
    const other = turnIdentityOfBlock(serverMessages[index].blockKey);
    if (other !== null && other !== turnIdentity) {
      anchor = index;
    }
  }

  return anchor < 0 ? null : { start: anchor + 1, end: serverMessages.length };
}

/**
 * The server rows of the turn `message` belongs to, or `null` when this page does
 * not carry that turn.
 *
 * Identity first, then the boundary the earlier turn's labels draw, then the old
 * count-of-user-rows walk. The fallback is reached when the live row's key carries
 * no turn identity (an opaque per-block id) and when the page carries no identity
 * at all — `turnIdentityOfBlock` reads only structural `<separator><digits>` keys,
 * so it never mistakes an opaque id for a turn. That keeps unkeyed and
 * opaque-keyed providers (codex / cursor / opencode) exactly where they were; it
 * is not the rule for a turn labellable row.
 */
export function findServerTurnRangeFor(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): ServerTurnRange | null {
  const turnIdentity = turnIdentityOfBlock(message.blockKey);
  if (turnIdentity) {
    const byIdentity = serverRowsByBlockIdentity(turnIdentity, serverMessages);
    if (byIdentity) {
      return { ...byIdentity, basis: 'block-identity' };
    }

    const afterPrevious = serverRowsAfterPreviousKnownTurn(turnIdentity, serverMessages);
    if (afterPrevious) {
      return { ...afterPrevious, basis: 'after-previous-turn' };
    }
  }

  const turnOrdinal = userTurnOrdinalBefore(message, serverMessages, realtimeMessages);
  const turnRange = findServerTurnRangeByOrdinal(serverMessages, turnOrdinal);
  return turnRange === null
    ? null
    : { start: turnRange.start + 1, end: turnRange.end, basis: 'user-ordinal' };
}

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
  const turnRange = findServerTurnRangeFor(message, serverMessages, realtimeMessages);
  return turnRange === null ? null : serverMessages.slice(turnRange.start, turnRange.end);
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
