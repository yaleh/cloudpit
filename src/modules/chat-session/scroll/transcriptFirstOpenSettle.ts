/**
 * The first screen's bottom placement, once a freshly opened transcript has
 * rows to place.
 *
 * It re-seats the bottom every frame while the first screen's geometry is still
 * changing and finishes after two consecutive unchanged frames (or the ~1s
 * cap). The claim is the session's, not this loop's: `isOwed`/`clear` are the
 * caller's owed flag, and `shouldYield` ends the loop when a reader takes the
 * pane or a restore/jump becomes the app's newer claim.
 *
 * Kept beside the controller rather than inside it because the file-size ratchet
 * pins the controller's own length.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';

/** Consecutive frames with an unchanged first screen before the settle is done. */
const SETTLE_STABLE_FRAMES = 2;
/** Frames the loop may run for, bounding a first screen that never stops reflowing. */
const SETTLE_FRAME_LIMIT = 60;

type InitialBottomSettleArgs = {
  containerRef: MutableRef<HTMLDivElement | null>;
  /** Whether the session still owes its first bottom placement. */
  isOwed: () => boolean;
  /** Drops the owed claim. */
  clear: () => void;
  /** A reader takeover, or a restore/jump the app started after this settle. */
  shouldYield: () => boolean;
  writeScrollTop: (container: HTMLElement, next: number) => void;
};

/** Starts the loop and returns the cancel for its pending frame. */
export function startInitialBottomSettle(args: InitialBottomSettleArgs): () => void {
  const { containerRef, isOwed, clear, shouldYield, writeScrollTop } = args;
  let frame = 0;
  let lastGeometry: { scrollHeight: number; clientHeight: number } | null = null;
  let stableCount = 0;
  let rafId = 0;
  let cancelled = false;

  const tick = () => {
    if (cancelled || !isOwed() || !containerRef.current) return;
    if (shouldYield()) {
      clear();
      return;
    }
    const container = containerRef.current;
    const bottom = Math.max(0, container.scrollHeight - container.clientHeight);
    // A short pane is already at its only scroll position. Do not issue a
    // clamped bottom write on every settle frame while rows/pages are arriving.
    if (container.scrollHeight > container.clientHeight && Math.abs(container.scrollTop - bottom) > 0.5) {
      writeScrollTop(container, bottom);
    }
    const geometry = {
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    };
    if (
      lastGeometry
      && geometry.scrollHeight === lastGeometry.scrollHeight
      && geometry.clientHeight === lastGeometry.clientHeight
    ) {
      stableCount++;
    } else {
      stableCount = 0;
      lastGeometry = geometry;
    }
    frame++;
    if (stableCount < SETTLE_STABLE_FRAMES && frame < SETTLE_FRAME_LIMIT) {
      rafId = requestAnimationFrame(tick);
    } else {
      clear();
    }
  };

  rafId = requestAnimationFrame(tick);
  return () => {
    cancelled = true;
    if (rafId) cancelAnimationFrame(rafId);
  };
}
