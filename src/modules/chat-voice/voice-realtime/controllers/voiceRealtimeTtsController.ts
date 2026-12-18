/**
 * Narrator TTS playback for one Live Voice connection (GOAL-047): the pacing
 * ack, the streaming path's terminal handling, the element/Blob fallback and
 * the cut that silences an utterance.
 *
 * Extracted verbatim from `voiceRealtimeController.ts`. The streaming helpers
 * live in `voiceRealtimeNarratorStreamController.ts`; this module owns the
 * socket-scoped ack and the element path.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import { releaseNarratorStream, type NarratorStream } from '@/modules/chat-voice/voice-realtime/audio/narratorWav';
import {
  NARRATOR_TTS_MIME,
  voiceLog,
  type NarratorPlaying,
  type NarratorTtsBuffer,
  type ServerFrame,
} from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';
import { createNarratorStream } from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeNarratorStreamController';

/** The refs every narrator playback path reads and writes. */
export type NarratorPlaybackRefs = {
  narratorAudioRef: MutableRef<HTMLAudioElement | null>;
  narratorTtsRef: MutableRef<NarratorTtsBuffer | null>;
  narratorPlayingRef: MutableRef<NarratorPlaying | null>;
  narratorStreamRef: MutableRef<NarratorStream | null>;
};

export type NarratorTtsArgs = NarratorPlaybackRefs & {
  socket: WebSocket;
  socketRef: MutableRef<WebSocket | null>;
};

export type NarratorTtsRuntime = {
  consumeNarratorAudioFrame: (frame: Extract<ServerFrame, { type: 'tts_audio' }>) => void;
  finishNarratorTts: (frame: Extract<ServerFrame, { type: 'tts_done' }>) => void;
  handleTtsAudio: (frame: Extract<ServerFrame, { type: 'tts_audio' }>) => void;
  ackNarratorDone: (utteranceId: string) => void;
};

/** Cuts playback and drops any bytes still being assembled. */
export function stopNarratorPlayback(refs: NarratorPlaybackRefs): void {
  const { narratorAudioRef, narratorTtsRef, narratorPlayingRef, narratorStreamRef } = refs;
  const playing = narratorPlayingRef.current;
  narratorPlayingRef.current = null;
  narratorTtsRef.current = null;
  const stream = narratorStreamRef.current;
  narratorStreamRef.current = null;
  if (stream !== null) {
    releaseNarratorStream(stream);
  }
  if (playing !== null) {
    URL.revokeObjectURL(playing.url);
  }
  const audio = narratorAudioRef.current;
  if (audio !== null) {
    try {
      audio.pause();
    } catch {
      /* an element the browser already detached */
    }
    audio.removeAttribute('src');
  }
}

export function createNarratorTts(args: NarratorTtsArgs): NarratorTtsRuntime {
  const { socket, socketRef, narratorAudioRef, narratorTtsRef, narratorPlayingRef, narratorStreamRef } = args;

  /** Answers the narrator queue's pacing ack, guarded by socket identity. */
  const ackNarratorDone = (utteranceId: string): void => {
    if (socketRef.current !== socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    socket.send(JSON.stringify({ type: 'narrator_done', utteranceId }));
    voiceLog(`narrator done ${utteranceId}`);
  };

  const streamRuntime = createNarratorStream({ narratorStreamRef, ackNarratorDone });

  /** Plays one narrator utterance after its last `tts_audio` slice (`tts_done`). */
  const playNarratorTts = (frame: Extract<ServerFrame, { type: 'tts_done' }>): void => {
    const buffer = narratorTtsRef.current;
    narratorTtsRef.current = null;
    if (buffer === null || buffer.utteranceId !== frame.utteranceId) {
      voiceLog(`tts done without bytes utterance=${frame.utteranceId}`);
      ackNarratorDone(frame.utteranceId);
      return;
    }

    const parts: Uint8Array[] = [];
    let total = 0;
    for (let seq = 0; seq < frame.frames; seq += 1) {
      const chunk = buffer.chunks.get(seq);
      if (chunk === undefined) {
        voiceLog(`tts missing seq=${seq} utterance=${frame.utteranceId} frames=${frame.frames}`);
        continue;
      }
      try {
        const raw = atob(chunk);
        const bytes = new Uint8Array(raw.length);
        for (let index = 0; index < raw.length; index += 1) {
          bytes[index] = raw.charCodeAt(index);
        }
        parts.push(bytes);
        total += bytes.length;
      } catch {
        voiceLog(`tts chunk not base64 seq=${seq} utterance=${frame.utteranceId}`);
      }
    }
    if (total !== frame.bytes) {
      voiceLog(
        `tts bytes deviation assembled=${total} declared=${frame.bytes} utterance=${frame.utteranceId}`,
      );
    }
    if (total === 0) {
      voiceLog(`tts done with no audio utterance=${frame.utteranceId}`);
      ackNarratorDone(frame.utteranceId);
      return;
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.length;
    }
    const blob = new Blob([merged], { type: NARRATOR_TTS_MIME[buffer.format] ?? 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const previous = narratorPlayingRef.current;
    if (previous !== null) {
      URL.revokeObjectURL(previous.url);
    }
    narratorPlayingRef.current = { utteranceId: frame.utteranceId, url };

    const audio = narratorAudioRef.current ?? (narratorAudioRef.current = new Audio());
    const finish = (reason: string): void => {
      const playing = narratorPlayingRef.current;
      if (playing === null || playing.utteranceId !== frame.utteranceId) {
        return;
      }
      narratorPlayingRef.current = null;
      URL.revokeObjectURL(url);
      if (reason !== 'ended') {
        voiceLog(`narrator playback ${reason} utterance=${frame.utteranceId}`);
      }
      ackNarratorDone(frame.utteranceId);
    };
    audio.onended = () => finish('ended');
    audio.onerror = () => finish('error');
    audio.src = url;
    audio.load();
    const started = audio.play();
    if (started && typeof started.catch === 'function') {
      started.catch((error: unknown) => {
        finish(`rejected:${error instanceof Error ? error.name : String(error)}`);
      });
    }
  };

  /** Handles `tts_done` for both playback paths. */
  const finishNarratorTts = (frame: Extract<ServerFrame, { type: 'tts_done' }>): void => {
    const stream = narratorStreamRef.current;
    if (
      stream !== null &&
      stream.utteranceId === frame.utteranceId &&
      stream.header !== null &&
      !stream.fallback &&
      !stream.stopped
    ) {
      narratorTtsRef.current = null;
      stream.done = true;
      if (stream.sources.length === 0 || stream.lastEnded) streamRuntime.finishNarratorStream(stream);
      return;
    }
    playNarratorTts(frame);
  };

  /** Buffers one `tts_audio` slice and, when it is the header, starts streaming it. */
  const handleTtsAudio = (frame: Extract<ServerFrame, { type: 'tts_audio' }>): void => {
    const existing = narratorTtsRef.current;
    const buffer: NarratorTtsBuffer =
      existing !== null && existing.utteranceId === frame.utteranceId
        ? existing
        : {
            utteranceId: frame.utteranceId,
            format: frame.format,
            sampleRate: frame.sampleRate,
            chunks: new Map(),
          };
    buffer.chunks.set(frame.seq, frame.audio);
    narratorTtsRef.current = buffer;
    streamRuntime.consumeNarratorAudioFrame(frame);
  };

  return {
    consumeNarratorAudioFrame: streamRuntime.consumeNarratorAudioFrame,
    finishNarratorTts,
    handleTtsAudio,
    ackNarratorDone,
  };
}
