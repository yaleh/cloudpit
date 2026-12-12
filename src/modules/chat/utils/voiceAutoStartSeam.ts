/**
 * The file-injection seam that tells this page not to touch the microphone.
 *
 * A spec that declares `window.__voiceRealtimeSkipAutoStart` is capturing audio
 * itself, so Live Voice must not open `getUserMedia` at all. The rule therefore
 * has to hold at EVERY microphone call site — the capture-start effect in
 * `ChatInterface` and the tap's warm-up — which is why it lives beside the page
 * rather than inline at one of them.
 *
 * Used by `src/modules/chat/ChatInterface.tsx` only.
 */
export function skipsVoiceAutoStart(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as Record<string, unknown>).__voiceRealtimeSkipAutoStart)
  );
}
