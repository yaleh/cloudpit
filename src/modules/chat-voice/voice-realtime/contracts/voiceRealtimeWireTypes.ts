/**
 * The `/voice-realtime` wire shapes and the connection-scoped readings they
 * carry, extracted from `voiceRealtimeController.ts`.
 *
 * `ServerFrame` is the one inbound union; the protocol module's ack type is
 * consumed directly so the wire shape and its consumer cannot drift.
 */
import type { VoiceRealtimeSegmentAck } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeProtocol';

/** One outbound server frame (the protocol `/voice-realtime` answers with). */
export type ServerFrame =
  | { type: 'state'; state: string; protocol?: string }
  | { type: 'ready'; protocol?: string }
  /** `seq` is the relay segment the transcript was spoken in, or null when none. */
  | { type: 'caption'; itemId: string; text: string; final: boolean; seq?: number | null }
  | { type: 'queued'; depth?: number; bytes?: number }
  /** The ONE message the relay is HOLDING while Claude is busy; empty text is the clear. */
  | { type: 'pending'; text?: string; bytes?: number }
  | { type: 'refused'; reason: string; depth?: number; bytes?: number }
  | {
      type: 'sent';
      sessionId: string;
      result: unknown;
      message?: string;
      depth?: number;
      bytes?: number;
      /** The conversation boundary this sentence answers; absent when the relay cannot say. */
      coveredThroughItemId?: string;
    }
  | VoiceRealtimeSegmentAck
  /** One spoken turn the endpoint never answered. */
  | { type: 'turn_unanswered'; seconds: number }
  /** The model heard the person and chose NOT to forward their words. */
  | { type: 'heard_not_forwarded' }
  /** The proxy carried out a stop; `depth` is how many messages are STILL waiting. */
  | { type: 'stopped'; aborted: boolean; depth?: number }
  /** A narration the narrator layer wants spoken, and the cut that ends it. */
  | { type: 'narrator_speak'; utteranceId: string; text: string }
  | { type: 'narrator_stop'; utteranceId: string; reason?: string }
  /** The server asks for the output of the run that just ended. */
  | { type: 'run_output_request'; requestId: string }
  /** The narrator's synthesized audio: bounded base64 slices, a done, or a named refusal. */
  | { type: 'tts_audio'; utteranceId: string; seq: number; audio: string; format: string; sampleRate: number }
  | {
      type: 'tts_done';
      utteranceId: string;
      frames: number;
      bytes: number;
      durationMs: number | null;
      characters: number;
    }
  | {
      type: 'tts_error';
      utteranceId: string;
      code: string;
      message: string;
      upstreamCode?: string;
      httpStatus?: number;
    }
  /** Which of the person's delivered commands the host's queue STILL holds. */
  | { type: 'queue_reconcile'; queuedMessageUuids?: string[] }
  /** The proxy's correction of the waiting depth after a drain. */
  | { type: 'queue_depth'; depth?: number; bytes?: number }
  | { type: 'error'; code: string; message: string; recoverable?: true };

/** The audio the server is still assembling for ONE narrator utterance. */
export type NarratorTtsBuffer = {
  utteranceId: string;
  format: string;
  sampleRate: number;
  chunks: Map<number, string>;
};

/** The narrator utterance whose `<audio>` element is playing now. */
export type NarratorPlaying = { utteranceId: string; url: string };

/** The MIME type one TTS container is decoded as. */
export const NARRATOR_TTS_MIME: Record<string, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  opus: 'audio/ogg',
  pcm: 'audio/L16',
};

/** The waits before each automatic reconnect after a network drop. */
export const VOICE_RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000] as const;

/** How long the transcript must stay quiet before the C2 context pack is re-sent. */
export const VOICE_CONTEXT_RESEND_DEBOUNCE_MS = 2_500;

/** How long a committed segment is given to produce a transcript. */
export const SEGMENT_TRANSCRIPT_GRACE_MS = 6_000;

/** One console line per lifecycle event of a Live Voice connection. */
export function voiceLog(message: string): void {
  console.info(`[voice-realtime] ${message}`);
}

/** The `queuedMessageUuid` a `sent` frame's `result` carries, or null. */
export function readQueuedMessageUuid(result: unknown): string | null {
  if (typeof result !== 'object' || result === null) return null;
  const uuid = (result as { queuedMessageUuid?: unknown }).queuedMessageUuid;
  return typeof uuid === 'string' && uuid !== '' ? uuid : null;
}

/** The conversation boundary a `sent` frame reports, or null when it reports none. */
export function readCoveredThroughItemId(frame: { coveredThroughItemId?: unknown }): string | null {
  const value = frame.coveredThroughItemId;
  return typeof value === 'string' && value !== '' ? value : null;
}
