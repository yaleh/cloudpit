/**
 * The public shape of one Live Voice session, as the bar reads and drives it.
 *
 * Extracted from `voiceRealtimeController.ts` so the controller body stays the
 * behaviour and these declarations stay the contract. Re-exported unchanged.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { VoiceRealtimeSegmentOutcome } from '@/shared/types';
import type { PacedAudioSourceOptions } from '@/modules/chat-voice/voice-realtime/audio/audioSource';
import type {
  VoiceRealtimeCaption,
  VoiceRealtimeDelivery,
} from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes';

/**
 * Where a Live Voice connection is, as the bar renders it (GOAL-033 / AC-316).
 * There is no draft/send step: a model-proposed `session_send` executes the
 * moment it is called. `arming` is the window between `state: open` and the
 * first captured frame.
 */
export type VoiceRealtimePhase = 'idle' | 'connecting' | 'arming' | 'listening' | 'muted' | 'failed';

/** One `session_send` the proxy refused, as the page reads it. */
export type VoiceRealtimeRefusal = {
  /** The proxy's reason code; the page keys copy off this, never off the text. */
  reason: string;
  /** How many messages were already waiting when this one was refused. */
  depth: number;
  /** How many UTF-8 bytes were waiting (plus the refused message). */
  bytes: number;
};

/** A stop the proxy carried out, as the page reads it (the `stopped` frame). */
export type VoiceRealtimeStopped = {
  aborted: boolean;
  depth: number;
};

/** What the bar reads and drives. */
export type VoiceRealtimeSession = {
  /** The current phase; the bar renders its indicator from this. */
  phase: VoiceRealtimePhase;
  /** Whether the audio source has produced its first frame (see the `arming` window). */
  captureReady: boolean;
  /** The last non-recoverable failure message, or null. */
  error: string | null;
  /** The machine-readable class of `error` (`SPEND_LIMIT`, `SOCKET_ERROR`, …). */
  errorCode: string | null;
  /** The deadline (seconds) an unanswered spoken turn expired at, or null. */
  unansweredSeconds: number | null;
  /** The model heard the last utterance and chose not to forward it. */
  heardNotForwarded: boolean;
  /** What the model has heard so far, oldest utterance first (AC-317). Display only. */
  captions: readonly VoiceRealtimeCaption[];
  /** Instructions the server confirmed as delivered, oldest first. */
  deliveries: readonly VoiceRealtimeDelivery[];
  /** True between the proxy accepting a `session_send` and confirming it (AC-327). */
  delivering: boolean;
  /** How many of the person's messages are waiting, as the proxy last reported it. */
  queuedDepth: number;
  /** How many UTF-8 bytes are waiting, as the proxy last reported it. */
  queuedBytes: number;
  /** The one message the relay is holding while the session is busy, or ''. */
  pendingMessage: string;
  /** The newest delivery the host has not dequeued yet, or ''. */
  queuedDeliveryText: string;
  /** The utterances the proxy refused and no delivery ever took over (AC6). */
  undelivered: readonly string[];
  /** The last `session_send` the proxy refused because the queue was full, or null. */
  refusal: VoiceRealtimeRefusal | null;
  /** The most recent stop the proxy carried out, or null. */
  stopped: VoiceRealtimeStopped | null;
  /** Loudness of the most recent captured frame, 0..1 (a ref; changes at audio rate). */
  levelRef: MutableRef<number>;
  /** True while the microphone's capture context is suspended and being resumed. */
  micSuspended: boolean;
  /** When this connection began, in epoch ms; null while none is open. */
  connectedAt: number | null;
  /** True once the voice connection is not usable under a live mode. */
  disconnected: boolean;
  /** The automatic reconnect under way after a network drop, or null. */
  reconnecting: { attempt: number; of: number } | null;
  /** How many utterances the connection closed on without them reaching the screen. */
  closedUnshown: number;
  /** The relay segments this connection closed that produced no transcript. */
  unrecognizedSeqs: readonly number[];
  /** The relay segments reported UNCERTAIN or LOST, in spoken order (AC-366→AC-367). */
  segmentOutcomes: readonly VoiceRealtimeSegmentOutcome[];
  /** Opens the Realtime session and starts continuous microphone capture. */
  start: () => void;
  /** Opens the session and replays an uploaded file (test-only, AC-315/AC-316). */
  startWithFile: (file: File, options?: PacedAudioSourceOptions) => void;
  /** Pauses sending audio frames without closing the connection. */
  mute: () => void;
  /** Resumes sending audio frames on the still-open connection. */
  unmute: () => void;
  /** Closes the connection and releases capture. The only way to fully stop. */
  end: () => void;
};

export type { PacedAudioSourceOptions };
