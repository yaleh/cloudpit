/**
 * Where the HONEST state rows of a Live Voice session go: at the SPOKEN position of the segment
 * each is about, instead of interleaving them with the real rows by time or stacking them at the
 * bottom.
 *
 * THE PLACE A ROW BELONGS IS THE SEGMENT IT IS ABOUT. Both kinds of row carry one key that says so —
 * an honest row its own relay `seq`, and a delivered row the `seq` of the utterances its delivery
 * took over — so the rows can be ordered by what the person actually said, in the order they said
 * it, without either clock being trusted. A connection with no seq information at all keeps the
 * chronological placement (`placeCaptionsChronologically`): every pending row after the whole real
 * transcript. The whole algebra is entered through `voiceTranscriptRows`.
 */
import type {
  VoiceRealtimeCaption,
  VoiceRealtimeDelivery,
} from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';
import type { ChatMessage, VoiceRealtimeSegmentOutcome } from '@/shared/types';
import {
  captionSpokenSeq,
  messageIsDeliveryRow,
  toEpochMs,
} from '@/modules/chat-voice/voice-realtime/captions/captionText';
import {
  deliveredMessageRows,
  DELIVERED_ROW_PREFIX,
  markDeliveredVoiceMessages,
} from '@/modules/chat-voice/voice-realtime/captions/captionDeliveryRows';
import {
  segmentOutcomeRows,
  undeliveredUtteranceRows,
  unrecognizedSegmentRows,
} from '@/modules/chat-voice/voice-realtime/captions/captionStateRows';

/**
 * Places the honest state rows of a Live Voice session AFTER the newest real user row and that
 * turn's reply — the bottom of the conversation — instead of interleaving them with the real rows by
 * time.
 *
 * WHY TIME WAS WRONG. The two row kinds carry two clocks. A voice row is stamped when the BROWSER
 * first saw the segment; a real user row is stamped when the CLI TURN began, later by the server's
 * coalescing window and by however long the CLI queue made the turn wait. The stamps are neither the
 * same quantity nor the same clock, so a row spoken AFTER a real message can be stamped BEFORE it.
 *
 * THE ONE EXCEPTION. When a real row's time cannot be read, where the newest real user row sits is
 * not knowable either, so the rows keep the chronological placement of `placeCaptionsByTime` — an
 * unreadable row must neither pull a pending row ahead of it nor drag one past it.
 *
 * This is now the FALLBACK placement: `voiceTranscriptRows` places rows by the segment they are
 * about whenever they carry one, and comes here only for the rows that carry no segment at all.
 */
export function placeCaptionsChronologically(
  messages: readonly ChatMessage[],
  pendingRows: readonly ChatMessage[],
): ChatMessage[] {
  if (pendingRows.length === 0) {
    return [...messages];
  }
  if (messages.some((message) => toEpochMs(message.timestamp) === null)) {
    return placeCaptionsByTime(messages, pendingRows);
  }
  // Sorted by when each segment began, so several pending rows keep the order the person said them
  // in; every one of them then rides after the whole real transcript, whose tail is the newest real
  // user row and that turn's reply.
  const pending = [...pendingRows].sort((a, b) => (toEpochMs(a.timestamp) ?? 0) - (toEpochMs(b.timestamp) ?? 0));
  return [...messages, ...pending];
}

/**
 * The chronological placement `placeCaptionsChronologically` falls back to when a real row's time
 * cannot be read: a pending row goes immediately before the first real row stamped later than it,
 * one with no later row goes last, and rows whose time cannot be read keep their place and never
 * move a pending row. Module-private — its only caller is the public placement above.
 */
function placeCaptionsByTime(
  messages: readonly ChatMessage[],
  captionRows: readonly ChatMessage[],
): ChatMessage[] {
  const result: ChatMessage[] = [];
  const pending = [...captionRows].sort((a, b) => (toEpochMs(a.timestamp) ?? 0) - (toEpochMs(b.timestamp) ?? 0));
  let next = 0;
  for (const message of messages) {
    const at = toEpochMs(message.timestamp);
    if (at !== null) {
      while (next < pending.length && (toEpochMs(pending[next]!.timestamp) ?? Infinity) < at) {
        result.push(pending[next]!);
        next += 1;
      }
    }
    result.push(message);
  }
  while (next < pending.length) {
    result.push(pending[next]!);
    next += 1;
  }
  return result;
}

/** The id prefix `undeliveredUtteranceRows` keys its rows on, read back by `positionOfRow`. */
const REFUSED_ROW_PREFIX = 'voice-undelivered-';

/**
 * The segment a row was SPOKEN in, or `Infinity` when the row's position in the conversation is not
 * a matter of speech at all — the opening transcript, Claude's replies.
 *
 * A refused-utterance row carries its own utterance's segment; a real delivered row carries the
 * EARLIEST segment among the utterances its delivery took over, because the turn began when the
 * first of them was spoken; an unrecognized row and a graded-outcome row carry the segment they are
 * about. `Infinity` is not "last" — it is "does not anchor", which `voiceTranscriptRows` uses to let
 * those rows keep the transcript's own order.
 */
function positionOfRow(
  row: ChatMessage,
  deliveries: readonly VoiceRealtimeDelivery[],
  seqByItemId: ReadonlyMap<string, number>,
): number {
  if (typeof row.voiceUnrecognizedSeq === 'number') {
    return row.voiceUnrecognizedSeq;
  }
  if (row.voiceSegmentOutcome) {
    return row.voiceSegmentOutcome.seq;
  }
  const id = typeof row.id === 'string' ? row.id : '';
  if (id.startsWith(REFUSED_ROW_PREFIX)) {
    return seqByItemId.get(id.slice(REFUSED_ROW_PREFIX.length)) ?? Number.POSITIVE_INFINITY;
  }
  if (id.startsWith(DELIVERED_ROW_PREFIX)) {
    // A delivered row's carrier stands in for a whole turn, which began with the FIRST utterance the
    // delivery carried — the row is keyed by that utterance's item id.
    return seqByItemId.get(id.slice(DELIVERED_ROW_PREFIX.length)) ?? Number.POSITIVE_INFINITY;
  }
  let earliest = Number.POSITIVE_INFINITY;
  for (const delivery of deliveries) {
    if (!messageIsDeliveryRow(row, delivery)) continue;
    for (const itemId of delivery.itemIds) {
      const seq = seqByItemId.get(itemId);
      if (seq !== undefined && seq < earliest) earliest = seq;
    }
  }
  return earliest;
}

/**
 * The transcript a Live Voice session puts on screen: the real messages (the delivered ones marked
 * as spoken), the segments the proxy REFUSED, the segments that came back with no transcript, the
 * segments the graded ACK reported UNCERTAIN or LOST (AC-367) — ordered by WHAT WAS SAID, in the
 * order it was said.
 *
 * THE ONE ENTRY POINT. Every rule above is a step of this; the pane calls this and nothing else, so
 * the order of the steps cannot drift between the rows that depend on each other (a delivery must be
 * marked before the refused rows are read against the marked rows).
 *
 * A CONNECTION WITH NO SEQ INFORMATION — continuous mode, or a proxy built before the pairing — has
 * no position to place by, and gets the placement this package has always used: the pending rows
 * trail the real transcript, in sorted order, through `placeCaptionsChronologically`, with the
 * unrecognized rows after them (there is nothing for them to be spoken "between").
 */
export function voiceTranscriptRows(input: {
  captions: readonly VoiceRealtimeCaption[];
  deliveries: readonly VoiceRealtimeDelivery[];
  visibleMessages: readonly ChatMessage[];
  undeliveredItemIds?: readonly string[];
  unrecognizedSeqs?: readonly number[];
  segmentOutcomes?: readonly VoiceRealtimeSegmentOutcome[];
}): ChatMessage[] {
  const {
    captions,
    deliveries,
    visibleMessages,
    undeliveredItemIds = [],
    unrecognizedSeqs = [],
    segmentOutcomes = [],
  } = input;

  // The real message is the row that stays: a shown delivery marks the message it became, so a
  // person's spoken words are never carried by a row of this client's own.
  const marked = markDeliveredVoiceMessages(visibleMessages, deliveries);
  // Each refused utterance, silent segment and graded outcome is a line of its own, placed at the
  // segment it is about — and so is a delivery whose real message the session has not shown yet, so
  // the words the session received are not invisible while the turn that will write them is pending.
  const refused = undeliveredUtteranceRows(captions, undeliveredItemIds, marked);
  const unrecognized = unrecognizedSegmentRows(unrecognizedSeqs);
  const graded = segmentOutcomeRows(segmentOutcomes);
  const delivered = deliveredMessageRows(captions, deliveries, visibleMessages);

  const seqByItemId = new Map<string, number>();
  for (const caption of captions) {
    const seq = captionSpokenSeq(caption);
    if (seq !== null && !seqByItemId.has(caption.itemId)) seqByItemId.set(caption.itemId, seq);
  }
  const pending = [...delivered, ...refused, ...unrecognized, ...graded];
  if (!pending.some((row) => Number.isFinite(positionOfRow(row, deliveries, seqByItemId)))) {
    // No row carries a spoken segment: the honest rows trail the real transcript, in order.
    const placed = placeCaptionsChronologically(marked, [...delivered, ...refused]);
    const withUnrecognized = unrecognized.length > 0 ? [...placed, ...unrecognized] : placed;
    return graded.length > 0 ? [...withUnrecognized, ...graded] : withUnrecognized;
  }

  // Walk the real transcript; before a row that was spoken in segment N, flush every pending row
  // spoken before segment N. Rows that anchor nothing are never flushed early and never hold a
  // flushed row back, so a reply keeps its own place and the flushed lines land immediately above
  // the turn they belong to. `index` is the tie-break, so equal positions keep the order built above
  // (refused before unrecognized before graded outcome) rather than an arbitrary one.
  const ordered = pending
    .map((row, index) => ({ row, position: positionOfRow(row, deliveries, seqByItemId), index }))
    .sort((a, b) => (a.position === b.position ? a.index - b.index : a.position - b.position));
  const out: ChatMessage[] = [];
  let next = 0;
  for (const message of marked) {
    const at = positionOfRow(message, deliveries, seqByItemId);
    if (Number.isFinite(at)) {
      while (next < ordered.length && ordered[next]!.position < at) {
        out.push(ordered[next]!.row);
        next += 1;
      }
    }
    out.push(message);
  }
  while (next < ordered.length) {
    out.push(ordered[next]!.row);
    next += 1;
  }
  return out;
}
