import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';

import {
  NEAR_BOTTOM_PX,
  TRANSCRIPT_FOLLOW_TOLERANCE_PX,
  USER_SCROLL_GESTURE_QUIET_MS,
} from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import {
  TRANSCRIPT_SCROLL_KEYS,
  planOlderPageTopEdge,
  resolveTranscriptScrollDirection,
} from '@/modules/chat-session/utils/session/history/sessionMessagePagination';

/**
 * The window-level listeners that attribute scroll intent to the user.
 *
 * Kept beside the controller rather than in it so the viewport owner stays a
 * single readable file: this hook owns only *when* the pane should follow, not
 * where it sits. Every programmatic `scrollTop` write and the echo bookkeeping
 * it owes still live in `useTranscriptScrollController`; this hook reads that
 * bookkeeping and the shared direction contract, and asks the session layer's
 * guarded dispatcher for at most one older page per gesture.
 */

/** The controller's last reported/last placed offsets and last layout. */
export type TranscriptScrollPositionState = {
  observedTop: number;
  lastPlacedTop: number;
  /** When the app last placed the pane, for the reports its placement raises. */
  lastPlacementAt: number;
  scroll: { height: number; top: number };
  geometry: { scrollHeight: number; clientHeight: number } | null;
  arrivedActive: boolean;
};

/** The gesture window and the scroll echo bookkeeping. */
export type TranscriptScrollGestureState = {
  active: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  echoes: number;
  followFrame: number | null;
  requestedOlderPage: boolean;
  /** Monotone real-input sequence; captured restores yield after any later input. */
  inputSequence: number;
  /** Timestamp for diagnostics and existing short-lived placement guards. */
  lastInputAt: number;
};

export type TranscriptScrollIntentListenerArgs = {
  containerRef: MutableRef<HTMLDivElement | null>;
  positionRef: MutableRef<TranscriptScrollPositionState>;
  gestureRef: MutableRef<TranscriptScrollGestureState>;
  /** The finger's y where a touch began; the event does not carry the origin. */
  touchStartRef: MutableRef<number | null>;
  /** Only the release seam is needed here: real input ends a jump's ownership. */
  jumpRef: MutableRef<{ lock: { release: () => void } | null }>;
  /** The latest render's arguments, for DOM callbacks that run between commits. */
  argsRef: MutableRef<{ hasOlderPage: boolean }>;
  requestOlderPageRef: MutableRef<() => void | Promise<void>>;
  /** `isUserScrolledUp` for timers and layout effects that run before the state mirror. */
  detachedRef: MutableRef<boolean>;
  setIsUserScrolledUp: (next: boolean) => void;
  /** Synchronous viewport-owner takeover at the trusted-input capture point. */
  onTrustedInput: (kind: 'wheel' | 'touch' | 'key' | 'pointer') => void;
  /** Refresh the stable semantic anchor after the browser applies a user scroll. */
  onUserScrollPosition: () => void;
  onUserScrollEnd: () => void;
};

/**
 * Runtime body of the window-level scroll-intent listeners. Called from the
 * transcript scroll controller's body (and therefore on the owner's hook
 * runtime), not as a React hook.
 */
export function transcriptScrollIntentListenersBody(
  hooks: ReactFreeHooks,
  args: TranscriptScrollIntentListenerArgs,
): void {
  const {
    containerRef,
    positionRef,
    gestureRef,
    touchStartRef,
    jumpRef,
    argsRef,
    requestOlderPageRef,
    detachedRef,
    setIsUserScrolledUp,
    onTrustedInput,
    onUserScrollPosition,
    onUserScrollEnd,
  } = args;

  /** Opens — and keeps open — the window in which the pane's scrolls count as the user's. */
  const noteUserScrollInput = hooks.useCallback(() => {
    const gesture = gestureRef.current;
    gesture.active = true;
    if (gesture.timer) clearTimeout(gesture.timer);
    gesture.timer = setTimeout(() => {
      gesture.timer = null;
      gesture.active = false;
      // The gesture is over; freeze the final post-default-action semantic anchor.
      gesture.requestedOlderPage = false;
      onUserScrollEnd();
    }, USER_SCROLL_GESTURE_QUIET_MS);
  }, [gestureRef]);

  /**
   * Records the user's scroll intent from the events that can carry it: a wheel,
   * a touch drag or a scroll key asks to move the viewport, while a bare `scroll`
   * is only a report — and the browser raises it for its own anchoring and
   * clamping too. The judgement is therefore on the *source* (the browser's
   * scroll decreases scrollTop exactly like a wheel-up), and the *direction* is
   * read from the offset the report carries, never from the distance to the
   * bottom: a gesture of a few pixels is still a gesture. The listeners are on
   * the window so input starting outside the pane is seen too.
   */
  hooks.useEffect(() => {
    const isPaneScroll = (event: Event) => (
      Boolean(containerRef.current) && event.target === containerRef.current
    );
    /** The listeners are on the window, so only a wheel aimed at the pane counts. */
    const isOverPane = (event: Event) => {
      const container = containerRef.current;
      const target = event.target;
      return container !== null && target instanceof Node && container.contains(target);
    };

    const onScroll = (event: Event) => {
      if (!isPaneScroll(event)) return;
      const container = containerRef.current;
      if (!container) return;
      const gesture = gestureRef.current;
      // Every report moves the baseline the next direction is read against,
      // including the reports the app's own writes owe.
      const previousTop = positionRef.current.observedTop;
      positionRef.current.observedTop = container.scrollTop;
      // A report the app's own write owes is the app placing the viewport, not
      // the user — the restore a prepend ends with is the case this exists for.
      if (gesture.echoes > 0) {
        gesture.echoes -= 1;
        return;
      }
      // A scroll inside the window is the gesture still moving the viewport —
      // smooth scrolling reports itself over many frames — so it extends the
      // window until the viewport really stops.
      if (!gesture.active) return;
      noteUserScrollInput();
      onUserScrollPosition();
      const direction = resolveTranscriptScrollDirection({
        source: 'scroll',
        previousTop,
        nextTop: container.scrollTop,
        tolerancePx: TRANSCRIPT_FOLLOW_TOLERANCE_PX,
      });
      if (direction === 'older') {
        setIsUserScrolledUp(true);
        // The scrollbar path: a drag has no wheel and no key behind it, so the
        // offset its press let it move is the only direction signal there is.
        // The session layer's shared dispatcher holds a repeat already in flight.
        requestOlderPageOnce();
        return;
      }
      // Coming back down is the user returning, and only a report that really
      // moved down to the bottom counts: a sub-pixel upward step raises one the
      // tolerance above does not read as up, and re-attaching on it would hand
      // the viewport straight back over a gesture reaching for older content.
      if (
        direction === 'newer'
        && container.scrollHeight - container.scrollTop - container.clientHeight < NEAR_BOTTOM_PX
      ) {
        setIsUserScrolledUp(false);
      }
    };
    /**
     * Real input: the reports the app owed stop being owed. A jump's correction
     * window also ends here — a gesture says the user would rather it did not
     * hold the viewport still, and waiting for the next frame would let the
     * correction pull the pane back on top of the move.
     */
    const noteInput = (kind: 'wheel' | 'touch' | 'key' | 'pointer') => {
      gestureRef.current.echoes = 0;
      onTrustedInput(kind);
      // Stamped so a claim armed before this input (an older-page anchor restore
      // that is still holding its row) can tell the reader has taken over.
      gestureRef.current.inputSequence += 1;
      gestureRef.current.lastInputAt = performance.now();
      jumpRef.current.lock?.release();
      noteUserScrollInput();
    };
    /**
     * Asks the session layer for one older page, at most once per gesture, and
     * only once the gesture has arrived at the loaded window's top edge. Mid-window
     * a scrollable pane is left alone: the auto-load no longer arms two screens
     * early, so a wheel up deep in a transcript is not a request. A pane too short
     * to scroll is always at the edge (its offset is 0), which is exactly the case
     * the input itself has to answer for. The shared dispatcher still owns the
     * in-flight and armed guards.
     */
    const requestOlderPageOnce = () => {
      const container = containerRef.current;
      if (!container || !argsRef.current.hasOlderPage) return;
      if (planOlderPageTopEdge({
        scrollTop: container.scrollTop,
        armedAtScrollTop: null,
      }) !== 'trigger') return;
      const gesture = gestureRef.current;
      if (gesture.requestedOlderPage) return;
      gesture.requestedOlderPage = true;
      void requestOlderPageRef.current();
    };
    const onWheel = (event: WheelEvent) => {
      noteInput('wheel');
      if (!isOverPane(event)) return;
      // A wheel up is the user reaching for older messages. On a first screen
      // with nothing to scroll the pane raises no scroll at all, so the wheel is
      // the whole evidence; and when the pane *can* scroll, a smooth gesture's
      // first report is often under the direction tolerance — a long fully-loaded
      // conversation has no older page but still has somewhere to go. Taken at
      // the input, the detach cannot be undone by a sub-pixel report.
      const direction = resolveTranscriptScrollDirection({ source: 'wheel', deltaY: event.deltaY });
      if (direction !== 'older') return;
      const container = containerRef.current;
      const paneCanScroll = container !== null && container.scrollHeight > container.clientHeight;
      if (!paneCanScroll && !argsRef.current.hasOlderPage) return;
      setIsUserScrolledUp(true);
      // Beside the state, because the commit-time follow runs in a layout effect
      // before the passive effect mirrors the state into the ref, and a commit
      // landing in that gap would still read "following" and pin over the gesture.
      detachedRef.current = true;
      // Ask at the input itself, not only from the proximity prefetch: a first
      // page shorter than the pane raises no scroll report to trigger it.
      requestOlderPageOnce();
    };
    /** The finger's y where a touch began; the event does not carry the origin. */
    const readTouchY = (event: Event): number | null => {
      const list = (event as TouchEvent).touches ?? (event as TouchEvent).changedTouches;
      const touch = list && list.length > 0 ? list[0] : null;
      return touch ? touch.clientY : null;
    };
    const onTouchStart = (event: Event) => {
      if (!isOverPane(event)) return;
      noteInput('touch');
      touchStartRef.current = readTouchY(event);
    };
    const onTouchMove = (event: Event) => {
      if (!isOverPane(event)) return;
      noteInput('touch');
      const y = readTouchY(event);
      const startY = touchStartRef.current;
      if (y === null || startY === null) return;
      // A finger dragged down pulls older content into the viewport. Judged on
      // the translation, so a short first page — which reports no scroll at all
      // — still carries the intent.
      const direction = resolveTranscriptScrollDirection({ source: 'touch', deltaY: y - startY });
      if (direction !== 'older') return;
      setIsUserScrolledUp(true);
      detachedRef.current = true;
      requestOlderPageOnce();
    };
    // A scrollbar drag is a gesture with no wheel and no key behind it: the
    // pointer press is the only evidence, and the scrolls that follow carry the
    // intent. The press has to land on the pane: a press on the composer's send
    // button opens a window in which the browser's own scrolling (a row above
    // the viewport collapsing mid-stream) would be read as the user's.
    const onPointerDown = (event: Event) => {
      if (isOverPane(event)) noteInput('pointer');
    };
    /**
     * Records intent from a scroll key, taking the *up* half at the key. A key
     * moves the pane as an animated default action, so its `scroll` trails the
     * press: over that frame the pane still sits where the app put it while the
     * app has seen the input, so a commit landing there pins over the key. Only
     * an up key detaches — a down key is the user returning, and detaching would
     * strand the follow.
     */
    const onKeyDown = (event: KeyboardEvent) => {
      if (!TRANSCRIPT_SCROLL_KEYS.includes(event.key)) return;
      noteInput('key');
      const direction = resolveTranscriptScrollDirection({ source: 'key', key: event.key });
      // `isOverPane` is true for the pane itself as well as its descendants,
      // which is what a focused scroller reports as the key's target.
      if (direction !== 'older' || !isOverPane(event)) return;
      setIsUserScrolledUp(true);
      detachedRef.current = true;
      requestOlderPageOnce();
    };

    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('touchstart', onTouchStart, true);
      window.removeEventListener('touchmove', onTouchMove, true);
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      touchStartRef.current = null;
      if (gestureRef.current.timer) {
        clearTimeout(gestureRef.current.timer);
        gestureRef.current.timer = null;
      }
      gestureRef.current.active = false;
      gestureRef.current.requestedOlderPage = false;
    };
  }, [noteUserScrollInput, requestOlderPageRef]);
}
