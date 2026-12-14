/**
 * No-gesture content extension for a short transcript window.
 *
 * Two owners share this file because they are one mechanism read from opposite
 * ends of a window:
 *
 * - A jump reads one bounded around-window. Its work rows collapse into a single
 *   work segment, so the drawn rows can be shorter than the pane — and a pane with
 *   no overflow cannot be scrolled to the window's own bottom, which is the only
 *   place the gesture-driven newer read is reached. {@link startShortWindowFill}
 *   runs the same bounded newer pages without a gesture until the transcript
 *   overflows or the real tail is attached.
 * - A fresh first open of the latest page draws 20 rows whose work rows collapse
 *   the same way, leaving the pane blank above them with older pages behind. With
 *   no overflow the reader cannot scroll up to the older-page path either.
 *   {@link startAttachedLatestFill} reads older pages instead, bounded the same
 *   way, until the content overflows, the real history beginning is attached, or
 *   the cap is reached.
 */
import { OLDER_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { MutableRef } from '@/shared/hooks/hookRuntime';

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

export type ShortWindowFillArgs = {
  sessionStore: SessionStore;
  activeSessionIdRef: MutableRef<string | null>;
  scrollContainerRef: MutableRef<HTMLDivElement | null>;
  readNewerPage: (sessionId: string) => Promise<boolean>;
};

/**
 * Starts the fill for one jump, re-measuring after each newer page commits.
 *
 * Stops when the window overflows (the gesture path owns it from there), when
 * the real tail is attached, when the jump is superseded, or at the page cap.
 */
export function startShortWindowFill(
  { sessionStore, activeSessionIdRef, scrollContainerRef, readNewerPage }: ShortWindowFillArgs,
  sessionId: string,
  isStillCurrent: () => boolean,
): void {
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
    // An overflowing window can be scrolled to its own bottom, so the gesture
    // path owns it from here. A jump's placeholders can overflow for a few
    // frames before the real rows settle, so the stop is only taken once the
    // overflow has held.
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
}

/**
 * How many older pages a fresh attached-latest first open may read to fill the
 * pane.
 *
 * Bounded on purpose: the fill exists for a first screen shorter than the
 * viewport, not to page the whole transcript. A run of work rows stays collapsed
 * no matter how many older pages are read, so the cap is what stops that
 * pathological stretch from becoming a full read.
 */
export const ATTACHED_LATEST_FILL_MAX_PAGES = 8;

/**
 * How many unchanged frames the first screen must hold before its drawn height
 * is trusted.
 *
 * The first page's rows swap their placeholders for real content over a few
 * frames, and a row at its estimated height can briefly read shorter than the
 * pane it ends up filling. Deciding on the first frame would read a window as
 * short that is not.
 */
const ATTACHED_LATEST_SETTLE_FRAMES = 3;

export type AttachedLatestFillArgs = {
  sessionStore: SessionStore;
  activeSessionIdRef: MutableRef<string | null>;
  scrollContainerRef: MutableRef<HTMLDivElement | null>;
  isActiveRef: MutableRef<boolean>;
  /** A jump, an armed restore or any user scroll input owns the viewport. */
  isViewportClaimed: () => boolean;
  /** A page read asked for by another path is already on its way. */
  isPageLoadInFlight: () => boolean;
  /** Owns the fresh-open placement window while the bounded older fill runs. */
  setFirstOpenFillActive: (active: boolean) => void;
  setHasMoreMessages: (value: boolean) => void;
  setTotalMessages: (value: number) => void;
  messagesOffsetRef: MutableRef<number>;
  setDrawnMessageCount: (action: number | ((previous: number) => number)) => void;
  /** Places the viewport on the bottom through the viewport's own writer. */
  pinToBottom: () => void;
};

/**
 * Binds the fill to one chat pane's store and viewport.
 *
 * The returned entry is what the lifecycle controller calls after a fresh
 * first page lands; the session id and the still-current predicate come from
 * that request so a superseded open stops on its next frame.
 */
export function createAttachedLatestFill(args: AttachedLatestFillArgs) {
  const {
    sessionStore,
    activeSessionIdRef,
    scrollContainerRef,
    isActiveRef,
    isViewportClaimed,
    isPageLoadInFlight,
    setFirstOpenFillActive,
    setHasMoreMessages,
    setTotalMessages,
    messagesOffsetRef,
    setDrawnMessageCount,
    pinToBottom,
  } = args;

  const readOlderPage = async (sessionId: string): Promise<boolean> => {
    const slot = sessionStore.getSessionSlot(sessionId);
    // The fill only ever extends an attached window that still has an older
    // page; reaching `startIndex === 0` is the real history beginning.
    if (!slot || !slot.hasMore || slot.startIndex === 0) return false;

    const result = await sessionStore.fetchMore(sessionId, {
      limit: OLDER_MESSAGES_PAGE_SIZE,
      canRequest: () => (
        isActiveRef.current
        && activeSessionIdRef.current === sessionId
        && !isViewportClaimed()
      ),
    });
    setHasMoreMessages(result.slot.hasMore);
    setTotalMessages(result.slot.total);
    messagesOffsetRef.current = result.slot.offset;
    if (result.prependedCount === 0) return false;
    setDrawnMessageCount((previous) => previous + OLDER_MESSAGES_PAGE_SIZE);
    return true;
  };

  return (sessionId: string, isStillCurrent: () => boolean): void => {
    startAttachedLatestFill(
      { sessionStore, activeSessionIdRef, scrollContainerRef, isViewportClaimed, isPageLoadInFlight, setFirstOpenFillActive, readOlderPage, pinToBottom },
      sessionId,
      isStillCurrent,
    );
  };
}

export type AttachedLatestFillRunArgs = Pick<AttachedLatestFillArgs, 'sessionStore' | 'activeSessionIdRef' | 'scrollContainerRef' | 'isViewportClaimed' | 'isPageLoadInFlight' | 'setFirstOpenFillActive' | 'pinToBottom'> & { readOlderPage: (sessionId: string) => Promise<boolean> };

/**
 * Reads older pages until a fresh attached-latest first screen overflows, the
 * real history beginning is attached, ownership is taken away, or the cap.
 *
 * Only an attached window is this fill's: a detached around-window is the
 * jump's newer-content owner, and an attached window without `hasMore` has
 * reached the real beginning. The viewport stays on the bottom — the fresh
 * open's reading position — after every prepend, and every page waits for the
 * drawn height to settle before the next decision.
 */
export function startAttachedLatestFill(
  { sessionStore, activeSessionIdRef, scrollContainerRef, isViewportClaimed, isPageLoadInFlight, setFirstOpenFillActive, readOlderPage, pinToBottom }: AttachedLatestFillRunArgs,
  sessionId: string,
  isStillCurrent: () => boolean,
): void {
  const container = scrollContainerRef.current;
  const initialSlot = sessionStore.getSessionSlot(sessionId);
  if (
    !container
    || !initialSlot
    || initialSlot.attached === false
    || !initialSlot.hasMore
    || initialSlot.startIndex === 0
  ) {
    return;
  }

  setFirstOpenFillActive(true);
  let finished = false;
  let pagesRead = 0;
  let pinPending = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    setFirstOpenFillActive(false);
  };
  let settledGeometry = '';
  let stableFrames = 0;
  const visibleSkippedRows = () => {
    const paneRect = container.getBoundingClientRect();
    return Array.from(container.querySelectorAll<HTMLElement>('[data-row-layout-state="mounted-pending-layout"]'))
      .filter((row) => {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= paneRect.top || rect.top >= paneRect.bottom) return false;
        const child = row.firstElementChild as (HTMLElement & { checkVisibility?: (options?: { contentVisibilityAuto?: boolean }) => boolean }) | null;
        // A visible subtree whose height equals its intrinsic fallback can remain
        // pending as measurement provenance, but it is safe geometry for paging.
        // A CSS-skipped subtree inside the viewport is not yet safe to use.
        return !child || typeof child.checkVisibility !== 'function'
          || child.checkVisibility({ contentVisibilityAuto: true }) === false;
      }).length;
  };

  const step = () => {
    if (!isStillCurrent() || activeSessionIdRef.current !== sessionId) {
      finish();
      return;
    }
    // A jump, a restore or the reader scrolling takes the viewport back.
    if (isViewportClaimed() || isPageLoadInFlight()) {
      finish();
      return;
    }

    const slot = sessionStore.getSessionSlot(sessionId);
    if (!slot || slot.attached === false || !slot.hasMore || slot.startIndex === 0) {
      finish();
      return;
    }

    // Placeholder overflow is provisional until every visible mounted row has
    // confirmed its real layout and both pane/content geometry have held steady.
    const contentHeight = container.querySelector('[data-transcript-content]')?.getBoundingClientRect().height ?? 0;
    const pendingRows = visibleSkippedRows();
    const geometry = `${container.scrollHeight}:${container.clientHeight}:${contentHeight}:${pendingRows}`;
    if (geometry !== settledGeometry || pendingRows > 0) {
      settledGeometry = geometry;
      stableFrames = 0;
      requestAnimationFrame(step);
      return;
    }
    stableFrames += 1;
    if (stableFrames < ATTACHED_LATEST_SETTLE_FRAMES) {
      requestAnimationFrame(step);
      return;
    }
    stableFrames = 0;
    if (pinPending) {
      pinPending = false;
      pinToBottom();
      // Let native anchoring and the scroll event caused by this final placement
      // settle before deciding that the page's geometry is terminal.
      settledGeometry = '';
      requestAnimationFrame(step);
      return;
    }

    // A scrollable first screen needs no older read, but this owner suppressed
    // the generic initial settle while measuring it. Place the fresh tail once,
    // then leave further paging to reader gestures.
    if (container.scrollHeight > container.clientHeight) {
      if (pagesRead === 0) pinToBottom();
      finish();
      return;
    }
    if (pagesRead >= ATTACHED_LATEST_FILL_MAX_PAGES) {
      finish();
      return;
    }

    pagesRead += 1;
    void readOlderPage(sessionId).then((read) => {
      if (!read) {
        finish();
        return;
      }
      // Pin on the frame after the commit that draws the prepended rows: the
      // prepend grows the content above the viewport, and the bottom anchor is
      // the fresh open's reading position.
      if (!isStillCurrent() || activeSessionIdRef.current !== sessionId || isViewportClaimed()) {
        finish();
        return;
      }
      pinPending = true;
      settledGeometry = '';
      stableFrames = 0;
      requestAnimationFrame(step);
    }).catch(finish);
  };

  requestAnimationFrame(step);
}
