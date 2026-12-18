/**
 * The `audio/` package barrel: one shared audio-frame source for the Live Voice hook
 * (GOAL-031 / AC-315). A live microphone and an uploaded fixture file both end up producing the
 * same {@link VoiceRealtimeAudioFrame} shape, so the socket-framing and PCM16 encoding in the hook
 * runs identically regardless of where the audio came from.
 *
 * The implementations live beside this barrel, split by seam: the contract/types and frame window
 * (`audioContract`), the permissioned acquisition + pre-warm cache (`microphoneAcquisition`), the
 * live microphone (`microphoneSource`), the one-shot upload fixture (`fileSource`) and its
 * real-time paced variant (`pacedFileSource`). Callers keep the single `audioSource` specifier.
 */
export type {
  VoiceRealtimeAudioFrame,
  VoiceRealtimeAudioSource,
  VoiceRealtimeMicSuspension,
} from '@/modules/chat-voice/voice-realtime/audio/audioContract';
export {
  releaseWarmMicrophoneSource,
  warmMicrophoneSource,
} from '@/modules/chat-voice/voice-realtime/audio/microphoneAcquisition';
export { microphoneAudioSource } from '@/modules/chat-voice/voice-realtime/audio/microphoneSource';
export { fileAudioSource } from '@/modules/chat-voice/voice-realtime/audio/fileSource';
export {
  pacedFileAudioSource,
  type PacedAudioSource,
  type PacedAudioSourceOptions,
} from '@/modules/chat-voice/voice-realtime/audio/pacedFileSource';
