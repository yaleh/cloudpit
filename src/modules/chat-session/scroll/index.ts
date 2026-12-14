/**
 * Transcript-scroll sub-package of `chat-session`.
 *
 * The viewport owner and its supporting readers moved out of `hooks/` so that package stays a
 * set of chat-session controllers rather than carrying the whole scroll subsystem: the
 * React-free scroll controller, its geometry, first-open settle, restore anchor, search anchor
 * and the two React bindings. Consumers reach the scroll surface through this barrel.
 *
 * `useTranscriptScrollController` re-exports the controller's types; it is named here rather
 * than star-exported so the barrel does not declare the same two types twice.
 */
export * from '@/modules/chat-session/scroll/transcriptFirstOpenSettle';
export * from '@/modules/chat-session/scroll/transcriptRestoreAnchor';
export * from '@/modules/chat-session/scroll/transcriptScrollController';
export * from '@/modules/chat-session/scroll/transcriptScrollGeometry';
export * from '@/modules/chat-session/scroll/transcriptSearchAnchor';
export * from '@/modules/chat-session/scroll/useTranscriptScrollIntentListeners';
export { useTranscriptScrollController } from '@/modules/chat-session/scroll/useTranscriptScrollController';
