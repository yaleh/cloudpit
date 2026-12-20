/**
 * Pagination and scroll intent for one chat pane.
 *
 * This body owns the newer-page read, the one older-page dispatcher every
 * intent source shares, the pane-scroll checks the viewport forwards, and the
 * explicit Load Earlier control. The tail-relative older-page read itself stays
 * in `chatSessionController.ts` (it is the session hook's store read) and is
 * handed in as `loadOlderMessages`, so the dispatcher can guard it like before.
 *
 * Composed by `chatSessionController.ts` on the same shared hook runtime.
 *
 * Command -> write path:
 *   loadNewerMessages -> hasMoreMessages, totalMessages, drawnMessageCount
 *   fillShortWindow -> hasMoreMessages, totalMessages, drawnMessageCount
 *   dispatchOlderPage -> loadOlderMessages (older page + armed position)
 *   handleSessionScroll -> newer-page offer + proximity prefetch
 *   loadOlderPage -> dispatchOlderPage('control')
 */
import { OLDER_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import {
  createOlderPageDispatcher,
  type OlderPageHold,
} from '@/modules/chat-session/scroll/olderPageDispatcher';
import type { ScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import type { TranscriptViewportAnchor, TranscriptViewportAuthorization } from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';
import { INITIAL_DRAWN_MESSAGES } from '@/modules/chat-session/hooks/chatSessionWindowController';
import { SHORT_WINDOW_FILL_MAX_PAGES, startShortWindowFill } from '@/modules/chat-session/hooks/chatSessionShortWindowFill';
import { ATTACHED_LATEST_FILL_MAX_PAGES, createAttachedLatestFill } from '@/modules/chat-session/hooks/chatSessionAttachedLatestFill';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { Project, ProjectSession } from '@/shared/types';

export { SHORT_WINDOW_FILL_MAX_PAGES, ATTACHED_LATEST_FILL_MAX_PAGES, createAttachedLatestFill };
export type { OlderPageHold };

export type ChatSessionScrollArgs = {
  hooks: ReactFreeHooks;
  isActive: boolean;
  isJumpActive: () => boolean;
  isLoadingMoreMessages: boolean;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  sessionStore: SessionStore;
  activeSessionIdRef: MutableRef<string | null>;
  allMessagesLoadedRef: MutableRef<boolean>;
  isLoadingMoreRef: MutableRef<boolean>;
  isLoadingNewerRef: MutableRef<boolean>;
  topLoadLockRef: MutableRef<OlderPageHold | null>;
  /** The viewport owner's monotone trusted-input sequence. */
  readInputSequence: () => number;
  messagesOffsetRef: MutableRef<number>;
  scrollContainerRef: MutableRef<HTMLDivElement | null>;
  captureReadingPosition: (container?: HTMLDivElement | null, operationKind?: 'restore' | 'explicit-page' | 'load-all' | null) => ScrollRestoreState | null;
  beginOperation: (kind: 'prefetch' | 'explicit-page' | 'jump' | 'load-all' | 'bottom', anchor?: TranscriptViewportAnchor | null) => TranscriptViewportAuthorization;
  isOperationDataCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  sessionScrollHandlerRef: MutableRef<(
    container: HTMLDivElement,
    gestureRequestedOlderPage?: boolean,
    programmatic?: boolean,
  ) => void | Promise<void>>;
  requestOlderPageRef: MutableRef<() => void | Promise<void>>;
  setHasMoreMessages: (value: boolean) => void;
  setTotalMessages: (value: number) => void;
  setDrawnMessageCount: (action: number | ((previous: number) => number)) => void;
  loadOlderMessages: (container: HTMLDivElement, source?: 'proximity' | 'intent' | 'control') => Promise<boolean>;
};

export type ChatSessionScroll = {
  loadOlderPage: () => void;
  /** Extends a short detached jump window until it fills the pane or reaches the tail. */
  fillShortWindow: (sessionId: string, isStillCurrent: () => boolean) => void;
  /**
   * Drops a queued explicit press without issuing it — the session switch and
   * new-session reset path call this; the drain also cancels it when the press
   * no longer belongs to the current session/data generation.
   */
  cancelQueuedOlderIntent: () => void;
};

export function createChatSessionScroll(args: ChatSessionScrollArgs): ChatSessionScroll {
  const {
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
    readInputSequence,
    messagesOffsetRef,
    scrollContainerRef,
    captureReadingPosition,
    beginOperation,
    isOperationDataCurrent,
    sessionScrollHandlerRef,
    requestOlderPageRef,
    setHasMoreMessages,
    setTotalMessages,
    setDrawnMessageCount,
    loadOlderMessages,
  } = args;

  /** The one newer-page read both entries share; its in-flight guard is the page guard. */
  const readNewerPage = hooks.useCallback(async (sessionId: string): Promise<boolean> => {
    if (isLoadingNewerRef.current) return false;
    const viewportAuthorization = captureReadingPosition(null, null)?.operationAuthorization
      ?? beginOperation('prefetch', null);

    isLoadingNewerRef.current = true;
    try {
      await sessionStore.loadAfter(sessionId, {
        limit: OLDER_MESSAGES_PAGE_SIZE,
        canRequest: () => activeSessionIdRef.current === sessionId
          && isOperationDataCurrent(viewportAuthorization),
      });
      if (!isOperationDataCurrent(viewportAuthorization)) return false;
      const after = sessionStore.getSessionSlot(sessionId);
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
  }, [activeSessionIdRef, beginOperation, captureReadingPosition, isOperationDataCurrent, sessionStore]);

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

      return readNewerPage(selectedSession.id);
    },
    [isActive, isJumpActive, selectedSession, sessionStore, readNewerPage],
  );

  const fillShortWindow = hooks.useCallback((sessionId: string, isStillCurrent: () => boolean) => {
    startShortWindowFill(
      { sessionStore, activeSessionIdRef, scrollContainerRef, readNewerPage },
      sessionId,
      isStillCurrent,
    );
  }, [readNewerPage, sessionStore, scrollContainerRef]);

  /**
   * The one older-page dispatcher every entry shares — proximity prefetch,
   * direction intent and the explicit control — with its one-slot queue for a
   * press that lands while a page is in flight.
   */
  const { dispatchOlderPage, cancelQueuedOlderIntent } = createOlderPageDispatcher({
    hooks,
    isActive,
    isJumpActive,
    isLoadingMoreMessages,
    sessionStore,
    activeSessionIdRef,
    allMessagesLoadedRef,
    isLoadingMoreRef,
    topLoadLockRef,
    readInputSequence,
    captureReadingPosition,
    isOperationDataCurrent,
    loadOlderMessages,
  });

  /**
   * The session half of a pane scroll: pagination, the load-all prompt and the
   * newer-page offer. The controller forwards the pane's geometry here after it
   * has done the viewport's own bookkeeping; intent is deliberately not read
   * here, because this runs for every scroll the pane reports, including the
   * ones the browser made on its own.
   */
  const handleSessionScroll = hooks.useCallback(async (
    container: HTMLDivElement,
    _gestureRequestedOlderPage = false,
    programmatic = false,
  ) => {
    // Detached from the tail, reaching the window's own bottom offers the newer
    // page — the mirror of the older-page prefetch below. The id-anchored read
    // extends the window flush, and when it reaches the newest row the slot
    // re-attaches, folding the rows that arrived behind the reader back in.
    // The app's own placement never starts a read in either direction.
    const heldSlot = activeSessionIdRef.current
      ? sessionStore.getSessionSlot(activeSessionIdRef.current)
      : undefined;
    if (!programmatic && heldSlot && heldSlot.attached === false) {
      const gapToWindowBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      if (gapToWindowBottom < 200) {
        await loadNewerMessages();
      }
    }

    if (!allMessagesLoadedRef.current) {
      // A report only releases an armed arrival. The automatic read starts from the
      // intent listener, which asks once an upward gesture reaches the top edge.
      await dispatchOlderPage(container, 'proximity');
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
  // and baseline reset alongside it, inside the controller. A queued explicit
  // press belongs to the session that was on screen; it must not follow the
  // reader into the next one.
  hooks.useEffect(() => {
    setDrawnMessageCount(INITIAL_DRAWN_MESSAGES);
    topLoadLockRef.current = null;
    cancelQueuedOlderIntent();
  }, [selectedProject?.projectId, selectedSession?.id]);

  return { loadOlderPage, fillShortWindow, cancelQueuedOlderIntent };
}
