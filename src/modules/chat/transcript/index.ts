/**
 * The transcript package door. The flat 26-file directory was split into four named leaves —
 * `content/` (render primitives), `rows/` (the message/tool/lazy rows), `selection/` (copy and
 * speak) and `history/` (older-history bar/notice/latch) — each with its own `index.ts`.
 *
 * The parent keeps the surfaces that assemble one transcript (`ChatMessagesPane`) and the rows
 * that own session state (pending message, provider empty state, resident status/badge, work
 * segments, activity dock) plus the closed-surface inventory. Every edge here is one-way:
 * parent → leaves, leaves never import the parent back.
 */
export { default as ActivityDockPanel } from '@/modules/chat/transcript/ActivityDockPanel';
export { default as ChatMessagesPane } from '@/modules/chat/transcript/ChatMessagesPane';
export { default as PendingResidentMessage } from '@/modules/chat/transcript/PendingResidentMessage';
export { default as ProviderSelectionEmptyState } from '@/modules/chat/transcript/ProviderSelectionEmptyState';
export { default as ResidentSessionBadge } from '@/modules/chat/transcript/ResidentSessionBadge';
export { default as ResidentStatusBar } from '@/modules/chat/transcript/ResidentStatusBar';
export { default as WorkSegmentRecord } from '@/modules/chat/transcript/WorkSegmentRecord';
export { TRANSCRIPT_CLOSED_SURFACES } from '@/modules/chat/transcript/closedSurfaceInventory';
export type {
  ClosedSurfaceStrategy,
  TranscriptClosedSurface,
} from '@/modules/chat/transcript/closedSurfaceInventory';
export * from '@/modules/chat/transcript/content';
export * from '@/modules/chat/transcript/rows';
export * from '@/modules/chat/transcript/selection';
export * from '@/modules/chat/transcript/history';
