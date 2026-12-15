/**
 * React-free owner of the chat transcript's session state.
 *
 * Store reads, the drawn window, pagination and scroll intent wiring for one
 * chat pane live here; the transcript viewport itself stays with
 * `transcriptScrollController`. The former hook body runs on the shared hook
 * runtime, so `chatSessionController.test.ts` can drive it without React, and
 * `useChatSessionState` is only the binding.
 *
 * The body composes the cohesive sub-bodies below, in a fixed order, on the one
 * runtime:
 *   `chatSessionOutboxController` — optimistic user turn + delivery bookkeeping
 *   `chatSessionWindowController` — the drawn render window
 *   `chatSessionScrollController` — newer-page read + older-page intent/dispatch
 *   `chatSessionLifecycleController` — refresh coordinator + session loading
 *   `chatSessionJumpController` — jump placement + search-target effect
 *
 * Command -> write path (one entry per slot a command writes):
 *   loadFirstPage / requestLatestMessages -> currentSessionId, loading flags, totals
 *   showEarlierMessages / loadOlderPage / loadAllMessages -> pagination + drawnMessageCount
 *   jumpToMessage / jumpToLoadedMessage -> the scroll controller's viewport + drawn window
 *   live frame / authoritative token read -> liveFrame, authoritativeReading
 *   new-session reset -> every chat-local slot (currentSessionId, flags, counters)
 */

import { api } from '@/shared/api';
import type { MarkSessionIdle, SessionActivityMap, Project, ProjectSession, NormalizedMessage, DiffCalculator, ChatReplayCursorMap } from '@/shared/types';
import { transcriptScrollBody } from '@/modules/chat-session/scroll/transcriptScrollController';
import {
  createControllerRuntime,
  type ControllerRuntime,
  type MutableRef,
  type ReactFreeHooks,
} from '@/shared/hooks/hookRuntime';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import { OLDER_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import type { OlderPageFailureCode } from '@/modules/chat-session/utils/session/history/olderHistoryState';
import { applyTurnInterruptedToTranscript } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';
import { pickFresherTokenUsage } from '@/modules/chat-session/utils/session/freshness/tokenUsageFreshness';

import { createCachedDiffCalculator } from '@/modules/chat-transcript';
import {
  applyDerivedSendFailure,
  collapseMonitorEventRows,
  normalizedToChatMessages,
} from '@/modules/chat-session/hooks/useChatMessages';
import { createChatSessionOutbox } from '@/modules/chat-session/hooks/chatSessionOutboxController';
import {
  createChatSessionWindow,
  INITIAL_DRAWN_MESSAGES,
} from '@/modules/chat-session/hooks/chatSessionWindowController';
import { createChatSessionScroll, createAttachedLatestFill } from '@/modules/chat-session/hooks/chatSessionScrollController';
import { createChatSessionLifecycle } from '@/modules/chat-session/hooks/chatSessionLifecycleController';
import { createChatSessionJump } from '@/modules/chat-session/hooks/chatSessionJumpController';

/** Stable empty list so `chatMessages` keeps its identity while no session is selected. */
const NO_MESSAGES: NormalizedMessage[] = [];

export type UseChatSessionStateArgs = {
  isActive: boolean;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  externalMessageUpdate?: number;
  newSessionTrigger?: number;
  processingSessions?: SessionActivityMap;
  onSessionIdle?: MarkSessionIdle;
  resetStreamingState: () => void;
  /** When each session's `chat.subscribe` was last sent; guards stale idle acks. */
  statusCheckSentAtRef: MutableRef<Map<string, number>>;
  /** Per-session replay cursor; sent as `lastSeq` (plus `runId`) on subscribe. */
  lastSeqRef: MutableRef<ChatReplayCursorMap>;
  sessionStore: SessionStore;
};

/* ------------------------------------------------------------------ */
/*  Hook                                                              */
/* ------------------------------------------------------------------ */

function chatSessionBody(
  hooks: ReactFreeHooks,
  inputs: UseChatSessionStateArgs,
) {
  const {
    isActive,
    selectedProject,
    selectedSession,
    ws,
    sendMessage,
    externalMessageUpdate,
    newSessionTrigger,
    processingSessions,
    onSessionIdle,
    resetStreamingState,
    statusCheckSentAtRef,
    lastSeqRef,
    sessionStore,
  } = inputs;
  const [currentSessionId, setCurrentSessionId] = hooks.useState<string | null>(selectedSession?.id || null);
  const [isLoadingSessionMessages, setIsLoadingSessionMessages] = hooks.useState(false);
  const [isFirstOpenFillActive, setIsFirstOpenFillActiveState] = hooks.useState(false);
  const firstOpenFillSessionRef = hooks.useRef<string | null>(null);
  const [isLoadingMoreMessages, setIsLoadingMoreMessages] = hooks.useState(false);
  const [hasMoreMessages, setHasMoreMessages] = hooks.useState(false);
  const [totalMessages, setTotalMessages] = hooks.useState(0);
  /**
   * The bar's `error` reading after a failed older-page read.
   *
   * `null` while healthy. `failed` covers a transport/server refusal that
   * outlived the store's one automatic retry; `zero-progress` covers a page that
   * overlapped the cache twice and could not be prepended. This is the state
   * that used to be a silent `return false`.
   */
  const [olderPageError, setOlderPageError] = hooks.useState<OlderPageFailureCode | null>(null);
  /** Which read the manual Retry should replay: an older page or `Load all`. */
  const olderPageErrorSourceRef = hooks.useRef<'older' | 'all'>('older');
  // Live frame → composer counter; authoritative reading → `/cost`.
  const [liveFrame, setLiveFrame] = hooks.useState<Record<string, unknown> | null>(null);
  const [authoritativeReading, setAuthoritativeReading] = hooks.useState<Record<string, unknown> | null>(null);

  const isLoadingMoreRef = hooks.useRef(false);
  /** Guards the detached-window's own newer-page read, the mirror of `isLoadingMoreRef`. */
  const isLoadingNewerRef = hooks.useRef(false);
  const allMessagesLoadedRef = hooks.useRef(false);
  /**
   * The scroll position an older-page fetch was armed at, or null when none is in flight or
   * pending. Held as the position rather than a bare flag so the release can be "the anchor
   * restore moved the viewport back down past where the fetch started" — a flag released on a
   * fixed threshold would stall on a pane whose prepended page is shorter than the prefetch band.
   */
  const topLoadLockRef = hooks.useRef<number | null>(null);
  const messagesOffsetRef = hooks.useRef(0);
  const lastLoadedSessionKeyRef = hooks.useRef<string | null>(null);
  /**
   * The session key whose first page this hook has requested but not yet seen
   * land, or null when no such request is outstanding.
   *
   * `lastLoadedSessionKeyRef` alone cannot answer "have we already asked for
   * this session's first page?": it is stamped when the request is *issued*, so
   * while that request is in flight the slot still has no `fetchedAt` and the
   * effect looks unhydrated. Any re-entry in that window — a session-list
   * refresh handing back a new `selectedProject` object, say — then issues a
   * second page. The duplicate is enqueued behind the first, so it lands last
   * and overwrites whatever window the store holds by then, including the one a
   * jump loaded in between. One outstanding first page per session, tracked
   * here, is what makes re-entry a no-op.
   */
  const inFlightFirstPageKeyRef = hooks.useRef<string | null>(null);
  /**
   * Tracks the last processed value from `useProjectsState.newSessionTrigger`.
   *
   * The trigger itself is intentionally increment-only and routed via:
   * useProjectsState -> ProjectWorkspaceRoute -> WorkspaceMain -> ChatInterface -> this hook.
   * We compare values to ensure each explicit New Session click runs exactly one
   * reset pass in this local chat state domain.
   */
  const previousNewSessionTriggerRef = hooks.useRef(newSessionTrigger ?? 0);

  /** Records which read failed, so the bar's Retry replays the same one. */
  const reportOlderPageFailure = hooks.useCallback(
    (source: 'older' | 'all', code: OlderPageFailureCode) => {
      olderPageErrorSourceRef.current = source;
      setOlderPageError(code);
    },
    [],
  );
  const clearOlderPageError = hooks.useCallback(() => {
    olderPageErrorSourceRef.current = 'older';
    setOlderPageError(null);
  }, []);

  const createDiff = hooks.useMemo<DiffCalculator>(() => createCachedDiffCalculator(), []);

  // The sub-bodies are composed below; the effect's callback only runs after
  // mount, so it may reference their exports declared further down.
  hooks.useEffect(() => {
    const trigger = newSessionTrigger ?? 0;
    if (trigger === previousNewSessionTriggerRef.current) {
      return;
    }
    previousNewSessionTriggerRef.current = trigger;

    /**
     * Consumer-side reset for explicit New Session intent.
     *
     * Why this is essential:
     * - Chat keeps local state that is not fully derived from `selectedSession`:
     *   `currentSessionId`, `pendingUserMessage`, streaming/status flags, message
     *   pagination/scroll bookkeeping, and provider-specific sessionStorage keys.
     * - If the user clicks New Session while already on the same route with no
     *   selected session, parent state updates can be idempotent and this local
     *   state would otherwise persist, making the click appear to "do nothing".
     *
     * What this reset guarantees:
     * - A deterministic clean draft state on every New Session click.
     * - No dependence on route/tab/session-object identity changes.
     * - No coupling to unrelated external update signals.
     */
    resetStreamingState();
    setCurrentSessionId(null);
    outbox.setPendingUserMessage(null);
    messagesOffsetRef.current = 0;
    setHasMoreMessages(false);
    setTotalMessages(0);

    setLiveFrame(null); setAuthoritativeReading(null);
    windowController.setDrawnMessageCount(INITIAL_DRAWN_MESSAGES);
    windowController.setAllMessagesLoaded(false);
    allMessagesLoadedRef.current = false;
    windowController.setIsLoadingAllMessages(false);
    windowController.setLoadAllJustFinished(false);
    olderPageErrorSourceRef.current = 'older';
    setOlderPageError(null);
    topLoadLockRef.current = null;
    // The viewport claim, the pending restore and the first settle are the
    // controller's; a New Session click drops them exactly like a session change.
    resetViewport();
    lastLoadedSessionKeyRef.current = null;

    if (windowController.loadAllFinishedTimerRef.current) {
      clearTimeout(windowController.loadAllFinishedTimerRef.current);
      windowController.loadAllFinishedTimerRef.current = null;
    }
  }, [newSessionTrigger, onSessionIdle, resetStreamingState]);

  // A failure belongs to the session it was read for; switching sessions must
  // not carry its error onto the next transcript.
  hooks.useEffect(() => {
    clearOlderPageError();
  }, [selectedProject?.projectId, selectedSession?.id, clearOlderPageError]);

  /* ---------------------------------------------------------------- */
  /*  Derive processing state for the viewed session                  */
  /* ---------------------------------------------------------------- */

  const activeSessionId = selectedSession?.id || currentSessionId || null;

  // The activity indicator always reflects the latest status of the session
  // being viewed — never stale local UI state from the last time it was
  // open. Session ids are concrete before any send, so no pending
  // placeholder entry exists anymore.
  const sessionActivity = (activeSessionId && processingSessions?.get(activeSessionId)) || null;
  const isProcessing = sessionActivity !== null;
  const canAbortSession = isProcessing && sessionActivity.canInterrupt;

  // Ref mirror so effects can read the latest map without re-running on
  // every activity transition.
  const processingSessionsRef = hooks.useRef(processingSessions);
  processingSessionsRef.current = processingSessions;

  const isActiveRef = hooks.useRef(isActive);
  const activeSessionIdRef = hooks.useRef(activeSessionId);
  isActiveRef.current = isActive;
  activeSessionIdRef.current = activeSessionId;

  const outbox = createChatSessionOutbox({ hooks, sessionStore, activeSessionId, isActive });
  const {
    pendingUserMessage,
    undeliveredUserIds,
    failedUserTurns,
    addMessage,
    markUserTurnUndelivered,
    markUserTurnFailed,
    clearUserTurnFailure,
    restoreUserTurn,
  } = outbox;

  /* ---------------------------------------------------------------- */
  /*  Derive chatMessages from the store                              */
  /* ---------------------------------------------------------------- */

  const storeMessages = activeSessionId ? sessionStore.getMessages(activeSessionId) : NO_MESSAGES;

  // A row whose send was never delivered is withheld from the transcript — it is
  // not a turn the conversation has. The store keeps it so a retry can re-show
  // the same row; this is the only place it is hidden.
  const visibleStoreMessages = hooks.useMemo(
    () => (undeliveredUserIds.length === 0
      ? storeMessages
      : storeMessages.filter((message) => !undeliveredUserIds.includes(message.id))),
    [storeMessages, undeliveredUserIds],
  );

  /** The history read's interrupted-turn marker for the open session, if any. */
  const turnInterruptedReading = activeSessionId
    ? sessionStore.getTurnInterrupted(activeSessionId)
    : null;

  const chatMessages = hooks.useMemo(() => {
    // Monitor events fold into one row per task on the render path only; the
    // projection underneath stays lossless so search, export and anchors still
    // see every raw event. The history read's interrupted-turn marker is applied
    // here, after the normalized projection, because it qualifies the READ
    // rather than any one stored row.
    const projected = applyTurnInterruptedToTranscript(
      normalizedToChatMessages(visibleStoreMessages),
      turnInterruptedReading,
    );
    const all = collapseMonitorEventRows(projected);
    // A turn that ended before the provider answered stays in the transcript and
    // carries its failure, so the row reads as failed rather than as a
    // successful send that mysteriously produced no reply.
    const failedIds = Object.keys(failedUserTurns);
    const annotated = failedIds.length === 0
      ? all
      : all.map((message) => {
        const failure = message.id ? failedUserTurns[message.id] : undefined;
        if (!failure) {
          return message;
        }
        return {
          ...message,
          sendFailed: true,
          ...(failure.code ? { sendFailureCode: failure.code } : {}),
          ...(failure.message ? { sendFailureMessage: failure.message } : {}),
        };
      });
    // A user turn answered only by an error (no assistant row) is failed even
    // when this client never saw it as a live row — the persisted form a reload
    // rebuilds has no client id to mark, so the derivation is what keeps the
    // failure visible across a reload.
    const withDerivedFailures = applyDerivedSendFailure(annotated);
    // Show pending user message when no session data exists yet (new session, pre-backend-response)
    if (pendingUserMessage && withDerivedFailures.length === 0) {
      return [pendingUserMessage];
    }
    return withDerivedFailures;
  }, [visibleStoreMessages, pendingUserMessage, failedUserTurns, turnInterruptedReading]);

  /**
   * The pagination checks the controller forwards pane scrolls to. Held in a ref
   * because the handler is declared below — it needs the page readers, which
   * need the session store — while the controller needs a scroll entry from the
   * top of this hook.
   */
  const sessionScrollHandlerRef = hooks.useRef<(
    container: HTMLDivElement,
    gestureRequestedOlderPage?: boolean,
  ) => void | Promise<void>>(() => undefined);
  /**
   * The controller's direction-intent entry. Assigned below, once the page
   * readers exist, so the controller (built above them) can still call the one
   * guarded older-page dispatcher without a stale closure.
   */
  const requestOlderPageRef = hooks.useRef<() => void | Promise<void>>(() => undefined);
  /** A page read owns the viewport until it lands. */
  const isPageLoadInFlight = hooks.useCallback(() => isLoadingMoreRef.current, []);

  /**
   * The transcript viewport's single owner. It decides who owns the viewport and
   * writes every scrollTop; this hook keeps deciding what the transcript holds
   * and hands the controller the session-side readings it needs.
   */
  const scrollController = transcriptScrollBody(hooks, {
    isActive,
    transcript: chatMessages,
    isLoadingSessionMessages,
    isFirstOpenFillActive,
    isPageLoadInFlight,
    hasOlderPage: hasMoreMessages && !allMessagesLoadedRef.current,
    paginationBusy: isLoadingMoreMessages,
    sessionKey: `${selectedProject?.projectId ?? ''}:${selectedSession?.id ?? ''}`,
    scrollHandlerRef: sessionScrollHandlerRef,
    requestOlderPageRef,
  });
  const {
    containerRef: scrollContainerRef,
    contentRef: scrollContentRef,
    handleScroll,
    isUserScrolledUp,
    setIsUserScrolledUp,
    isJumpActive,
    isReaderDetached,
    placeAtBottom,
    scrollToBottom,
    captureReadingPosition,
    armRestore,
    beginJump,
    cancelJump,
    placeJump,
    resetViewport,
    beginOperation,
    isOperationDataCurrent,
    isOperationViewportCurrent,
    beginSessionOpen,
    finishSessionOpen,
  } = scrollController;

  const setFirstOpenFillActive = hooks.useCallback((active: boolean, sessionId: string) => {
    if (active) {
      firstOpenFillSessionRef.current = sessionId;
      beginSessionOpen();
      setIsFirstOpenFillActiveState(true);
      return;
    }
    if (firstOpenFillSessionRef.current !== sessionId) return;
    firstOpenFillSessionRef.current = null;
    setIsFirstOpenFillActiveState(false);
    finishSessionOpen();
  }, [beginSessionOpen, finishSessionOpen]);

  const windowController = createChatSessionWindow({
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
    reportOlderPageFailure: (code: OlderPageFailureCode) => reportOlderPageFailure('all', code),
    clearOlderPageError,
  });
  const {
    visibleMessages,
    showEarlierMessages,
    showAllMessages,
    loadAllMessages,
    loadFullTranscript,
    scrollToBottomAndReset,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    setDrawnMessageCount,
    setAllMessagesLoaded,
  } = windowController;

  const loadOlderMessages = hooks.useCallback(
    async (container: HTMLDivElement, source: 'proximity' | 'intent' | 'control' = 'control') => {
      if (!isActive) return false;
      // A drag owns the viewport: the reader is moving through the conversation,
      // and a page read armed by where its clamp landed would restore the offset
      // against the pointer's position.
      if (isJumpActive()) return false;
      if (!container || isLoadingMoreRef.current || isLoadingMoreMessages) return false;
      if (!selectedSession || !selectedProject) return false;

      // Detached from the tail — the reader jumped into the middle of the
      // transcript — "older" means extending the held window toward its front,
      // not a tail-relative page. The window no longer starts at offset 0, so a
      // `fetchMore` page would be stitched into the middle of the conversation;
      // the id-anchored `loadBefore` re-reads around the window's first row and
      // keeps it flush however much `total` moved underneath.
      const heldSlot = sessionStore.getSessionSlot(selectedSession.id);
      if (heldSlot && heldSlot.attached === false) {
        if (heldSlot.startIndex === 0) return false;
        isLoadingMoreRef.current = true;
        setIsLoadingMoreMessages(true);
        clearOlderPageError();
        const windowRestore = captureReadingPosition(container, source === 'control' ? 'explicit-page' : null);
        try {
          const read = await sessionStore.loadBefore(selectedSession.id, {
            limit: OLDER_MESSAGES_PAGE_SIZE,
            canRequest: () => isActiveRef.current
              && activeSessionIdRef.current === selectedSession.id
              && (!windowRestore?.operationAuthorization
                || isOperationDataCurrent(windowRestore.operationAuthorization)),
          });
          if (
            windowRestore?.operationAuthorization
            && !isOperationDataCurrent(windowRestore.operationAuthorization)
          ) return false;
          // A superseded read is not the reader's failure; a classified one is.
          if (read?.aborted) return false;
          if (read?.failure) {
            reportOlderPageFailure('older', 'failed');
            return false;
          }
          const after = sessionStore.getSessionSlot(selectedSession.id);
          if (after) {
            setHasMoreMessages(after.hasMore);
            setTotalMessages(after.total);
            messagesOffsetRef.current = after.offset;
          }
          clearOlderPageError();
          if (source === 'control') armRestore(windowRestore);
          // Only a read that actually extended the window may widen the drawn
          // share; a failure above returns before this line.
          setDrawnMessageCount((prev) => prev + OLDER_MESSAGES_PAGE_SIZE);
          return true;
        } finally {
          isLoadingMoreRef.current = false;
          setIsLoadingMoreMessages(false);
        }
      }

      if (allMessagesLoadedRef.current) return false;
      if (!hasMoreMessages) return false;

      isLoadingMoreRef.current = true;
      setIsLoadingMoreMessages(true);
      clearOlderPageError();
      const scrollRestoreState = captureReadingPosition(container, source === 'control' ? 'explicit-page' : null);
      const viewportAuthorization = scrollRestoreState?.operationAuthorization
        ?? beginOperation('prefetch');

      try {
        const result = await sessionStore.fetchMore(selectedSession.id, {
          limit: OLDER_MESSAGES_PAGE_SIZE,
          canRequest: () => (
            isActiveRef.current
            && activeSessionIdRef.current === selectedSession.id
            && isOperationDataCurrent(viewportAuthorization)
          ),
        });
        if (!isOperationDataCurrent(viewportAuthorization)) return false;
        if (result?.aborted) return false;
        if (result?.failure) {
          reportOlderPageFailure('older', 'failed');
          return false;
        }
        const { slot, prependedCount } = result;
        setHasMoreMessages(slot.hasMore);
        setTotalMessages(slot.total);
        messagesOffsetRef.current = slot.offset;
        if (slot.tokenUsage !== undefined) {
          setAuthoritativeReading((current) => pickFresherTokenUsage(current, (slot.tokenUsage as Record<string, unknown> | null) ?? null));
        }

        if (prependedCount === 0) {
          if (!slot.hasMore) {
            // The real history beginning: no error, nothing older to reveal.
            clearOlderPageError();
            allMessagesLoadedRef.current = true;
            setAllMessagesLoaded(true);
            return false;
          }
          // A page that overlapped the cache twice made no progress. Drawing it
          // as an ordinary `false` is the silent revert this state exists to end.
          reportOlderPageFailure('older', 'zero-progress');
          return false;
        }

        clearOlderPageError();
        if (source === 'control') armRestore(scrollRestoreState);
        setDrawnMessageCount((prev) => prev + OLDER_MESSAGES_PAGE_SIZE);
        if (!slot.hasMore) {
          allMessagesLoadedRef.current = true;
          setAllMessagesLoaded(true);
        }
        return true;
      } finally {
        isLoadingMoreRef.current = false;
        setIsLoadingMoreMessages(false);
      }
    },
    [armRestore, beginOperation, captureReadingPosition, clearOlderPageError, hasMoreMessages, isActive, isLoadingMoreMessages, isJumpActive, isOperationDataCurrent, reportOlderPageFailure, selectedProject, selectedSession, sessionStore],
  );

  const pagination = createChatSessionScroll({
    hooks,
    isActive,
    isJumpActive,
    isLoadingMoreMessages,
    selectedProject,
    selectedSession,
    sessionStore,
    activeSessionIdRef,
    allMessagesLoadedRef,
    isLoadingMoreRef,
    isLoadingNewerRef,
    topLoadLockRef,
    messagesOffsetRef,
    scrollContainerRef,
    captureReadingPosition,
    beginOperation,
    isOperationDataCurrent,
    sessionScrollHandlerRef,
    requestOlderPageRef,
    setHasMoreMessages,
    setTotalMessages,
    setDrawnMessageCount: windowController.setDrawnMessageCount,
    loadOlderMessages,
  });
  const { loadOlderPage, fillShortWindow } = pagination;

  /**
   * The bar's manual Retry after a failure.
   *
   * It replays whichever read failed — a single older page or the whole-
   * transcript read — through the same guarded entry. Every press is a fresh
   * read with its own one-retry budget, so manual retries are unlimited while a
   * press already in flight is refused by the dispatcher's own guard.
   */
  const retryOlderPage = hooks.useCallback(() => {
    if (olderPageErrorSourceRef.current === 'all') {
      void loadAllMessages();
      return;
    }
    loadOlderPage();
  }, [loadAllMessages, loadOlderPage]);

  const lifecycle = createChatSessionLifecycle({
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
    captureDataAuthorization: () => captureReadingPosition(null, null)?.operationAuthorization,
    isDataAuthorizationCurrent: isOperationDataCurrent,
    isJumpActive,
    processingSessionsRef,
    isActiveRef,
    activeSessionIdRef,
    messagesOffsetRef,
    lastLoadedSessionKeyRef,
    inFlightFirstPageKeyRef,
    allMessagesLoadedRef,
    loadAllFinishedTimerRef: windowController.loadAllFinishedTimerRef,
    fillAttachedLatestWindow: createAttachedLatestFill({ sessionStore, activeSessionIdRef, scrollContainerRef, isActiveRef, isViewportClaimed: () => isReaderDetached() || isJumpActive(), isPageLoadInFlight: () => isLoadingMoreRef.current, captureDataAuthorization: () => captureReadingPosition(null, null)?.operationAuthorization, isDataAuthorizationCurrent: isOperationDataCurrent, setFirstOpenFillActive, setHasMoreMessages, setTotalMessages, messagesOffsetRef, setDrawnMessageCount: windowController.setDrawnMessageCount, pinToBottom: placeAtBottom }),
    setCurrentSessionId,
    setIsLoadingSessionMessages,
    setHasMoreMessages,
    setTotalMessages,
    setLiveFrame,
    setAuthoritativeReading,
    setDrawnMessageCount: windowController.setDrawnMessageCount,
    setAllMessagesLoaded: windowController.setAllMessagesLoaded,
    setIsLoadingAllMessages: windowController.setIsLoadingAllMessages,
    setLoadAllJustFinished: windowController.setLoadAllJustFinished,
  });
  const { requestLatestMessages } = lifecycle;

  const isNearBottom = hooks.useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return false;
    const { scrollTop, scrollHeight, clientHeight } = container;
    return scrollHeight - scrollTop - clientHeight < 50;
  }, [scrollContainerRef]);

  // External message update (e.g. WebSocket reconnect, background refresh)
  hooks.useEffect(() => {
    if (!externalMessageUpdate || !selectedSession || !selectedProject) return;

    const reloadExternalMessages = async () => {
      try {
        // Skip store refresh during active streaming
        if (!isProcessing) {
          const shouldStickToBottom = isActiveRef.current && isNearBottom();
          await requestLatestMessages(selectedSession.id);

          if (shouldStickToBottom) {
            setTimeout(() => {
              if (!isReaderDetached()) {
                scrollToBottom();
              }
            }, 200);
          }
        }
      } catch (error) {
        console.error('Error reloading messages from external update:', error);
      }
    };

    reloadExternalMessages();
  }, [
    externalMessageUpdate,
    requestLatestMessages,
    scrollToBottom,
    selectedProject,
    selectedSession,
    isProcessing,
  ]);

  const jump = createChatSessionJump({
    hooks,
    sessionStore,
    isActive,
    selectedSession,
    isActiveRef,
    activeSessionIdRef,
    setHasMoreMessages,
    setTotalMessages,
    messagesOffsetRef,
    setDrawnMessageCount: windowController.setDrawnMessageCount,
    beginJump,
    isOperationDataCurrent,
    cancelJump,
    placeJump,
    fillShortWindow,
  });
  const { jumpToMessage, jumpToLoadedMessage } = jump;

  // Initial token usage fetch for providers with file-backed usage data.
  hooks.useEffect(() => {
    if (!selectedSession?.id) {
      setLiveFrame(null); setAuthoritativeReading(null);
      return;
    }
    const fetchInitialTokenUsage = async () => {
      try {
        // The provider module resolves storage and provider details from the session id.
        const response = await api.providers.sessionTokenUsage(selectedSession.id);
        if (response.ok) {
          const payload = await response.json();
          setAuthoritativeReading((current) => pickFresherTokenUsage(current, (payload.data as Record<string, unknown> | null) ?? null));
        } else {
          setAuthoritativeReading(null);
        }
      } catch (error) {
        console.error('Failed to fetch initial token usage:', error);
      }
    };
    fetchInitialTokenUsage();
  }, [selectedSession?.id]);

  return {
    chatMessages,
    addMessage,
    markUserTurnUndelivered,
    markUserTurnFailed,
    clearUserTurnFailure,
    restoreUserTurn,
    sessionActivity,
    isProcessing,
    canAbortSession,
    currentSessionId,
    setCurrentSessionId,
    isLoadingSessionMessages,
    isLoadingMoreMessages,
    hasMoreMessages,
    totalMessages,
    isUserScrolledUp,
    setIsUserScrolledUp,
    liveFrame, setLiveFrame,
    authoritativeReading, setAuthoritativeReading,
    visibleMessages,
    showEarlierMessages,
    showAllMessages,
    loadOlderPage,
    loadAllMessages,
    loadFullTranscript,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    olderPageError,
    retryOlderPage,
    createDiff,
    scrollContainerRef,
    scrollContentRef,
    scrollToBottom,
    scrollToBottomAndReset,
    handleScroll,
    requestLatestMessages,
    jumpToMessage,
    jumpToLoadedMessage,
  };
}

export type ChatSessionState = ReturnType<typeof chatSessionBody>;

export type ChatSessionControllerRuntime = ControllerRuntime<UseChatSessionStateArgs, ChatSessionState>;

export function createChatSessionController(
  inputs: UseChatSessionStateArgs,
): ChatSessionControllerRuntime {
  return createControllerRuntime(chatSessionBody, inputs);
}
