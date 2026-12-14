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
import { INITIAL_DRAWN_MESSAGES } from '@/modules/chat-session/hooks/chatSessionWindowController';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { Project, ProjectSession } from '@/shared/types';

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
  topLoadLockRef: MutableRef<number | null>;
  messagesOffsetRef: MutableRef<number>;
  scrollContainerRef: MutableRef<HTMLDivElement | null>;
  sessionScrollHandlerRef: MutableRef<(
    container: HTMLDivElement,
    gestureRequestedOlderPage?: boolean,
    programmatic?: boolean,
  ) => void | Promise<void>>;
  requestOlderPageRef: MutableRef<() => void | Promise<void>>;
  setHasMoreMessages: (value: boolean) => void;
  setTotalMessages: (value: number) => void;
  setDrawnMessageCount: (action: number | ((previous: number) => number)) => void;
  loadOlderMessages: (container: HTMLDivElement) => Promise<boolean>;
};

export type ChatSessionScroll = {
  loadOlderPage: () => void;
  /**
   * Extends a short detached jump window toward its tail until the held rows fill
   * the pane or the window reaches the real conversation tail.
   *
   * A jump reads one bounded around-window. Its work rows collapse into a single
   * work segment, so the drawn rows can be shorter than the pane — and a pane
   * with no overflow cannot be scrolled to the window's own bottom, which is the
   * only place the gesture-driven {@link loadNewerMessages} is reached. This is
   * the no-gesture entry: it reads the same bounded newer pages, one at a time,
   * until the transcript overflows or the tail is attached. It is what keeps the
   * blank below a short jump window from hiding the rows that follow it.
   */
  fillShortWindow: (sessionId: string, isStillCurrent: () => boolean) => void;
};

/**
 * How many newer pages one short-window jump may read to fill the pane.
 *
 * Bounded on purpose: the extension exists for a window shorter than the
 * viewport, not to page the whole transcript. A window whose newer rows are all
 * one work segment never grows the drawn height (the segment stays collapsed), so
 * this cap is what stops that pathological stretch from becoming a full read.
 */
export const SHORT_WINDOW_FILL_MAX_PAGES = 8;

/**
 * How many consecutive frames an overflow must hold before the fill treats the
 * window as scrollable and stops.
 *
 * A jump's placeholders are replaced by real content over a few frames, and a
 * row standing in at its estimated height can briefly overflow a pane the settled
 * rows do not fill. Giving up on the first overflowing frame would leave exactly
 * the blank this fill exists to remove. A window that is really taller than the
 * pane stays overflowing, so this only delays the (correct) stop by a few frames.
 */
const OVERFLOW_SETTLE_FRAMES = 16;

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
    messagesOffsetRef,
    scrollContainerRef,
    sessionScrollHandlerRef,
    requestOlderPageRef,
    setHasMoreMessages,
    setTotalMessages,
    setDrawnMessageCount,
    loadOlderMessages,
  } = args;

  /**
   * Reads one newer page for a detached window and draws the rows it appended.
   *
   * The one write both newer-content entries share: the gesture path
   * ({@link loadNewerMessages}) and the jump's short-window fill
   * ({@link fillShortWindow}). The jump owns the viewport while it runs, so the
   * in-flight guard here is the page guard — the two entries cannot issue the
   * same read twice.
   */
  const readNewerPage = hooks.useCallback(async (sessionId: string): Promise<boolean> => {
    if (isLoadingNewerRef.current) return false;

    isLoadingNewerRef.current = true;
    try {
      await sessionStore.loadAfter(sessionId, { limit: OLDER_MESSAGES_PAGE_SIZE });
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
  }, [sessionStore]);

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

  /**
   * Extends a short detached jump window until its rows fill the pane or the
   * window reaches the real conversation tail.
   *
   * The jump places the viewport on its target and detaches it; a window whose
   * work rows collapse into one segment can leave the pane with no overflow at
   * all. With nothing to scroll there is no `scroll` report, so the gesture path
   * above never runs and the rows after the window stay unreachable. This entry
   * reads the same bounded newer pages without a gesture, re-measuring after each
   * commit, and is bounded by {@link SHORT_WINDOW_FILL_MAX_PAGES} so an all-work
   * stretch (which never grows the collapsed segment) still stops.
   */
  const fillShortWindow = hooks.useCallback((sessionId: string, isStillCurrent: () => boolean) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    let pagesRead = 0;
    let overflowFrames = 0;

    const step = () => {
      if (!isStillCurrent() || activeSessionIdRef.current !== sessionId) return;
      if (pagesRead >= SHORT_WINDOW_FILL_MAX_PAGES) return;
      const slot = sessionStore.getSessionSlot(sessionId);
      // Only a detached window that still has newer rows has anything to read;
      // an attached one already ends on the real tail.
      if (!slot || slot.attached !== false || slot.endIndex >= slot.total) return;
      // An overflowing window can be scrolled to its own bottom, so the fill has
      // nothing to do — the gesture path owns it from here. A jump's placeholders
      // can overflow for a few frames before the real rows settle, so the stop is
      // only taken once the overflow has held.
      if (container.scrollHeight > container.clientHeight) {
        overflowFrames += 1;
        if (overflowFrames >= OVERFLOW_SETTLE_FRAMES) return;
        requestAnimationFrame(step);
        return;
      }
      overflowFrames = 0;

      pagesRead += 1;
      void readNewerPage(sessionId).then((read) => {
        // Measure again only after the commit that draws the appended rows.
        if (read) requestAnimationFrame(step);
      });
    };

    requestAnimationFrame(step);
  }, [readNewerPage, sessionStore, scrollContainerRef]);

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
    programmatic = false,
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
      // The app's own placement may release a held arrival, never start a read.
      if (programmatic) return false;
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
  // and baseline reset alongside it, inside the controller.
  hooks.useEffect(() => {
    setDrawnMessageCount(INITIAL_DRAWN_MESSAGES);
    topLoadLockRef.current = null;
  }, [selectedProject?.projectId, selectedSession?.id]);

  return { loadOlderPage, fillShortWindow };
}
