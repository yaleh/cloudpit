/**
 * The text-matching primitives every Live Voice caption row shares: time reading, the ONE
 * normalization used for "does this text carry those words", the proxy's join rule, and the
 * delivery/match predicates built on them.
 *
 * Kept as the zero-outbound leaf of the `captions/` package so the row builders and the placement
 * walk depend downward on it instead of reaching back into each other.
 */
import type { VoiceRealtimeCaption, VoiceRealtimeDelivery } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';
import type { ChatMessage } from '@/shared/types';

export function toEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/**
 * Letters and digits only, lower-cased: what survives punctuation, spacing and case differences.
 *
 * The client's counterpart of the proxy's `normalizeRelayText` (which strips whitespace, punctuation
 * and symbols). It is the ONE normalization every "does this text carry those words" question in the
 * client asks — the delivery's own shown-message match (`deliveryIsShown`, and the
 * `markDeliveredVoiceMessages` mark it drives), the duplicate check `undeliveredUtteranceRows` makes,
 * and the `sent` frame's own attribution (which must reuse it rather than mint a second rule that
 * could drift).
 */
export function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** How far before a caption a real message may be stamped and still be taken as its delivery (clock skew). */
const DELIVERY_SKEW_MS = 30_000;

/**
 * The span the proxy treats as CJK when it joins the pieces of one spoken thought into one message
 * (`voice-realtime-ws-proxy.service.ts`'s `joinParts`), mirrored here so the backlog the composer is
 * handed is assembled by the same rule as the message the person will be shown as having sent.
 */
const CJK = /[　-鿿＀-￯]/;

/**
 * Joins the pieces of one spoken thought the way the proxy does: no space between two CJK pieces,
 * one space between anything else, and a piece with no words at all skipped entirely — it is
 * neither text nor a separator.
 */
export function joinCaptionParts(parts: readonly string[]): string {
  let out = '';
  for (const part of parts) {
    const next = part.trim();
    if (next === '') continue;
    const cjkBoundary = CJK.test(out.slice(-1)) && CJK.test(next.charAt(0));
    out = out === '' ? next : `${out}${cjkBoundary ? '' : ' '}${next}`;
  }
  return out;
}

/**
 * Whether `message` is the real transcript row a delivery's words became.
 *
 * THE ONE MATCHING RULE `deliveryIsShown` and `markDeliveredVoiceMessages` share, so a delivery is
 * judged "already shown" by exactly the rule that later marks the row it became: a real user row
 * carrying text that CONTAINS the delivered words, stamped no earlier than the delivery less clock
 * skew.
 */
export function messageIsDeliveryRow(message: ChatMessage, delivery: VoiceRealtimeDelivery): boolean {
  if (message.type !== 'user' || typeof message.content !== 'string') return false;
  const wanted = normalizeForMatch(delivery.message);
  if (wanted === '') return false;
  const at = toEpochMs(message.timestamp);
  if (at !== null && at < delivery.at - DELIVERY_SKEW_MS) return false;
  return normalizeForMatch(message.content).includes(wanted);
}

/**
 * Whether a delivery's real message is visible in the transcript yet.
 *
 * The window this names: the proxy has ACCEPTED the instruction (its `sent` frame is on the wire)
 * but the session's transcript has not caught up, so the person's words are on screen only as the
 * provisional caption row. Until this is `true` the delivery must not claim its captions — the
 * removal key is "the real message is visible", not "the server said `sent`".
 */
export function deliveryIsShown(
  delivery: VoiceRealtimeDelivery,
  messages: readonly ChatMessage[],
): boolean {
  return messages.some((message) => messageIsDeliveryRow(message, delivery));
}

/**
 * The relay segment an utterance was SPOKEN in, or `null` when the caption carries no usable one.
 *
 * This is the key the placement is built on: `seq` is assigned by the client when the segment is
 * sent and echoed back on every frame about that segment, so it is the one piece of information
 * about a spoken utterance that the endpoint's own reordering (and the two clocks) cannot touch. A
 * caption without it is a caption this package cannot place by speech, and is never guessed at.
 */
export function captionSpokenSeq(caption: VoiceRealtimeCaption): number | null {
  const seq = caption.seq;
  return typeof seq === 'number' && Number.isInteger(seq) ? seq : null;
}

/**
 * Whether the delivered words of a real user row already contain `text` (punctuation and case
 * ignored). The one duplicate check `undeliveredUtteranceRows` needs.
 */
export function messageWordsAlreadyVisible(messages: readonly ChatMessage[], text: string): boolean {
  const words = normalizeForMatch(text);
  if (words.length < 3) return false;
  return messages.some(
    (message) =>
      message.type === 'user' &&
      typeof message.content === 'string' &&
      normalizeForMatch(message.content).includes(words),
  );
}
