/**
 * The HONEST state rows of a Live Voice session: one row per segment the relay refused, answered
 * with no transcript, or reported uncertain/lost, plus the refused utterances no delivery took
 * over. None of them carries the person's words — the real message is the row that stays.
 */
import type { VoiceRealtimeCaption } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';
import type { ChatMessage, VoiceRealtimeSegmentOutcome } from '@/shared/types';
import { messageWordsAlreadyVisible, toEpochMs } from '@/modules/chat-voice/voice-realtime/captions/captionText';

/**
 * One row per segment that reached the relay and came back with NO TRANSCRIPT (AC4).
 *
 * The endpoint is allowed to drop a segment — it refuses to commit one whose transcription came
 * back empty, and the proxy reports that as `segment_ack` with `state:'dropped'`. Until now the
 * page said nothing at all about it: the segment's audio had been sent, its words were gone, and
 * the transcript simply had a hole in it. The row states the fact at the segment's own place.
 *
 * `seqs` are the client's own segment numbers, ascending and de-duplicated here: a segment can be
 * marked twice, and the person needs to read the loss once. The rows are `type:'system'` and
 * deliberately carry no `data-message-style`: nothing was said, so they are not the person's rows.
 */
export function unrecognizedSegmentRows(seqs: readonly number[]): ChatMessage[] {
  const unique = [...new Set(seqs.filter((seq) => Number.isInteger(seq)))].sort((a, b) => a - b);
  return unique.map((seq) => ({
    type: 'system' as const,
    content: '',
    timestamp: Date.now(),
    voiceUnrecognizedSeq: seq,
  }));
}

/**
 * One row per relay segment the graded segment ACK reported UNCERTAIN or LOST (AC-367).
 *
 * Not the person's own words: the segment produced no transcript, so there is nothing they said to
 * show — which is why these are `type:'system'` rows with no text and no `data-message-style`.
 * `outcomes` is de-duplicated by `seq`, last one wins, and sorted by `seq` so the rows land in
 * spoken order.
 */
export function segmentOutcomeRows(outcomes: readonly VoiceRealtimeSegmentOutcome[]): ChatMessage[] {
  const bySeq = new Map<number, VoiceRealtimeSegmentOutcome>();
  for (const outcome of outcomes) {
    if (Number.isInteger(outcome.seq)) bySeq.set(outcome.seq, outcome);
  }
  return [...bySeq.values()]
    .sort((a, b) => a.seq - b.seq)
    .map((outcome) => ({
      type: 'system' as const,
      content: '',
      timestamp: Date.now(),
      voiceSegmentOutcome: outcome,
    }));
}

/**
 * One row per utterance the proxy REFUSED and no delivery ever took over (AC6).
 *
 * WHY A ROW EACH, WHERE EVERYTHING ELSE IS ONE ROW. A refusal is a per-utterance outcome: the model
 * tried to relay one thing and the queue was full. One row each keeps them countable — "two
 * sentences did not go" is a reading, "some of this did not go" is not — and each carries the
 * `undelivered` marker. Rows are ordered by when the person began each utterance and keyed by the
 * utterance's own item id, so the row is stable across renders and cannot collide with a real row.
 */
export function undeliveredUtteranceRows(
  captions: readonly VoiceRealtimeCaption[],
  undeliveredItemIds: readonly string[],
  visibleMessages: readonly ChatMessage[],
): ChatMessage[] {
  const wanted = new Set(undeliveredItemIds);
  const rows: ChatMessage[] = [];
  for (const caption of captions) {
    if (!wanted.has(caption.itemId)) continue;
    const text = caption.text.trim();
    if (text === '') continue;
    // A refused utterance that a real message already carries the words of is not undelivered after
    // all — the delivery landed by another path, and a second copy would read as a duplicate.
    if (messageWordsAlreadyVisible(visibleMessages, caption.text)) continue;
    rows.push({
      type: 'user',
      content: text,
      displayText: text,
      id: `voice-undelivered-${caption.itemId}`,
      timestamp: caption.at,
      voiceRowState: 'undelivered',
    });
  }
  // `captions` is already in utterance order, so the rows are too; sorted defensively by the time
  // each utterance began, which is the order the person said them in.
  return rows.sort((a, b) => (toEpochMs(a.timestamp) ?? 0) - (toEpochMs(b.timestamp) ?? 0));
}
