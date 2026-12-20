/**
 * The delivery half of one Live Voice connection: the coalescing window
 * (`queued`/`sent`/`refused`), the held message (`pending`), the host's
 * reconcile set, the stop notice and the queue-depth readings.
 *
 * Extracted verbatim from `voiceRealtimeController.ts`; the row algebra it
 * uses against captions lives in `voiceRealtimeCaptionController.ts`.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { VoiceRealtimeCaption, VoiceRealtimeDelivery } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';
import { claimThrough } from '@/modules/chat-voice/voice-realtime/captions/captionOrdering';
import { normalizeForMatch } from '@/modules/chat-voice/voice-realtime/captions/placeCaptions';
import {
  readCoveredThroughItemId,
  readQueuedMessageUuid,
  voiceLog,
  type ServerFrame,
} from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';

export type VoiceDeliveryArgs = {
  captionsRef: MutableRef<VoiceRealtimeCaption[]>;
  attributedRef: MutableRef<Set<string>>;
  priorDeliveryWindowRef: MutableRef<Set<string>>;
  deliveriesRef: MutableRef<VoiceRealtimeDelivery[]>;
  queuePendingRef: MutableRef<Set<string> | null>;
  lateClaimRef: MutableRef<Map<string, number>>;
  setDeliveries: (deliveries: VoiceRealtimeDelivery[]) => void;
  setUndelivered: (update: (previous: readonly string[]) => readonly string[]) => void;
  setDelivering: (value: boolean) => void;
  setQueuedDepth: (value: number) => void;
  setQueuedBytes: (value: number) => void;
  setPendingMessage: (value: string) => void;
  setRefusal: (value: { reason: string; depth: number; bytes: number } | null) => void;
  setStopped: (value: { aborted: boolean; depth: number } | null) => void;
  setUnansweredSeconds: (value: number | null) => void;
  setHeardNotForwarded: (value: boolean) => void;
  setError: (value: string | null) => void;
  setErrorCode: (value: string | null) => void;
  releaseInFlightDelivery: () => void;
  onSentRef: MutableRef<(() => void) | undefined>;
};

export type VoiceDeliveryHandlers = {
  handleQueued: (frame: Extract<ServerFrame, { type: 'queued' }>) => void;
  handleQueueDepth: (frame: Extract<ServerFrame, { type: 'queue_depth' }>) => void;
  handlePending: (frame: Extract<ServerFrame, { type: 'pending' }>) => void;
  handleRefused: (frame: Extract<ServerFrame, { type: 'refused' }>) => void;
  handleSent: (frame: Extract<ServerFrame, { type: 'sent' }>) => void;
  handleQueueReconcile: (frame: Extract<ServerFrame, { type: 'queue_reconcile' }>) => void;
  handleStopped: (frame: Extract<ServerFrame, { type: 'stopped' }>) => void;
};

export function createVoiceDeliveryHandlers(args: VoiceDeliveryArgs): VoiceDeliveryHandlers {
  const {
    captionsRef,
    attributedRef,
    priorDeliveryWindowRef,
    deliveriesRef,
    queuePendingRef,
    lateClaimRef,
    setDeliveries,
    setUndelivered,
    setDelivering,
    setQueuedDepth,
    setQueuedBytes,
    setPendingMessage,
    setRefusal,
    setStopped,
    setUnansweredSeconds,
    setHeardNotForwarded,
    setError,
    setErrorCode,
    releaseInFlightDelivery,
    onSentRef,
  } = args;

  /** The proxy accepted an instruction and is holding it in its coalescing window. */
  const handleQueued = (frame: Extract<ServerFrame, { type: 'queued' }>): void => {
    setDelivering(true);
    setQueuedDepth(typeof frame.depth === 'number' ? frame.depth : 0);
    setQueuedBytes(typeof frame.bytes === 'number' ? frame.bytes : 0);
    // Record the window this accepted delivery answers EARLY, so a leave in the gap
    // does not hand already-delivered words back to the composer.
    const accepted = captionsRef.current.filter(
      (caption) => caption.final && !attributedRef.current.has(caption.itemId),
    );
    if (accepted.length > 0 && !deliveriesRef.current.some((delivery) => delivery.inFlight === true)) {
      for (const caption of accepted) attributedRef.current.add(caption.itemId);
      deliveriesRef.current = [
        ...deliveriesRef.current,
        {
          message: '',
          at: Date.now(),
          heard: accepted.map((caption) => caption.text),
          itemIds: accepted.map((caption) => caption.itemId),
          queuedMessageUuid: null,
          inFlight: true,
        },
      ];
      setDeliveries(deliveriesRef.current);
    }
  };

  const handleQueueDepth = (frame: Extract<ServerFrame, { type: 'queue_depth' }>): void => {
    setQueuedDepth(typeof frame.depth === 'number' ? frame.depth : 0);
    setQueuedBytes(typeof frame.bytes === 'number' ? frame.bytes : 0);
  };

  const handlePending = (frame: Extract<ServerFrame, { type: 'pending' }>): void => {
    setPendingMessage(typeof frame.text === 'string' ? frame.text : '');
  };

  const handleRefused = (frame: Extract<ServerFrame, { type: 'refused' }>): void => {
    const depth = typeof frame.depth === 'number' ? frame.depth : 0;
    const bytes = typeof frame.bytes === 'number' ? frame.bytes : 0;
    setQueuedDepth(depth);
    setQueuedBytes(bytes);
    setRefusal({ reason: frame.reason, depth, bytes });
    releaseInFlightDelivery();
    const refusedItems = captionsRef.current
      .filter((caption) => caption.final && !attributedRef.current.has(caption.itemId))
      .map((caption) => caption.itemId);
    if (refusedItems.length > 0) {
      setUndelivered((previous) => {
        const next = new Set(previous);
        for (const itemId of refusedItems) next.add(itemId);
        return [...next];
      });
    }
    voiceLog(`session_send refused reason=${frame.reason} depth=${depth} bytes=${bytes}`);
  };

  const handleSent = (frame: Extract<ServerFrame, { type: 'sent' }>): void => {
    setError(null);
    setErrorCode(null);
    setUnansweredSeconds(null);
    setHeardNotForwarded(false);
    setDelivering(false);
    setQueuedDepth(typeof frame.depth === 'number' ? frame.depth : 0);
    setQueuedBytes(typeof frame.bytes === 'number' ? frame.bytes : 0);
    setRefusal(null);
    setStopped(null);
    // What this delivery carried: its OWN relayed message, never "everything unclaimed".
    const relayed = typeof frame.message === 'string' ? normalizeForMatch(frame.message) : '';
    const pending = captionsRef.current.filter(
      (caption) => caption.final && !attributedRef.current.has(caption.itemId),
    );
    const matched =
      relayed === ''
        ? []
        : pending.filter((caption) => {
            const words = normalizeForMatch(caption.text);
            return words !== '' && relayed.includes(words);
          });
    const thought = pending.filter((caption) => !priorDeliveryWindowRef.current.has(caption.itemId));
    const coveredThroughItemId = readCoveredThroughItemId(frame);
    const carried =
      coveredThroughItemId !== null
        ? claimThrough(pending, coveredThroughItemId)
        : relayed === ''
          ? []
          : matched.length > 0
            ? matched
            : thought;
    for (const caption of carried) {
      attributedRef.current.add(caption.itemId);
    }
    if (carried.length > 0) {
      const deliveredItems = new Set(carried.map((caption) => caption.itemId));
      setUndelivered((previous) => previous.filter((itemId) => !deliveredItems.has(itemId)));
    }
    let deliveryIndex = -1;
    if (typeof frame.message === 'string' && frame.message !== '') {
      const delivery: VoiceRealtimeDelivery = {
        message: frame.message,
        at: Date.now(),
        heard: carried.map((caption) => caption.text),
        itemIds: carried.map((caption) => caption.itemId),
        queuedMessageUuid: readQueuedMessageUuid(frame.result),
        ...(coveredThroughItemId === null ? {} : { coveredThroughItemId }),
      };
      // The `queued` window this confirms is replaced, keeping the utterances it claimed.
      const inFlightIndex = deliveriesRef.current.findIndex((entry) => entry.inFlight === true);
      const confirmed =
        inFlightIndex === -1
          ? delivery
          : {
              ...delivery,
              itemIds: [...new Set([...deliveriesRef.current[inFlightIndex]!.itemIds, ...delivery.itemIds])],
              heard: [...deliveriesRef.current[inFlightIndex]!.heard, ...delivery.heard],
            };
      if (inFlightIndex === -1) {
        deliveriesRef.current = [...deliveriesRef.current, confirmed];
        deliveryIndex = deliveriesRef.current.length - 1;
      } else {
        deliveriesRef.current = deliveriesRef.current.map((entry, position) =>
          position === inFlightIndex ? confirmed : entry,
        );
        deliveryIndex = inFlightIndex;
      }
      setDeliveries(deliveriesRef.current);
      if (coveredThroughItemId !== null) {
        const onScreen = captionsRef.current.find((caption) => caption.itemId === coveredThroughItemId);
        if (onScreen === undefined || !onScreen.final) {
          lateClaimRef.current.set(coveredThroughItemId, deliveryIndex);
        }
      }
    }
    priorDeliveryWindowRef.current = new Set(captionsRef.current.map((caption) => caption.itemId));
    onSentRef.current?.();
  };

  const handleQueueReconcile = (frame: Extract<ServerFrame, { type: 'queue_reconcile' }>): void => {
    const uuids = Array.isArray(frame.queuedMessageUuids)
      ? frame.queuedMessageUuids.filter((uuid): uuid is string => typeof uuid === 'string' && uuid !== '')
      : [];
    const held = new Set(uuids);
    queuePendingRef.current = held;
    const next = deliveriesRef.current.map((delivery) => {
      const uuid = delivery.queuedMessageUuid;
      if (typeof uuid !== 'string' || uuid === '') {
        return delivery;
      }
      return { ...delivery, queuePending: held.has(uuid) };
    });
    deliveriesRef.current = next;
    setDeliveries(next);
    voiceLog(`queue-reconcile held=${held.size}`);
  };

  const handleStopped = (frame: Extract<ServerFrame, { type: 'stopped' }>): void => {
    const depth = typeof frame.depth === 'number' ? frame.depth : 0;
    setStopped({ aborted: frame.aborted, depth });
    setQueuedDepth(depth);
    voiceLog(`stopped aborted=${frame.aborted} backlog=${depth}`);
  };

  return {
    handleQueued,
    handleQueueDepth,
    handlePending,
    handleRefused,
    handleSent,
    handleQueueReconcile,
    handleStopped,
  };
}
