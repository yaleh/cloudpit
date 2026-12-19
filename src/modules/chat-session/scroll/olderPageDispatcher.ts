/**
 * The one older-page dispatcher every intent source shares.
 *
 * React-free, extracted from `chatSessionScrollController` so the hooks package
 * stays a set of chat-session controllers. It lives beside the scroll modules it
 * reads and plans with the pagination utilities in the history package, so the
 * dependency stays one-way (`scroll` -> `history`). It owns:
 *
 * - direction intent read at a wheel/touch/key/scrollbar,
 * - the explicit Load Earlier control, and
 * - the armed hold that keeps one arrival from asking twice.
 *
 * A plain scroll report never starts a read. The automatic path triggers only when
 * an upward gesture arrives at the loaded window's top edge (see
 * `planOlderPageTopEdge`): ordinary mid-window scrolling, downward input and the
 * app's own prepend restore are reports, not reaches for older rows.
 *
 * It also owns the one-slot queue an explicit press may occupy while a page is
 * already in flight. Only the explicit control queues: direction intent is a
 * gesture the reader can repeat, so it may not turn an in-flight page into a
 * second one. The queue is an intent, not a request counter: a second press
 * overwrites the slot, so a burst is still one page.
 *
 * The in-flight guard is checked here for all three sources, so a direct
 * gesture arriving while a page is on its way never issues a second one. The
 * armed position (`topLoadLockRef`) is the other half: it holds a repeat report
 * for the same arrival. Two things release it — the prepend's anchor restore
 * moving the viewport back below where the page was requested, and a trusted
 * input newer than the one the fetch was armed under. The second release is
 * what keeps the top reachable: a reader who stays at the loaded window's top
 * has nowhere below the arming position to move to, so without it every later
 * gesture up would be read as the same arrival forever. The explicit control
 * skips that armed hold — one press means one page — but still respects
 * in-flight.
 */
import { planOlderPageTopEdge } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import type { ScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import type { TranscriptViewportAuthorization } from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';

/**
 * The one store reading the queued-press drain needs: whether a session slot still has an older
 * page. Declared structurally instead of importing the store's type, so the dispatcher stays a
 * leaf of the scroll package and `scroll -> store` never becomes a package edge.
 */
export type OlderPageSessionStore = {
  getSessionSlot: (sessionId: string) => { hasMore: boolean } | undefined;
};

/**
 * The offset an older-page read was armed at, and the trusted-input sequence that armed it.
 *
 * Kept together so "the same gesture still moving the pane" can be told from "a new reach for
 * older rows" without a second ref: a newer input is the release at the top, where no report
 * below the armed offset can ever arrive.
 */
export type OlderPageHold = { at: number; sequence: number };

/**
 * One explicit `control` press that arrived while an older page was already in flight.
 *
 * The record carries the session and data generation the press belonged to, so a press cannot
 * be served after a session switch or a viewport takeover.
 */
export type QueuedControlIntent = {
  sessionId: string | null;
  authorization: TranscriptViewportAuthorization | null;
};

export type OlderPageDispatcherArgs = {
  hooks: ReactFreeHooks;
  isActive: boolean;
  isJumpActive: () => boolean;
  isLoadingMoreMessages: boolean;
  sessionStore: OlderPageSessionStore;
  activeSessionIdRef: MutableRef<string | null>;
  allMessagesLoadedRef: MutableRef<boolean>;
  isLoadingMoreRef: MutableRef<boolean>;
  topLoadLockRef: MutableRef<OlderPageHold | null>;
  /** The viewport owner's monotone trusted-input sequence. */
  readInputSequence: () => number;
  captureReadingPosition: (container?: HTMLDivElement | null, operationKind?: 'restore' | 'explicit-page' | 'load-all' | null) => ScrollRestoreState | null;
  isOperationDataCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  loadOlderMessages: (container: HTMLDivElement, source?: 'proximity' | 'intent' | 'control') => Promise<boolean>;
};

export type OlderPageDispatcher = {
  dispatchOlderPage: (
    container: HTMLDivElement,
    source: 'proximity' | 'intent' | 'control',
  ) => Promise<boolean>;
  /** Drops a queued explicit press without issuing it. */
  cancelQueuedOlderIntent: () => void;
};

export function createOlderPageDispatcher(args: OlderPageDispatcherArgs): OlderPageDispatcher {
  const {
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
  } = args;

  /**
   * The one explicit press allowed to wait behind an older page already in
   * flight. Cleared on a session switch, a viewport takeover, a failed read,
   * and when the landing leaves no older page to ask for.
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

  const dispatchOlderPage = hooks.useCallback(async (
    container: HTMLDivElement,
    source: 'proximity' | 'intent' | 'control',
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
      // A plain scroll report is not a reach for older rows: an ordinary mid-window
      // scroll, a downward move and the app's own prepend restore all raise one.
      // None of them may start a read. The one thing a report can do is release an
      // armed arrival once the restore has carried the viewport below where the
      // page was asked from — the position that re-arms the next upward gesture.
      const plan = planOlderPageTopEdge({
        scrollTop: container.scrollTop,
        armedAtScrollTop: newerGesture ? null : armedAt,
      });
      if (plan === 'release') topLoadLockRef.current = null;
      return false;
    } else if (source === 'intent') {
      // Same arrival, still owed its restore: the gesture is not a new page.
      if (armedAt !== null && !newerGesture) return false;
      // Re-check the top edge at dispatch time. The intent listener gates first,
      // so a gesture that has not arrived at the loaded window's top never reads.
      if (planOlderPageTopEdge({
        scrollTop: container.scrollTop,
        armedAtScrollTop: null,
      }) !== 'trigger') return false;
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

  return { dispatchOlderPage, cancelQueuedOlderIntent };
}
