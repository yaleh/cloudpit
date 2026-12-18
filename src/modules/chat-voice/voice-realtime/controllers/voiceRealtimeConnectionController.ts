/**
 * Socket lifecycle for one Live Voice connection: the open offer/context,
 * the `state` frame, the error path, and the close path with its close trace
 * and bounded reconnect.
 *
 * Extracted verbatim from `voiceRealtimeController.ts`.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import { continuousAudioFrame } from '@/modules/chat-voice/voice-realtime/audio/audioFrameEncoding';
import { microphoneAudioSource, type VoiceRealtimeAudioFrame } from '@/modules/chat-voice/voice-realtime/audio/audioSource';
import { countUnshownUtterances } from '@/modules/chat-voice/voice-realtime/captions/placeCaptions';
import { segmentedRelayOffer } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeProtocol';
import type { VoiceRealtimeCaption, VoiceRealtimeDelivery } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';
import type { ChatMessage } from '@/shared/types';
import {
  VOICE_RECONNECT_DELAYS_MS,
  voiceLog,
  type ServerFrame,
} from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';

type Segmentation = {
  resetSegmentation: () => void;
  resetSegmentVerdicts: () => void;
  feedSegmented: (frame: VoiceRealtimeAudioFrame) => void;
};

export type VoiceConnectionArgs = {
  socket: WebSocket;
  socketRef: MutableRef<WebSocket | null>;
  reconnectableRef: MutableRef<boolean>;
  serverEndedRef: MutableRef<boolean>;
  socketOpenRef: MutableRef<boolean>;
  segmentedRef: MutableRef<boolean>;
  reconnectAttemptRef: MutableRef<number>;
  reconnectTimerRef: MutableRef<ReturnType<typeof setTimeout> | null>;
  mutedRef: MutableRef<boolean>;
  captureReadyRef: MutableRef<boolean>;
  levelRef: MutableRef<number>;
  pendingFramesRef: MutableRef<VoiceRealtimeAudioFrame[]>;
  captionsRef: MutableRef<VoiceRealtimeCaption[]>;
  deliveriesRef: MutableRef<VoiceRealtimeDelivery[]>;
  contextMessagesRef: MutableRef<readonly ChatMessage[]>;
  seqRef: MutableRef<number>;
  setClosedUnshown: (value: number) => void;
  setDelivering: (value: boolean) => void;
  setUnansweredSeconds: (value: number | null) => void;
  setHeardNotForwarded: (value: boolean) => void;
  setQueuedDepth: (value: number) => void;
  setQueuedBytes: (value: number) => void;
  setPendingMessage: (value: string) => void;
  setRefusal: (value: null) => void;
  setStopped: (value: null) => void;
  setCaptureReady: (value: boolean) => void;
  setDisconnected: (value: boolean) => void;
  setMicSuspended: (value: boolean) => void;
  setConnectedAt: (value: number | null) => void;
  setPhase: (value: VoiceRealtimePhaseArg) => void;
  setReconnecting: (value: { attempt: number; of: number } | null) => void;
  clearContextResend: () => void;
  releaseCapture: () => void;
  ringAttentionCueOnce: () => void;
  sendContextPack: (socket: WebSocket) => void;
  segmentation: Segmentation;
  fail: (message: string, code: string | null) => void;
  connectRef: MutableRef<(source: ReturnType<typeof microphoneAudioSource>, options: { reconnectable: boolean; reconnect?: boolean }) => void>;
};

/** The phase values the socket lifecycle writes. */
export type VoiceRealtimePhaseArg = 'idle' | 'connecting' | 'arming' | 'listening' | 'muted' | 'failed';

export type VoiceSocketWiring = {
  onOpen: () => void;
  onError: () => void;
  onClose: () => void;
  handleStateFrame: (frame: Extract<ServerFrame, { type: 'state' }>) => void;
};

export function createVoiceSocketWiring(args: VoiceConnectionArgs): VoiceSocketWiring {
  const { socket, socketRef, segmentation } = args;

  const onOpen = (): void => {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    socket.send(JSON.stringify(segmentedRelayOffer()));
    // The C2 context pack follows the offer on the same turn of the event loop.
    args.sendContextPack(socket);
  };

  const onError = (): void => {
    // A drop that will reconnect is not a failure: the close schedules it.
    if (
      args.reconnectableRef.current &&
      !args.serverEndedRef.current &&
      (args.socketOpenRef.current || args.reconnectAttemptRef.current > 0)
    ) {
      voiceLog('socket error (the close that follows reconnects)');
      return;
    }
    voiceLog('socket error');
    args.fail('The voice connection failed.', 'SOCKET_ERROR');
    args.setPhase('failed');
    args.ringAttentionCueOnce();
  };

  const handleStateFrame = (frame: Extract<ServerFrame, { type: 'state' }>): void => {
    if (frame.state === 'open') {
      args.socketOpenRef.current = true;
      const queued = args.pendingFramesRef.current;
      args.pendingFramesRef.current = [];
      for (const captured of queued) {
        if (socket.readyState !== WebSocket.OPEN) {
          break;
        }
        if (args.segmentedRef.current) {
          segmentation.feedSegmented(captured);
        } else {
          socket.send(continuousAudioFrame(captured));
        }
      }
      args.setStopped(null);
      args.setDisconnected(false);
      args.reconnectAttemptRef.current = 0;
      args.setReconnecting(null);
      args.setPhase(
        args.mutedRef.current ? 'muted' : args.captureReadyRef.current ? 'listening' : 'arming',
      );
    } else if (frame.state === 'closed') {
      args.serverEndedRef.current = true;
      args.setDisconnected(true);
      args.setPhase('idle');
      args.ringAttentionCueOnce();
    }
  };

  const onClose = (): void => {
    if (socketRef.current !== socket) {
      return;
    }
    voiceLog('socket closed by the server or network');
    const dropped =
      args.reconnectableRef.current &&
      !args.serverEndedRef.current &&
      (args.socketOpenRef.current || args.reconnectAttemptRef.current > 0);
    // P3 — the closing count, taken before anything below is cleared.
    const unshown = countUnshownUtterances(
      args.captionsRef.current,
      args.deliveriesRef.current,
      args.contextMessagesRef.current,
      args.seqRef.current,
    );
    if (unshown > 0) {
      voiceLog(
        `socket closed with ${unshown} unshown utterance(s): ${unshown} of the words just spoken never reached the screen`,
      );
    }
    args.setClosedUnshown(unshown);
    socketRef.current = null;
    args.clearContextResend();
    args.pendingFramesRef.current = [];
    args.socketOpenRef.current = false;
    args.segmentedRef.current = false;
    args.setDelivering(false);
    args.setUnansweredSeconds(null);
    args.setHeardNotForwarded(false);
    args.setQueuedDepth(0);
    args.setQueuedBytes(0);
    args.setPendingMessage('');
    args.setRefusal(null);
    args.setStopped(null);
    segmentation.resetSegmentation();
    segmentation.resetSegmentVerdicts();
    args.releaseCapture();
    args.captureReadyRef.current = false;
    args.setCaptureReady(false);
    args.levelRef.current = 0;
    args.setDisconnected(true);
    args.setMicSuspended(false);
    args.setConnectedAt(null);
    args.setPhase('idle');
    args.ringAttentionCueOnce();
    if (!dropped) {
      return;
    }
    const attempt = args.reconnectAttemptRef.current + 1;
    if (attempt > VOICE_RECONNECT_DELAYS_MS.length) {
      voiceLog(`reconnect: gave up after ${VOICE_RECONNECT_DELAYS_MS.length} attempts`);
      args.reconnectAttemptRef.current = 0;
      args.setReconnecting(null);
      return;
    }
    const delay = VOICE_RECONNECT_DELAYS_MS[attempt - 1]!;
    args.reconnectAttemptRef.current = attempt;
    args.setReconnecting({ attempt, of: VOICE_RECONNECT_DELAYS_MS.length });
    voiceLog(`reconnect: attempt ${attempt}/${VOICE_RECONNECT_DELAYS_MS.length} in ${delay} ms`);
    args.reconnectTimerRef.current = setTimeout(() => {
      args.connectRef.current(microphoneAudioSource(), { reconnectable: true, reconnect: true });
    }, delay);
  };

  return { onOpen, onError, onClose, handleStateFrame };
}
