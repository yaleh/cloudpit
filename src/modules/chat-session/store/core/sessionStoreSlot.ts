/**
 * Per-session slot state plus the shared row primitives the row algebra, the
 * history window and the delivery rows all read: the slot's shape and empty
 * construction, the row time read, the row predicates, the resident-pending echo
 * floor, and the retirement of a delivered pending row.
 */

import type { NormalizedMessage } from '@/shared/types';
import { isLiveRowId } from '@/modules/chat-transcript';
import { createOutlineState, type OutlineState } from '@/modules/chat-session/store/core/sessionOutline';
import type { TranscriptSourceAvailabilityLike } from '@/modules/chat-session/store/core/sessionSourceAccess';
import type { TurnInterruptedReading } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';

export type SessionStatus = 'idle' | 'loading' | 'streaming' | 'error';

export type SessionSlot = {
  serverMessages: NormalizedMessage[];
  realtimeMessages: NormalizedMessage[];
  /**
   * The rows this session's pending deliveries draw, keyed by the host's own
   * `deliveryId`.
   *
   * A second, small row list beside `realtimeMessages` rather than part of it:
   * these rows are *derived* from the session's activity snapshot (see
   * `applyDeliveries`), so they are replaced wholesale whenever the snapshot is,
   * while `realtimeMessages` is appended to. Keeping them apart is what lets a
   * snapshot re-state the queue without touching anything this client streamed
   * from the run itself.
   */
  deliveryRows: NormalizedMessage[];
  merged: NormalizedMessage[];
  /**
   * The block a streamed row belongs to, by the id the row ended up carrying.
   * A block's live row starts under a `live:…` id and is handed over to its
   * settled record's own id. The transcript keys by `blockKey`, so the identity
   * must survive that handover and the later refresh — this map is the record.
   */
  blockKeyByRowId: Map<string, string>;
  /** @internal Cache-invalidation refs for computeMerged */
  _lastServerRef: NormalizedMessage[];
  _lastRealtimeRef: NormalizedMessage[];
  _lastDeliveryRowsRef: NormalizedMessage[];
  /**
   * @internal Serializes history reads for this session so an older-page
   * request calculates its offset after any latest-page refresh completes.
   */  _historyMutationQueue: Promise<void>;
  status: SessionStatus;
  fetchedAt: number;
  total: number;
  hasMore: boolean;
  offset: number;
  /**
   * Absolute 0-based subscript of `serverMessages[0]` in the full normalized
   * history — the same array the tail page and the around read slice. It does
   * not move when a turn is appended, unlike the tail-relative `offset`.
   */
  startIndex: number;
  /** Absolute exclusive end: the subscript just past `serverMessages`'s last row. */
  endIndex: number;
  /**
   * True while the window is pinned to the newest row (`endIndex === total`).
   * Attached, `realtimeMessages` render with the window and every existing
   * action keeps its pre-window behavior. Detached, realtime rows buffer in
   * `realtimeMessages` and `getMessages` returns the window alone.
   */
  attached: boolean;
  /**
   * Absolute index of the message the window is centered on. The cap trims the
   * end farther from it, so the focus the reader jumped to stays loaded.
   */
  anchorIndex: number;
  tokenUsage: unknown;
  /**
   * The history read's marker for a turn cut off mid-tool-call, or null. Read
   * from the full transcript with the run's own state as the gate, so it is
   * cleared on a live refresh and set once the turn is over.
   */
  turnInterrupted: TurnInterruptedReading | null;
  /** The last history page's source reading, or `null` before one was reported. */
  sourceAvailability: TranscriptSourceAvailabilityLike | null;
  /**
   * The session's user-turn outline and its readiness. The state machine (idle /
   * loading / ready / not-indexed / error) lives in `sessionOutline.ts`; keeping it
   * here per slot is what lets the rail survive a pane unmount and still know whether
   * an empty answer was authoritative. `outline === null` means "not read yet".
   */
  outlineState: OutlineState;
};

export const EMPTY: NormalizedMessage[] = [];

export function createEmptySlot(): SessionSlot {
  return {
    serverMessages: EMPTY,
    realtimeMessages: EMPTY,
    deliveryRows: EMPTY,
    merged: EMPTY,
    _lastServerRef: EMPTY,
    _lastRealtimeRef: EMPTY,
    _lastDeliveryRowsRef: EMPTY,
    status: 'idle',
    fetchedAt: 0,
    total: 0,
    hasMore: false,
    offset: 0,
    startIndex: 0,
    endIndex: 0,
    attached: true,
    anchorIndex: 0,
    blockKeyByRowId: new Map(),
    // `undefined` means "no page has reported usage for this session yet", and
    // every consumer distinguishes that from a reported `null`. Initialising it
    // to `null` made the two indistinguishable, so a provider whose history
    // payload carries no usage looked like one reporting zero — and every
    // history refresh overwrote the value fetched from the token-usage
    // endpoint with it.
    tokenUsage: undefined,
    turnInterrupted: null,
    sourceAvailability: null,
    outlineState: createOutlineState(),
    _historyMutationQueue: Promise.resolve(),
  };
}

export function readMessageTime(m: NormalizedMessage): number | null {
  const time = Date.parse(m.timestamp);
  return Number.isFinite(time) ? time : null;
}

/**
 * How far a persisted user row may sit *before* a resident pending row's own
 * clock and still be read as the turn that row became.
 *
 * The two timestamps come from different clocks — this client's at send, the
 * transcript's when the process wrote the turn — so a small skew is allowed. The
 * floor is one-sided on purpose: the replacement is the next persisted copy of
 * the message, which the queue may take an unbounded time to produce, but a turn
 * from earlier in the conversation (a second "yes", a repeated "continue") is
 * always *before* the send and must never retire a message the user has just
 * sent by sharing its words.
 */
export const RESIDENT_PENDING_ECHO_FLOOR_SKEW_MS = 10_000;

/**
 * Whether a realtime row is the resident pending row this client minted for a
 * busy send — the user's message the composer wrote when it handed text to a
 * process that was already in a turn (see `addResidentPending`).
 *
 * The live id is the mark: a `command_lifecycle` row the dialect serves back over
 * REST is the process's account of a command, not this client's own row, and it
 * is filtered out of the transcript before this runs.
 */
export function isResidentPendingRow(message: NormalizedMessage): boolean {
  return message.kind === 'command_lifecycle' && isLiveRowId(message.id);
}

/**
 * Whether a realtime row is this client's optimistic echo of a turn it just sent
 * (the `local_…` id `chatMessageToNormalized` mints).
 *
 * A send the process was NOT busy for mints one of these before the host says
 * anything about it. A busy send does not: it draws the host's delivery row
 * instead (see `addResidentPending`). That is what makes this row the mark of
 * "the page already shows this message", which the delivery suppression below
 * keys on.
 */
export function isOptimisticUserTurnRow(message: NormalizedMessage): boolean {
  return message.kind === 'text'
    && message.role === 'user'
    && typeof message.id === 'string'
    && message.id.startsWith('local_');
}

/**
 * Whether a realtime row is one the activity snapshot drew for a delivery.
 *
 * The `deliveryId` half separates it from the legacy pending row the composer
 * minted itself (`addResidentPending`), which carries no delivery id — that row
 * is a busy send's only representative and must never be dropped by the rule
 * below.
 */
export function isDeliverySnapshotRow(message: NormalizedMessage): boolean {
  return message.kind === 'command_lifecycle'
    && isLiveRowId(message.id)
    && typeof message.deliveryId === 'string';
}

/**
 * Whether a row is the persisted copy of a user's turn — the shape a resident
 * pending row is waiting to be replaced by.
 *
 * Only rows the server wrote qualify: a `local_` echo this client minted and a
 * `live:` row it streams both name a message nothing has persisted, so neither
 * can stand for the turn the pending row will become.
 */
export function isPersistedUserTurnRow(message: NormalizedMessage): boolean {
  return message.kind === 'text'
    && message.role === 'user'
    && typeof message.id === 'string'
    && !message.id.startsWith('local_')
    && !isLiveRowId(message.id);
}

/**
 * Drops a resident pending row once the turn it stands for is on screen.
 *
 * A message sent to a busy process enters the record as this client's own
 * `command_lifecycle` live row, carrying the user's text. The host's `started`
 * is not the moment that row stops being needed: it says the process dequeued
 * the command into a turn, while the turn's own user row reaches this client
 * asynchronously — over the socket or on the next history read — after that. A
 * row retired on `started` would empty the message before its replacement
 * existed, which is exactly the disappearance this fixes.
 *
 * So the key is the one the voice side uses for a delivered caption: the
 * replacement is *visible*. A persisted user row whose text the pending text
 * *prefixes* (capped delivery; MCP sends have no `local_` row), clock not
 * before the send, retires it one-to-one; an older same-prefix turn cannot.
 */
export function retireDeliveredResidentPending(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] {
  if (!realtimeMessages.some(isResidentPendingRow)) {
    return realtimeMessages;
  }

  const echoCandidates = [...serverMessages, ...realtimeMessages].filter(isPersistedUserTurnRow);
  if (echoCandidates.length === 0) {
    return realtimeMessages;
  }

  const claimed = new Set<NormalizedMessage>();
  return realtimeMessages.filter((message) => {
    if (!isResidentPendingRow(message)) {
      return true;
    }

    const text = (message.content || '').trim();
    const pendingTime = readMessageTime(message);
    if (!text || pendingTime === null) {
      return true;
    }

    const echo = echoCandidates.find((candidate) => {
      if (claimed.has(candidate) || !(candidate.content || '').trim().startsWith(text)) {
        return false;
      }
      const echoTime = readMessageTime(candidate);
      return echoTime !== null && echoTime >= pendingTime - RESIDENT_PENDING_ECHO_FLOOR_SKEW_MS;
    });

    if (!echo) {
      return true;
    }

    claimed.add(echo);
    return false;
  });
}
