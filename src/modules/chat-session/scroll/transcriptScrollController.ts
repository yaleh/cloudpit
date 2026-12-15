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
import {
  beginViewportOperation,
  captureViewportAuthorization,
  createTranscriptViewportOperationOwner,
  isDataAuthorizationCurrent,
  isNativeViewportOwner,
  settleViewportOperation,
  settleViewportOperationToNative,
  settleViewportAuthorization,
  isViewportAuthorizationCurrent,
  noteViewportInput,
  type TranscriptViewportAnchor,
  type TranscriptViewportAuthorization,
  type TranscriptViewportOperation,
  updateViewportOperationAnchor,
} from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';
import {
  captureLatestTranscriptSemanticAnchor,
  captureTranscriptSemanticAnchor,
  resolveTranscriptSemanticAnchor,
} from '@/modules/chat-session/scroll/transcriptSemanticAnchor';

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

/**
 * The operation kinds whose settled owner keeps the app correcting the semantic
 * anchor on every layout change.
 *
 * Everything else is native: a plain gesture (`user-scroll`), the explicit idle
 * mode (`native`), and the transient operations that have their own writer
 * (`session-open`, `jump`, `bottom`) never reach the correction paths. This is
 * the native-first boundary — ordinary reading and ordinary row re-measurement
 * are the browser's, and only an operation that deliberately selected a new
 * position owns the pane.
 */
const APP_OWNED_MAINTENANCE_KINDS = ['stable-anchor', 'prefetch', 'explicit-page', 'load-all', 'restore'] as const;

/** The operations that hand the pane back to native anchoring once their placement settles. */
const TRANSIENT_OPERATION_KINDS = ['prefetch', 'explicit-page', 'load-all', 'restore'] as const;

/** The scroll container's laid-out geometry, as of one resize. */
type TranscriptGeometry = {
  scrollHeight: number;
  clientHeight: number;
};

/**
 * The anchor a settled follow owns the viewport with when it is at the tail.
 *
 * `tail` is a position the viewport can keep by writing the bottom; a concrete
 * `message` anchor keeps a row where it was, which is the right thing for a
 * reader holding a reading position and the wrong thing for one at the bottom
 * (a growing last row would leave the pane behind). Settling an attached pane
 * that sits at its bottom to this anchor is what lets growth be followed at all.
 */
const TAIL_VIEWPORT_ANCHOR: TranscriptViewportAnchor = { identity: 'tail', kind: 'tail', offset: 0 };

/** Whether the pane currently rests on its own bottom, for a reader who has not left it. */
function isPanePinnedToTail(pane: HTMLElement, detached: boolean): boolean {
  if (detached) return false;
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight <= TRANSCRIPT_FOLLOW_TOLERANCE_PX;
}

/**
 * Whether the settled owner holds the tail rather than a concrete row.
 *
 * `bootstrap-unresolved` is the anchor an older settle left behind; it is read
 * as the tail too, so a viewport settled by that path is followed rather than
 * left inert forever.
 */
function isTailAnchoredOwner(owner: TranscriptViewportOperation | null): boolean {
  return owner?.kind === 'stable-anchor'
    && (!owner.anchor || owner.anchor.kind === 'tail' || owner.anchor.kind === 'bootstrap-unresolved');
}

/** Adds temporary scroll range only when the preserved anchor lies beyond the pane's current clamp. */
function preserveSemanticAnchorScrollRange(pane: HTMLElement, requestedTop: number): void {
  const content = pane.querySelector<HTMLElement>('[data-transcript-content]');
  if (!content) return;
  const dataset = content.dataset as DOMStringMap & {
    transcriptAnchorExtraPaddingBottom?: string;
  };
  const currentExtra = Number(dataset.transcriptAnchorExtraPaddingBottom ?? 0);
  const unadjustedMax = Math.max(0, pane.scrollHeight - pane.clientHeight - currentExtra);
  const nextExtra = Math.max(0, requestedTop - unadjustedMax);
  if (Math.abs(nextExtra - currentExtra) < 0.5) return;

  if (nextExtra > 0) {
    content.style.setProperty('--transcript-anchor-scroll-range', `${nextExtra}px`);
    dataset.transcriptAnchorExtraPaddingBottom = String(nextExtra);
  } else {
    content.style.removeProperty('--transcript-anchor-scroll-range');
    delete dataset.transcriptAnchorExtraPaddingBottom;
  }
}

function clearSemanticAnchorScrollRange(pane: HTMLElement | null): void {
  const content = pane?.querySelector<HTMLElement>('[data-transcript-content]');
  if (!content) return;
  const dataset = content.dataset as DOMStringMap & {
    transcriptAnchorExtraPaddingBottom?: string;
  };
  if (dataset.transcriptAnchorExtraPaddingBottom !== undefined) {
    content.style.removeProperty('--transcript-anchor-scroll-range');
    delete dataset.transcriptAnchorExtraPaddingBottom;
  }
}

function useJavaScriptAnchorCorrection(pane: HTMLElement): void {
  if (pane.dataset.transcriptAnchorOverflowValue === undefined) {
    pane.dataset.transcriptAnchorOverflowValue = pane.style.overflowAnchor;
  }
  pane.style.overflowAnchor = 'none';
}

function restoreNativeAnchorCorrection(pane: HTMLElement | null): void {
  if (!pane || pane.dataset.transcriptAnchorOverflowValue === undefined) return;
  pane.style.overflowAnchor = pane.dataset.transcriptAnchorOverflowValue;
  delete pane.dataset.transcriptAnchorOverflowValue;
}

function isAppOwnedMaintenanceKind(kind: TranscriptViewportOperation['kind']): boolean {
  return (APP_OWNED_MAINTENANCE_KINDS as readonly TranscriptViewportOperation['kind'][]).includes(kind);
}

function isTransientOperationKind(kind: TranscriptViewportOperation['kind']): boolean {
  return (TRANSIENT_OPERATION_KINDS as readonly TranscriptViewportOperation['kind'][]).includes(kind);
}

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
  isJumpActive: () => boolean; /** The monotone trusted-input sequence; a newer value than an older-page hold's stamp is a new gesture. */ readInputSequence: () => number;
  /** Places the viewport on the bottom and settles the intent as following. */
  placeAtBottom: () => void;
  /** Claims/releases the one-time fresh session-open tail initialization. */
  beginSessionOpen: () => void;
  finishSessionOpen: () => void;
  /** Explicit latest/bottom placement requested by a user action. */
  scrollToBottom: () => void;
  /** The pane's scroll entry: geometry bookkeeping, then the session hook's checks. */
  handleScroll: () => void | Promise<void>;
  captureReadingPosition: (container?: HTMLDivElement | null, operationKind?: 'restore' | 'explicit-page' | 'load-all' | 'prefetch' | null) => ScrollRestoreState | null;
  beginOperation: (kind: 'prefetch' | 'explicit-page' | 'jump' | 'load-all' | 'bottom', anchor?: TranscriptViewportAnchor | null) => TranscriptViewportAuthorization;
  isOperationDataCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  isOperationViewportCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  armRestore: (state: ScrollRestoreState | null) => void;
  /** Takes the viewport for a jump, before its window read is issued. */
  beginJump: (anchorId?: string) => TranscriptViewportAuthorization;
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
    sessionKey,
    requestOlderPageRef,
  } = args;

  // The latest render's arguments, for DOM callbacks that run between commits.
  const argsRef = hooks.useRef(args);
  argsRef.current = args;
  const viewportOwnerRef = hooks.useRef(createTranscriptViewportOperationOwner(sessionKey ?? ''));

  const [isUserScrolledUp, setIsUserScrolledUp] = hooks.useState(false);

  const containerRef = hooks.useRef<HTMLDivElement | null>(null);
  const anchorMaintenanceRef = hooks.useRef({ frame: null as number | null, operationId: null as number | null });
  /**
   * The row a tail-anchored viewport was looking at when it was last placed.
   *
   * A growth *below* the viewport leaves that row where it is; a box above the
   * viewport growing or shrinking moves it. The distinction is the whole of
   * AC-111: the browser places the offset itself when content above it is laid
   * out again, and a follow must not write over that pan.
   */
  const tailPinnedRowRef = hooks.useRef<{ identity: string; top: number } | null>(null);
  /** Set when the browser moved the offset itself (no input, no app write). */
  const browserPanRef = hooks.useRef(false);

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
    inputSequence: 0,
    lastInputAt: 0,
    /** The offset the pane sat at when the current gesture's input arrived. */
    inputTop: null as number | null,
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
    mutationObserver: null as MutationObserver | null,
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
  const jumpAuthorizationRef = hooks.useRef<TranscriptViewportAuthorization | null>(null);
  const jumpTargetRef = hooks.useRef<string | null>(null);
  const jumpRef = hooks.useRef({
    active: false,
    timer: null as ReturnType<typeof setTimeout> | null,
    frame: null as number | null,
    lock: null as JumpAnchorLock | null,
  });

  const currentSessionKey = sessionKey ?? '';
  if (viewportOwnerRef.current.sessionKey !== currentSessionKey) {
    jumpRef.current.lock?.release();
    jumpRef.current.active = false;
    restoreRef.current.pending = null;
    restoreRef.current.initialPending = true;
    detachedRef.current = false;
    beginViewportOperation(viewportOwnerRef.current, {
      sessionKey: currentSessionKey,
      kind: 'session-open',
      anchor: { identity: 'tail', kind: 'tail', offset: 0 },
    });
  }

  /**
   * Places the viewport on the app's behalf and takes the `scroll` that follows:
   * every scrollTop write goes through here, so the echo count stays true. Only
   * a write that moves the offset raises a report — a no-op one leaves an echo
   * nobody consumes — and the offset is read back because the browser clamps.
   */
  const writeScrollTop = hooks.useCallback((container: HTMLElement, next: number) => {
    const maximum = Math.max(0, container.scrollHeight - container.clientHeight);
    const requested = Math.max(0, Math.min(next, maximum));
    const previous = container.scrollTop;
    if (Math.abs(requested - previous) <= 0.5) return;
    container.scrollTop = requested;
    const applied = container.scrollTop;
    positionRef.current.lastPlacedTop = applied;
    positionRef.current.lastPlacementAt = performance.now();
    browserPanRef.current = false;
    if (applied !== previous) gestureRef.current.echoes += 1;
  }, []);

  /** Records the row the viewport is looking at, as the baseline a tail follow compares against. */
  const rememberTailPinnedRow = hooks.useCallback((pane: HTMLElement | null) => {
    const anchor = pane ? captureTranscriptSemanticAnchor(pane) : null;
    tailPinnedRowRef.current = anchor ? { identity: anchor.identity, top: anchor.offset } : null;
  }, []);

  /**
   * Keeps the viewport's anchor where it belongs.
   *
   * `followTail` says whether a settled tail-anchored owner may answer growth
   * here. The growth paths (the commit that added a row, the observer that saw
   * one grow) pass it; the every-render anchor upkeep does not, because the
   * placeholder box a newly arrived row is first laid out at is part of the
   * geometry those growth paths place against, and repairing it from a general
   * render would erase the frame that reads it.
   */
  const maintainSemanticAnchor = hooks.useCallback((followTail = true) => {
    const owner = viewportOwnerRef.current.active;
    const pane = containerRef.current;
    if (!argsRef.current.isActive || !pane) return;
    // Native-first: with no app-owned operation in charge the browser's own
    // anchoring holds the reading position. Restore the inline policy so an
    // operation that disabled it cannot leave it off for ordinary reading.
    if (isNativeViewportOwner(owner)) {
      restoreNativeAnchorCorrection(pane);
      return;
    }
    if (!isAppOwnedMaintenanceKind(owner.kind)) return;

    // A settled owner with no concrete row to hold is at the tail: there is no
    // reading position to preserve, so the transcript's bottom is the only
    // position there is, and a growth must be followed rather than silently
    // ignored. This is the shape an empty first open settles in — the fill
    // stands down before the reply's first row exists — and the shape
    // `bootstrap-unresolved` used to settle into inert.
    if (isTailAnchoredOwner(owner)) {
      if (!followTail) return;
      if (detachedRef.current || restoreRef.current.pending || jumpRef.current.active) return;
      // Only a gap *above* the bottom is growth to follow. A pane reading below
      // its bottom is the browser's own clamp after content shrank, and writing
      // the bottom back over it would be the app moving an offset nobody asked
      // it to move.
      const gap = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
      if (gap <= 1 || pane.scrollHeight <= pane.clientHeight) return;
      const looking = captureTranscriptSemanticAnchor(pane);
      const pinned = tailPinnedRowRef.current;
      const movedDown = Boolean(
        looking && pinned
        && looking.identity === pinned.identity
        && looking.offset > pinned.top + 1,
      );
      // The browser moved the offset itself (a clamp after content shrank) and
      // the row the viewport is looking at has moved down: the growth is above
      // it, and the browser has already placed the offset for it. That pan is
      // left alone (AC-111). Growth the browser did not pan for — a row the
      // pane re-measured or one that arrived below it — is the follow's.
      if (movedDown && browserPanRef.current) {
        browserPanRef.current = false;
        tailPinnedRowRef.current = { identity: looking!.identity, top: looking!.offset };
        return;
      }
      writeScrollTop(pane, pane.scrollHeight - pane.clientHeight);
      rememberTailPinnedRow(pane);
      return;
    }

    if (
      !owner.anchor
      || (owner.anchor.kind !== 'message' && owner.anchor.kind !== 'work-segment-header')
    ) return;
    // Once a gesture has moved the pane, it owns the viewport and its own report
    // carries the new position; a correction opened over it would write the pane
    // back (and its own echo would swallow that report). A gesture that has not
    // moved the pane yet is the over-a-short-screen case: content changing under
    // it still needs its anchor restored.
    const gestureTop = gestureRef.current.inputTop;
    if (
      owner.kind === 'user-scroll'
      && gestureRef.current.active
      && gestureTop !== null
      && Math.abs(pane.scrollTop - gestureTop) > 0.5
    ) return;
    useJavaScriptAnchorCorrection(pane);
    const authorization = captureViewportAuthorization(owner);
    const place = () => {
      const currentPane = containerRef.current;
      if (!currentPane) return null;
      const resolved = resolveTranscriptSemanticAnchor(currentPane, {
        identity: owner.anchor!.identity,
        kind: owner.anchor!.kind as 'message' | 'work-segment-header',
        offset: owner.anchor!.offset,
      });
      if (resolved.status !== 'resolved') return null;
      const paneTop = currentPane.getBoundingClientRect().top;
      const currentOffset = resolved.element.getBoundingClientRect().top - paneTop;
      const drift = currentOffset - owner.anchor!.offset;
      if (Math.abs(drift) > 1) {
        const requestedTop = currentPane.scrollTop + drift;
        preserveSemanticAnchorScrollRange(currentPane, requestedTop);
        writeScrollTop(currentPane, requestedTop);
      }
      const contentHeight = currentPane.querySelector('[data-transcript-content]')?.getBoundingClientRect().height ?? 0;
      return {
        drift: Math.abs(drift),
        geometry: `${currentPane.scrollHeight}:${currentPane.clientHeight}:${contentHeight}:${resolved.element.getBoundingClientRect().height}`,
      };
    };

    const first = place();
    if (!first) return;
    // A gesture that is still running owns the viewport: place the anchor once
    // for the content under it, but do not hold it for a correction window. The
    // window's own writes would advance the echo count and swallow the gesture's
    // reports, and the pane would be dragged back frame after frame.
    if (gestureRef.current.active) return;
    if (anchorMaintenanceRef.current.frame !== null) {
      if (anchorMaintenanceRef.current.operationId === authorization.operationId) return;
      cancelAnimationFrame(anchorMaintenanceRef.current.frame);
      anchorMaintenanceRef.current.frame = null;
    }
    let frameCount = 0;
    let stableFrames = 0;
    let previousGeometry = first.geometry;
    const hold = () => {
      if (anchorMaintenanceRef.current.operationId !== authorization.operationId) return;
      anchorMaintenanceRef.current.frame = null;
      if (!isViewportAuthorizationCurrent(viewportOwnerRef.current, authorization)) return;
      const current = place();
      if (!current) return;
      stableFrames = current.geometry === previousGeometry && current.drift <= 1
        ? stableFrames + 1
        : 0;
      previousGeometry = current.geometry;
      frameCount += 1;
      if (stableFrames >= 3 || frameCount >= 40) {
        // The reading position this operation selected has settled. Hand the
        // pane back to native anchoring so later row re-measurement costs no
        // write; a tail-anchored follow keeps the tail for as long as it holds
        // it, which is the one correction that must survive the settle.
        if (!isTailAnchoredOwner(owner) && isTransientOperationKind(owner.kind)) {
          const settled = settleViewportOperationToNative(viewportOwnerRef.current, owner);
          if (settled) restoreNativeAnchorCorrection(containerRef.current);
        }
        return;
      }
      anchorMaintenanceRef.current.frame = requestAnimationFrame(hold);
    };
    anchorMaintenanceRef.current.operationId = authorization.operationId;
    anchorMaintenanceRef.current.frame = requestAnimationFrame(hold);
  }, [rememberTailPinnedRow, writeScrollTop]);

  hooks.useLayoutEffect(() => {
    maintainSemanticAnchor(false);
  });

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
      writeScrollTop: (container, next) => {
        const authorization = jumpAuthorizationRef.current;
        if (authorization && isViewportAuthorizationCurrent(viewportOwnerRef.current, authorization)) {
          writeScrollTop(container, next);
        }
      },
      onEnd: () => {
        jumpRef.current.active = false;
        jumpRef.current.timer = null;
        jumpRef.current.frame = null;
        const authorization = jumpAuthorizationRef.current;
        const pane = containerRef.current;
        if (!authorization || !pane || !isViewportAuthorizationCurrent(viewportOwnerRef.current, authorization)) return;
        const targetId = jumpTargetRef.current;
        const target = targetId ? findRenderedMessageElementById(pane, targetId) : null;
        const paneTop = pane.getBoundingClientRect().top;
        const targetAnchor = target
          ? { identity: targetId!, kind: 'message' as const, offset: target.getBoundingClientRect().top - paneTop }
          : captureTranscriptSemanticAnchor(pane);
        settleViewportAuthorization(viewportOwnerRef.current, authorization, targetAnchor
          ? { identity: targetAnchor.identity, kind: targetAnchor.kind, offset: targetAnchor.offset }
          : null);
        jumpTargetRef.current = null;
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
    const owner = viewportOwnerRef.current.active;
    if (owner?.kind === 'session-open') return null;
    // Native-first: a plain gesture or the idle mode leaves growth to the
    // browser's anchoring. Only an app-owned operation answers a resize.
    if (isNativeViewportOwner(owner)) {
      restoreNativeAnchorCorrection(container);
      return null;
    }
    if (isAppOwnedMaintenanceKind(owner.kind)) {
      maintainSemanticAnchor();
      return null;
    }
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
  }, [maintainSemanticAnchor]);

  /**
   * Answers a resize the observer delivered, one frame later: the frame is where
   * a gesture can still land, so the offset is re-read at write time. The
   * commit-time follow below answers the component's own growth in the commit.
   */
  const followTranscriptGrowth = hooks.useCallback(() => {
    const currentOwner = viewportOwnerRef.current.active;
    // Native-first: the browser's own anchoring answers an observer's growth;
    // the app only follows a tail it deliberately holds or an operation's
    // placement.
    if (isNativeViewportOwner(currentOwner)) {
      restoreNativeAnchorCorrection(containerRef.current);
      return;
    }
    if (isAppOwnedMaintenanceKind(currentOwner.kind)) {
      if (isTailAnchoredOwner(currentOwner)) {
        // A tail-anchored follow answers an observer's growth one frame later,
        // the same deferral the ordinary path below uses: the frame a growth is
        // laid out on may be painted before the write that answers it. It is
        // only for the owner that saw the growth: a gesture may take the pane
        // before that frame, and answering the old owner then would write the
        // viewport back over the input.
        if (gestureRef.current.followFrame !== null) return;
        const settledOwner = currentOwner;
        gestureRef.current.followFrame = requestAnimationFrame(() => {
          gestureRef.current.followFrame = null;
          if (viewportOwnerRef.current.active !== settledOwner) return;
          maintainSemanticAnchor();
        });
        return;
      }
      maintainSemanticAnchor();
      return;
    }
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
  }, [judgeTranscriptGrowth, writeScrollTop, maintainSemanticAnchor]);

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
    observerRef.current.mutationObserver?.disconnect();
    observerRef.current.observer = null;
    observerRef.current.mutationObserver = null;
    observerRef.current.pane = null;
    positionRef.current.geometry = null;

    // jsdom ships no ResizeObserver; the follow is simply unavailable there
    // rather than a render-time crash for every test that mounts the pane.
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(followTranscriptGrowth);
    observer.observe(node);
    node.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]')
      .forEach((row) => observer.observe(row));
    const mutationObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver((records) => {
      for (const record of records) {
        for (const removed of Array.from(record.removedNodes)) {
          if (!(removed instanceof HTMLElement)) continue;
          if (removed.matches('[data-transcript-viewport-id], [data-transcript-anchor-members]')) observer.unobserve(removed);
          removed.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]')
            .forEach((row) => observer.unobserve(row));
        }
        for (const added of Array.from(record.addedNodes)) {
          if (!(added instanceof HTMLElement)) continue;
          if (added.matches('[data-transcript-viewport-id], [data-transcript-anchor-members]')) observer.observe(added);
          added.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]')
            .forEach((row) => observer.observe(row));
        }
      }
      followTranscriptGrowth();
    });
    mutationObserver?.observe(node, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'data-row-layout-state', 'data-row-measured', 'data-transcript-viewport-id', 'data-transcript-anchor-members'],
    });
    observerRef.current.observer = observer;
    observerRef.current.mutationObserver = mutationObserver;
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
    clearSemanticAnchorScrollRange(container);
    const active = viewportOwnerRef.current.active;
    const isFirstOpenPlacement = argsRef.current.isFirstOpenFillActive && active?.kind === 'session-open';
    const operation = isFirstOpenPlacement
      ? active
      : beginViewportOperation(viewportOwnerRef.current, {
          sessionKey: argsRef.current.sessionKey ?? '',
          kind: 'bottom',
          anchor: { identity: 'tail', kind: 'tail', offset: 0 },
        });
    setIsUserScrolledUp(false);
    if (container.scrollHeight > container.clientHeight
      && isViewportAuthorizationCurrent(viewportOwnerRef.current, captureViewportAuthorization(operation))) {
      writeScrollTop(container, container.scrollHeight - container.clientHeight);
    }
    if (!isFirstOpenPlacement) {
      // The control asked for the bottom, and growth after it belongs to the
      // follow: a row that later grows under this placement must be followed
      // rather than measured against the row that happened to be last here.
      settleViewportOperation(viewportOwnerRef.current, operation, TAIL_VIEWPORT_ANCHOR);
      rememberTailPinnedRow(container);
    }
  }, [rememberTailPinnedRow, writeScrollTop]);

  const beginSessionOpen = hooks.useCallback(() => {
    const owner = viewportOwnerRef.current.active;
    if (owner?.kind === 'user-scroll' || owner?.kind === 'jump' || owner?.kind === 'bottom') return;
    if (owner?.kind === 'session-open') return;
    beginViewportOperation(viewportOwnerRef.current, {
      sessionKey: argsRef.current.sessionKey ?? '',
      kind: 'session-open',
      anchor: { identity: 'tail', kind: 'tail', offset: 0 },
    });
  }, []);

  const finishSessionOpen = hooks.useCallback(() => {
    const current = viewportOwnerRef.current.active;
    if (!current || current.kind !== 'session-open') return;
    restoreRef.current.initialPending = false;
    const pane = containerRef.current;
    // A settled pane with a concrete row keeps that reading position; one with
    // nothing to read yet — the bounded fill standing down before the reply's
    // first row exists — settles at the tail. `bootstrap-unresolved` used to
    // consume that empty case into an owner neither follow path writes for.
    const anchor = pane ? captureLatestTranscriptSemanticAnchor(pane) : null;
    settleViewportOperation(viewportOwnerRef.current, current, anchor
      ? { identity: anchor.identity, kind: anchor.kind, offset: anchor.offset }
      : TAIL_VIEWPORT_ANCHOR);
    if (anchor) {
      if (pane) useJavaScriptAnchorCorrection(pane);
    } else {
      rememberTailPinnedRow(pane);
    }
  }, [rememberTailPinnedRow]);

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

  const readSemanticOwnerAnchor = hooks.useCallback(() => {
    const container = containerRef.current;
    const anchor = container ? captureTranscriptSemanticAnchor(container) : null;
    return anchor ? { identity: anchor.identity, kind: anchor.kind, offset: anchor.offset } : null;
  }, []);
  const onTrustedInput = hooks.useCallback((kind: 'wheel' | 'touch' | 'key' | 'pointer') => {
    if (anchorMaintenanceRef.current.frame !== null) {
      cancelAnimationFrame(anchorMaintenanceRef.current.frame);
      anchorMaintenanceRef.current.frame = null;
    }
    anchorMaintenanceRef.current.operationId = null;
    browserPanRef.current = false;
    gestureRef.current.inputTop = containerRef.current?.scrollTop ?? null;
    const anchor = readSemanticOwnerAnchor();
    // Native-first: a real gesture hands the pane to the browser's own
    // anchoring. Only an operation that deliberately selects a new position
    // (an older-page prepend, a jump, an explicit bottom) turns it back off,
    // and only for as long as that operation owns the viewport.
    restoreNativeAnchorCorrection(containerRef.current);
    noteViewportInput(viewportOwnerRef.current, kind, anchor);
  }, [readSemanticOwnerAnchor]);
  const onUserScrollPosition = hooks.useCallback(() => {
    updateViewportOperationAnchor(viewportOwnerRef.current, readSemanticOwnerAnchor());
  }, [readSemanticOwnerAnchor]);
  const onUserScrollEnd = hooks.useCallback(() => {
    const active = viewportOwnerRef.current.active;
    // Only the gesture's own owner is settled here. An older-page operation
    // (`prefetch`/`explicit-page`/`load-all`) may be in flight while the
    // gesture quiets; settling it to native would drop the restore the prepend
    // still owes. Its own hold settles it, and a restore settles through
    // `placeRestoreAndHold`'s completion.
    if (!active || active.kind !== 'user-scroll') return;
    // A gesture that ended on the bottom re-attaches the follow: the tail is the
    // position the reader chose, and a row that grows under it must be followed.
    // A gesture that ended anywhere else keeps the concrete row it stopped at,
    // and the browser's anchoring holds it from here on.
    const pane = containerRef.current;
    if (pane && isPanePinnedToTail(pane, detachedRef.current)) {
      settleViewportOperation(viewportOwnerRef.current, active, TAIL_VIEWPORT_ANCHOR);
      rememberTailPinnedRow(pane);
      return;
    }
    if (settleViewportOperationToNative(viewportOwnerRef.current, active)) {
      restoreNativeAnchorCorrection(pane);
    }
  }, [readSemanticOwnerAnchor, rememberTailPinnedRow]);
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
    onTrustedInput,
    onUserScrollPosition,
    onUserScrollEnd,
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
      const current = viewportOwnerRef.current.active;
      if (pending.operationAuthorization && isViewportAuthorizationCurrent(viewportOwnerRef.current, pending.operationAuthorization)) {
        placeRestoreAndHold({
          pending,
          container,
          containerRef,
          writeScrollTop,
          preserveScrollRange: preserveSemanticAnchorScrollRange,
          inputSequence: () => gestureRef.current.inputSequence,
          isOperationCurrent: () => Boolean(
            pending.operationAuthorization
            && isViewportAuthorizationCurrent(viewportOwnerRef.current, pending.operationAuthorization),
          ),
          onSettled: () => {
            if (!pending.operationAuthorization) return;
            if (!isViewportAuthorizationCurrent(viewportOwnerRef.current, pending.operationAuthorization)) return;
            const pane = containerRef.current ?? container;
            if (pane && isPanePinnedToTail(pane, detachedRef.current)) {
              settleViewportAuthorization(viewportOwnerRef.current, pending.operationAuthorization, TAIL_VIEWPORT_ANCHOR);
              rememberTailPinnedRow(pane);
              return;
            }
            // The restore has settled: native anchoring holds the reading
            // position from here on, exactly as it does after a plain gesture.
            const active = viewportOwnerRef.current.active;
            if (active && settleViewportOperationToNative(viewportOwnerRef.current, active)) {
              restoreNativeAnchorCorrection(pane);
            }
          },
        });
      }
      restoreRef.current.pending = null;
      if (!current || current.kind === 'user-scroll') return;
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
      // Re-entry restores the existing semantic anchor; hidden-tab geometry can
      // change, so a remembered raw scrollTop is not a durable reading position.
      maintainSemanticAnchor();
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
    if (anchorMaintenanceRef.current.frame !== null) {
      cancelAnimationFrame(anchorMaintenanceRef.current.frame);
      anchorMaintenanceRef.current.frame = null;
    }
    anchorMaintenanceRef.current.operationId = null;
    tailPinnedRowRef.current = null;
    browserPanRef.current = false;
    clearSemanticAnchorScrollRange(containerRef.current);
    restoreNativeAnchorCorrection(containerRef.current);
    const nextSessionKey = argsRef.current.sessionKey ?? '';
    restoreRef.current.pending = null;
    beginViewportOperation(viewportOwnerRef.current, {
      sessionKey: nextSessionKey,
      kind: 'session-open',
      anchor: { identity: 'tail', kind: 'tail', offset: 0 },
    });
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

    return startInitialBottomSettle({
      containerRef,
      isOwed: () => restoreRef.current.initialPending,
      clear: () => {
        restoreRef.current.initialPending = false;
        finishSessionOpen();
      },
      shouldYield: () => (
        detachedRef.current
        || restoreRef.current.pending !== null
        || jumpRef.current.active
        || viewportOwnerRef.current.active?.kind !== 'session-open'
      ),
      writeScrollTop,
    });
  }, [transcript.length, isActive, isLoadingSessionMessages, isFirstOpenFillActive, writeScrollTop, finishSessionOpen]);

  // Keeps the position a re-activated tab restores at current. Every render, so
  // the reading survives whatever else moved the pane.
  hooks.useEffect(() => {
    if (!isActive) return;
    const container = containerRef.current;
    if (!container) return;
    positionRef.current.scroll = { height: container.scrollHeight, top: container.scrollTop };
  });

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
    // A report with no input behind it and not the app's own placement is the
    // browser moving the offset (a clamp after content shrank). It owns that
    // move; a follow must not write over it.
    if (!gesture.active && !programmatic) browserPanRef.current = true;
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
    (container?: HTMLDivElement | null, operationKind: 'restore' | 'explicit-page' | 'load-all' | 'prefetch' | null = 'restore'): ScrollRestoreState | null => {
      const node = container ?? containerRef.current;
      if (!node) return null;
      const semanticAnchor = captureTranscriptSemanticAnchor(node);
      const anchor = semanticAnchor
        ? { identity: semanticAnchor.identity, kind: semanticAnchor.kind, offset: semanticAnchor.offset }
        : null;
      const current = viewportOwnerRef.current.active;
      // A reading position captured under native anchoring — a plain gesture, or
      // the idle mode — has no app-owned operation to reuse. The page read that
      // follows is an explicit operation, so it takes the pane back: otherwise
      // the prepend would be left to the browser and the app would not hold the
      // captured row while the older page lands.
      let operation: TranscriptViewportOperation;
      if (operationKind === null && current && !isNativeViewportOwner(current)) {
        operation = current;
        updateViewportOperationAnchor(viewportOwnerRef.current, anchor);
      } else {
        operation = beginViewportOperation(viewportOwnerRef.current, {
          sessionKey: argsRef.current.sessionKey ?? '',
          kind: operationKind ?? 'prefetch',
          anchor,
        });
      }
      const active = viewportOwnerRef.current.active ?? operation;
      return {
        ...captureScrollRestoreState(node, viewportOwnerRef.current.inputSequence),
        operationAuthorization: captureViewportAuthorization(active),
      };
    },
    [],
  );

  const beginOperation = hooks.useCallback((kind: 'prefetch' | 'explicit-page' | 'jump' | 'load-all' | 'bottom', anchor?: TranscriptViewportAnchor | null) => {
    if (kind === 'jump' || kind === 'bottom') clearSemanticAnchorScrollRange(containerRef.current);
    const target = anchor ?? readSemanticOwnerAnchor();
    const operation = beginViewportOperation(viewportOwnerRef.current, {
      sessionKey: argsRef.current.sessionKey ?? '',
      kind,
      anchor: target,
    });
    return captureViewportAuthorization(operation);
  }, [readSemanticOwnerAnchor]);
  const isOperationDataCurrent = hooks.useCallback((authorization: TranscriptViewportAuthorization) => (
    isDataAuthorizationCurrent(viewportOwnerRef.current, authorization)
  ), []);
  const isOperationViewportCurrent = hooks.useCallback((authorization: TranscriptViewportAuthorization) => (
    isViewportAuthorizationCurrent(viewportOwnerRef.current, authorization)
  ), []);

  const armRestore = hooks.useCallback((state: ScrollRestoreState | null) => {
    if (!state) {
      restoreRef.current.pending = null;
      return;
    }
    const current = viewportOwnerRef.current.active;
    if (current && isViewportAuthorizationCurrent(viewportOwnerRef.current, state.operationAuthorization ?? captureViewportAuthorization(current))) {
      restoreRef.current.pending = state;
    }
  }, []);

  /** Takes the viewport for a jump. A superseding jump abandons the old window first. */
  const beginJump = hooks.useCallback((anchorId?: string): TranscriptViewportAuthorization => {
    clearSemanticAnchorScrollRange(containerRef.current);
    jumpRef.current.lock?.release();
    jumpTargetRef.current = anchorId ?? null;
    const operation = beginViewportOperation(viewportOwnerRef.current, {
      sessionKey: argsRef.current.sessionKey ?? '',
      kind: 'jump',
      anchor: anchorId ? { identity: anchorId, kind: 'message', offset: 0 } : readSemanticOwnerAnchor(),
    });
    const authorization = captureViewportAuthorization(operation);
    jumpAuthorizationRef.current = authorization;
    jumpRef.current.active = true;
    if (jumpRef.current.timer) {
      clearTimeout(jumpRef.current.timer);
      jumpRef.current.timer = null;
    }
    if (jumpRef.current.frame !== null) {
      cancelAnimationFrame(jumpRef.current.frame);
      jumpRef.current.frame = null;
    }
    return authorization;
  }, [readSemanticOwnerAnchor]);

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
      if (!isStillCurrent() || !jumpAuthorizationRef.current || !isViewportAuthorizationCurrent(viewportOwnerRef.current, jumpAuthorizationRef.current)) return releaseJump();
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

  return {
    containerRef,
    contentRef,
    beginSessionOpen,
    finishSessionOpen,
    beginOperation,
    isOperationDataCurrent,
    isOperationViewportCurrent,
    isUserScrolledUp,
    setIsUserScrolledUp,
    isReaderDetached,
    isJumpActive, readInputSequence: () => gestureRef.current.inputSequence,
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
