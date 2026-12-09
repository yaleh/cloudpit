import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';

import { findRenderedMessageElementById } from '@/modules/chat-session/hooks/transcriptSearchAnchor';
import { createJumpAnchorLock } from '@/modules/chat-transcript';
import type { JumpAnchorLock } from '@/modules/chat-transcript';
import {
  NEAR_BOTTOM_PX,
  SEARCH_SCROLL_BUDGET_MS,
  TRANSCRIPT_FOLLOW_TOLERANCE_PX,
  USER_SCROLL_GESTURE_QUIET_MS,
  captureScrollRestoreState,
} from '@/modules/chat-session/hooks/transcriptScrollGeometry';
import {
  TRANSCRIPT_SCROLL_KEYS,
  planOlderPagePrefetch,
  resolveTranscriptScrollDirection,
} from '@/modules/chat-session/utils/session/sessionMessagePagination';
import type { ScrollRestoreState } from '@/modules/chat-session/hooks/transcriptScrollGeometry';

/**
 * The transcript viewport's single owner: intent judgement, the DOM listeners
 * and observers that carry it, and every programmatic `scrollTop` write.
 *
 * The session-state hook keeps deciding *what* the transcript holds (store,
 * pagination, render window) and calls in here to capture, restore and place the
 * viewport. Nothing outside this file assigns `scrollTop`; the echo bookkeeping
 * the one write keeps is how the intent listener tells the app's moves from the
 * user's.
 */

/** The scroll container's laid-out geometry, as of one resize. */
type TranscriptGeometry = {
  scrollHeight: number;
  clientHeight: number;
};

/** What the controller needs from the session layer: readings, never a store. */
export type TranscriptScrollControllerArgs = {
  /** The chat tab is showing this transcript. */
  isActive: boolean;
  /** The rows this render committed: a streaming row growing changes the list,
   *  while a resize the component did not commit reaches the observer instead. */
  transcript: readonly unknown[];
  /** The first page is still landing; the initial settle waits for it. */
  isLoadingSessionMessages: boolean;
  /** A page read owns the viewport until it lands (the session hook's fetch flag). */
  isPageLoadInFlight: () => boolean;
  /** An older page exists behind the reader's current window. */
  hasOlderPage: boolean;
  /** The newer-page read is in flight; the deferred placement waits for it. */
  paginationBusy: boolean;
  /** Project+session identity: changing it is a session change for the viewport. */
  sessionKey: string | null;
  /** The session hook's pagination handler. The second argument says the
   *  gesture driving this report already asked for an older page, so the
   *  proximity path must not start another for the same movement. */
  scrollHandlerRef: MutableRefObject<(
    container: HTMLDivElement,
    gestureRequestedOlderPage?: boolean,
  ) => void | Promise<void>>;
  /**
   * The one guarded older-page dispatcher. Every direction-bearing input that
   * asks for older history (a wheel/touch/key up, a scrollbar drag, the Load
   * Earlier control) goes through this; the session layer owns the in-flight
   * and armed guards, so a direct intent and the proximity prefetch cannot issue
   * two pages for one arrival. Held in a ref because the controller is built
   * above the page readers in the session hook.
   */
  requestOlderPageRef: MutableRefObject<() => void | Promise<void>>;
};

export type TranscriptScrollController = {
  containerRef: MutableRefObject<HTMLDivElement | null>;
  contentRef: (node: HTMLDivElement | null) => void;
  isUserScrolledUp: boolean;
  setIsUserScrolledUp: (next: boolean) => void;
  /** The intent as the listeners read it, at the instant they read it. */
  isReaderDetached: () => boolean;
  /** A jump currently owns the viewport. */
  isJumpActive: () => boolean;
  /** Places the viewport on the bottom and settles the intent as following. */
  placeAtBottom: () => void;
  /** The deferred, guarded placement a new row asks for. */
  scrollToBottom: () => void;
  /** The pane's scroll entry: geometry bookkeeping, then the session hook's checks. */
  handleScroll: () => void | Promise<void>;
  captureReadingPosition: (container?: HTMLDivElement | null) => ScrollRestoreState | null;
  armRestore: (state: ScrollRestoreState | null) => void;
  /** Takes the viewport for a jump, before its window read is issued. */
  beginJump: () => void;
  /** Drops the jump's claim (idempotent). */
  cancelJump: () => void;
  /** Places an already-committed target on the next frame, correcting until it settles. */
  placeJump: (anchorId: string, isStillCurrent: () => boolean) => void;
  /** Drops every viewport claim and baseline (a session change, or an explicit reset). */
  resetViewport: () => void;
};

export function useTranscriptScrollController(
  args: TranscriptScrollControllerArgs,
): TranscriptScrollController {
  const {
    isActive,
    transcript,
    isLoadingSessionMessages,
    isPageLoadInFlight,
    paginationBusy,
    sessionKey,
    scrollHandlerRef,
    requestOlderPageRef,
  } = args;

  // The latest render's arguments, for DOM callbacks that run between commits.
  const argsRef = useRef(args);
  argsRef.current = args;

  const [isUserScrolledUp, setIsUserScrolledUp] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  /** Last reported offset (a gesture's direction), last app-placed offset (a
   *  deferred placement's guard), last position (re-activation), last layout. */
  const positionRef = useRef({
    observedTop: 0,
    lastPlacedTop: 0,
    scroll: { height: 0, top: 0 },
    geometry: null as TranscriptGeometry | null,
    /** Once per activation: the settle restores the last position instead of the bottom. */
    arrivedActive: true,
  });

  /** `isUserScrolledUp` for timers and for layout effects that run before the
   *  state mirror; the detaching inputs write it synchronously. */
  const detachedRef = useRef(false);

  /**
   * The gesture window and the scroll echo bookkeeping.
   *
   * `active` is true only while a real input gesture is moving the transcript;
   * a `scroll` the browser raised for its own anchoring or clamping does not
   * open it, which keeps a shrinking row above the viewport from reading as the
   * user leaving.
   *
   * `echoes` is how many reports the app's own writes still owe. A write and a
   * gesture raise the same event and a restore lands on the bottom, where a user
   * who scrolled there sits, so only "the app just wrote one" tells them apart:
   * every programmatic write adds to the count, every `scroll` takes one off,
   * and every real input clears it. The browser can coalesce reports but never
   * duplicate them, so the count can only be too large — and what it swallows
   * the app caused anyway.
   */
  const gestureRef = useRef({
    active: false,
    timer: null as ReturnType<typeof setTimeout> | null,
    echoes: 0,
    followFrame: null as number | null,
    /**
     * One older-page request per gesture. A real wheel keeps moving the pane
     * for a moment after the page lands — the gesture is still the same one —
     * and asking again on each report would turn a single reach for older rows
     * into a page per frame. The window's own quiet timer clears this with
     * `active`, so the next gesture can ask again.
     */
    requestedOlderPage: false,
  });

  /**
   * Where the finger first touched the pane. A touch drag over a first page too
   * short to scroll never raises a `scroll` report, so the translation itself is
   * the only evidence that the reader is reaching for older history.
   */
  const touchStartRef = useRef<number | null>(null);

  /** Watches geometry for growth that adds no row (streaming in place, an image
   *  loading) — which the row-count effects never see. `pane` is the box it watches. */
  const observerRef = useRef({
    observer: null as ResizeObserver | null,
    pane: null as HTMLElement | null,
  });

  /** The older-page reading position, and whether a session's first settle is owed. */
  const restoreRef = useRef({
    pending: null as ScrollRestoreState | null,
    initialPending: true,
  });

  /**
   * The jump's claim, retry chain and correction window. `active` keeps the
   * follow and window readers off a viewport the jump drives; the lock (built
   * once, reused) keeps the target centred while placeholders swap for content,
   * and its end releases the claim.
   */
  const jumpRef = useRef({
    active: false,
    timer: null as ReturnType<typeof setTimeout> | null,
    frame: null as number | null,
    lock: null as JumpAnchorLock | null,
  });

  /**
   * Places the viewport on the app's behalf and takes the `scroll` that follows:
   * every scrollTop write goes through here, so the echo count stays true. Only
   * a write that moves the offset raises a report — a no-op one leaves an echo
   * nobody consumes — and the offset is read back because the browser clamps.
   */
  const writeScrollTop = useCallback((container: HTMLElement, next: number) => {
    const previous = container.scrollTop;
    container.scrollTop = next;
    const applied = container.scrollTop;
    positionRef.current.lastPlacedTop = applied;
    if (applied !== previous) gestureRef.current.echoes += 1;
  }, []);

  /**
   * Ends the jump's ownership of the viewport. Called when the jump cannot place
   * its target at all, and — through the correction window's end — when the
   * window times out, the row leaves the DOM, or the user takes the pane back.
   * Releasing it is the single point at which normal scrolling resumes.
   */
  const releaseJump = useCallback(() => {
    const jump = jumpRef.current;
    jump.active = false;
    if (jump.timer) {
      clearTimeout(jump.timer);
      jump.timer = null;
    }
    if (jump.frame !== null) {
      cancelAnimationFrame(jump.frame);
      jump.frame = null;
    }
    // Idempotent: a window that already ended is left alone, so this never fires
    // the window's own end callback a second time.
    jump.lock?.release();
  }, []);

  if (jumpRef.current.lock === null) {
    jumpRef.current.lock = createJumpAnchorLock({
      writeScrollTop,
      onEnd: () => {
        jumpRef.current.active = false;
        jumpRef.current.timer = null;
        jumpRef.current.frame = null;
      },
    });
  }

  // Following again re-seats "where the app last put it": placements armed from
  // here are judged against where the pane stands now, so only a movement up
  // *after* the claim counts as the user leaving.
  useEffect(() => {
    const wasDetached = detachedRef.current;
    detachedRef.current = isUserScrolledUp;
    if (wasDetached && !isUserScrolledUp) {
      const container = containerRef.current;
      if (container) positionRef.current.lastPlacedTop = container.scrollTop;
    }
  }, [isUserScrolledUp]);

  /**
   * Judges a transcript resize: was this a growth the viewport was pinned
   * across, and if so where does it belong now?
   *
   * It reads geometry and intent, never the message count or a store flush, and
   * judges against the layout *before* the resize — by the time it runs the box
   * has changed, so the current gap is the one the resize opened. It returns the
   * offset rather than writing it because its two callers want different timing;
   * `null` means leave it alone.
   */
  const judgeTranscriptGrowth = useCallback((): { container: HTMLDivElement; bottom: number } | null => {
    const container = containerRef.current;
    if (!container || !argsRef.current.isActive) return null;
    // A restore or a jump owns the viewport until it has placed it; a pin
    // written first would land where the user did not ask to be, and the restore
    // would then read that offset as the position to keep.
    if (restoreRef.current.pending || jumpRef.current.active) return null;
    if (argsRef.current.isPageLoadInFlight()) return null;

    const previous = positionRef.current.geometry;
    positionRef.current.geometry = {
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    };
    if (!previous) return null;

    // The intent is never re-derived from the geometry this call is looking at:
    // the gap it measures is the one the change itself opened.
    if (detachedRef.current) return null;

    const previousBottom = Math.max(previous.scrollHeight - previous.clientHeight, 0);
    // This second guard only fires while a gesture is in flight. A scrollTop that
    // drifted with no input in front of it is the browser's own — anchoring, a
    // clamp — not the user taking the pane, and refusing the follow over it is
    // the bug: a new row lands a few pixels below the recorded bottom, this
    // guard calls that "the user left", and the reply is never followed.
    if (
      gestureRef.current.active
      && Math.abs(container.scrollTop - previousBottom) > TRANSCRIPT_FOLLOW_TOLERANCE_PX
    ) return null;

    const bottom = container.scrollHeight - container.clientHeight;
    if (Math.abs(container.scrollTop - bottom) <= TRANSCRIPT_FOLLOW_TOLERANCE_PX) return null;
    return { container, bottom };
  }, []);

  /**
   * Answers a resize the observer delivered, one frame later: the frame is where
   * a gesture can still land, so the offset is re-read at write time. The
   * commit-time follow below answers the component's own growth in the commit.
   */
  const followTranscriptGrowth = useCallback(() => {
    const plan = judgeTranscriptGrowth();
    if (!plan) return;
    if (gestureRef.current.followFrame !== null) return;
    const observedTop = plan.container.scrollTop;
    gestureRef.current.followFrame = requestAnimationFrame(() => {
      gestureRef.current.followFrame = null;
      const current = containerRef.current;
      if (!current) return;
      // Content growth never moves scrollTop; only a gesture does. Anything
      // above where it sat when the resize was observed is the user taking the
      // viewport back — re-pinning over it is the bug.
      if (current.scrollTop < observedTop - TRANSCRIPT_FOLLOW_TOLERANCE_PX) return;
      writeScrollTop(current, current.scrollHeight - current.clientHeight);
    });
  }, [judgeTranscriptGrowth, writeScrollTop]);

  /**
   * Starts watching the transcript's geometry; React calls it with the content
   * column on enter and null on leave, which is the whole teardown.
   */
  const contentRef = useCallback((node: HTMLDivElement | null) => {
    const gesture = gestureRef.current;
    if (gesture.followFrame !== null) {
      cancelAnimationFrame(gesture.followFrame);
      gesture.followFrame = null;
    }
    observerRef.current.observer?.disconnect();
    observerRef.current.observer = null;
    observerRef.current.pane = null;
    positionRef.current.geometry = null;

    // jsdom ships no ResizeObserver; the follow is simply unavailable there
    // rather than a render-time crash for every test that mounts the pane.
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(followTranscriptGrowth);
    observer.observe(node);
    observerRef.current.observer = observer;
  }, [followTranscriptGrowth]);

  /**
   * Points the follow's observer at the pane. The pane is watched as well as the
   * column: a box that gets shorter — a growing composer, a keyboard — opens the
   * same gap from the other side and raises no `scroll`. A layout effect, not
   * the ref callback, because the column (the pane's child) commits its ref while
   * the pane's is still null, and that callback is never called again.
   */
  useLayoutEffect(() => {
    const observer = observerRef.current.observer;
    const container = containerRef.current;
    // Once per observer and pane: re-seeding on every render would erase the
    // layout the follow judges a resize against.
    if (!observer || !container || observerRef.current.pane === container) return;
    observerRef.current.pane = container;
    // The direction a gesture is read with is relative to where the pane already
    // is, so the baseline is seeded from the pane here rather than left at zero.
    positionRef.current.observedTop = container.scrollTop;
    if (!positionRef.current.geometry) {
      positionRef.current.geometry = {
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
      };
    }
    observer.observe(container);
  });

  /**
   * Follows the growth this component itself just committed. A streaming row
   * grows inside the commit that re-rendered it and the observer's report comes
   * a frame later — a frame where a reader can still catch the gap. This runs in
   * the same task as the DOM change, before the browser gets the frame, so the
   * pane is already at the bottom; the observer then schedules nothing.
   *
   * Written immediately because a gesture cannot run inside this task. Depends
   * on the transcript, since a streaming row's growth *is* a change to that list.
   */
  useLayoutEffect(() => {
    const plan = judgeTranscriptGrowth();
    if (plan) writeScrollTop(plan.container, plan.bottom);
  }, [judgeTranscriptGrowth, transcript, writeScrollTop]);

  /**
   * Puts the viewport on the bottom and settles the intent: the app asserting
   * the user follows, with a scroll that carries no gesture and is not read as
   * one.
   */
  const placeAtBottom = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    setIsUserScrolledUp(false);
    writeScrollTop(container, container.scrollHeight);
  }, [writeScrollTop]);

  /**
   * The placement the app defers: armed while following, fired a moment later,
   * when the pane may no longer belong to the follow. The offset guard catches a
   * gesture the app has *seen* but not yet been *told* about — a key moves the
   * offset as its default action while its `scroll` waits a frame. It is skipped
   * when the pane is already at the bottom: a settle shrinks the content, the
   * browser clamps, and that clamp is the one case where "below where the app
   * last placed it" is still the bottom.
   */
  const scrollToBottom = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (detachedRef.current) return;
    const atBottom = Math.abs(
      container.scrollHeight - container.scrollTop - container.clientHeight
    ) <= TRANSCRIPT_FOLLOW_TOLERANCE_PX;
    if (!atBottom && container.scrollTop < positionRef.current.lastPlacedTop - TRANSCRIPT_FOLLOW_TOLERANCE_PX) return;
    placeAtBottom();
  }, [placeAtBottom]);

  /** Opens — and keeps open — the window in which the pane's scrolls count as the user's. */
  const noteUserScrollInput = useCallback(() => {
    const gesture = gestureRef.current;
    gesture.active = true;
    if (gesture.timer) clearTimeout(gesture.timer);
    gesture.timer = setTimeout(() => {
      gesture.timer = null;
      gesture.active = false;
      // The gesture is over; the next one may ask for another page.
      gesture.requestedOlderPage = false;
    }, USER_SCROLL_GESTURE_QUIET_MS);
  }, []);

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
  useEffect(() => {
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
    const noteInput = () => {
      gestureRef.current.echoes = 0;
      jumpRef.current.lock?.release();
      noteUserScrollInput();
    };
    /**
     * Asks the session layer for one older page, at most once per gesture, and
     * only from inside the prefetch band. Outside the band a scrollable pane is
     * left to the proximity prefetch, which arms as the viewport approaches the
     * top; a pane too short to scroll is always inside the band (its offset is
     * 0), which is exactly the case the input itself has to answer for. The
     * shared dispatcher still owns the in-flight and armed guards.
     */
    const requestOlderPageOnce = () => {
      const container = containerRef.current;
      if (!container || !argsRef.current.hasOlderPage) return;
      if (planOlderPagePrefetch({
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        armedAtScrollTop: null,
      }) !== 'trigger') return;
      const gesture = gestureRef.current;
      if (gesture.requestedOlderPage) return;
      gesture.requestedOlderPage = true;
      void requestOlderPageRef.current();
    };
    const onWheel = (event: WheelEvent) => {
      noteInput();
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
      noteInput();
      touchStartRef.current = readTouchY(event);
    };
    const onTouchMove = (event: Event) => {
      if (!isOverPane(event)) return;
      noteInput();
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
      if (isOverPane(event)) noteInput();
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
      noteInput();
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

  /**
   * Applies a captured reading position once the widened window commits, and
   * restores the last position on re-activation. The restore is the app placing
   * the viewport (its clamp may land on the bottom, where a scrolled user sits);
   * `writeScrollTop` keeps the echo from being read as that user.
   */
  useLayoutEffect(() => {
    const becameActive = isActive && !positionRef.current.arrivedActive;
    positionRef.current.arrivedActive = isActive;
    if (!isActive || !containerRef.current) return;

    const container = containerRef.current;
    const pending = restoreRef.current.pending;
    if (pending) {
      const { height, top, anchor, anchorOffset } = pending;
      if (anchor?.isConnected && anchorOffset !== null) {
        const nextAnchorOffset = (
          anchor.getBoundingClientRect().top
          - container.getBoundingClientRect().top
        );
        writeScrollTop(container, container.scrollTop + (nextAnchorOffset - anchorOffset));
      } else {
        writeScrollTop(container, top + Math.max(container.scrollHeight - height, 0));
      }
      restoreRef.current.pending = null;
      return;
    }

    if (becameActive) {
      writeScrollTop(
        container,
        isUserScrolledUp ? positionRef.current.scroll.top : container.scrollHeight,
      );
    }
  }, [transcript.length, isActive, isUserScrolledUp, writeScrollTop]);

  /**
   * Drops every viewport claim and baseline for a session change. A jump belongs
   * to the transcript it was requested against: left armed, it made the initial
   * scroll bail and then scrolled to an unrelated nearest-by-timestamp row. The
   * correction window is released for the same reason — its row is leaving.
   */
  const resetViewport = useCallback(() => {
    releaseJump();
    restoreRef.current.initialPending = true;
    restoreRef.current.pending = null;
    // The offset the previous transcript was placed at is far below anything the
    // new one can reach, so every deferred placement would read as "the user has
    // taken the pane" and be refused; the initial settle re-seats it here anyway.
    positionRef.current.lastPlacedTop = 0;
    setIsUserScrolledUp(false);
    // Written beside the state: the new transcript's settle reads this ref on its
    // very first frame, and a stale `true` would abort it.
    detachedRef.current = false;
  }, [releaseJump]);

  useEffect(() => {
    resetViewport();
  }, [resetViewport, sessionKey]);

  /**
   * Initial scroll to bottom, robust to lazy reflow: re-scroll every frame while
   * scrollHeight grows, capped at ~1s (60 frames) or 3 stable frames.
   */
  useEffect(() => {
    if (!isActive) return;
    const restore = restoreRef.current;
    if (!restore.initialPending || !containerRef.current || isLoadingSessionMessages) return;
    if (transcript.length === 0) { restore.initialPending = false; return; }
    if (jumpRef.current.active) { restore.initialPending = false; return; }

    const container = containerRef.current;
    let frame = 0;
    let lastHeight = 0;
    let stableCount = 0;
    let rafId = 0;

    const tick = () => {
      if (!restoreRef.current.initialPending || !containerRef.current) return;
      // A reader who takes the pane while lazy content is still reflowing has
      // made the newer claim; every further frame would write the bottom back
      // over it. The ref is read because the input wrote it synchronously, while
      // the state a commit in this gap would see can still read "following".
      if (detachedRef.current) {
        restoreRef.current.initialPending = false;
        return;
      }
      writeScrollTop(container, container.scrollHeight);
      if (container.scrollHeight === lastHeight) {
        stableCount++;
      } else {
        stableCount = 0;
        lastHeight = container.scrollHeight;
      }
      frame++;
      if (stableCount < 3 && frame < 60) {
        rafId = requestAnimationFrame(tick);
      } else {
        restoreRef.current.initialPending = false;
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [transcript.length, isActive, isLoadingSessionMessages, writeScrollTop]);

  // Keeps the position a re-activated tab restores at current. Every render, so
  // the reading survives whatever else moved the pane.
  useEffect(() => {
    if (!isActive) return;
    const container = containerRef.current;
    if (!container) return;
    positionRef.current.scroll = { height: container.scrollHeight, top: container.scrollTop };
  });

  /** The deferred pin a growing transcript asks for while the reader is following. */
  useEffect(() => {
    if (!isActive) return;
    if (!containerRef.current || transcript.length === 0) return;
    if (isPageLoadInFlight() || paginationBusy || restoreRef.current.pending) return;
    if (jumpRef.current.active) return;

    if (!isUserScrolledUp) {
      setTimeout(() => {
        if (!detachedRef.current) {
          scrollToBottom();
        }
      }, 50);
    }
  }, [transcript.length, isActive, paginationBusy, isUserScrolledUp, isPageLoadInFlight, scrollToBottom]);

  /**
   * The pane's scroll entry: viewport bookkeeping first, then the session
   * layer's pagination checks. Intent is not read here — this runs for every
   * scroll, including the browser's own.
   */
  const handleScroll = useCallback(() => {
    if (!argsRef.current.isActive) return;
    const container = containerRef.current;
    if (!container) return;

    const position = positionRef.current;
    position.scroll = {
      height: container.scrollHeight,
      top: container.scrollTop,
    };
    // Re-baseline the follow: the next growth must be judged against the layout
    // this offset was chosen in, or a deliberate scroll between two resizes would
    // be read as drift the follow may correct.
    position.geometry = {
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    };

    const gesture = gestureRef.current;
    return argsRef.current.scrollHandlerRef.current(
      container,
      gesture.active && gesture.requestedOlderPage,
    );
  }, []);

  // The pane's scroll reports drive the session layer's pagination; the
  // window-level listener above only attributes intent, so both are needed.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onScroll = () => { void handleScroll(); };
    container.addEventListener('scroll', onScroll);
    return () => container.removeEventListener('scroll', onScroll);
  }, [handleScroll]);

  const captureReadingPosition = useCallback(
    (container?: HTMLDivElement | null): ScrollRestoreState | null => {
      const node = container ?? containerRef.current;
      return node ? captureScrollRestoreState(node) : null;
    },
    [],
  );

  const armRestore = useCallback((state: ScrollRestoreState | null) => {
    restoreRef.current.pending = state;
  }, []);

  /** Takes the viewport for a jump. A superseding jump abandons the old window first. */
  const beginJump = useCallback(() => {
    jumpRef.current.lock?.release();
    jumpRef.current.active = true;
    if (jumpRef.current.timer) {
      clearTimeout(jumpRef.current.timer);
      jumpRef.current.timer = null;
    }
    if (jumpRef.current.frame !== null) {
      cancelAnimationFrame(jumpRef.current.frame);
      jumpRef.current.frame = null;
    }
  }, []);

  /**
   * Places one transcript row in the viewport on the user's behalf. The target
   * is inside the window by construction, so the wait is only for React to commit
   * the widened list, retried per frame. The move uses the single write channel
   * (not `scrollIntoView`, whose smooth animation is a second mover) so it is not
   * read back as a gesture.
   */
  const placeJump = useCallback((anchorId: string, isStillCurrent: () => boolean) => {
    const placementDeadline = performance.now() + SEARCH_SCROLL_BUDGET_MS;
    const scrollToRenderedTarget = () => {
      jumpRef.current.frame = null;
      if (!isStillCurrent()) return releaseJump();
      const container = containerRef.current;
      if (!container) return releaseJump();

      const targetElement = findRenderedMessageElementById(container, anchorId);
      if (targetElement) {
        const paneTop = container.getBoundingClientRect().top;
        const targetTop = container.scrollTop + (targetElement.getBoundingClientRect().top - paneTop);
        const centered = targetTop - (container.clientHeight - targetElement.offsetHeight) / 2;
        const maxTop = Math.max(container.scrollHeight - container.clientHeight, 0);
        writeScrollTop(container, Math.max(0, Math.min(centered, maxTop)));
        // The jump deliberately places the viewport somewhere that is not the
        // bottom, so it settles the intent itself: otherwise the next arriving
        // row would pull the reader off the turn they jumped to.
        setIsUserScrolledUp(true);
        detachedRef.current = true;
        targetElement.classList.add('search-highlight-flash');
        setTimeout(() => targetElement.classList.remove('search-highlight-flash'), 4000);
        // The write above measured the target against the window's placeholders;
        // the frames that follow replace them with real content. The window keeps
        // correcting until it settles, or until the user takes the pane back, and
        // its own end releases the claim so the follow resumes only afterwards.
        jumpRef.current.lock?.start(container, targetElement);
        return;
      }

      if (performance.now() < placementDeadline) {
        jumpRef.current.frame = requestAnimationFrame(scrollToRenderedTarget);
        return;
      }
      return releaseJump();
    };

    jumpRef.current.frame = requestAnimationFrame(scrollToRenderedTarget);
  }, [releaseJump, writeScrollTop]);

  const isReaderDetached = useCallback(() => detachedRef.current, []);
  const isJumpActive = useCallback(() => jumpRef.current.active, []);

  return {
    containerRef,
    contentRef,
    isUserScrolledUp,
    setIsUserScrolledUp,
    isReaderDetached,
    isJumpActive,
    placeAtBottom,
    scrollToBottom,
    handleScroll,
    captureReadingPosition,
    armRestore,
    beginJump,
    cancelJump: releaseJump,
    placeJump,
    resetViewport,
  };
}
