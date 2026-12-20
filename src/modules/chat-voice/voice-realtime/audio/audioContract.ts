/**
 * The frame shape and source interface every voice-realtime audio source shares.
 *
 * A live microphone and an uploaded fixture both end up producing the same
 * {@link VoiceRealtimeAudioFrame}, so socket-framing and PCM16 encoding run identically
 * regardless of where the audio came from. This is the zero-outbound leaf the source
 * implementations and their consumers depend on.
 */

/** One captured frame: raw samples at the rate they were produced. */
export type VoiceRealtimeAudioFrame = { samples: Float32Array; sourceRate: number };

/**
 * A browser-forced change to the microphone's capture `AudioContext`, reported by
 * `microphoneAudioSource`.
 *
 * A mobile browser suspends the capture context on its own — a notification sound, a Bluetooth
 * route change, a power policy — with no page navigation and no user action, and a suspended
 * context stops the worklet delivering frames: a microphone that goes dead silently. `suspended:
 * true` is that state (the source is attempting a resume); `suspended: false` is capture live
 * again. `detail` is the console-only explanation — the consumer logs it, and it is never
 * rendered as an error (see `useVoiceRealtimeSession`'s `micSuspended`).
 */
export type VoiceRealtimeMicSuspension = {
  suspended: boolean;
  detail: string;
};

/** Where the hook pulls frames from — abstracts mic vs. upload. */
export type VoiceRealtimeAudioSource = {
  /**
   * Starts producing frames, invoking `onFrame` for each one until `stop()`.
   *
   * `onMicSuspension` is optional and only the microphone ever calls it: an uploaded file decodes
   * through an `AudioContext` the browser does not run a capture graph on, so the file sources
   * ignore the parameter entirely.
   */
  start(
    onFrame: (frame: VoiceRealtimeAudioFrame) => void,
    onMicSuspension?: (event: VoiceRealtimeMicSuspension) => void,
  ): Promise<void>;
  /** Releases whatever the source holds (a microphone stream, a decode context). Safe to call twice. */
  stop(): void;
};

/** The window a file source chunks into, matching the real worklet's own frame size. */
export const FILE_FRAME_SECONDS = 0.02;

/** The same window as {@link FILE_FRAME_SECONDS}, in the milliseconds the paced source schedules on. */
export const FILE_FRAME_MS = FILE_FRAME_SECONDS * 1000;
