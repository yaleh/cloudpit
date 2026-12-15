/**
 * The drawn render window of the chat transcript.
 *
 * The store window decides what is *held*; this body decides how much of it is
 * *painted*, plus the controls that widen it and the full-read/export entry that
 * deliberately does not touch the render window. Composed by
 * `chatSessionController.ts` on the same shared hook runtime.
 *
 * Command -> write path:
 *   showEarlierMessages/showAllMessages -> drawnMessageCount (no network read)
 *   loadAllMessages -> drawn window, hasMoreMessages, totalMessages
 *   loadFullTranscript -> (store only; returns rows, never the drawn window)
 *   scrollToBottomAndReset -> drawnMessageCount, allMessagesLoaded (+ viewport)
 */
import { applyTurnInterruptedToTranscript } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';
import { normalizedToChatMessages } from '@/modules/chat-session/hooks/useChatMessages';
import type { OlderPageFailureCode } from '@/modules/chat-session/utils/session/history/olderHistoryState';
import type { ScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import type { TranscriptViewportAnchor, TranscriptViewportAuthorization } from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { ChatMessage, Project, ProjectSession } from '@/shared/types';

/**
 * How many of the held rows the transcript draws on the first pass.
 *
 * The store window is the one thing that decides what is *held*; this bound only
 * decides how much of it is *drawn*. It keeps a fully loaded long session from
 * painting thousands of rows at once, and it is what the bar's `local` state
 * offers to widen without a network read.
 */
export const INITIAL_DRAWN_MESSAGES = 100;

/** How many held rows one "Show earlier messages" press adds to the drawn window. */
const DRAWN_MESSAGES_STEP = 100;

export type ChatSessionWindowArgs = {
  hooks: ReactFreeHooks;
  sessionStore: SessionStore;
  isActive: boolean;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  chatMessages: ChatMessage[];
  isActiveRef: MutableRef<boolean>;
  activeSessionIdRef: MutableRef<string | null>;
  isLoadingMoreRef: MutableRef<boolean>;
  allMessagesLoadedRef: MutableRef<boolean>;
  messagesOffsetRef: MutableRef<number>;
  scrollContainerRef: MutableRef<HTMLDivElement | null>;
  captureReadingPosition: (container?: HTMLDivElement | null, operationKind?: 'restore' | 'explicit-page' | 'load-all' | null) => ScrollRestoreState | null;
  beginOperation: (kind: 'prefetch' | 'explicit-page' | 'jump' | 'load-all' | 'bottom', anchor?: TranscriptViewportAnchor | null) => TranscriptViewportAuthorization;
  isOperationDataCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  isOperationViewportCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  armRestore: (state: ScrollRestoreState | null) => void;
  placeAtBottom: () => void;
  setHasMoreMessages: (value: boolean) => void;
  setTotalMessages: (value: number) => void;
  /** Surfaces a failed full read as the bar's `error` state. */
  reportOlderPageFailure: (code: OlderPageFailureCode) => void;
  /** Clears a previous older-page error when a new attempt starts or succeeds. */
  clearOlderPageError: () => void;
};

export type ChatSessionWindow = {
  drawnMessageCount: number;
  allMessagesLoaded: boolean;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  visibleMessages: ChatMessage[];
  showEarlierMessages: () => void;
  showAllMessages: () => void;
  loadAllMessages: () => Promise<void>;
  loadFullTranscript: () => Promise<ChatMessage[]>;
  scrollToBottomAndReset: () => void;
  setDrawnMessageCount: (action: number | ((previous: number) => number)) => void;
  setAllMessagesLoaded: (value: boolean) => void;
  setIsLoadingAllMessages: (value: boolean) => void;
  setLoadAllJustFinished: (value: boolean) => void;
  loadAllFinishedTimerRef: MutableRef<ReturnType<typeof setTimeout> | null>;
};

export function createChatSessionWindow(args: ChatSessionWindowArgs): ChatSessionWindow {
  const {
    hooks,
    sessionStore,
    isActive,
    selectedProject,
    selectedSession,
    currentSessionId,
    chatMessages,
    isActiveRef,
    activeSessionIdRef,
    isLoadingMoreRef,
    allMessagesLoadedRef,
    messagesOffsetRef,
    scrollContainerRef,
    captureReadingPosition,
    beginOperation,
    isOperationDataCurrent,
    isOperationViewportCurrent,
    armRestore,
    placeAtBottom,
    setHasMoreMessages,
    setTotalMessages,
    reportOlderPageFailure,
    clearOlderPageError,
  } = args;

  const [drawnMessageCount, setDrawnMessageCount] = hooks.useState(INITIAL_DRAWN_MESSAGES);
  const [allMessagesLoaded, setAllMessagesLoaded] = hooks.useState(false);
  const [isLoadingAllMessages, setIsLoadingAllMessages] = hooks.useState(false);
  const [loadAllJustFinished, setLoadAllJustFinished] = hooks.useState(false);
  const loadAllFinishedTimerRef = hooks.useRef<ReturnType<typeof setTimeout> | null>(null);

  const visibleMessages = hooks.useMemo(() => {
    if (chatMessages.length <= drawnMessageCount) return chatMessages;
    return chatMessages.slice(-drawnMessageCount);
  }, [chatMessages, drawnMessageCount]);

  /**
   * Widens the drawn window by one step over rows the client already holds.
   * No network read: every row this reveals is already in the session store.
   */
  const showEarlierMessages = hooks.useCallback(() => {
    setDrawnMessageCount((previous) => previous + DRAWN_MESSAGES_STEP);
  }, []);

  /** Draws every held row. Still no network read — the store already has them. */
  const showAllMessages = hooks.useCallback(() => {
    setDrawnMessageCount(Infinity);
  }, []);

  const loadAllMessages = hooks.useCallback(async () => {
    if (!isActive) return;
    if (!selectedSession || !selectedProject) return;
    if (isLoadingAllMessages) return;
    const requestSessionId = selectedSession.id;
    allMessagesLoadedRef.current = true;
    isLoadingMoreRef.current = true;
    setIsLoadingAllMessages(true);
    clearOlderPageError();

    const container = scrollContainerRef.current;
    const scrollRestoreState = container ? captureReadingPosition(container, 'load-all') : null;
    const viewportAuthorization = scrollRestoreState?.operationAuthorization;

    try {
      const slot = await sessionStore.fetchFromServer(requestSessionId, {
        limit: null,
        offset: 0,
        canRequest: () => (
          isActiveRef.current
          && activeSessionIdRef.current === requestSessionId
          && (!viewportAuthorization || isOperationDataCurrent(viewportAuthorization))
        ),
      });

      if (currentSessionId !== requestSessionId) return;

      // `fetchFromServer` reports a failed read by leaving the slot's status at
      // `error`; the slot object itself is still returned. Treating that as a
      // completed read is what used to leak `allMessagesLoadedRef` on a 500.
      if (slot && slot.status !== 'error') {
        if (scrollRestoreState) {
          armRestore(scrollRestoreState);
        }

        setHasMoreMessages(false);
        setTotalMessages(slot.total);
        messagesOffsetRef.current = slot.offset;
        setAllMessagesLoaded(true);
        clearOlderPageError();

        setLoadAllJustFinished(true);
        if (loadAllFinishedTimerRef.current) clearTimeout(loadAllFinishedTimerRef.current);
        loadAllFinishedTimerRef.current = setTimeout(() => {
          setLoadAllJustFinished(false);
          loadAllFinishedTimerRef.current = null;
        }, 2500);
      } else {
        // The full read did not land: the older page remains and the bar must
        // offer a manual Retry instead of claiming everything is loaded.
        allMessagesLoadedRef.current = false;
        reportOlderPageFailure('failed');
      }
    } catch (error) {
      console.error('Error loading all messages:', error);
      allMessagesLoadedRef.current = false;
      reportOlderPageFailure('failed');
    } finally {
      isLoadingMoreRef.current = false;
      setIsLoadingAllMessages(false);
    }
  }, [isActive, selectedSession, selectedProject, isLoadingAllMessages, currentSessionId, sessionStore, clearOlderPageError, reportOlderPageFailure]);

  /**
   * Reads the whole transcript for export without replacing the visible store
   * window or changing its projection.
   *
   * Export needs every message; the screen does not. The independent read keeps
   * a long export from changing what the reader currently sees.
   */
  const loadFullTranscript = hooks.useCallback(async (): Promise<ChatMessage[]> => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) {
      return [];
    }

    const messages = await sessionStore.readFullTranscript(sessionId, {
      canRequest: () => activeSessionIdRef.current === sessionId,
    });
    if (!messages) return [];

    return applyTurnInterruptedToTranscript(
      normalizedToChatMessages(messages),
      sessionStore.getTurnInterrupted(sessionId),
    );
  }, [sessionStore]);

  /**
   * Returns the transcript to the bottom, from wherever the reader is.
   *
   * Unguarded, unlike the deferred placement: this is the control the user
   * pressed, and a control that says "to the bottom" is the user asking to be
   * there from wherever they are — the very state the guards refuse.
   *
   * When the reader jumped into the middle of the transcript the window no
   * longer holds the tail at all, so placing the viewport on the current
   * content's bottom would land on the *window's* bottom, not the
   * conversation's. The held window is dropped for the newest page first; once
   * it is re-attached the deferred placement settles on the real tail.
   *
   * The drawn window is narrowed back to its first pass with it: "to the
   * bottom" is the reader asking for the tail, not for every row a full read
   * ever loaded to stay painted.
   */
  const scrollToBottomAndReset = hooks.useCallback(() => {
    const sessionId = activeSessionIdRef.current;
    const heldSlot = sessionId ? sessionStore.getSessionSlot(sessionId) : undefined;
    if (sessionId && heldSlot && heldSlot.attached === false) {
      const operation = beginOperation('bottom', { identity: 'tail', kind: 'tail', offset: 0 });
      void sessionStore.jumpToLatest(sessionId, {
        canRequest: () => activeSessionIdRef.current === sessionId
          && isOperationDataCurrent(operation),
      }).then(() => {
        // The tail page may still commit after a wheel/key takeover, but that
        // request no longer owns the viewport and cannot place it at bottom.
        if (
          activeSessionIdRef.current === sessionId
          && isOperationDataCurrent(operation)
          && isOperationViewportCurrent(operation)
        ) placeAtBottom();
      });
    } else {
      placeAtBottom();
    }
    if (allMessagesLoaded) {
      setDrawnMessageCount(INITIAL_DRAWN_MESSAGES);
      setAllMessagesLoaded(false);
      allMessagesLoadedRef.current = false;
    }
  }, [allMessagesLoaded, beginOperation, isOperationDataCurrent, isOperationViewportCurrent, placeAtBottom, sessionStore]);

  return {
    drawnMessageCount,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    visibleMessages,
    showEarlierMessages,
    showAllMessages,
    loadAllMessages,
    loadFullTranscript,
    scrollToBottomAndReset,
    setDrawnMessageCount,
    setAllMessagesLoaded,
    setIsLoadingAllMessages,
    setLoadAllJustFinished,
    loadAllFinishedTimerRef,
  };
}
