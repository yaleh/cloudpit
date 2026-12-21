/**
 * Public barrel for the chat-session leaf of the chat split. Every cross-module import of this
 * module goes through this file; internal code keeps deep specifiers.
 */
export type { ActivityControls } from '@/modules/chat-session/hooks/useActivityControls';
export type { ActivityDockInput } from '@/modules/chat-session/utils/session/freshness/activityDockView';
export type { ActivityDockView } from '@/modules/chat-session/utils/session/freshness/activityDockView';
export type { ActivityFrame } from '@/modules/chat-session/utils/session/freshness/activityFreshness';
export type { ActivityLiveness } from '@/modules/chat-session/utils/session/freshness/activityFreshness';
export type { ChatSessionScroll, ChatSessionScrollArgs } from '@/modules/chat-session/hooks/chatSessionScrollController';
export type { CreatedChatSession } from '@/modules/chat-session/utils/session/sessionCreation';
export type { ForegroundTool } from '@/modules/chat-session/hooks/useActivityControls';
export type { InputOutlineEntry } from '@/modules/chat-session/store/core/sessionOutline';
export type { OutlineJumpTarget } from '@/modules/chat-session/store/core/sessionOutline';
export type { OutlineState } from '@/modules/chat-session/store/core/sessionOutline';
export type { SendDelivery } from '@/modules/chat-session/utils/session/delivery/sendDelivery';
export type { SessionOutlineStatus } from '@/modules/chat-session/store/core/sessionOutline';
export type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
export type { TurnInterruptedReading } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';
export { INTERRUPTED_TOOL_RESULT_CONTENT } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';
export { MarkdownWorkspaceContext } from '@/modules/chat-session/context/MarkdownWorkspaceContext';
export { OLDER_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { OLDER_PAGE_TOP_EDGE_PX } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { OUTLINE_PREVIEW_MAX_CHARS } from '@/modules/chat-session/store/core/sessionOutline';
export { OUTLINE_REFRESH_TTL_MS } from '@/modules/chat-session/store/core/sessionOutline';
export { RESIDENT_PENDING_MESSAGE_TYPE } from '@/modules/chat-session/hooks/useChatMessages';
export { SESSION_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { TranscriptRenderContext } from '@/modules/chat-session/context/TranscriptRenderContext';
export { UNATTENDED_DIVIDER_MESSAGE_TYPE } from '@/modules/chat-session/hooks/useChatMessages';
export { UNATTENDED_TURN_MESSAGE_TYPE } from '@/modules/chat-session/hooks/useChatMessages';
export { UNCONFIRMED_TURN_LABEL_MS } from '@/modules/chat-session/utils/session/freshness/activityDockView';
export { UNREACHABLE_STOP_REASON_KEY } from '@/modules/chat-session/utils/session/freshness/activityDockView';
export { activityPhaseLabelKey } from '@/modules/chat-session/utils/session/freshness/activityDockView';
export { applyActivityFrame } from '@/modules/chat-session/hooks/useSessionActivity';
export { applyCommandLifecycleToRows } from '@/modules/chat-session/hooks/useSessionStore';
export { buildClaudeToolPermissionEntry } from '@/modules/chat-session/utils/session/permissions/chatPermissions';
export { buildSessionMessagesUrl } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { collapseMonitorEventRows } from '@/modules/chat-session/hooks/useChatMessages';
export { createActivityFreshness } from '@/modules/chat-session/utils/session/freshness/activityFreshness';
export { createChatSession } from '@/modules/chat-session/utils/session/sessionCreation';
export { createChatSessionScroll } from '@/modules/chat-session/hooks/chatSessionScrollController';
export { createMessageHistoryRefreshCoordinator } from '@/modules/chat-session/utils/session/delivery/messageHistoryRefreshCoordinator';
export { createOutlineState } from '@/modules/chat-session/store/core/sessionOutline';
export { createSendDelivery, mintDeliveryId } from '@/modules/chat-session/utils/session/delivery/sendDelivery';
export { default as PermissionContext } from '@/modules/chat-session/context/PermissionContext';
export { deriveActivityDockView } from '@/modules/chat-session/utils/session/freshness/activityDockView';
export { ensureSessionOutline } from '@/modules/chat-session/store/core/sessionOutline';
export { findLatestPageOverlapLength } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { findPendingForegroundTool } from '@/modules/chat-session/hooks/useActivityControls';
export { findTaskByToolUseId } from '@/modules/chat-session/hooks/useSessionActivity';
export { formatToolInputForDisplay } from '@/modules/chat-session/utils/session/permissions/chatPermissions';
export { grantClaudeToolPermission } from '@/modules/chat-session/utils/session/permissions/chatPermissions';
export { hasReachedCachedTailTimeBoundary } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { isOutlineUserTurn } from '@/modules/chat-session/store/core/sessionOutline';
export { isResidentPendingOutlineRow } from '@/modules/chat-session/store/core/sessionOutline';
export { mergeLatestServerPage } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { mergeOlderServerPage } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { mergeSessionRows } from '@/modules/chat-session/hooks/useSessionStore';
export { pickFresherTokenUsage } from '@/modules/chat-session/utils/session/freshness/tokenUsageFreshness';
export { normalizedToChatMessages } from '@/modules/chat-session/hooks/useChatMessages';
export { outlineAddressOf } from '@/modules/chat-session/store/core/sessionOutline';
export { findUnansweredUserTurn } from '@/modules/chat-session/hooks/useChatMessages';
export { applyDerivedSendFailure } from '@/modules/chat-session/hooks/useChatMessages';
export { applyTurnInterruptedToTranscript } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';
export { planLatestPageBridge } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { planOlderPageTopEdge } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export type { OlderHistoryInput, OlderHistoryReading, OlderHistoryState } from '@/modules/chat-session/utils/session/history/olderHistoryState';
export { selectOlderHistory } from '@/modules/chat-session/utils/session/history/olderHistoryState';
export type {
  TranscriptSourceAccessPhase,
  TranscriptSourceAccessReading,
} from '@/modules/chat-session/store/core/sessionSourceAccess';
export {
  createTranscriptSourceAccessLedger,
  readTranscriptSourceAccess,
} from '@/modules/chat-session/store/core/sessionSourceAccess';
export {
  admitOlderPageOperation,
  createOlderPageOperationLedger,
  createOlderPageOperationLedgerStore,
  isOlderPageOperationLatched,
  isOlderPageReadLatched,
  noteOlderPageAttempt,
  olderPageCursorRevision,
  settleOlderPageOperation,
} from '@/modules/chat-session/store/session/sessionHistoryOperation';
export type {
  OlderPageOperationKey,
  OlderPageReadStrategy,
} from '@/modules/chat-session/store/session/sessionHistoryOperation';
export type { OlderPageFetchResult } from '@/modules/chat-session/store/session/sessionOlderPageRead';
export { createEmptySlot } from '@/modules/chat-session/store/core/sessionStoreSlot';
export { previewOf } from '@/modules/chat-session/store/core/sessionOutline';
export { projectInputOutline } from '@/modules/chat-session/store/core/sessionOutline';
export { resolveTranscriptScrollDirection } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { CHAT_SEND_ACCEPTED_KIND, readSendDeliveryTimeoutMs } from '@/modules/chat-session/utils/session/delivery/sendDelivery';
export { readSessionActivityView } from '@/modules/chat-session/hooks/useSessionActivity';
export { removeOptimisticUserEchoes } from '@/modules/chat-session/utils/session/history/sessionMessageReconciliation';
export { resetSessionActivityStore } from '@/modules/chat-session/hooks/useSessionActivity';
export { residentPendingRow } from '@/modules/chat-session/hooks/useSessionStore';
export { resolveLatestPagePagination } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
export { safeLocalStorage } from '@/modules/chat-session/utils/session/permissions/chatStorage';
export { selectActiveTasks } from '@/modules/chat-session/hooks/useSessionActivity';
export { selectOutlineJump } from '@/modules/chat-session/store/core/sessionOutline';
export { subscribeTargetFor } from '@/modules/chat-session/utils/session/delivery/replayCursor';
export { turnIdentityOfBlock } from '@/modules/chat-session/utils/session/history/turnEchoMembership';
export { useActivityControls } from '@/modules/chat-session/hooks/useActivityControls';
export { useActivityDockTurn } from '@/modules/chat-session/hooks/useActivityDockTurn';
export { useActivityFreshness } from '@/modules/chat-session/hooks/useActivityFreshness';
export { useChatProviderState } from '@/modules/chat-session/hooks/useChatProviderState';
export { useChatRealtimeHandlers } from '@/modules/chat-session/hooks/useChatRealtimeHandlers';
export { useChatSessionState } from '@/modules/chat-session/hooks/useChatSessionState';
export { useIsExportingTranscript } from '@/modules/chat-session/context/TranscriptRenderContext';
export { useMarkdownWorkspaceProjectId } from '@/modules/chat-session/context/MarkdownWorkspaceContext';
export { usePermission } from '@/modules/chat-session/context/PermissionContext';
export { useSessionActivity } from '@/modules/chat-session/hooks/useSessionActivity';
export { useSessionStore } from '@/modules/chat-session/hooks/useSessionStore';
export { useTaskByToolUseId } from '@/modules/chat-session/hooks/useSessionActivity';
export { useTranscriptScrollController } from '@/modules/chat-session/scroll/useTranscriptScrollController';
