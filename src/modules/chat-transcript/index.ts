/**
 * Public barrel for the chat-transcript leaf of the chat split. Every cross-module import of this
 * module goes through this file; internal code keeps deep specifiers.
 *
 * The transcript utilities are grouped by concern behind the
 * `utils/transcript` barrel (formatting / grouping / selection / search / geometry), so this
 * file names the public surface rather than the layout of those leaves.
 */
export * as StreamingMarkdownUtils from '@/modules/chat-transcript/utils/transcript/formatting/streamingMarkdown';
export type { ContentRowInput } from '@/modules/chat-transcript/utils/transcript';
export type { EstimateState } from '@/modules/chat-transcript/utils/transcript';
export type { JumpAnchorLock } from '@/modules/chat-transcript/utils/transcript';
export type { LazyRowObserver } from '@/modules/chat-transcript/hooks/useLazyRowObserver';
export type { PrismStyleSheet } from '@/modules/chat-transcript/utils/transcript';
export type { ReplyItem } from '@/modules/chat-transcript/utils/transcript';
export type { ReplyItemRenderContext } from '@/modules/chat-transcript/utils/transcript';
export type { ReplyReference } from '@/modules/chat-transcript/utils/transcript';
export type { SearchTarget } from '@/modules/chat-transcript/utils/transcript';
export type { TranscriptSelectionSnapshot } from '@/modules/chat-transcript/utils/transcript';
export { DEFAULT_ROW_HEIGHT_PX } from '@/modules/chat-transcript/utils/transcript';
export { ESTIMATE_DEADZONE_PX } from '@/modules/chat-transcript/utils/transcript';
export { JUMP_ANCHOR_TOLERANCE_PX } from '@/modules/chat-transcript/utils/transcript';
export { MAX_QUOTED_SELECTION_CHARS } from '@/modules/chat-transcript/hooks/useTranscriptSelection';
export { MIN_SNIPPET_LENGTH } from '@/modules/chat-transcript/utils/transcript';
export { aboveForFraction } from '@/modules/chat-transcript/utils/transcript';
export { buildSyntaxTheme } from '@/modules/chat-transcript/utils/transcript';
export { buildWorkSegmentTitle } from '@/modules/chat-transcript/utils/transcript';
export { calculateDiff } from '@/modules/chat-transcript/utils/transcript';
export { createCachedDiffCalculator } from '@/modules/chat-transcript/utils/transcript';
export { createJumpAnchorLock } from '@/modules/chat-transcript/utils/transcript';
export { createLiveRowId } from '@/modules/chat-transcript/utils/transcript';
export { escapeRegExp } from '@/modules/chat-transcript/utils/transcript';
export { estimateAbove } from '@/modules/chat-transcript/utils/transcript';
export { estimateContent } from '@/modules/chat-transcript/utils/transcript';
export { extractReferenceTargets } from '@/modules/chat-transcript/utils/transcript';
export { extractReplyItems } from '@/modules/chat-transcript/utils/transcript';
export { findLatestReplyItems } from '@/modules/chat-transcript/utils/transcript';
export { findSearchTargetIndex } from '@/modules/chat-transcript/utils/transcript';
export { formatElapsedMs } from '@/modules/chat-transcript/utils/transcript';
export { formatReplyItemUri } from '@/modules/chat-transcript/utils/transcript';
export { formatUsageLimitText } from '@/modules/chat-transcript/utils/transcript';
export { fractionAtAbove } from '@/modules/chat-transcript/utils/transcript';
export { getIntrinsicMessageKey } from '@/modules/chat-transcript/utils/transcript';
export { getMemberActionLabel } from '@/modules/chat-transcript/utils/transcript';
export { groupConsecutiveTools } from '@/modules/chat-transcript/utils/transcript';
export { groupThinkingBursts } from '@/modules/chat-transcript/utils/transcript';
export { thinkingUpdateCountOf } from '@/modules/chat-transcript/utils/transcript';
export { groupWorkSegments } from '@/modules/chat-transcript/utils/transcript';
export { isLiveRowId } from '@/modules/chat-transcript/utils/transcript';
export { isSegmentRunning } from '@/modules/chat-transcript/utils/transcript';
export { isToolGroupItem } from '@/modules/chat-transcript/utils/transcript';
export { isWorkSegment } from '@/modules/chat-transcript/utils/transcript';
export { isWorkSegmentMember } from '@/modules/chat-transcript/utils/transcript';
export { jumpAnchorCorrection } from '@/modules/chat-transcript/utils/transcript';
export { matchReferenceTargets } from '@/modules/chat-transcript/utils/transcript';
export { matchReplyItem } from '@/modules/chat-transcript/utils/transcript';
export { messageAnchorId } from '@/modules/chat-transcript/utils/transcript';
export { nextPxPerMessage } from '@/modules/chat-transcript/utils/transcript';
export { normalizeInlineCodeFences } from '@/modules/chat-transcript/utils/transcript';
export { normalizeReferenceTarget } from '@/modules/chat-transcript/utils/transcript';
export { normalizeSearchSnippet } from '@/modules/chat-transcript/utils/transcript';
export { parseReplyItemUri } from '@/modules/chat-transcript/utils/transcript';
export { parseToolPayload } from '@/modules/chat-transcript/utils/transcript';
export { readCaretQuery } from '@/modules/chat-transcript/utils/transcript';
export { replyItemLabel } from '@/modules/chat-transcript/utils/transcript';
export { resolveReplyReference } from '@/modules/chat-transcript/utils/transcript';
export { rowAtAbove } from '@/modules/chat-transcript/utils/transcript';
export { shouldUpdateEstimate } from '@/modules/chat-transcript/utils/transcript';
export { setTranscriptSelection } from '@/modules/chat-transcript/utils/transcript';
export { splitStreamingMarkdown } from '@/modules/chat-transcript/utils/transcript';
export { stripProposedPlanEnvelope } from '@/modules/chat-transcript/utils/transcript';
export { summarizeDiff } from '@/modules/chat-transcript/utils/transcript';
export { thumbHeightPx } from '@/modules/chat-transcript/utils/transcript';
export { transcriptSelectionStore } from '@/modules/chat-transcript/utils/transcript';
export { useLazyRowObserver } from '@/modules/chat-transcript/hooks/useLazyRowObserver';
export { useTranscriptSelection } from '@/modules/chat-transcript/hooks/useTranscriptSelection';
export { useTranscriptSelectionText } from '@/modules/chat-transcript/hooks/useTranscriptSelectionText';
