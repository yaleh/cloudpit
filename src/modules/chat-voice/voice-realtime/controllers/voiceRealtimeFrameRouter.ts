/**
 * The one place a `/voice-realtime` server frame is dispatched to the handler that owns its slots.
 *
 * The controller opens the socket and wires `onmessage` to this router; each frame type has exactly
 * one branch and each branch writes only its own slots (the command → write-path table the
 * controller's doc names). Keeping the switch here leaves the controller as the orchestration and
 * gives the frame vocabulary one reviewable home.
 */
import {
  declaresSegmentedRelay,
  SEGMENTED_RELAY_PROTOCOL,
} from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeProtocol';
import {
  voiceLog,
  type ServerFrame,
} from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';
import type { createVoiceSocketWiring } from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeConnectionController';
import type { createVoiceCaptionHandlers } from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeCaptionController';
import type { createVoiceDeliveryHandlers } from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeDeliveryController';
import type { createVoiceSignalHandlers } from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeSignalController';

export type VoiceServerFrameRouterDeps = {
  wiring: ReturnType<typeof createVoiceSocketWiring>;
  caption: ReturnType<typeof createVoiceCaptionHandlers>;
  delivery: ReturnType<typeof createVoiceDeliveryHandlers>;
  signals: ReturnType<typeof createVoiceSignalHandlers>;
  /** Set when the server declares the segmented relay; read by the wiring's open/close paths. */
  segmentedRef: { current: boolean };
};

/** Parses one socket message and routes it. Unknown/malformed frames are ignored, not thrown. */
export function createServerFrameRouter(
  deps: VoiceServerFrameRouterDeps,
): (event: { data: string }) => void {
  const { wiring, caption, delivery, signals, segmentedRef } = deps;
  return (event) => {
    let frame: ServerFrame;
    try {
      frame = JSON.parse(event.data) as ServerFrame;
    } catch {
      return;
    }
    if (frame.type !== 'caption') {
      voiceLog(`frame ${frame.type}${'state' in frame ? ` ${frame.state}` : ''}${'code' in frame ? ` ${frame.code}` : ''}`);
    }
    if (declaresSegmentedRelay(frame)) {
      segmentedRef.current = true;
      voiceLog(`server declares ${SEGMENTED_RELAY_PROTOCOL}: only committed speech is sent upstream`);
    }
    if (frame.type === 'state') {
      wiring.handleStateFrame(frame);
      return;
    }
    if (frame.type === 'ready') {
      return;
    }
    if (frame.type === 'caption') {
      caption.handleCaption(frame);
      return;
    }
    if (frame.type === 'queued') {
      delivery.handleQueued(frame);
      return;
    }
    if (frame.type === 'queue_depth') {
      delivery.handleQueueDepth(frame);
      return;
    }
    if (frame.type === 'pending') {
      delivery.handlePending(frame);
      return;
    }
    if (frame.type === 'refused') {
      delivery.handleRefused(frame);
      return;
    }
    if (frame.type === 'sent') {
      delivery.handleSent(frame);
      return;
    }
    if (frame.type === 'segment_ack') {
      signals.handleSegmentAck(frame);
      return;
    }
    if (frame.type === 'turn_unanswered') {
      signals.handleTurnUnanswered(frame);
      return;
    }
    if (frame.type === 'heard_not_forwarded') {
      signals.handleHeardNotForwarded();
      return;
    }
    if (frame.type === 'queue_reconcile') {
      delivery.handleQueueReconcile(frame);
      return;
    }
    if (frame.type === 'stopped') {
      delivery.handleStopped(frame);
      return;
    }
    if (frame.type === 'narrator_speak') {
      signals.handleNarratorSpeak(frame);
      return;
    }
    if (frame.type === 'run_output_request') {
      signals.handleRunOutputRequest(frame);
      return;
    }
    if (frame.type === 'tts_audio') {
      signals.handleTtsAudio(frame);
      return;
    }
    if (frame.type === 'tts_done') {
      signals.handleTtsDone(frame);
      return;
    }
    if (frame.type === 'tts_error') {
      signals.handleTtsError(frame);
      return;
    }
    if (frame.type === 'narrator_stop') {
      signals.handleNarratorStop(frame);
      return;
    }
    if (frame.recoverable === true) {
      signals.handleRecoverableError(frame);
      return;
    }
    signals.handleFatalError(frame);
  };
}
