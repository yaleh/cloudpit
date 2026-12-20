/**
 * Deliberate teardown of one Live Voice connection (`end`): the exit cue, the
 * close trace, the segment flush and every connection-scoped slot's reset.
 *
 * Extracted verbatim from `voiceRealtimeController.ts`.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { VoiceRealtimeAudioFrame, VoiceRealtimeAudioSource } from '@/modules/chat-voice/voice-realtime/audio/audioSource';
import type { VoiceRealtimeCaption, VoiceRealtimeDelivery } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';
import { countUnshownUtterances } from '@/modules/chat-voice/voice-realtime/captions/placeCaptions';
import { playVoiceExitCue } from '@/modules/chat-voice/voice-realtime/audio/soundCue';
import type { ChatMessage } from '@/shared/types';
import type { VoiceRealtimePhase } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeSessionTypes';
import { voiceLog } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';

export type VoiceTeardownArgs = {
  socketRef: MutableRef<WebSocket | null>;
  sourceRef: MutableRef<VoiceRealtimeAudioSource | null>;
  sessionStartedRef: MutableRef<boolean>;
  seqRef: MutableRef<number>;
  captionsRef: MutableRef<VoiceRealtimeCaption[]>;
  deliveriesRef: MutableRef<VoiceRealtimeDelivery[]>;
  contextMessagesRef: MutableRef<readonly ChatMessage[]>;
  mutedRef: MutableRef<boolean>;
  captureReadyRef: MutableRef<boolean>;
  levelRef: MutableRef<number>;
  pendingFramesRef: MutableRef<VoiceRealtimeAudioFrame[]>;
  socketOpenRef: MutableRef<boolean>;
  segmentedRef: MutableRef<boolean>;
  setClosedUnshown: (value: number) => void;
  setCaptureReady: (value: boolean) => void;
  setConnectedAt: (value: number | null) => void;
  setDisconnected: (value: boolean) => void;
  setMicSuspended: (value: boolean) => void;
  setDelivering: (value: boolean) => void;
  setUnansweredSeconds: (value: number | null) => void;
  setHeardNotForwarded: (value: boolean) => void;
  setQueuedDepth: (value: number) => void;
  setQueuedBytes: (value: number) => void;
  setPendingMessage: (value: string) => void;
  setRefusal: (value: null) => void;
  setStopped: (value: null) => void;
  setUndelivered: (value: readonly string[]) => void;
  setPhase: (value: VoiceRealtimePhase) => void;
  cancelReconnect: () => void;
  releaseCapture: () => void;
  flushSegments: () => void;
  resetSegmentVerdicts: () => void;
  stopNarratorAudio: () => void;
  clearContextResend: () => void;
};

export function teardownVoiceConnection(args: VoiceTeardownArgs): void {
  const live = args.socketRef.current !== null || args.sourceRef.current !== null;
  if (live) {
    voiceLog('end(): releasing capture and closing the connection');
  }
  if (args.sessionStartedRef.current) {
    args.sessionStartedRef.current = false;
    playVoiceExitCue();
  }
  args.cancelReconnect();
  args.releaseCapture();
  // Flush before the socket goes, so Ending does not swallow the last sentence.
  args.flushSegments();
  // The close trace on a deliberate exit, read before the refs below are cleared.
  if (live) {
    const unshown = countUnshownUtterances(
      args.captionsRef.current,
      args.deliveriesRef.current,
      args.contextMessagesRef.current,
      args.seqRef.current,
    );
    if (unshown > 0) {
      voiceLog(`exit with ${unshown} unshown utterance(s): leaving does not deliver them`);
    }
    args.setClosedUnshown(unshown);
    args.resetSegmentVerdicts();
  }
  args.mutedRef.current = false;
  args.captureReadyRef.current = false;
  args.setCaptureReady(false);
  args.levelRef.current = 0;
  args.setConnectedAt(null);
  args.setDisconnected(false);
  args.setMicSuspended(false);
  args.pendingFramesRef.current = [];
  args.socketOpenRef.current = false;
  args.segmentedRef.current = false;
  args.seqRef.current = 0;
  args.setDelivering(false);
  args.setUnansweredSeconds(null);
  args.setHeardNotForwarded(false);
  args.setQueuedDepth(0);
  args.setQueuedBytes(0);
  args.setPendingMessage('');
  args.setRefusal(null);
  args.setStopped(null);
  args.setUndelivered([]);
  args.stopNarratorAudio();
  args.clearContextResend();
  const socket = args.socketRef.current;
  args.socketRef.current = null;
  if (socket) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'close' }));
    }
    socket.close();
  }
  args.setPhase('idle');
}
