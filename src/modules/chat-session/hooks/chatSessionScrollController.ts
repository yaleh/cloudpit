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
import { OLDER_MESSAGES_PAGE_SIZE, planOlderPagePrefetch } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import type { ScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import type { TranscriptViewportAnchor, TranscriptViewportAuthorization } from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';
import { INITIAL_DRAWN_MESSAGES } from '@/modules/chat-session/hooks/chatSessionWindowController';
import { SHORT_WINDOW_FILL_MAX_PAGES, startShortWindowFill } from '@/modules/chat-session/hooks/chatSessionShortWindowFill';
import { ATTACHED_LATEST_FILL_MAX_PAGES, createAttachedLatestFill } from '@/modules/chat-session/hooks/chatSessionAttachedLatestFill';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { Project, ProjectSession } from '@/shared/types';

export { SHORT_WINDOW_FILL_MAX_PAGES, ATTACHED_LATEST_FILL_MAX_PAGES, createAttachedLatestFill };

/**
 * The offset an older-page read was armed at, and the trusted-input sequence that armed it.
 *
 * Kept together so "the same gesture still moving the pane" can be told from "a new reach for
 * older rows" without a second ref: a newer input is the release at the top, where no report
 * below the armed offset can ever arrive.
 */
export type OlderPageHold = { at: number; sequence: number };

/**
 * One explicit `control` press that arrived while an older page was already in
 * flight.
 *
 * Only the explicit control queues: a proximity prefetch is re-derived from the
 * next scroll report, and direction intent is a gesture the reader can repeat,
 * so neither may turn an in-flight page into a second one. The record carries
 * the session and data generation the press belonged to, so a press cannot be
 * served after a session switch or a viewport takeover.
 */
export type QueuedControlIntent = {
  sessionId: string | null;
  authorization: TranscriptViewportAuthorization | null;
};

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
   * The one explicit press allowed to wait behind an older page already in
   * flight. A second press overwrites the slot, so a burst is still one page:
   * the queue is an intent, not a request counter. Cleared on a session switch,
   * a viewport takeover, a failed read, and when the landing leaves no older
   * page to ask for.
   */
  const queuedControlIntentRef = hooks.useRef<QueuedControlIntent | null>(null);

  const cancelQueuedOlderIntent = hooks.useCallback(() => {
    queuedControlIntentRef.current = null;
  }, []);

  /**
   * Serves the queued press after the in-flight page settles, if it still
   * belongs to this session and data generation and an older page remains.
   *
   * Reads the store's live slot rather than the closure's `hasMoreMessages`: the
   * page that just landed may have been the last one, and the stale flag would
   * otherwise issue a request the store can no longer answer.
   */
  const runQueuedControlIntent = async (container: HTMLDivElement): Promise<boolean> => {
    const queued = queuedControlIntentRef.current;
    if (!queued) return false;
    queuedControlIntentRef.current = null;
    if (!queued.sessionId || queued.sessionId !== activeSessionIdRef.current) return false;
    if (isJumpActive()) return false;
    if (queued.authorization && !isOperationDataCurrent(queued.authorization)) return false;
    if (allMessagesLoadedRef.current) return false;
    const slot = sessionStore.getSessionSlot(queued.sessionId);
    if (!slot || !slot.hasMore) return false;
    return loadOlderMessages(container, 'control');
  };

  /**
   * Drains the one-slot queue: the first settle runs the press it holds; a
   * newer press that arrived while that page was on its way is one more cycle,
   * never more than one per in-flight window.
   */
  const drainQueuedControlIntent = async (container: HTMLDivElement): Promise<void> => {
    while (queuedControlIntentRef.current) {
      let ran = false;
      try {
        ran = await runQueuedControlIntent(container);
      } catch {
        ran = false;
      }
      if (!ran) {
        queuedControlIntentRef.current = null;
        return;
      }
    }
  };

  /**
   * The one older-page dispatcher every entry shares: the proximity prefetch a
   * pane scroll makes, direction intent read at a wheel/touch/key/scrollbar, and
   * the explicit Load Earlier control.
   *
   * The in-flight guard is checked here for all three, so a direct gesture
   * arriving while a page is on its way never issues a second one. The armed
   * position (`topLoadLockRef`) is the other half: it holds a repeat report for
   * the same arrival. Two things release it — the prepend's anchor restore
   * moving the viewport back below where the page was requested, and a trusted
   * input newer than the one the fetch was armed under. The second release is
   * what keeps the top reachable: a reader who stays at the loaded window's top
   * has nowhere below the arming position to move to, so without it every later
   * gesture up would be read as the same arrival forever. The explicit control
   * skips that armed hold — one press means one page — but still respects
   * in-flight.
   */
  const dispatchOlderPage = hooks.useCallback(async (
    container: HTMLDivElement,
    source: 'proximity' | 'intent' | 'control',
    gestureRequestedOlderPage = false,
    programmatic = false,
  ): Promise<boolean> => {
    if (!isActive || isJumpActive()) return false;
    if (isLoadingMoreRef.current || isLoadingMoreMessages) {
      // An explicit press is the one intent that may wait: a page already on its
      // way must not swallow the reader's reach for older rows. Proximity and
      // direction intent are re-derived from the next report/gesture, so they
      // are dropped rather than queued.
      if (source === 'control') {
        const authorization = captureReadingPosition(null, null)?.operationAuthorization ?? null;
        queuedControlIntentRef.current = { sessionId: activeSessionIdRef.current, authorization };
      }
      return false;
    }

    const hold = topLoadLockRef.current;
    const armedAt = hold?.at ?? null;
    // A trusted input newer than the one that armed the hold is a new gesture,
    // not a repeat of the arrival the page answered. Deliberately read here, at
    // dispatch time: the gesture that asked for the page is the one that must
    // still be held, while any later input — even one that cannot move the pane
    // down, as at the very top — releases.
    const inputSequence = readInputSequence();
    const newerGesture = hold !== null && inputSequence > hold.sequence;
    if (newerGesture) topLoadLockRef.current = null;
    if (source === 'proximity') {
      // The prefetch arms a couple of screens above the top edge, so a steady scroll up has
      // the next page in hand before the viewport reaches the loaded rows — the absolute
      // `scrollTop < 100` it replaces only asked once the blank above the rows was already
      // on screen. The armed position holds a second request for the same arrival and is
      // released by the anchor restore the completed prepend lands with.
      const prefetchPlan = planOlderPagePrefetch({
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        armedAtScrollTop: newerGesture ? null : armedAt,
      });
      if (prefetchPlan === 'release') {
        topLoadLockRef.current = null;
        return false;
      }
      // The app's own placement may release a held arrival, never start a read.
      if (programmatic) return false;
      if (prefetchPlan === 'hold') return false;
      // The gesture that caused this report already asked for one page. As it
      // keeps moving the pane after that page lands, its reports would otherwise
      // re-trigger here once the armed position is released — one reach for old
      // rows must not become a page per frame of its own momentum.
      if (gestureRequestedOlderPage) return false;
    } else if (source === 'intent' && armedAt !== null && !newerGesture) {
      // Same arrival, still owed its restore: the gesture is not a new page.
      return false;
    }

    // Captured before the read: the anchor restore runs after the fetch lands,
    // so reading it afterwards could record the restored position as the armed
    // one and hold the next arrival forever.
    const requestedAt = container.scrollTop;
    let didLoad = false;
    try {
      didLoad = await loadOlderMessages(container, source);
    } catch (error) {
      // A failed read cancels any press that was waiting behind it: the intent
      // belonged to a page that will never land.
      queuedControlIntentRef.current = null;
      throw error;
    }
    if (!didLoad) {
      // The page was declined or exhausted; the waiting press has nothing to be
      // served from.
      queuedControlIntentRef.current = null;
      return false;
    }
    // The landing is the top fallback's own release point: when the viewport
    // did not come to rest below where the page was asked from, no down-scroll
    // threshold will ever release it — the top is where it already is. Leaving
    // the hold there would make the reader scroll down only to come back up.
    // The same-gesture page guard (`gestureRequestedOlderPage` / the listener's
    // one-per-gesture `requestedOlderPage`) still stops a request storm.
    topLoadLockRef.current = container.scrollTop > requestedAt
      ? { at: requestedAt, sequence: inputSequence }
      : null;
    // One page in flight no longer swallows an explicit press: the page that
    // just landed serves it now, exactly once.
    await drainQueuedControlIntent(container);
    return true;
  }, [activeSessionIdRef, allMessagesLoadedRef, captureReadingPosition, isActive, isJumpActive, isOperationDataCurrent, isLoadingMoreMessages, loadOlderMessages, readInputSequence, sessionStore]);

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
      await dispatchOlderPage(container, 'proximity', gestureRequestedOlderPage, programmatic);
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
    queuedControlIntentRef.current = null;
  }, [selectedProject?.projectId, selectedSession?.id]);

  return { loadOlderPage, fillShortWindow, cancelQueuedOlderIntent };
}
