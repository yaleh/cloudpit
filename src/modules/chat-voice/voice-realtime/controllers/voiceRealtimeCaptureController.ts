/**
 * The continuous capture pipeline for one Live Voice connection: every frame
 * from the active audio source is level-metered, dropped while muted, and fed
 * to the open socket (continuous or segmented) or held for `state: open`.
 *
 * Extracted verbatim from `voiceRealtimeController.ts`.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import { continuousAudioFrame, frameLevel } from '@/modules/chat-voice/voice-realtime/audio/audioFrameEncoding';
import type { VoiceRealtimeAudioFrame, VoiceRealtimeAudioSource } from '@/modules/chat-voice/voice-realtime/audio/audioSource';
import type { VoiceRealtimePhase } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeSessionTypes';
import { voiceLog } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';

/** The runtime's state setter, as the capture path writes the phase. */
export type PhaseSetter = (
  action: VoiceRealtimePhase | ((current: VoiceRealtimePhase) => VoiceRealtimePhase),
) => void;

export type VoiceCaptureArgs = {
  sourceRef: MutableRef<VoiceRealtimeAudioSource | null>;
  captureReadyRef: MutableRef<boolean>;
  mutedRef: MutableRef<boolean>;
  levelRef: MutableRef<number>;
  socketRef: MutableRef<WebSocket | null>;
  socketOpenRef: MutableRef<boolean>;
  segmentedRef: MutableRef<boolean>;
  pendingFramesRef: MutableRef<VoiceRealtimeAudioFrame[]>;
  setCaptureReady: (value: boolean) => void;
  setPhase: PhaseSetter;
  setMicSuspended: (value: boolean) => void;
  ringEnterCueOnce: () => void;
  ringAttentionCueOnce: () => void;
  feedSegmented: (frame: VoiceRealtimeAudioFrame) => void;
  fail: (message: string, code: string | null) => void;
};

export function createBeginCapture(args: VoiceCaptureArgs): (source: VoiceRealtimeAudioSource) => void {
  return (source: VoiceRealtimeAudioSource): void => {
    args.sourceRef.current = source;
    void source
      .start(
        (frame) => {
          // The first frame is what makes "listening" true; recorded before the mute return.
          if (!args.captureReadyRef.current) {
            args.captureReadyRef.current = true;
            args.setCaptureReady(true);
            if (!args.mutedRef.current) args.ringEnterCueOnce();
            if (args.socketOpenRef.current && !args.mutedRef.current) {
              args.setPhase((current) => (current === 'arming' ? 'listening' : current));
            }
          }
          // Mute drops the frame outright — it is never queued.
          if (args.mutedRef.current) {
            args.levelRef.current = 0;
            return;
          }
          args.levelRef.current = frameLevel(frame.samples);
          const active = args.socketRef.current;
          if (active && active.readyState === WebSocket.OPEN && args.socketOpenRef.current) {
            if (args.segmentedRef.current) {
              args.feedSegmented(frame);
            } else {
              active.send(continuousAudioFrame(frame));
            }
            return;
          }
          // Held until the upstream reports `state: open`, then replayed in order.
          args.pendingFramesRef.current.push(frame);
        },
        (suspension) => {
          voiceLog(suspension.detail);
          args.setMicSuspended(suspension.suspended);
        },
      )
      .catch((failure) => {
        args.setPhase('failed');
        args.fail(failure instanceof Error ? failure.message : String(failure), 'MIC_UNAVAILABLE');
        args.ringAttentionCueOnce();
      });
  };
}
