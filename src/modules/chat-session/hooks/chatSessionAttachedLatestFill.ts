/**
 * Bounded older-page fill for a fresh attached-latest first open.
 *
 * A fresh first open of the latest page draws rows whose work rows collapse into
 * single work segments, leaving the pane blank above them with older pages
 * behind. With no overflow the reader cannot scroll up to the older-page path
 * either, so {@link startAttachedLatestFill} reads older pages without a
 * gesture, bounded the same way, until the content overflows, the real history
 * beginning is attached, or the cap is reached.
 */
import { OLDER_MESSAGES_PAGE_SIZE } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { TranscriptViewportAuthorization } from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';
import type { MutableRef } from '@/shared/hooks/hookRuntime';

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
  /** Captures data-generation permission independently from viewport ownership. */
  captureDataAuthorization: () => TranscriptViewportAuthorization | undefined;
  isDataAuthorizationCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  /** Owns the fresh-open placement window while the bounded older fill runs. */
  setFirstOpenFillActive: (active: boolean, sessionId: string) => void;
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
    captureDataAuthorization,
    isDataAuthorizationCurrent,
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

    const authorization = captureDataAuthorization();
    const result = await sessionStore.fetchMore(sessionId, {
      limit: OLDER_MESSAGES_PAGE_SIZE,
      canRequest: () => (
        isActiveRef.current
        && activeSessionIdRef.current === sessionId
        && (!authorization || isDataAuthorizationCurrent(authorization))
      ),
    });
    if (authorization && !isDataAuthorizationCurrent(authorization)) return false;
    setHasMoreMessages(result.slot.hasMore);
    setTotalMessages(result.slot.total);
    messagesOffsetRef.current = result.slot.offset;
    if (result.prependedCount === 0) return false;
    setDrawnMessageCount((previous) => previous + OLDER_MESSAGES_PAGE_SIZE);
    return true;
  };

  return (sessionId: string, isStillCurrent: () => boolean): void => {
    startAttachedLatestFill(
      { sessionStore, activeSessionIdRef, scrollContainerRef, isViewportClaimed, isPageLoadInFlight, captureDataAuthorization, isDataAuthorizationCurrent, setFirstOpenFillActive, readOlderPage, pinToBottom },
      sessionId,
      isStillCurrent,
    );
  };
}

export type AttachedLatestFillRunArgs = Pick<AttachedLatestFillArgs, 'sessionStore' | 'activeSessionIdRef' | 'scrollContainerRef' | 'isViewportClaimed' | 'isPageLoadInFlight' | 'captureDataAuthorization' | 'isDataAuthorizationCurrent' | 'setFirstOpenFillActive' | 'pinToBottom'> & { readOlderPage: (sessionId: string) => Promise<boolean> };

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
  if (!container) return;

  setFirstOpenFillActive(true, sessionId);
  let finished = false;
  let pagesRead = 0;
  let pinPending = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    setFirstOpenFillActive(false, sessionId);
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
        return !child || typeof child.checkVisibility !== 'function'
          || child.checkVisibility({ contentVisibilityAuto: true }) === false;
      }).length;
  };

  const step = () => {
    if (!isStillCurrent() || activeSessionIdRef.current !== sessionId) {
      finish();
      return;
    }
    if (isViewportClaimed() || isPageLoadInFlight()) {
      finish();
      return;
    }

    const slot = sessionStore.getSessionSlot(sessionId);
    if (!slot || slot.attached === false || !slot.hasMore || slot.startIndex === 0) {
      finish();
      return;
    }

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
      settledGeometry = '';
      requestAnimationFrame(step);
      return;
    }

    if (container.scrollHeight > container.clientHeight) {
      if (pagesRead === 0) {
        const bottom = container.scrollHeight - container.clientHeight;
        if (Math.abs(container.scrollTop - bottom) > 1) pinToBottom();
      }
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
