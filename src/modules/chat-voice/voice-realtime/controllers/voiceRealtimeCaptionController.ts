/**
 * The `caption` frame's row algebra for one Live Voice connection: replace by
 * item id, spoken-order sort, the segment the words belong to, and the late
 * claim a slower transcription makes on a delivery that already landed.
 *
 * Extracted verbatim from `voiceRealtimeController.ts`.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { VoiceRealtimeCaption, VoiceRealtimeDelivery } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';
import { sortCaptionsInSpokenOrder, unclaimedSegment } from '@/modules/chat-voice/voice-realtime/captions/captionOrdering';
import type { ServerFrame } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';

export type VoiceCaptionArgs = {
  captionsRef: MutableRef<VoiceRealtimeCaption[]>;
  attributedRef: MutableRef<Set<string>>;
  deliveriesRef: MutableRef<VoiceRealtimeDelivery[]>;
  lateClaimRef: MutableRef<Map<string, number>>;
  seqRef: MutableRef<number>;
  setCaptions: (captions: VoiceRealtimeCaption[]) => void;
  setDeliveries: (deliveries: VoiceRealtimeDelivery[]) => void;
  setUndelivered: (update: (previous: readonly string[]) => readonly string[]) => void;
  settleSegmentTranscript: (seq: number | null) => void;
};

export type VoiceCaptionHandlers = {
  handleCaption: (frame: Extract<ServerFrame, { type: 'caption' }>) => void;
};

export function createVoiceCaptionHandlers(args: VoiceCaptionArgs): VoiceCaptionHandlers {
  const {
    captionsRef,
    attributedRef,
    deliveriesRef,
    lateClaimRef,
    seqRef,
    setCaptions,
    setDeliveries,
    setUndelivered,
    settleSegmentTranscript,
  } = args;

  const handleCaption = (frame: Extract<ServerFrame, { type: 'caption' }>): void => {
    const current = captionsRef.current;
    const index = current.findIndex((entry) => entry.itemId === frame.itemId);
    const said = frame.text.trim() !== '';
    // A wordless caption is not speech; it is dropped at the source. A final
    // wordless frame that CLOSES a row already on screen is the exception.
    if (!said && !(frame.final && index !== -1)) {
      return;
    }
    // The segment the words were spoken in; fall back to the oldest unclaimed one.
    const attributed = typeof frame.seq === 'number' && Number.isInteger(frame.seq) ? frame.seq : null;
    const text = said ? frame.text : current[index]!.text;
    const seq =
      attributed ??
      unclaimedSegment(
        current.filter((entry) => entry.itemId !== frame.itemId),
        seqRef.current,
      );
    settleSegmentTranscript(seq);
    let next: VoiceRealtimeCaption[];
    if (index === -1) {
      next = [...current, { itemId: frame.itemId, text, final: frame.final, at: Date.now(), seq }];
    } else {
      next = current.slice();
      next[index] = { ...next[index]!, text, final: frame.final, ...(seq === null ? {} : { seq }) };
    }
    // Spoken order, not arrival order: the endpoint answers commits out of order.
    next = sortCaptionsInSpokenOrder(next);
    captionsRef.current = next;
    setCaptions(next);
    // A final caption the delivery on the wire already named joins that delivery now.
    if (frame.final) {
      const claimIndex = lateClaimRef.current.get(frame.itemId);
      const claimedDelivery = claimIndex === undefined ? undefined : deliveriesRef.current[claimIndex];
      if (claimIndex !== undefined && claimedDelivery !== undefined && !claimedDelivery.itemIds.includes(frame.itemId)) {
        lateClaimRef.current.delete(frame.itemId);
        attributedRef.current.add(frame.itemId);
        deliveriesRef.current = deliveriesRef.current.map((entry, position) =>
          position === claimIndex
            ? { ...entry, itemIds: [...entry.itemIds, frame.itemId], heard: [...entry.heard, text] }
            : entry,
        );
        setDeliveries(deliveriesRef.current);
        setUndelivered((previous) => previous.filter((itemId) => itemId !== frame.itemId));
      }
    }
  };

  return { handleCaption };
}
