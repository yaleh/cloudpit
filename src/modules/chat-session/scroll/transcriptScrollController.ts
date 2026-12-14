import {
  createControllerRuntime,
  type ControllerRuntime,
  type MutableRef,
  type ReactFreeHooks,
} from '@/shared/hooks/hookRuntime';

import { findRenderedMessageElementById } from '@/modules/chat-session/scroll/transcriptSearchAnchor';
import { createJumpAnchorLock } from '@/modules/chat-transcript';
import type { JumpAnchorLock } from '@/modules/chat-transcript';
import {
  SEARCH_SCROLL_BUDGET_MS,
  TRANSCRIPT_FOLLOW_TOLERANCE_PX,
  captureScrollRestoreState,
} from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import { transcriptScrollIntentListenersBody } from '@/modules/chat-session/scroll/useTranscriptScrollIntentListeners';
import type { ScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import { placeRestoreAndHold } from '@/modules/chat-session/scroll/transcriptRestoreAnchor';
import { startInitialBottomSettle } from '@/modules/chat-session/scroll/transcriptFirstOpenSettle';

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

/** How long after a placement its reports still read as that placement settling, not as input. */
const PROGRAMMATIC_PLACEMENT_SETTLE_MS = 200;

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
  /** A fresh attached-latest open currently owns first-open reads and placements. */
  isFirstOpenFillActive: boolean;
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
   *  proximity path must not start another for the same movement. The third
   *  says the report is the app's own placement (its single writer just moved
   *  the pane and no gesture is behind it): it may release a held older-page
   *  arrival, but it must never start a read. */
  scrollHandlerRef: MutableRef<(
    container: HTMLDivElement,
    gestureRequestedOlderPage?: boolean,
    programmatic?: boolean,
  ) => void | Promise<void>>;
  /**
   * The one guarded older-page dispatcher. Every direction-bearing input that
   * asks for older history (a wheel/touch/key up, a scrollbar drag, the Load
   * Earlier control) goes through this; the session layer owns the in-flight
   * and armed guards, so a direct intent and the proximity prefetch cannot issue
   * two pages for one arrival. Held in a ref because the controller is built
   * above the page readers in the session hook.
   */
  requestOlderPageRef: MutableRef<() => void | Promise<void>>;
};

export type TranscriptScrollController = {
  containerRef: MutableRef<HTMLDivElement | null>;
  contentRef: (node: HTMLDivElement | null) => void;
  isUserScrolledUp: boolean;
  setIsUserScrolledUp: (next: boolean) => void;
  /** The intent as the listeners read it, at the instant they read it. */
  isReaderDetached: () => boolean;
  /** A jump currently owns the viewport. */
  isJumpActive: () => boolean;
  /** Synchronously transfers the first-open placement policy to the bounded fill. */
  setFirstOpenFillActive: (active: boolean) => void;
  /** Whether the first-open fill currently owns automatic viewport placements. */
  isFirstOpenFillActive: () => boolean;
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

export function transcriptScrollBody(
  hooks: ReactFreeHooks,
  args: TranscriptScrollControllerArgs,
): TranscriptScrollController {
  const {
    isActive,
    transcript,
    isLoadingSessionMessages,
    isFirstOpenFillActive,
    isPageLoadInFlight,
    paginationBusy,
    sessionKey,
    scrollHandlerRef,
    requestOlderPageRef,
  } = args;

  // The latest render's arguments, for DOM callbacks that run between commits.
  const argsRef = hooks.useRef(args);
  argsRef.current = args;

  const [isUserScrolledUp, setIsUserScrolledUp] = hooks.useState(false);
  const firstOpenFillActiveRef = hooks.useRef(false);
  const initialSettleCancelRef = hooks.useRef<(() => void) | null>(null);

  const containerRef = hooks.useRef<HTMLDivElement | null>(null);

  /** Last reported offset (a gesture's direction), last app-placed offset (a
   *  deferred placement's guard), last position (re-activation), last layout. */
  const positionRef = hooks.useRef({
    observedTop: 0,
    lastPlacedTop: 0,
    lastPlacementAt: 0,
    scroll: { height: 0, top: 0 },
    geometry: null as TranscriptGeometry | null,
    /** Once per activation: the settle restores the last position instead of the bottom. */
    arrivedActive: true,
  });

  /** `isUserScrolledUp` for timers and for layout effects that run before the
   *  state mirror; the detaching inputs write it synchronously. */
  const detachedRef = hooks.useRef(false);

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
  const gestureRef = hooks.useRef({
    active: false,
    timer: null as ReturnType<typeof setTimeout> | null,
    echoes: 0,
    followFrame: null as number | null,
    /** When a real input was last seen, for claims that started before it. */
    lastInputAt: 0,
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
  const touchStartRef = hooks.useRef<number | null>(null);

  /** Watches geometry for growth that adds no row (streaming in place, an image
   *  loading) — which the row-count effects never see. `pane` is the box it watches. */
  const observerRef = hooks.useRef({
    observer: null as ResizeObserver | null,
    pane: null as HTMLElement | null,
  });

  /** The older-page reading position, and whether a session's first settle is owed. */
  const restoreRef = hooks.useRef({
    pending: null as ScrollRestoreState | null,
    initialPending: true,
  });

  /**
   * The jump's claim, retry chain and correction window. `active` keeps the
   * follow and window readers off a viewport the jump drives; the lock (built
   * once, reused) keeps the target centred while placeholders swap for content,
   * and its end releases the claim.
   */
  const jumpRef = hooks.useRef({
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
  const writeScrollTop = hooks.useCallback((container: HTMLElement, next: number) => {
    const previous = container.scrollTop;
    container.scrollTop = next;
    const applied = container.scrollTop;
    positionRef.current.lastPlacedTop = applied;
    positionRef.current.lastPlacementAt = performance.now();
    if (applied !== previous) gestureRef.current.echoes += 1;
  }, []);

  /**
   * Ends the jump's ownership of the viewport. Called when the jump cannot place
   * its target at all, and — through the correction window's end — when the
   * window times out, the row leaves the DOM, or the user takes the pane back.
   * Releasing it is the single point at which normal scrolling resumes.
   */
  const releaseJump = hooks.useCallback(() => {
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
  hooks.useEffect(() => {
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
  const judgeTranscriptGrowth = hooks.useCallback((): { container: HTMLDivElement; bottom: number } | null => {
    const container = containerRef.current;
    if (!container || !argsRef.current.isActive || argsRef.current.isFirstOpenFillActive) return null;
    // A restore or a jump owns the viewport until it has placed it; a pin
    // written first would land where the user did not ask to be, and the restore
    // would then read that offset as the position to keep.
    if (restoreRef.current.pending || jumpRef.current.active) return null;
    if (argsRef.current.isPageLoadInFlight()) return null;
    // A short pane is already at its only offset; a clamped write would only
    // re-seat 0 on every growth frame while the first screen is still arriving.
    if (container.scrollHeight <= container.clientHeight) return null;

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
  const followTranscriptGrowth = hooks.useCallback(() => {
    if (firstOpenFillActiveRef.current) return;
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
  const contentRef = hooks.useCallback((node: HTMLDivElement | null) => {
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
  hooks.useLayoutEffect(() => {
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
  hooks.useLayoutEffect(() => {
    if (firstOpenFillActiveRef.current) return;
    const plan = judgeTranscriptGrowth();
    if (plan) writeScrollTop(plan.container, plan.bottom);
  }, [judgeTranscriptGrowth, transcript, writeScrollTop]);

  /**
   * Puts the viewport on the bottom and settles the intent: the app asserting
   * the user follows, with a scroll that carries no gesture and is not read as
   * one.
   */
  const placeAtBottom = hooks.useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    setIsUserScrolledUp(false);
    if (container.scrollHeight <= container.clientHeight) return;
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
  const scrollToBottom = hooks.useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (detachedRef.current) return;
    const atBottom = Math.abs(
      container.scrollHeight - container.scrollTop - container.clientHeight
    ) <= TRANSCRIPT_FOLLOW_TOLERANCE_PX;
    if (!atBottom && container.scrollTop < positionRef.current.lastPlacedTop - TRANSCRIPT_FOLLOW_TOLERANCE_PX) return;
    placeAtBottom();
  }, [placeAtBottom]);

  transcriptScrollIntentListenersBody(hooks, {
    containerRef,
    positionRef,
    gestureRef,
    touchStartRef,
    jumpRef,
    argsRef,
    requestOlderPageRef,
    detachedRef,
    setIsUserScrolledUp,
  });

  /**
   * Applies a captured reading position once the widened window commits, and
   * restores the last position on re-activation. Runs every commit: the older
   * page's store write can reach the pane before the read that arms the restore
   * resolves, so the commit that must apply it need not change `transcript`.
   * See `transcriptRestoreAnchor` for the placement and its late-geometry hold.
   */
  hooks.useLayoutEffect(() => {
    const becameActive = isActive && !positionRef.current.arrivedActive;
    positionRef.current.arrivedActive = isActive;
    if (!isActive || !containerRef.current) return;

    const container = containerRef.current;
    const pending = restoreRef.current.pending;
    if (pending) {
      placeRestoreAndHold({
        pending,
        container,
        containerRef,
        writeScrollTop,
        lastInputAt: () => gestureRef.current.lastInputAt,
      });
      restoreRef.current.pending = null;
      // A prepend restore leaves the reader in older history. The follow must
      // not re-seat the bottom underneath it afterwards: an explicit Load
      // Earlier press carries no wheel to have detached already, and the
      // deferred placement armed by the landing page would otherwise undo the
      // restore one timer later. Returning to the bottom re-attaches through
      // the ordinary scroll report, exactly like any other detach.
      setIsUserScrolledUp(true);
      detachedRef.current = true;
      return;
    }

    if (becameActive) {
      writeScrollTop(
        container,
        isUserScrolledUp ? positionRef.current.scroll.top : container.scrollHeight,
      );
    }
  });

  /**
   * Drops every viewport claim and baseline for a session change. A jump belongs
   * to the transcript it was requested against: left armed, it made the initial
   * scroll bail and then scrolled to an unrelated nearest-by-timestamp row. The
   * correction window is released for the same reason — its row is leaving.
   */
  const resetViewport = hooks.useCallback(() => {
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

  hooks.useEffect(() => {
    resetViewport();
  }, [resetViewport, sessionKey]);

  /**
   * Initial scroll to bottom for a freshly opened transcript, robust to lazy
   * reflow: re-scroll every frame while the first screen's geometry is still
   * changing, and finish only once it has been unchanged for two consecutive
   * frames.
   *
   * The lifecycle distinction this exists for: a first open of a transcript the
   * client has not hydrated yet commits an *empty* transcript for a moment before
   * the session hook asks for its first page, and the pane may be too short to
   * scroll (`scrollHeight <= clientHeight`) even after that page lands, until the
   * rows' real heights or the older-history bar finish reporting. Consuming the
   * owed settle on that empty first commit — as this effect used to — left no
   * bottom placement after the content arrived, which is the cold-open gap. So an
   * empty transcript keeps the settle *owed*; it is cleared only when there is a
   * row to place, and then only after both `scrollHeight` and `clientHeight` have
   * held still (a growing pane or content column resets the window). A re-entry
   * of an already-hydrated session is unaffected: its settle was cleared by the
   * first open and the re-activation path restores the reading position instead.
   *
   * Ownership is never overridden: a reader who takes the pane, an armed restore
   * or an active jump ends the settle (and its writes) rather than being written
   * back over. Capped at ~1s (60 frames) so content that never stops reflowing
   * cannot keep the app writing forever.
   */
  hooks.useEffect(() => {
    if (!isActive) return;
    const restore = restoreRef.current;
    if (!restore.initialPending || !containerRef.current || isLoadingSessionMessages || isFirstOpenFillActive) return;
    // Nothing to settle on yet. This stays owed on purpose: an un-hydrated first
    // open commits an empty transcript before its first page lands, and clearing
    // it here would leave the arriving page without any bottom placement.
    if (transcript.length === 0) return;
    if (jumpRef.current.active || restore.pending) return;

    const cancel = startInitialBottomSettle({
      containerRef,
      isOwed: () => restoreRef.current.initialPending,
      clear: () => {
        restoreRef.current.initialPending = false;
        initialSettleCancelRef.current = null;
      },
      shouldYield: () => (
        firstOpenFillActiveRef.current
        || detachedRef.current
        || restoreRef.current.pending !== null
        || jumpRef.current.active
      ),
      writeScrollTop,
    });
  }, [transcript.length, isActive, isLoadingSessionMessages, isFirstOpenFillActive, writeScrollTop]);

  // Keeps the position a re-activated tab restores at current. Every render, so
  // the reading survives whatever else moved the pane.
  hooks.useEffect(() => {
    if (!isActive) return;
    const container = containerRef.current;
    if (!container) return;
    positionRef.current.scroll = { height: container.scrollHeight, top: container.scrollTop };
  });

  /** The deferred pin a growing transcript asks for while the reader is following. */
  hooks.useEffect(() => {
    if (!isActive) return;
    if (!containerRef.current || transcript.length === 0 || isFirstOpenFillActive) return;
    if (isPageLoadInFlight() || paginationBusy || restoreRef.current.pending) return;
    if (jumpRef.current.active) return;

    if (!isUserScrolledUp) {
      setTimeout(() => {
        if (!detachedRef.current && !argsRef.current.isFirstOpenFillActive) {
          scrollToBottom();
        }
      }, 50);
    }
  }, [transcript.length, isActive, isFirstOpenFillActive, paginationBusy, isUserScrolledUp, isPageLoadInFlight, scrollToBottom]);

  /**
   * The pane's scroll entry: viewport bookkeeping first, then the session
   * layer's pagination checks. Intent is not read here — this runs for every
   * scroll, including the browser's own.
   *
   * The one thing it does judge is whether the report belongs to the app's own
   * placement: no gesture is driving it and the offset is exactly where the
   * single writer last put the pane. An initial settle (or a prepend restore)
   * that lands inside the older-page prefetch band must not ask for history the
   * reader never requested — the session layer only lets such a report release
   * an arrival that is already owed.
   */
  const handleScroll = hooks.useCallback(() => {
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
    // A report within a moment of the app's own placement is that placement
    // settling: the browser's anchoring moves the offset a frame or two after
    // the write, at a value the write itself did not choose. No gesture behind
    // it means it is still the app's move, and it must not start a page read.
    const programmatic = !gesture.active
      && (Math.abs(container.scrollTop - position.lastPlacedTop) < 0.5
        || performance.now() - position.lastPlacementAt < PROGRAMMATIC_PLACEMENT_SETTLE_MS);
    return argsRef.current.scrollHandlerRef.current(
      container,
      gesture.active && gesture.requestedOlderPage,
      programmatic,
    );
  }, []);

  // The pane's scroll reports drive the session layer's pagination; the
  // window-level listener above only attributes intent, so both are needed.
  hooks.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onScroll = () => { void handleScroll(); };
    container.addEventListener('scroll', onScroll);
    return () => container.removeEventListener('scroll', onScroll);
  }, [handleScroll]);

  const captureReadingPosition = hooks.useCallback(
    (container?: HTMLDivElement | null): ScrollRestoreState | null => {
      const node = container ?? containerRef.current;
      return node ? captureScrollRestoreState(node) : null;
    },
    [],
  );

  const armRestore = hooks.useCallback((state: ScrollRestoreState | null) => {
    restoreRef.current.pending = state;
  }, []);

  /** Takes the viewport for a jump. A superseding jump abandons the old window first. */
  const beginJump = hooks.useCallback(() => {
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
  const placeJump = hooks.useCallback((anchorId: string, isStillCurrent: () => boolean) => {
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

  const isReaderDetached = hooks.useCallback(() => detachedRef.current, []);
  const isJumpActive = hooks.useCallback(() => jumpRef.current.active, []);
  const isFirstOpenFillActive = hooks.useCallback(() => firstOpenFillActiveRef.current, []);
  const setFirstOpenFillActive = hooks.useCallback((active: boolean) => {
    firstOpenFillActiveRef.current = active;
    if (active) {
      restoreRef.current.initialPending = false;
      initialSettleCancelRef.current?.();
      initialSettleCancelRef.current = null;
    }
  }, []);

  return {
    containerRef,
    contentRef,
    isUserScrolledUp,
    setIsUserScrolledUp,
    isReaderDetached,
    isJumpActive,
    isFirstOpenFillActive,
    setFirstOpenFillActive,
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

export type TranscriptScrollControllerRuntime = ControllerRuntime<
  TranscriptScrollControllerArgs,
  TranscriptScrollController
>;

export function createTranscriptScrollController(
  inputs: TranscriptScrollControllerArgs,
): TranscriptScrollControllerRuntime {
  return createControllerRuntime(transcriptScrollBody, inputs);
}
