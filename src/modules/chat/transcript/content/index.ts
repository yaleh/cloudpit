/**
 * The transcript's content renderers: the primitives one message row draws (attachment files and
 * images, reasoning, streaming markdown, memory citations, the details disclosure) plus the
 * intrinsic-geometry helpers the lazy rows and the history latch read.
 *
 * This leaf points only OUT of the transcript package (`@/modules/chat/ui`, `@/shared/**`). It
 * never imports back into `chat/transcript`, so the split stays a one-way edge.
 */
export { default as ChatMessageFiles } from '@/modules/chat/transcript/content/ChatMessageFiles';
export { default as ChatMessageImages } from '@/modules/chat/transcript/content/ChatMessageImages';
export { MemoryCitations } from '@/modules/chat/transcript/content/MemoryCitations';
export {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from '@/modules/chat/transcript/content/Reasoning';
export type {
  ReasoningContentProps,
  ReasoningProps,
  ReasoningTriggerProps,
} from '@/modules/chat/transcript/content/Reasoning';
export { default as StreamingMarkdown } from '@/modules/chat/transcript/content/StreamingMarkdown';
export { TranscriptDetails } from '@/modules/chat/transcript/content/TranscriptDetails';
export type { TranscriptDetailsProps } from '@/modules/chat/transcript/content/TranscriptDetails';
export {
  atSkippedIntrinsicFallback,
  cancelScheduledFrame,
  intrinsicFallbacksPx,
  PENDING_LAYOUT_MAX_FRAMES,
  scheduleFrame,
  subtreeLayoutIsReady,
} from '@/modules/chat/transcript/content/lazyRowIntrinsicGeometry';
