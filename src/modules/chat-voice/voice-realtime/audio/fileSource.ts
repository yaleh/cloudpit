/**
 * An uploaded audio file, decoded and replayed as the same frame shape the microphone produces.
 *
 * This is AC-315's fixed-corpus path: a Playwright e2e test uploads a known fixture file and reads
 * the proxy's reaction, with no browser microphone permission and no live `getUserMedia` call
 * involved anywhere in the run.
 *
 * Frames are chunked at `FILE_FRAME_SECONDS` (the worklet's own window) and dispatched with a
 * microtask yield between chunks, so `stop()` can interrupt a long fixture mid-playback instead of
 * the whole file reaching `onFrame` synchronously in one burst.
 */
import {
  FILE_FRAME_SECONDS,
  type VoiceRealtimeAudioSource,
} from '@/modules/chat-voice/voice-realtime/audio/audioContract';

/** Averages every channel down to one, for a decoded file that is not already mono. */
export function mixToMono(decoded: AudioBuffer): Float32Array {
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index));
  const mono = new Float32Array(decoded.length);
  for (let sample = 0; sample < decoded.length; sample += 1) {
    let sum = 0;
    for (const channel of channels) {
      sum += channel[sample] ?? 0;
    }
    mono[sample] = sum / channels.length;
  }
  return mono;
}

export function fileAudioSource(file: File): VoiceRealtimeAudioSource {
  let cancelled = false;
  let decodeContext: AudioContext | null = null;

  return {
    async start(onFrame) {
      const buffer = await file.arrayBuffer();
      const context = new AudioContext();
      decodeContext = context;
      const decoded = await context.decodeAudioData(buffer);
      const samples = decoded.numberOfChannels === 1 ? decoded.getChannelData(0) : mixToMono(decoded);
      const sourceRate = decoded.sampleRate;
      const frameSize = Math.max(1, Math.round(sourceRate * FILE_FRAME_SECONDS));

      for (let offset = 0; offset < samples.length && !cancelled; offset += frameSize) {
        const chunk = samples.subarray(offset, Math.min(offset + frameSize, samples.length));
        onFrame({ samples: chunk, sourceRate });
        await Promise.resolve();
      }

      if (decodeContext === context) {
        decodeContext = null;
        void context.close().catch(() => undefined);
      }
    },
    stop() {
      cancelled = true;
      if (decodeContext) {
        const context = decodeContext;
        decodeContext = null;
        void context.close().catch(() => undefined);
      }
    },
  };
}
