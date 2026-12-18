/**
 * Streaming narrator playback (GOAL-047): turns zero-based `tts_audio` slices
 * into contiguously scheduled PCM on one AudioContext, and acks the utterance
 * when its scheduled audio finishes.
 *
 * Extracted verbatim from `voiceRealtimeController.ts`. The element/Blob
 * fallback (`voiceRealtimeTtsController.ts`) calls `finishNarratorStream` when
 * `tts_done` arrives before the last scheduled source ends.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import {
  concatNarratorBytes,
  narratorBase64Bytes,
  parseNarratorWavHeader,
  releaseNarratorStream,
  type NarratorStream,
  type NarratorWavHeader,
} from '@/modules/chat-voice/voice-realtime/audio/narratorWav';
import type { ServerFrame } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';
import { voiceLog } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';

export type NarratorStreamArgs = {
  narratorStreamRef: MutableRef<NarratorStream | null>;
  ackNarratorDone: (utteranceId: string) => void;
};

export type NarratorStreamRuntime = {
  consumeNarratorAudioFrame: (frame: Extract<ServerFrame, { type: 'tts_audio' }>) => void;
  finishNarratorStream: (stream: NarratorStream) => void;
};

export function createNarratorStream(args: NarratorStreamArgs): NarratorStreamRuntime {
  const { narratorStreamRef, ackNarratorDone } = args;

  const fallBackToElement = (stream: NarratorStream): void => {
    for (const source of stream.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        /* already ended */
      }
    }
    stream.sources.length = 0;
    stream.lastSource = null;
    stream.lastEnded = false;
    const context = stream.context;
    stream.context = null;
    if (context !== null) {
      try {
        void context.close();
      } catch {
        /* already closed */
      }
    }
    stream.fallback = true;
  };

  const finishNarratorStream = (stream: NarratorStream): void => {
    if (stream.acked || stream.stopped) return;
    stream.acked = true;
    if (narratorStreamRef.current === stream) narratorStreamRef.current = null;
    const context = stream.context;
    stream.context = null;
    if (context !== null) {
      try {
        void context.close();
      } catch {
        /* an already-closed context */
      }
    }
    ackNarratorDone(stream.utteranceId);
  };

  /**
   * Converts the whole-sample prefix of `bytes` into an AudioBuffer and
   * schedules it at `max(now, nextStartTime)` so slices stay contiguous.
   */
  const scheduleNarratorPcm = (stream: NarratorStream, bytes: Uint8Array): void => {
    const context = stream.context;
    const header = stream.header;
    if (context === null || header === null || stream.stopped) return;
    stream.pending = concatNarratorBytes(stream.pending, bytes);
    const bytesPerSample = (header.bitsPerSample / 8) * header.channels;
    const frames = Math.floor(stream.pending.length / bytesPerSample);
    if (frames === 0) return;
    const usable = frames * bytesPerSample;
    const pcm = stream.pending.subarray(0, usable);
    stream.pending = stream.pending.subarray(usable);

    let buffer: AudioBuffer;
    try {
      buffer = context.createBuffer(header.channels, frames, header.sampleRate);
    } catch {
      voiceLog(`narrator stream fallback ${stream.utteranceId}: createBuffer refused`);
      fallBackToElement(stream);
      return;
    }
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    for (let channel = 0; channel < header.channels; channel += 1) {
      const data = buffer.getChannelData(channel);
      for (let index = 0; index < frames; index += 1) {
        const sample = view.getInt16((index * header.channels + channel) * 2, true);
        data[index] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
      }
    }

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const startAt = Math.max(context.currentTime, stream.nextStartTime);
    stream.nextStartTime = startAt + buffer.duration;
    source.onended = () => {
      if (source !== stream.lastSource) return;
      stream.lastEnded = true;
      if (stream.done) finishNarratorStream(stream);
    };
    stream.sources.push(source);
    stream.lastSource = source;
    stream.lastEnded = false;
    try {
      source.start(startAt);
    } catch {
      /* a context closed under us has nothing left to schedule */
    }
    if (stream.sources.length === 1) {
      voiceLog(`narrator stream first source ${stream.utteranceId} at=${startAt.toFixed(3)}`);
    }
  };

  /** Creates the playback context and schedules the utterance's first PCM. */
  const beginNarratorStream = (
    stream: NarratorStream,
    header: NarratorWavHeader,
    firstPcm: Uint8Array,
  ): void => {
    const Ctor = typeof AudioContext === 'undefined' ? undefined : AudioContext;
    if (stream.format !== 'wav' || typeof Ctor !== 'function') {
      voiceLog(`narrator stream fallback ${stream.utteranceId}: format=${stream.format} context=${typeof Ctor}`);
      stream.fallback = true;
      return;
    }
    let context: AudioContext;
    try {
      context = new Ctor();
    } catch (error) {
      voiceLog(
        `narrator stream fallback ${stream.utteranceId}: AudioContext threw ` +
          `${error instanceof Error ? error.name : String(error)}`,
      );
      stream.fallback = true;
      return;
    }
    stream.context = context;
    stream.header = header;
    stream.nextStartTime = 0;
    if (context.state === 'suspended') {
      void context.resume().catch((error: unknown) => {
        if (stream.stopped || stream.fallback) return;
        voiceLog(
          `narrator stream fallback ${stream.utteranceId}: resume rejected ` +
            `${error instanceof Error ? error.name : String(error)}`,
        );
        fallBackToElement(stream);
      });
    }
    if (firstPcm.length > 0) scheduleNarratorPcm(stream, firstPcm);
  };

  /** The stream state for one utterance; a frame for a new id replaces the previous one. */
  const ensureNarratorStream = (frame: Extract<ServerFrame, { type: 'tts_audio' }>): NarratorStream => {
    const existing = narratorStreamRef.current;
    if (existing !== null && existing.utteranceId === frame.utteranceId && !existing.stopped) {
      return existing;
    }
    if (existing !== null) releaseNarratorStream(existing);
    const stream: NarratorStream = {
      utteranceId: frame.utteranceId,
      format: frame.format,
      header: null,
      context: null,
      fallback: frame.format !== 'wav',
      pending: new Uint8Array(0),
      nextStartTime: 0,
      sources: [],
      lastSource: null,
      lastEnded: false,
      done: false,
      stopped: false,
      acked: false,
    };
    narratorStreamRef.current = stream;
    return stream;
  };

  /** Feeds one `tts_audio` frame to the streaming scheduler. */
  const consumeNarratorAudioFrame = (frame: Extract<ServerFrame, { type: 'tts_audio' }>): void => {
    const stream = ensureNarratorStream(frame);
    if (stream.fallback || stream.stopped) return;
    const bytes = narratorBase64Bytes(frame.audio);
    if (bytes === null) {
      voiceLog(`narrator stream fallback ${frame.utteranceId}: slice ${frame.seq} is not base64`);
      stream.fallback = true;
      return;
    }
    if (frame.seq === 0 && stream.header === null) {
      const header = parseNarratorWavHeader(bytes);
      if (header === null) {
        voiceLog(`narrator stream fallback ${frame.utteranceId}: unreadable WAV header`);
        stream.fallback = true;
        return;
      }
      beginNarratorStream(stream, header, bytes.subarray(Math.min(header.dataStart, bytes.length)));
      return;
    }
    if (stream.header === null) {
      voiceLog(`narrator stream fallback ${frame.utteranceId}: first audio frame was seq ${frame.seq}`);
      stream.fallback = true;
      return;
    }
    scheduleNarratorPcm(stream, bytes);
  };

  return { consumeNarratorAudioFrame, finishNarratorStream };
}
