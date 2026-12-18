/**
 * Places the HONEST state rows of a Live Voice session at the SPOKEN position of the segment each
 * is about, instead of interleaving them with the real rows by time or stacking them at the bottom.
 *
 * This package split along its export seams: text/matching primitives live in `captionText`, the
 * per-segment state rows in `captionStateRows`, the delivery algebra in `captionDeliveryRows`, and
 * the placement walk in `captionPlacement`. This barrel keeps the single `placeCaptions` specifier
 * every caller (the pane's row algebra, the hook and the e2e lifecycle lane) reaches.
 *
 * WHAT ROWS. The row that carries a spoken sentence is the real message the model relayed; this
 * package never invents a second copy of words the transcript already shows. What is left for it are
 * the rows that state a fact the real transcript cannot — a segment the proxy REFUSED (never
 * delivered anywhere), a segment the relay answered with no transcript, a segment the graded ACK
 * reported uncertain or lost — and, while the session has not yet written the turn for them, the
 * words of a delivery whose real message the pane is not showing at all.
 *
 * WHERE THESE ROWS GO NOW (operator's ruling, 2026-10-14). `ChatInterface` no longer renders them:
 * the conversation is the real messages and nothing else, and the Live Voice page carries only the
 * bar. The algebra stays because it is the shared reading of a session's rows — the lifecycle
 * scenario lane drives `voiceTranscriptRows` on both the browser and the node side and compares the
 * two — so what a delivery accounts for is still asked in exactly one place.
 */
export {
  deliveryIsShown,
  normalizeForMatch,
} from '@/modules/chat-voice/voice-realtime/captions/captionText';
export {
  segmentOutcomeRows,
  undeliveredUtteranceRows,
  unrecognizedSegmentRows,
} from '@/modules/chat-voice/voice-realtime/captions/captionStateRows';
export {
  collectUndeliveredUtterances,
  countUnshownUtterances,
  deliveredMessageRows,
  markDeliveredVoiceMessages,
} from '@/modules/chat-voice/voice-realtime/captions/captionDeliveryRows';
export {
  placeCaptionsChronologically,
  voiceTranscriptRows,
} from '@/modules/chat-voice/voice-realtime/captions/captionPlacement';
