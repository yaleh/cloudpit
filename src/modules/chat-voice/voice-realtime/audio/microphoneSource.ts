/**
 * The real microphone source, via `getUserMedia` and the same `AudioWorklet` the dictation
 * composer loads. Exercised by a human in AC-312's manual smoke test; CI never drives a real
 * browser microphone.
 *
 * Alone among the sources it reports `VoiceRealtimeMicSuspension`: the browser can suspend its
 * capture `AudioContext` on its own, and this source answers that with a `resume()` rather than
 * letting the microphone stall silently.
 *
 * `start()` adopts an acquisition prepared by `warmMicrophoneSource` when there is one, and
 * otherwise performs the acquisition itself. Either way the graph wiring below runs exactly once
 * per start, so a warmed microphone begins delivering frames as soon as the node is connected.
 */
import type { VoiceFrameMessage } from '@/modules/chat-voice/audio/voiceFrameProcessor';
import type { VoiceRealtimeAudioSource } from '@/modules/chat-voice/voice-realtime/audio/audioContract';
import {
  releaseMicrophoneAcquisition,
  takeMicrophoneAcquisition,
  type MicrophoneAcquisition,
} from '@/modules/chat-voice/voice-realtime/audio/microphoneAcquisition';

export function microphoneAudioSource(): VoiceRealtimeAudioSource {
  let acquisition: MicrophoneAcquisition | null = null;
  /** A `stop()` that arrives while `start()` is still acquiring must release what it gets. */
  let stopped = false;

  return {
    async start(onFrame, onMicSuspension) {
      const acquired = await takeMicrophoneAcquisition();
      if (stopped) {
        releaseMicrophoneAcquisition(acquired);
        return;
      }
      acquisition = acquired;
      const { stream, context, worklet } = acquired;
      worklet.port.onmessage = (message: MessageEvent<VoiceFrameMessage>) => {
        const data = message.data;
        if (!data || data.type !== 'pcm') {
          return;
        }
        onFrame({ samples: data.samples, sourceRate: context.sampleRate });
      };
      // A browser can suspend the capture context on its own — a notification sound, a Bluetooth
      // route change, a power policy — with no page navigation. A suspended context stops the
      // worklet delivering frames, so the microphone goes silent while the page shows no sign of
      // it; that silent stall (not the later socket close) is what the operator's evidence reads.
      // Listen for the change and try to bring capture back, reporting each outcome so the
      // consumer can surface the state and keep the detail on the console (never an error, never
      // Mute — see `VoiceRealtimeMicSuspension`).
      context.addEventListener('statechange', () => {
        if (context.state !== 'suspended') {
          return;
        }
        onMicSuspension?.({ suspended: true, detail: 'AudioContext suspended, attempting resume' });
        void context
          .resume()
          .then(() => {
            onMicSuspension?.({ suspended: false, detail: 'AudioContext resumed after suspension' });
          })
          .catch((failure: unknown) => {
            onMicSuspension?.({
              suspended: true,
              detail: `AudioContext resume failed: ${failure instanceof Error ? failure.message : String(failure)}`,
            });
          });
      });
      // A zero-gain sink pulls the graph without the microphone reaching the speakers.
      const silent = context.createGain();
      silent.gain.value = 0;
      context.createMediaStreamSource(stream).connect(worklet);
      worklet.connect(silent);
      silent.connect(context.destination);
    },
    stop() {
      stopped = true;
      if (acquisition) {
        releaseMicrophoneAcquisition(acquisition);
        acquisition = null;
      }
    },
  };
}
