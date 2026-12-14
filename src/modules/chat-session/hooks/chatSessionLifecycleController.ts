/**
 * The session lifecycle of one chat pane: the refresh coordinator, the
 * store-based first-page load, and the hidden refresh signal. Composed by
 * `chatSessionController.ts` on the same shared hook runtime.
 */
import { subscribeTargetFor } from '@/modules/chat-session/utils/session/delivery/replayCursor';
import { SESSION_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import { createMessageHistoryRefreshCoordinator } from '@/modules/chat-session/utils/session/delivery/messageHistoryRefreshCoordinator';
import { pickFresherTokenUsage } from '@/modules/chat-session/utils/session/freshness/tokenUsageFreshness';
import { INITIAL_DRAWN_MESSAGES } from '@/modules/chat-session/hooks/chatSessionWindowController';
import type { TranscriptViewportAuthorization } from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { ChatReplayCursorMap, Project, ProjectSession, SessionActivityMap } from '@/shared/types';

export type ChatSessionLifecycleArgs = {
  hooks: ReactFreeHooks;
  isActive: boolean;
  isProcessing: boolean;
  activeSessionId: string | null;
  currentSessionId: string | null;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  resetStreamingState: () => void;
  statusCheckSentAtRef: MutableRef<Map<string, number>>;
  lastSeqRef: MutableRef<ChatReplayCursorMap>;
  sessionStore: SessionStore;
  captureDataAuthorization: () => TranscriptViewportAuthorization | undefined;
  isDataAuthorizationCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  isJumpActive: () => boolean;
  processingSessionsRef: MutableRef<SessionActivityMap | undefined>;
  isActiveRef: MutableRef<boolean>;
  activeSessionIdRef: MutableRef<string | null>;
  messagesOffsetRef: MutableRef<number>;
  lastLoadedSessionKeyRef: MutableRef<string | null>;
  inFlightFirstPageKeyRef: MutableRef<string | null>;
  allMessagesLoadedRef: MutableRef<boolean>;
  loadAllFinishedTimerRef: MutableRef<ReturnType<typeof setTimeout> | null>;
  /** Reads the bounded older pages a short fresh attached-latest first open needs. */
  fillAttachedLatestWindow: (sessionId: string, isStillCurrent: () => boolean) => void;
  setCurrentSessionId: (value: string | null) => void;
  setIsLoadingSessionMessages: (value: boolean) => void;
  setHasMoreMessages: (value: boolean) => void;
  setTotalMessages: (value: number) => void;
  setLiveFrame: (value: Record<string, unknown> | null) => void;
  setAuthoritativeReading: (
    action: Record<string, unknown> | null | ((previous: Record<string, unknown> | null) => Record<string, unknown> | null),
  ) => void;
  setDrawnMessageCount: (action: number | ((previous: number) => number)) => void;
  setAllMessagesLoaded: (value: boolean) => void;
  setIsLoadingAllMessages: (value: boolean) => void;
  setLoadAllJustFinished: (value: boolean) => void;
};

export type ChatSessionLifecycle = {
  requestLatestMessages: (sessionId: string, allowNetwork?: boolean) => Promise<void>;
};

export function createChatSessionLifecycle(args: ChatSessionLifecycleArgs): ChatSessionLifecycle {
  const {
    hooks,
    isActive,
    isProcessing,
    activeSessionId,
    currentSessionId,
    selectedProject,
    selectedSession,
    ws,
    sendMessage,
    resetStreamingState,
    statusCheckSentAtRef,
    lastSeqRef,
    sessionStore,
    captureDataAuthorization,
    isDataAuthorizationCurrent,
    isJumpActive,
    processingSessionsRef,
    isActiveRef,
    activeSessionIdRef,
    messagesOffsetRef,
    lastLoadedSessionKeyRef,
    inFlightFirstPageKeyRef,
    allMessagesLoadedRef,
    loadAllFinishedTimerRef,
    fillAttachedLatestWindow,
    setCurrentSessionId,
    setIsLoadingSessionMessages,
    setHasMoreMessages,
    setTotalMessages,
    setLiveFrame,
    setAuthoritativeReading,
    setDrawnMessageCount,
    setAllMessagesLoaded,
    setIsLoadingAllMessages,
    setLoadAllJustFinished,
  } = args;

  const latestRefreshExecutorRef = hooks.useRef<(sessionId: string) => Promise<boolean | void>>(async () => true);
  latestRefreshExecutorRef.current = async (sessionId: string) => {
    const authorization = captureDataAuthorization();
    const result = await sessionStore.refreshLatestFromServer(sessionId, {
      limit: SESSION_MESSAGES_PAGE_SIZE,
      canRequest: () => (
        isActiveRef.current
        && activeSessionIdRef.current === sessionId
        && (!authorization || isDataAuthorizationCurrent(authorization))
      ),
    });
    if (authorization && !isDataAuthorizationCurrent(authorization)) return false;
    const slot = result.slot;
    if (slot && activeSessionIdRef.current === sessionId) {
      setHasMoreMessages(slot.hasMore);
      setTotalMessages(slot.total);
      messagesOffsetRef.current = slot.offset;
      if (slot.tokenUsage !== undefined) {
        setAuthoritativeReading((current) => pickFresherTokenUsage(current, (slot.tokenUsage as Record<string, unknown> | null) ?? null));
      }
    }
    return !result.deferred;
  };

  const refreshCoordinatorRef = hooks.useRef<ReturnType<typeof createMessageHistoryRefreshCoordinator> | null>(null);
  if (!refreshCoordinatorRef.current) refreshCoordinatorRef.current = createMessageHistoryRefreshCoordinator((sessionId) => latestRefreshExecutorRef.current(sessionId), (sessionId) => isActiveRef.current && activeSessionIdRef.current === sessionId);

  const requestLatestMessages = hooks.useCallback((sessionId: string, allowNetwork = isActiveRef.current) => {
    if (isJumpActive()) return Promise.resolve();
    return refreshCoordinatorRef.current?.request(sessionId, allowNetwork) ?? Promise.resolve();
  }, []);

  hooks.useEffect(() => {
    if (!selectedSession || !selectedProject || !ws) return;

    statusCheckSentAtRef.current.set(selectedSession.id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [subscribeTargetFor(selectedSession.id, lastSeqRef.current.get(selectedSession.id))],
    });
  }, [lastSeqRef, selectedProject, selectedSession, sendMessage, statusCheckSentAtRef, ws]);

  // Main session loading effect — store-based; its deps are intentionally
  // narrower than the values it reads.
  hooks.useEffect(() => {
    if (!selectedSession || !selectedProject) {
      // A freshly created session can be mid-run before the router has a
      // canonical selectedSession; keep the active view intact.
      if (currentSessionId && processingSessionsRef.current?.has(currentSessionId)) {
        return;
      }

      resetStreamingState();
      setCurrentSessionId(null);
      messagesOffsetRef.current = 0;
      setHasMoreMessages(false);
      setTotalMessages(0);
      setLiveFrame(null); setAuthoritativeReading(null);
      lastLoadedSessionKeyRef.current = null;
      return;
    }

    if (!isActive) {
      setIsLoadingSessionMessages(false);
      return;
    }

    const selectedSessionId = selectedSession.id;
    const sessionKey = `${selectedSessionId}:${selectedProject.projectId}`;

    const existingSlot = sessionStore.getSessionSlot(selectedSessionId);
    const isCurrentHydratedSession =
      lastLoadedSessionKeyRef.current === sessionKey
      && Boolean(existingSlot?.fetchedAt);

    // Returning from another tab must not reset pagination or scroll.
    if (isCurrentHydratedSession) {
      // Skip store refresh during active streaming: a refresh that lands
      // mid-turn would duplicate the live reply.
      if (!isProcessing && sessionStore.isStale(selectedSessionId)) {
        void requestLatestMessages(selectedSessionId);
      }
      return;
    }

    // A first page for this session is already in flight; a re-entry must not
    // issue a second one (it would land last and replace the loaded window).
    if (inFlightFirstPageKeyRef.current === sessionKey) return;

    const sessionChanged = currentSessionId !== null && currentSessionId !== selectedSessionId;
    if (sessionChanged) {
      resetStreamingState();
    }

    messagesOffsetRef.current = 0;
    setHasMoreMessages(false);
    setTotalMessages(0);
    setDrawnMessageCount(INITIAL_DRAWN_MESSAGES);
    setAllMessagesLoaded(false);
    allMessagesLoadedRef.current = false;
    setIsLoadingAllMessages(false);
    setLoadAllJustFinished(false);
    if (loadAllFinishedTimerRef.current) clearTimeout(loadAllFinishedTimerRef.current);

    if (sessionChanged) {
      setLiveFrame(null); setAuthoritativeReading(null);
    }

    setCurrentSessionId(selectedSessionId);

    lastLoadedSessionKeyRef.current = sessionKey;

    setIsLoadingSessionMessages(true);
    inFlightFirstPageKeyRef.current = sessionKey;
    const authorization = captureDataAuthorization();
    sessionStore.fetchFromServer(selectedSessionId, {
      limit: SESSION_MESSAGES_PAGE_SIZE,
      offset: 0,
      canRequest: () => (
        isActiveRef.current
        && activeSessionIdRef.current === selectedSessionId
        && (!authorization || isDataAuthorizationCurrent(authorization))
      ),
    }).then(slot => {
      if (authorization && !isDataAuthorizationCurrent(authorization)) {
        setIsLoadingSessionMessages(false);
        return;
      }
      if (slot) {
        setHasMoreMessages(slot.hasMore);
        setTotalMessages(slot.total);
        messagesOffsetRef.current = slot.offset;
        if (slot.tokenUsage !== undefined) {
          setAuthoritativeReading((current) => pickFresherTokenUsage(current, (slot.tokenUsage as Record<string, unknown> | null) ?? null));
        }
      }
      // Claim the first-open placement phase before the loading flag changes;
      // the viewport controller must not start its independent settle/follow in
      // the render that exposes this page.
      fillAttachedLatestWindow(selectedSessionId, () => isActiveRef.current && activeSessionIdRef.current === selectedSessionId);
      setIsLoadingSessionMessages(false);
    }).catch(() => {
      setIsLoadingSessionMessages(false);
    }).finally(() => {
      if (inFlightFirstPageKeyRef.current === sessionKey) {
        inFlightFirstPageKeyRef.current = null;
      }
    });
  }, [
    isActive,
    resetStreamingState,
    requestLatestMessages,
    selectedProject,
    selectedSession?.id,
    sessionStore,
  ]);

  // Hidden refresh signals are coalesced into at most one request.
  hooks.useEffect(() => {
    if (!isActive || !activeSessionId) return;

    const slot = sessionStore.getSessionSlot(activeSessionId);
    if (!slot?.fetchedAt || slot.status === 'loading') {
      refreshCoordinatorRef.current?.discardPending(activeSessionId);
      return;
    }

    // Skip store refresh during active streaming.
    if (!isProcessing) {
      void refreshCoordinatorRef.current?.flushPending(activeSessionId);
    }
  }, [activeSessionId, isActive, sessionStore]);

  return { requestLatestMessages };
}
