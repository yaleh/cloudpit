/**
 * No-gesture content extension for a short transcript window.
 *
 * A jump reads one bounded around-window. Its work rows collapse into a single
 * work segment, so the drawn rows can be shorter than the pane — and a pane with
 * no overflow cannot be scrolled to the window's own bottom, which is the only
 * place the gesture-driven newer read is reached. {@link startShortWindowFill}
 * runs the same bounded newer pages without a gesture until the transcript
 * overflows or the real tail is attached.
 *
 * The fresh-open counterpart (older pages on an attached latest window) lives in
 * `chatSessionAttachedLatestFill`.
 */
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
