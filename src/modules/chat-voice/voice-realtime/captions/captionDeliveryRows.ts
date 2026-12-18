/**
 * The delivery-side caption algebra: what a delivery accounts for, which words became a visible
 * message, and how many the person spoke that never reached the screen. Also the carrier row a
 * delivery draws while its real message has not landed.
 */
import type { VoiceRealtimeCaption, VoiceRealtimeDelivery } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';
import type { ChatMessage } from '@/shared/types';
import {
  deliveryIsShown,
  joinCaptionParts,
  messageIsDeliveryRow,
  normalizeForMatch,
} from '@/modules/chat-voice/voice-realtime/captions/captionText';

/**
 * How many utterances the person spoke that never reached the screen, counted at the moment a
 * connection closes (P3). Zero means everything they said is accounted for.
 *
 * TWO KINDS, because a word goes missing two ways. A FINAL caption whose delivery was accepted but
 * whose real message never became visible is the first: nothing on screen carries its words, and
 * `deliveryIsShown` says no delivery has taken it over. A segment that was handed to the relay for
 * transcription and produced no caption at all is the second: it never reached the transcript, so
 * it can only be read as the gap between the segments sent (`segmentsSent`) and the utterances
 * those segments account for (`captions.length`).
 */
export function countUnshownUtterances(
  captions: readonly VoiceRealtimeCaption[],
  deliveries: readonly VoiceRealtimeDelivery[],
  visibleMessages: readonly ChatMessage[],
  segmentsSent = 0,
): number {
  const shown = new Set<string>();
  for (const delivery of deliveries) {
    if (!deliveryIsShown(delivery, visibleMessages)) continue;
    for (const itemId of delivery.itemIds) shown.add(itemId);
  }
  const unshownCaptions = captions.filter((caption) => caption.final && !shown.has(caption.itemId)).length;
  const silentSegments = Math.max(0, segmentsSent - captions.length);
  return unshownCaptions + silentSegments;
}

/**
 * The words the person SPOKE that no delivery ever took over — the backlog a Live Voice session
 * drops when the mode is left — joined the way the proxy joins one spoken thought.
 *
 * A delivery is the proxy's record of one spoken thought it ACCEPTED; an utterance no delivery
 * carries was heard and went nowhere. This is deliberately NOT `countUnshownUtterances`: a caption
 * whose delivery was accepted but whose message is not on screen yet is not a loss — that message
 * is still on its way, so re-typing it into the composer would send it twice. Reading `itemIds`
 * alone, only the utterances NO delivery claims are the backlog. A caption that is not yet final is
 * still being spoken and is left out too.
 *
 * `heldText` is the message the RELAY is still holding. Its words are undelivered by the criterion
 * above but not LOST either — the proxy delivers the hold once on teardown, so offering them back
 * to the composer would send the same words twice. The rule for excluding them is the same
 * attribution rule used everywhere else: a caption whose words the held message CONTAINS is the
 * hold's, not the backlog's.
 */
export function collectUndeliveredUtterances(
  captions: readonly VoiceRealtimeCaption[],
  deliveries: readonly VoiceRealtimeDelivery[],
  heldText = '',
): string {
  const delivered = new Set<string>();
  for (const delivery of deliveries) {
    for (const itemId of delivery.itemIds) delivered.add(itemId);
  }
  const held = normalizeForMatch(heldText);
  return joinCaptionParts(
    captions
      .filter((caption) => caption.final && !delivered.has(caption.itemId))
      .filter((caption) => {
        if (held === '') return true;
        const words = normalizeForMatch(caption.text);
        return words === '' || !held.includes(words);
      })
      .map((caption) => caption.text),
  );
}

/**
 * Marks the real user messages that were SPOKEN.
 *
 * The person's message — what was delivered to Claude — is the row; there is no provisional row of
 * this client's own standing in for it while it is in flight. For each confirmed delivery (oldest
 * first) the first real user message whose words contain the delivered text, stamped no earlier
 * than the delivery (less clock skew) and not already claimed, is returned with
 * `voiceTranscript.heard` set to the words the model relayed it had heard.
 */
export function markDeliveredVoiceMessages(
  messages: readonly ChatMessage[],
  deliveries: ReadonlyArray<{ message: string; at: number; heard: string[]; itemIds: string[] }>,
): ChatMessage[] {
  const marked = [...messages];
  const claimed = new Set<number>();
  for (const delivery of deliveries) {
    const index = marked.findIndex(
      (message, position) => !claimed.has(position) && messageIsDeliveryRow(message, delivery),
    );
    if (index === -1) continue;
    claimed.add(index);
    marked[index] = { ...marked[index]!, voiceTranscript: { heard: delivery.heard } };
  }
  return marked;
}

/** The id prefix `deliveredMessageRows` keys its rows on, read back by `positionOfRow`. */
export const DELIVERED_ROW_PREFIX = 'voice-delivered-';

/**
 * One carrier row per delivery whose real message the transcript has not caught up with.
 *
 * WHAT THIS ROW IS FOR. A delivery is words that REACHED the session, and the row that normally
 * carries them is the real user message the CLI turn writes: `markDeliveredVoiceMessages` marks it.
 * When the session holds the message but has not begun the turn for it — a queued send behind a
 * running turn, a busy session — there is no such row, and then nothing on screen says the words
 * arrived at all.
 *
 * WHICH WORDS. The words of the captions the delivery CLAIMED BY ITEM ID whose text the delivered
 * message actually carries, in spoken order, joined by the proxy's rule. A delivery whose claimed
 * utterances carry none of its words draws no row: this row stands for words the person said, and
 * invents none.
 *
 * WHICH DELIVERIES. Only those `deliveryIsShown` reports as NOT shown, read off the same rule the
 * hook uses to retire a delivery's captions: the moment the real message lands, this row must go
 * with it, or the person reads the same sentence twice.
 */
export function deliveredMessageRows(
  captions: readonly VoiceRealtimeCaption[],
  deliveries: readonly VoiceRealtimeDelivery[],
  visibleMessages: readonly ChatMessage[],
): ChatMessage[] {
  const byItemId = new Map(captions.map((caption) => [caption.itemId, caption]));
  const rows: ChatMessage[] = [];
  for (const delivery of deliveries) {
    if (deliveryIsShown(delivery, visibleMessages)) continue;
    const delivered = normalizeForMatch(delivery.message);
    if (delivered === '') continue;
    const carried: VoiceRealtimeCaption[] = [];
    for (const itemId of delivery.itemIds) {
      const caption = byItemId.get(itemId);
      if (caption === undefined) continue;
      const normalized = normalizeForMatch(caption.text);
      if (normalized === '' || !delivered.includes(normalized)) continue;
      carried.push(caption);
    }
    const first = carried[0];
    if (first === undefined) continue;
    const heard = carried.map((caption) => caption.text.trim());
    const content = joinCaptionParts(heard);
    rows.push({
      type: 'user',
      content,
      displayText: content,
      id: `${DELIVERED_ROW_PREFIX}${first.itemId}`,
      timestamp: first.at,
      voiceTranscript: { heard },
    });
  }
  return rows;
}
