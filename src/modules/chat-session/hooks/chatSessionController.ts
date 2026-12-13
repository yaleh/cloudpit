/**
 * React-free owner of the chat transcript's session state.
 *
 * Store reads, the drawn window, pagination and scroll intent wiring for one
 * chat pane live here; the transcript viewport itself stays with
 * `transcriptScrollController`. The former hook body runs on the shared hook
 * runtime, so `chatSessionController.test.ts` can drive it without React, and
 * `useChatSessionState` is only the binding.
 *
 * Command -> write path (one entry per slot a command writes):
 *   loadFirstPage / requestLatestMessages -> currentSessionId, loading flags, totals
 *   showEarlierMessages / loadOlderPage / loadAllMessages -> pagination + drawnMessageCount
 *   jumpToMessage / jumpToLoadedMessage -> the scroll controller's viewport + drawn window
 *   live frame / authoritative token read -> liveFrame, authoritativeReading
 *   new-session reset -> every chat-local slot (currentSessionId, flags, counters)
 */

import { api } from '@/shared/api';
import type { MarkSessionIdle, SessionActivityMap,Project,ProjectSession,LLMProvider,NormalizedMessage,ChatMessage,DiffCalculator,ChatReplayCursorMap } from '@/shared/types';
import { anchorIdOf, resolveSearchTargetAnchorId } from '@/modules/chat-session/hooks/transcriptSearchAnchor';
import { transcriptScrollBody } from '@/modules/chat-session/hooks/transcriptScrollController';
import {
  createControllerRuntime,
  type ControllerRuntime,
  type MutableRef,
  type ReactFreeHooks,
} from '@/shared/hooks/hookRuntime';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import { subscribeTargetFor } from '@/modules/chat-session/utils/session/replayCursor';
import { OLDER_MESSAGES_PAGE_SIZE, planOlderPagePrefetch, SESSION_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/sessionMessagePagination';
import { createMessageHistoryRefreshCoordinator } from '@/modules/chat-session/utils/session/messageHistoryRefreshCoordinator';
import { applyTurnInterruptedToTranscript } from '@/modules/chat-session/utils/session/turnInterruptedRows';
import { pickFresherTokenUsage } from '@/modules/chat-session/utils/session/tokenUsageFreshness';

import { createCachedDiffCalculator } from '@/modules/chat-transcript';
import {
  applyDerivedSendFailure,
  collapseMonitorEventRows,
  normalizedToChatMessages,
} from '@/modules/chat-session/hooks/useChatMessages';
import type { SearchTarget } from '@/modules/chat-transcript';
import { readSelectedProvider } from '@/shared/settings/selectedProvider';

/**
 * How many of the held rows the transcript draws on the first pass.
 *
 * The store window is the one thing that decides what is *held*; this bound only
 * decides how much of it is *drawn*. It keeps a fully loaded long session from
 * painting thousands of rows at once, and it is what the bar's `local` state
 * offers to widen without a network read.
 */
const INITIAL_DRAWN_MESSAGES = 100;

/** How many held rows one "Show earlier messages" press adds to the drawn window. */
const DRAWN_MESSAGES_STEP = 100;

/**
 * How many messages are loaded on each side of a jump target.
 *
 * Bounded on purpose: a jump is one window read around the id, never a read of
 * the whole transcript. The reader extends the window from there by scrolling,
 * which is what the id-anchored `loadBefore`/`loadAfter` reads are for.
 */
const JUMP_WINDOW_BEFORE = 40;
const JUMP_WINDOW_AFTER = 40;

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
/*  Helper: Convert a ChatMessage to a NormalizedMessage for the store */
/* ------------------------------------------------------------------ */


function chatMessageToNormalized(
  msg: ChatMessage,
  sessionId: string,
  provider: LLMProvider,
): NormalizedMessage | null {
  const id = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ts = msg.timestamp instanceof Date
    ? msg.timestamp.toISOString()
    : typeof msg.timestamp === 'number'
      ? new Date(msg.timestamp).toISOString()
      : String(msg.timestamp);
  const base = { id, sessionId, timestamp: ts, provider };

  if (msg.isToolUse) {
    return {
      ...base,
      kind: 'tool_use',
      toolName: msg.toolName,
      toolInput: msg.toolInput,
      toolId: msg.toolId || id,
    } as NormalizedMessage;
  }
  if (msg.isThinking) {
    return { ...base, kind: 'thinking', content: msg.content || '' } as NormalizedMessage;
  }
  if ((msg as any).isTaskNotification) {
    return {
      ...base,
      kind: 'task_notification',
      status: (msg as any).taskStatus || 'completed',
      summary: msg.content || '',
    } as NormalizedMessage;
  }
  if (msg.type === 'error') {
    return { ...base, kind: 'error', content: msg.content || '' } as NormalizedMessage;
  }
  return {
    ...base,
    kind: 'text',
    role: msg.type === 'user' ? 'user' : 'assistant',
    content: msg.content || '',
    // Keep attachment references on the local echo so the user bubble shows
    // its files immediately, before the server-backed copy replaces it.
    images: Array.isArray(msg.images) && msg.images.length > 0 ? msg.images : undefined,
    files: Array.isArray(msg.files) && msg.files.length > 0 ? msg.files : undefined,
    // Survives the truncation that follows an edit, which clears every other
    // live row.
    replacesAnchorId: msg.replacesAnchorId,
  } as NormalizedMessage;
}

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
  const [isLoadingMoreMessages, setIsLoadingMoreMessages] = hooks.useState(false);
  const [hasMoreMessages, setHasMoreMessages] = hooks.useState(false);
  const [totalMessages, setTotalMessages] = hooks.useState(0);
  // Live frame → composer counter; authoritative reading → `/cost`.
  const [liveFrame, setLiveFrame] = hooks.useState<Record<string, unknown> | null>(null);
  const [authoritativeReading, setAuthoritativeReading] = hooks.useState<Record<string, unknown> | null>(null);
  const [drawnMessageCount, setDrawnMessageCount] = hooks.useState(INITIAL_DRAWN_MESSAGES);
  const [allMessagesLoaded, setAllMessagesLoaded] = hooks.useState(false);
  const [isLoadingAllMessages, setIsLoadingAllMessages] = hooks.useState(false);
  const [loadAllJustFinished, setLoadAllJustFinished] = hooks.useState(false);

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
  const loadAllFinishedTimerRef = hooks.useRef<ReturnType<typeof setTimeout> | null>(null);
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

  const createDiff = hooks.useMemo<DiffCalculator>(() => createCachedDiffCalculator(), []);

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
    setPendingUserMessage(null);
    messagesOffsetRef.current = 0;
    setHasMoreMessages(false);
    setTotalMessages(0);
    
    setLiveFrame(null); setAuthoritativeReading(null);
    setDrawnMessageCount(INITIAL_DRAWN_MESSAGES);
    setAllMessagesLoaded(false);
    allMessagesLoadedRef.current = false;
    setIsLoadingAllMessages(false);
    setLoadAllJustFinished(false);
    topLoadLockRef.current = null;
    // The viewport claim, the pending restore and the first settle are the
    // controller's; a New Session click drops them exactly like a session change.
    resetViewport();
    lastLoadedSessionKeyRef.current = null;

    if (loadAllFinishedTimerRef.current) {
      clearTimeout(loadAllFinishedTimerRef.current);
      loadAllFinishedTimerRef.current = null;
    }
  }, [newSessionTrigger, onSessionIdle, resetStreamingState]);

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

  const latestRefreshExecutorRef = hooks.useRef<(sessionId: string) => Promise<boolean | void>>(
    async () => true,
  );
  latestRefreshExecutorRef.current = async (sessionId: string) => {
    const result = await sessionStore.refreshLatestFromServer(sessionId, {
      limit: SESSION_MESSAGES_PAGE_SIZE,
      canRequest: () => (
        isActiveRef.current
        && activeSessionIdRef.current === sessionId
      ),
    });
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
  if (!refreshCoordinatorRef.current) {
    refreshCoordinatorRef.current = createMessageHistoryRefreshCoordinator(
      (sessionId) => latestRefreshExecutorRef.current(sessionId),
      (sessionId) => isActiveRef.current && activeSessionIdRef.current === sessionId,
    );
  }

  const requestLatestMessages = hooks.useCallback((sessionId: string, allowNetwork = isActiveRef.current) => {
    // A drag or a jump owns the viewport: refreshing the tail would replace the
    // very window the gesture is scrolling, and its read would race the window
    // read the gesture is waiting on.
    if (isJumpActive()) return Promise.resolve();
    return refreshCoordinatorRef.current?.request(sessionId, allowNetwork) ?? Promise.resolve();
  }, []);

  /* ---------------------------------------------------------------- */
  /*  Derive chatMessages from the store                              */
  /* ---------------------------------------------------------------- */
  const [pendingUserMessage, setPendingUserMessage] = hooks.useState<ChatMessage | null>(null);
  const flushedPendingUserMessageRef = hooks.useRef<ChatMessage | null>(null);

  /**
   * Optimistic user rows whose send was never delivered, by store row id.
   *
   * A row the composer added at send time but the server never took is not part
   * of the conversation: it stays in the store — so a retry can re-show it
   * rather than mint a duplicate — but it is left out of the transcript until
   * then. The id is the one `addMessage` handed back, which is the same row the
   * retry puts back with {@link restoreUserTurn}.
   */
  const [undeliveredUserIds, setUndeliveredUserIds] = hooks.useState<readonly string[]>([]);

  const markUserTurnUndelivered = hooks.useCallback((id: string) => {
    setUndeliveredUserIds((previous) => (previous.includes(id) ? previous : [...previous, id]));
  }, []);

  /**
   * Optimistic user rows whose turn ended before the provider answered, by row
   * id, with the failure the server published.
   *
   * Unlike an undelivered send — which is not a turn the conversation has and is
   * withheld — this row IS the message the person sent; what failed is the
   * provider's answer. It stays on screen marked failed, so the failure is
   * visible before a reload and a reload does not make it read as a successful
   * send.
   */
  const [failedUserTurns, setFailedUserTurns] = hooks.useState<
    Record<string, { code?: string; message?: string }>
  >({});

  const markUserTurnFailed = hooks.useCallback((id: string, failure: { code?: string; message?: string } = {}) => {
    setFailedUserTurns((previous) => {
      const current = previous[id];
      if (current && current.code === failure.code && current.message === failure.message) {
        return previous;
      }
      return { ...previous, [id]: failure };
    });
  }, []);

  const clearUserTurnFailure = hooks.useCallback((id: string) => {
    setFailedUserTurns((previous) => {
      if (!(id in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }, []);

  const restoreUserTurn = hooks.useCallback((id: string) => {
    setUndeliveredUserIds((previous) => (previous.includes(id) ? previous.filter((rowId) => rowId !== id) : previous));
    // A retry re-shows the row as an ordinary optimistic send; the failure it
    // is being retried for is no longer its state.
    clearUserTurnFailure(id);
  }, [clearUserTurnFailure]);

  // Hidden Chat tabs keep collecting realtime rows without re-rendering the
  // CSS-hidden tree. Activation itself renders once and reads the latest cache.
  const activeSessionForStore = isActive ? activeSessionId : null;
  const prevActiveForStoreRef = hooks.useRef<string | null>(null);
  if (activeSessionForStore !== prevActiveForStoreRef.current) {
    prevActiveForStoreRef.current = activeSessionForStore;
    sessionStore.setActiveSession(activeSessionForStore);
  }

  hooks.useEffect(() => {
    if (!pendingUserMessage) {
      flushedPendingUserMessageRef.current = null;
      return;
    }

    if (!activeSessionId) {
      return;
    }

    if (flushedPendingUserMessageRef.current === pendingUserMessage) {
      return;
    }

    const prov = readSelectedProvider();
    const normalized = chatMessageToNormalized(pendingUserMessage, activeSessionId, prov);
    if (normalized) {
      sessionStore.appendRealtime(activeSessionId, normalized);
    }

    flushedPendingUserMessageRef.current = pendingUserMessage;
    setPendingUserMessage(null);
  }, [activeSessionId, pendingUserMessage, sessionStore]);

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

  /* ---------------------------------------------------------------- */
  /*  addMessage                                                       */
  /* ---------------------------------------------------------------- */

  const addMessage = hooks.useCallback((msg: ChatMessage): string | null => {
    if (!activeSessionId) {
      // No session yet — show as pending until the backend creates one. An
      // unaddressed row has no store id to hand back, so a send that added it
      // cannot take it back; the composer falls back to leaving it in place.
      setPendingUserMessage(msg);
      return null;
    }
    const prov = readSelectedProvider();
    const normalized = chatMessageToNormalized(msg, activeSessionId, prov);
    if (normalized) {
      sessionStore.appendRealtime(activeSessionId, normalized);
      return normalized.id;
    }
    return null;
  }, [activeSessionId, sessionStore]);

  /**
   * The pagination checks the controller forwards pane scrolls to. Held in a ref
   * because the handler is declared below — it needs the page readers, which
   * need the session store — while the controller needs a scroll entry from the
   * top of this hook.
   */
  const sessionScrollHandlerRef = hooks.useRef<(
    container: HTMLDivElement,
    gestureRequestedOlderPage?: boolean,
  ) => void | Promise<void>>(
    () => undefined,
  );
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
  } = scrollController;

  const isNearBottom = hooks.useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return false;
    const { scrollTop, scrollHeight, clientHeight } = container;
    return scrollHeight - scrollTop - clientHeight < 50;
  }, [scrollContainerRef]);

  const loadOlderMessages = hooks.useCallback(
    async (container: HTMLDivElement) => {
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
        const windowRestore = captureReadingPosition(container);
        try {
          await sessionStore.loadBefore(selectedSession.id, { limit: OLDER_MESSAGES_PAGE_SIZE });
          const after = sessionStore.getSessionSlot(selectedSession.id);
          if (after) {
            setHasMoreMessages(after.hasMore);
            setTotalMessages(after.total);
            messagesOffsetRef.current = after.offset;
          }
          armRestore(windowRestore);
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
      const scrollRestoreState = captureReadingPosition(container);

      try {
        const result = await sessionStore.fetchMore(selectedSession.id, {
          limit: OLDER_MESSAGES_PAGE_SIZE,
          canRequest: () => (
            isActiveRef.current
            && activeSessionIdRef.current === selectedSession.id
          ),
        });
        const { slot, prependedCount } = result;
        setHasMoreMessages(slot.hasMore);
        setTotalMessages(slot.total);
        messagesOffsetRef.current = slot.offset;
        if (slot.tokenUsage !== undefined) {
          setAuthoritativeReading((current) => pickFresherTokenUsage(current, (slot.tokenUsage as Record<string, unknown> | null) ?? null));
        }

        if (prependedCount === 0) {
          if (!slot.hasMore) {
            allMessagesLoadedRef.current = true;
            setAllMessagesLoaded(true);
          }
          return false;
        }

        armRestore(scrollRestoreState);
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
    [armRestore, captureReadingPosition, hasMoreMessages, isActive, isLoadingMoreMessages, isJumpActive, selectedProject, selectedSession, sessionStore],
  );

  /**
   * Extends the held window toward its tail while the reader is detached and
   * reaches its bottom.
   *
   * Nothing to do once attached: the tail is already there. When this read
   * reaches the newest row the slot re-attaches on its own and the rows that
   * arrived behind the reader fold back into the transcript.
   */
  const loadNewerMessages = hooks.useCallback(
    async () => {
      if (!isActive || !selectedSession) return false;
      // A drag owns the viewport (see loadOlderMessages).
      if (isJumpActive()) return false;
      const slot = sessionStore.getSessionSlot(selectedSession.id);
      if (!slot || slot.attached !== false) return false;
      if (slot.endIndex >= slot.total) return false;
      if (isLoadingNewerRef.current) return false;

      isLoadingNewerRef.current = true;
      try {
        await sessionStore.loadAfter(selectedSession.id, { limit: OLDER_MESSAGES_PAGE_SIZE });
        const after = sessionStore.getSessionSlot(selectedSession.id);
        if (after) {
          setHasMoreMessages(after.hasMore);
          setTotalMessages(after.total);
          messagesOffsetRef.current = after.offset;
        }
        // The store window just grew toward its tail; widening the drawn share
        // by the same page keeps the rows the read appended inside it.
        setDrawnMessageCount((prev) => prev + OLDER_MESSAGES_PAGE_SIZE);
        return true;
      } finally {
        isLoadingNewerRef.current = false;
      }
    },
    [isActive, isJumpActive, selectedSession, sessionStore],
  );

  /**
   * The one older-page dispatcher every entry shares: the proximity prefetch a
   * pane scroll makes, direction intent read at a wheel/touch/key/scrollbar, and
   * the explicit Load Earlier control.
   *
   * The in-flight guard is checked here for all three, so a direct gesture
   * arriving while a page is on its way never issues a second one. The armed
   * position (`topLoadLockRef`) is the other half: it holds a repeat gesture for
   * the same arrival until the prepend's anchor restore has moved the viewport
   * back below where the page was requested. The explicit control skips that
   * armed hold — one press means one page — but still respects in-flight.
   */
  const dispatchOlderPage = hooks.useCallback(async (
    container: HTMLDivElement,
    source: 'proximity' | 'intent' | 'control',
    gestureRequestedOlderPage = false,
  ): Promise<boolean> => {
    if (!isActive || isJumpActive()) return false;
    if (isLoadingMoreRef.current || isLoadingMoreMessages) return false;

    const armedAt = topLoadLockRef.current;
    if (source === 'proximity') {
      // The prefetch arms a couple of screens above the top edge, so a steady scroll up has
      // the next page in hand before the viewport reaches the loaded rows — the absolute
      // `scrollTop < 100` it replaces only asked once the blank above the rows was already
      // on screen. The armed position holds a second request for the same arrival and is
      // released by the anchor restore the completed prepend lands with.
      const prefetchPlan = planOlderPagePrefetch({
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        armedAtScrollTop: armedAt,
      });
      if (prefetchPlan === 'release') {
        topLoadLockRef.current = null;
        return false;
      }
      if (prefetchPlan === 'hold') return false;
      // The gesture that caused this report already asked for one page. As it
      // keeps moving the pane after that page lands, its reports would otherwise
      // re-trigger here once the armed position is released — one reach for old
      // rows must not become a page per frame of its own momentum.
      if (gestureRequestedOlderPage) return false;
    } else if (source === 'intent' && armedAt !== null) {
      // Same arrival, still owed its restore: the gesture is not a new page.
      return false;
    }

    // Captured before the read: the anchor restore runs after the fetch lands,
    // so reading it afterwards could record the restored position as the armed
    // one and hold the next arrival forever.
    const requestedAt = container.scrollTop;
    const didLoad = await loadOlderMessages(container);
    if (didLoad) topLoadLockRef.current = requestedAt;
    return didLoad;
  }, [isActive, isJumpActive, isLoadingMoreMessages, loadOlderMessages]);

  /**
   * The session half of a pane scroll: pagination, the load-all prompt and the
   * newer-page offer. The controller forwards the pane's geometry here after it
   * has done the viewport's own bookkeeping; intent is deliberately not read
   * here, because this runs for every scroll the pane reports, including the
   * ones the browser made on its own.
   */
  const handleSessionScroll = hooks.useCallback(async (
    container: HTMLDivElement,
    gestureRequestedOlderPage = false,
  ) => {
    // Detached from the tail, reaching the window's own bottom offers the newer
    // page — the mirror of the older-page prefetch below. The id-anchored read
    // extends the window flush, and when it reaches the newest row the slot
    // re-attaches, folding the rows that arrived behind the reader back in.
    const heldSlot = activeSessionIdRef.current
      ? sessionStore.getSessionSlot(activeSessionIdRef.current)
      : undefined;
    if (heldSlot && heldSlot.attached === false) {
      const gapToWindowBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      if (gapToWindowBottom < 200) {
        await loadNewerMessages();
      }
    }

    if (!allMessagesLoadedRef.current) {
      await dispatchOlderPage(container, 'proximity', gestureRequestedOlderPage);
    }
  }, [loadNewerMessages, dispatchOlderPage, sessionStore]);

  // The controller keeps a ref to the latest handler so a scroll it forwards
  // never calls a stale closure of this one.
  sessionScrollHandlerRef.current = handleSessionScroll;

  // Direction intent (a wheel/touch/key/scrollbar up) enters the same dispatcher
  // the prefetch uses, so the two contend on one guard.
  requestOlderPageRef.current = async () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    await dispatchOlderPage(container, 'intent');
  };

  /** The Load Earlier control: one explicit press asks for one page. */
  const loadOlderPage = hooks.useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    void dispatchOlderPage(container, 'control');
  }, [dispatchOlderPage, scrollContainerRef]);

  // Reset pagination state on session change. The viewport's own claim, restore
  // and baseline reset alongside it, inside the controller.
  hooks.useEffect(() => {
    setDrawnMessageCount(INITIAL_DRAWN_MESSAGES);
    topLoadLockRef.current = null;
  }, [selectedProject?.projectId, selectedSession?.id]);

  // Session replay/subscription remains active regardless of which main tab is
  // visible. Only persisted-history HTTP traffic is visibility-gated below.
  hooks.useEffect(() => {
    if (!selectedSession || !selectedProject || !ws) return;

    statusCheckSentAtRef.current.set(selectedSession.id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [subscribeTargetFor(selectedSession.id, lastSeqRef.current.get(selectedSession.id))],
    });
  }, [lastSeqRef, selectedProject, selectedSession, sendMessage, statusCheckSentAtRef, ws]);

  // Main session loading effect — store-based.
  //
  // The dependency list is deliberately narrower than the values the body
  // reads. `selectedSession` is tracked by id only, so a websocket-driven list
  // refresh that hands back a new object for the same session does not reload
  // it; `currentSessionId` is read as the previously-loaded session (the body
  // itself is what advances it), so listing it would re-enter the effect right
  // after every load. Both are always current when the effect does run,
  // because React recreates the closure on each render.
  hooks.useEffect(() => {
    if (!selectedSession || !selectedProject) {
      // A freshly created session can be mid-run before the router has a
      // canonical selectedSession (the URL effect synthesizes one on the
      // next render). Keep the active view intact instead of wiping it.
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

    // Returning from another tab must not reset pagination or scroll. Refresh
    // a stale hydrated session through the bounded tail path instead.
    if (isCurrentHydratedSession) {
      // Skip store refresh during active streaming — the same guard the
      // external-update path below carries, and the reason switching back to a
      // session that is still running used to be the way to see the reply
      // twice: a refresh that lands mid-turn brings the persisted echo of the
      // segment being streamed in beside the live row still writing it.
      if (!isProcessing && sessionStore.isStale(selectedSessionId)) {
        void requestLatestMessages(selectedSessionId);
      }
      return;
    }

    // A first page for this session is already in flight. Re-entering the
    // effect must not issue a second one: the duplicate is enqueued behind the
    // outstanding request, so it lands last and replaces whatever window the
    // store holds by then — including the one a jump loaded while the first
    // page was still travelling. Nothing below needs to run again either: the
    // resets it would do were already done when the request was issued.
    if (inFlightFirstPageKeyRef.current === sessionKey) return;

    const sessionChanged = currentSessionId !== null && currentSessionId !== selectedSessionId;
    if (sessionChanged) {
      resetStreamingState();
    }

    // Reset pagination/scroll state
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

    // Fetch from server → store updates → chatMessages re-derives automatically
    setIsLoadingSessionMessages(true);
    inFlightFirstPageKeyRef.current = sessionKey;
    sessionStore.fetchFromServer(selectedSessionId, {
      limit: SESSION_MESSAGES_PAGE_SIZE,
      offset: 0,
      canRequest: () => (
        isActiveRef.current
        && activeSessionIdRef.current === selectedSessionId
      ),
    }).then(slot => {
      if (slot) {
        setHasMoreMessages(slot.hasMore);
        setTotalMessages(slot.total);
        messagesOffsetRef.current = slot.offset;
        if (slot.tokenUsage !== undefined) {
          setAuthoritativeReading((current) => pickFresherTokenUsage(current, (slot.tokenUsage as Record<string, unknown> | null) ?? null));
        }
      }
      setIsLoadingSessionMessages(false);
    }).catch(() => {
      setIsLoadingSessionMessages(false);
    }).finally(() => {
      // Only the request that owns the key releases it: a later session change
      // may already have stamped its own key here.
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

  // Hidden refresh signals are coalesced. An initial page load supersedes a
  // pending latest refresh for an unhydrated/loading slot; otherwise activation
  // flushes exactly one request for the selected session.
  hooks.useEffect(() => {
    if (!isActive || !activeSessionId) return;

    const slot = sessionStore.getSessionSlot(activeSessionId);
    if (!slot?.fetchedAt || slot.status === 'loading') {
      refreshCoordinatorRef.current?.discardPending(activeSessionId);
      return;
    }

    // Skip store refresh during active streaming: a refresh landed on the
    // activation of a session that is still running is the same mid-turn
    // refresh the switch-back path above refuses, and it is the turn's own
    // `complete` that reconciles the persisted tail either way.
    if (!isProcessing) {
      void refreshCoordinatorRef.current?.flushPending(activeSessionId);
    }
  }, [activeSessionId, isActive, sessionStore]);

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

  /**
   * Places one transcript row in the viewport, on the user's behalf.
   *
   * The id — the row's transcript anchor — is the whole of the target: a turn is
   * addressed the way the server addresses it, so two turns that share a
   * millisecond are still two distinct destinations. The window is read around
   * that id rather than by pulling the whole transcript, so jumping into a long
   * conversation costs one bounded read and leaves the slot detached from the
   * tail, where rows arriving behind the reader buffer instead of dragging the
   * viewport back down.
   *
   * This is the one jump the sidebar search and the navigation rail share; there
   * is no second copy of "load around, widen, wait for the commit, scroll,
   * detach, highlight".
   *
   * Answers whether the id was found in the window that was read. The scroll
   * itself is placed on a later animation frame, so the answer means "the
   * transcript now holds this message and the viewport is being moved to it" —
   * which is exactly what a caller relaying a location request back to an
   * external client needs to report a message it could not find.
   */
  const jumpToMessage = hooks.useCallback(async (anchorId: string): Promise<boolean> => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || !anchorId) return false;

    // A superseding jump takes the viewport from the previous one; the claim
    // lives in the controller, which owns the viewport's intent.
    beginJump();
    const stillHere = () => isActiveRef.current && activeSessionIdRef.current === sessionId;

    try {
      const slot = await sessionStore.loadWindowAround(sessionId, anchorId, {
        before: JUMP_WINDOW_BEFORE,
        after: JUMP_WINDOW_AFTER,
      });
      if (!stillHere()) {
        cancelJump();
        return false;
      }

      setHasMoreMessages(slot.hasMore);
      setTotalMessages(slot.total);
      messagesOffsetRef.current = slot.offset;

      // The store now holds the window the id was fetched into; resolving the
      // target's index there is what sizes the render window. `visibleMessages`
      // is a tail slice, so covering index N means rendering everything after it.
      const projected = collapseMonitorEventRows(
        normalizedToChatMessages(sessionStore.getMessages(sessionId)),
      );
      const targetIndex = projected.findIndex((message) => anchorIdOf(message) === anchorId);
      if (targetIndex < 0) {
        // The window came back without the id: the message does not exist (or is
        // past the end of the transcript), so nothing was placed.
        cancelJump();
        return false;
      }

      // The held window is the drawn window for a jump: the store bounded it
      // around the target (`trimWindowToCap`), so drawing all of it is what
      // guarantees the target row is on screen — there is no second window to
      // size here.
      setDrawnMessageCount(Infinity);

      // The target is inside the window by construction; the controller owns the
      // wait for React to commit the widened list, the placement write, the
      // intent it settles and the correction window that keeps the row centred
      // while the placeholders around it swap for real content.
      placeJump(anchorId, stillHere);
      // Found in the window and the placement is queued: the caller can report
      // the location as performed even though the scroll lands a frame later.
      return true;
    } catch (error) {
      console.error('Error jumping to a message:', error);
      cancelJump();
      return false;
    }
  }, [cancelJump, placeJump, sessionStore]);

  /**
   * Places a row the store already holds without reading the server.
   *
   * A pending input in the outline is a live row this client minted; its id names
   * nothing the server can resolve, so `jumpToMessage`'s `around` read would not find
   * it. The row is already in the rendered window (it is the newest thing on screen),
   * so the same placement the shared jump uses puts the viewport on it.
   */
  const jumpToLoadedMessage = hooks.useCallback((anchorId: string): boolean => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || !anchorId) return false;
    beginJump();
    const stillHere = () => isActiveRef.current && activeSessionIdRef.current === sessionId;
    placeJump(anchorId, stillHere);
    return true;
  }, [beginJump, placeJump]);

  // Search navigation target: the sidebar hands a hit over as a snippet and a
  // timestamp on the session object. It is resolved to an anchor id against
  // what the client already holds — the loaded transcript and the session's
  // outline — and then placed by the same jump the rail calls. The full
  // transcript is never read just to resolve one hit.
  hooks.useEffect(() => {
    const session = selectedSession as Record<string, unknown> | null;
    const targetSnippet = session?.__searchTargetSnippet;
    if (typeof targetSnippet !== 'string' || !targetSnippet) return;
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || !isActive) return;

    const targetTimestamp = session?.__searchTargetTimestamp;
    const target: SearchTarget = {
      snippet: targetSnippet,
      timestamp: typeof targetTimestamp === 'string' ? targetTimestamp : undefined,
    };

    let cancelled = false;
    const run = async () => {
      try {
        const loaded = collapseMonitorEventRows(
          normalizedToChatMessages(sessionStore.getMessages(sessionId)),
        );
        let anchorId = resolveSearchTargetAnchorId(target, loaded, sessionStore.getOutline(sessionId));
        if (!anchorId) {
          const outline = await sessionStore.fetchOutline(sessionId);
          if (cancelled) return;
          anchorId = resolveSearchTargetAnchorId(target, loaded, outline);
        }
        if (!anchorId || cancelled) return;
        void jumpToMessage(anchorId);
      } catch {
        // An unreachable outline leaves the hit unresolved rather than
        // scrolling somewhere plausible, which would claim a hit that is not.
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSession, isActive]);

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

    const container = scrollContainerRef.current;
    const scrollRestoreState = container ? captureReadingPosition(container) : null;

    try {
      const slot = await sessionStore.fetchFromServer(requestSessionId, {
        limit: null,
        offset: 0,
        canRequest: () => (
          isActiveRef.current
          && activeSessionIdRef.current === requestSessionId
        ),
      });

      if (currentSessionId !== requestSessionId) return;

      if (slot) {
        if (scrollRestoreState) {
          armRestore(scrollRestoreState);
        }

        setHasMoreMessages(false);
        setTotalMessages(slot.total);
        messagesOffsetRef.current = slot.offset;
        setAllMessagesLoaded(true);

        setLoadAllJustFinished(true);
        if (loadAllFinishedTimerRef.current) clearTimeout(loadAllFinishedTimerRef.current);
        loadAllFinishedTimerRef.current = setTimeout(() => {
          setLoadAllJustFinished(false);
          loadAllFinishedTimerRef.current = null;
        }, 2500);
      } else {
        allMessagesLoadedRef.current = false;
      }
    } catch (error) {
      console.error('Error loading all messages:', error);
      allMessagesLoadedRef.current = false;
    } finally {
      isLoadingMoreRef.current = false;
      setIsLoadingAllMessages(false);
    }
  }, [isActive, selectedSession, selectedProject, isLoadingAllMessages, currentSessionId, sessionStore]);

  /**
   * Fetches the whole transcript into the store and returns it, without
   * touching the render window.
   *
   * Export needs every message; the screen does not. Keeping those separate is
   * why exporting a long conversation no longer silently produces a file
   * containing only its last page.
   */
  const loadFullTranscript = hooks.useCallback(async (): Promise<ChatMessage[]> => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) {
      return [];
    }

    await sessionStore.fetchFromServer(sessionId, {
      limit: null,
      offset: 0,
      canRequest: () => activeSessionIdRef.current === sessionId,
    });

    return applyTurnInterruptedToTranscript(
      normalizedToChatMessages(sessionStore.getMessages(sessionId)),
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
      void sessionStore.jumpToLatest(sessionId).then(() => {
        if (activeSessionIdRef.current === sessionId) placeAtBottom();
      });
    } else {
      placeAtBottom();
    }
    if (allMessagesLoaded) {
      setDrawnMessageCount(INITIAL_DRAWN_MESSAGES);
      setAllMessagesLoaded(false);
      allMessagesLoadedRef.current = false;
    }
  }, [allMessagesLoaded, placeAtBottom, sessionStore]);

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
