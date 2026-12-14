/**
 * Applying an older-page restore and holding its anchored row.
 *
 * The restore the session layer arms is the reading position an older page was
 * requested from; it is replayed once the widened window commits. A single write
 * is not always enough: the page that landed brings its own late geometry (lazy
 * rows replacing placeholder estimates, the older-history bar swapping its
 * loading state for its final one), and every one of those moves the rows the
 * restore just placed. This holds the anchored row through that settling without
 * becoming a second owner of the viewport: it stops on its own, and a real input
 * seen after it began ends it.
 *
 * Kept beside the controller rather than inside it because the file-size ratchet
 * pins the controller's own length.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { ScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';

export type RestorePlacementArgs = {
  pending: ScrollRestoreState;
  container: HTMLDivElement;
  containerRef: MutableRef<HTMLDivElement | null>;
  writeScrollTop: (container: HTMLElement, next: number) => void;
  /** The reader's last real input, read live: a later one is the newer claim. */
  lastInputAt: () => number;
};

/** Frames the hold may run for. Bounded so content that never stops reflowing cannot write forever. */
const HOLD_FRAME_LIMIT = 40;
/** Corrections the pane cannot take before the hold gives up (the anchor is past the scrollable end). */
const HOLD_FUTILE_LIMIT = 3;

/**
 * Applies the pending position through the single writer, then keeps the
 * anchored row still while the landing page's geometry settles: two unchanged
 * frames (the row's place and the pane's content height) end it, and so do a few
 * corrections the pane could not apply.
 */
export function placeRestoreAndHold(args: RestorePlacementArgs): void {
  const { pending, container, containerRef, writeScrollTop, lastInputAt } = args;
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
  if (!anchor?.isConnected || anchorOffset === null) return;

  const startedAt = performance.now();
  // The row's element can be replaced by the commit that lands the older page
  // even though its identity does not change; find it again by its timestamp
  // rather than trusting one node to survive the hold.
  const anchorStamp = anchor.getAttribute('data-message-timestamp');
  const findAnchor = (): HTMLElement | null => {
    if (anchor.isConnected) return anchor;
    const pane = containerRef.current;
    if (!pane || !anchorStamp) return null;
    return (pane.querySelector(`.chat-message[data-message-timestamp="${CSS.escape(anchorStamp)}"]`)
      ?? pane.querySelector(`[data-message-timestamp="${CSS.escape(anchorStamp)}"]`)) as HTMLElement | null;
  };

  let stableFrames = 0;
  let lastContentHeight = -1;
  let futileFrames = 0;
  let frame = 0;

  const holdAnchor = () => {
    const row = findAnchor();
    if (!row) return;
    const current = containerRef.current;
    if (!current) return;
    if (lastInputAt() > startedAt) return;

    const drift = (
      row.getBoundingClientRect().top
      - current.getBoundingClientRect().top
      - anchorOffset
    );
    if (Math.abs(drift) > 0.5) {
      const before = current.scrollTop;
      writeScrollTop(current, current.scrollTop + drift);
      // A correction the pane cannot take will not become possible without new
      // layout; a few of those in a row end the hold rather than writing the
      // clamped bottom every frame.
      futileFrames = current.scrollTop === before ? futileFrames + 1 : 0;
    } else {
      futileFrames = 0;
    }

    // The row can read as still while the content above it is still being
    // estimated; keep holding until neither the row's place nor the pane's
    // content has changed for two frames.
    const still = Math.abs(drift) <= 1 && current.scrollHeight === lastContentHeight;
    lastContentHeight = current.scrollHeight;
    stableFrames = still ? stableFrames + 1 : 0;
    frame += 1;
    if (stableFrames < 2 && futileFrames < HOLD_FUTILE_LIMIT && frame < HOLD_FRAME_LIMIT) {
      requestAnimationFrame(holdAnchor);
    }
  };

  requestAnimationFrame(holdAnchor);
}
