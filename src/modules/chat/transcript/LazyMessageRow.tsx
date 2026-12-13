import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import type { ChatMessage } from '@/shared/types';
import type { LazyRowObserver } from '@/modules/chat-transcript';

/**
 * Mounts a transcript row's real content only while the row is near the
 * viewport, and swaps it for a fixed-height placeholder otherwise.
 * Rows near the tail render their content on first commit so the initial
 * scroll-to-bottom measures real heights; everything older starts as a
 * placeholder and mounts when scrolled toward.
 */

/** Placeholder height for rows that have never been measured and have no estimate to use. */
const ESTIMATED_ROW_HEIGHT_PX = 100;

/**
 * The row's explicit geometry state. Mounting and measuring are two separate
 * facts, and this is what keeps them from being published as one:
 *
 * - `unmeasured-estimate`: no children; never measured, so the placeholder is
 *   the transcript's estimate (or the flat fallback). Not a measurement.
 * - `measured-placeholder`: no children; stands in at the last trusted real
 *   height. A real measurement, kept across the unmount.
 * - `mounted-pending-layout`: children are in the DOM, but the browser has not
 *   yet laid their real geometry out — `content-visibility: auto` can still be
 *   reporting the element's `contain-intrinsic-size` fallback. The wrapper keeps
 *   the last trusted height so the row cannot collapse while that settles, and
 *   the row publishes no measurement.
 * - `mounted-confirmed-layout`: children are in the DOM and their real layout
 *   has been observed. This is the only mounted state whose `offsetHeight` is a
 *   measurement.
 */
export type RowLayoutState =
  | 'unmeasured-estimate'
  | 'measured-placeholder'
  | 'mounted-pending-layout'
  | 'mounted-confirmed-layout';

/** The attribute that publishes a row's `RowLayoutState`. */
export const ROW_LAYOUT_STATE_ATTRIBUTE = 'data-row-layout-state';
/** The attribute that publishes whether the row's height is a trusted measurement. */
export const ROW_MEASURED_ATTRIBUTE = 'data-row-measured';

/**
 * True when a row's published height is a real measurement rather than an
 * estimate or a CSS intrinsic fallback. The transcript's height model reads
 * this instead of "the row has children", which is what used to let a skipped
 * `content-visibility` box enter the running average as a measurement.
 */
export function rowMeasurementIsTrusted(row: Element): boolean {
  return row.getAttribute(ROW_MEASURED_ATTRIBUTE) === 'true';
}

/**
 * How many frames a mounted row may spend waiting for its real layout before it
 * stops polling. `content-visibility` settles within a frame or two in Chromium;
 * the cap only keeps a row whose content legitimately shrank from polling
 * forever. A later resize re-arms the check through the observer below.
 */
const PENDING_LAYOUT_MAX_FRAMES = 240;

type VisibilityCheck = (options?: { contentVisibilityAuto?: boolean }) => boolean;

/**
 * True once the mounted subtree's own layout has been rendered.
 *
 * `content-visibility: auto` is the reason a freshly mounted row can still
 * report its `contain-intrinsic-size` box instead of its real height: its
 * contents are skipped for a frame. Chromium's `checkVisibility({
 * contentVisibilityAuto: true })` reports exactly that skipped state, so a row
 * whose content is still skipped is not confirmed. Ambient jsdom has no
 * containment and no `checkVisibility`, where a mounted subtree is already
 * laid out by definition.
 */
function subtreeLayoutIsReady(child: HTMLElement): boolean {
  const check = (child as HTMLElement & { checkVisibility?: VisibilityCheck }).checkVisibility;
  if (typeof check !== 'function') return true;
  try {
    return check.call(child, { contentVisibilityAuto: true }) !== false;
  } catch {
    return true;
  }
}

/** `requestAnimationFrame`, with a timer fallback for environments that lack it. */
function scheduleFrame(callback: () => void): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
  return setTimeout(callback, 16) as unknown as number;
}

function cancelScheduledFrame(handle: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
  else clearTimeout(handle);
}

/**
 * The `contain-intrinsic-size` fallback a skipped `content-visibility` box is
 * laid out at, in CSS pixels, or `null` when the element declares none.
 *
 * A row that has never been measured has no trusted height to compare a
 * mounted subtree against, so the fallback itself is the evidence that the
 * subtree is still skipped: a box standing at exactly its own fallback has not
 * been laid out yet and must not be published as a measurement.
 */
function intrinsicFallbackPx(child: HTMLElement): number | null {
  const computed = getComputedStyle(child).containIntrinsicSize;
  if (!computed || computed === 'none') return null;
  const match = /(\d+(?:\.\d+)?)px/.exec(computed);
  return match ? Number(match[1]) : null;
}

type LazyMessageRowProps = {
  lazyRows: LazyRowObserver | null;
  /** Mirrors the row's own `data-message-timestamp`, present even while unmounted. */
  timestamp: ChatMessage['timestamp'] | undefined;
  /**
   * The row's transcript anchor id, when it has one, published as
   * `data-message-anchor-id` on the persistent wrapper.
   *
   * This is what a jump addresses: the wrapper exists whether or not the row's
   * content is currently mounted, so an id lookup finds a target that no
   * timestamp can disambiguate (two turns sharing one millisecond) and that a
   * content-only attribute would miss until the row were already on screen.
   */
  anchorId?: string | null;
  /**
   * Rows near the tail render their content on first commit so the initial
   * scroll-to-bottom measures real heights; everything older starts as a
   * placeholder and mounts when scrolled toward.
   */
  initiallyNearViewport: boolean;
  /**
   * The transcript's running average pixels per message, or 0 when nothing is
   * measurable yet. A never-measured row's placeholder is `messageCount × this`,
   * so an unmounted row stands in for roughly its real height.
   */
  estimatedHeightPerMessage?: number;
  /**
   * How many messages this row stands for — 1 for an ordinary row, the member
   * count for a collapsed work segment (which is what the content model counts).
   */
  messageCount?: number;
  children: ReactNode;
};

export default function LazyMessageRow({
  lazyRows,
  timestamp,
  anchorId,
  initiallyNearViewport,
  estimatedHeightPerMessage = 0,
  messageCount = 1,
  children,
}: LazyMessageRowProps) {
  const [isNearViewport, setIsNearViewport] = useState(initiallyNearViewport);
  /** The last height the row's real layout was observed at. */
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  /** Whether the currently mounted subtree's real layout has been observed. */
  const [layoutConfirmed, setLayoutConfirmed] = useState(false);
  const elementRef = useRef<HTMLDivElement | null>(null);
  /** This row's placeholder height, latched once an estimate is available. */
  const placeholderHeightRef = useRef<number | null>(null);
  /** Mirror of `measuredHeight` for the observer callbacks, which outlive a render. */
  const measuredHeightRef = useRef<number | null>(null);
  /** Mirror of `layoutConfirmed`, for the same reason. */
  const layoutConfirmedRef = useRef(false);

  const handleNearViewportChange = useCallback((nextIsNearViewport: boolean) => {
    if (nextIsNearViewport) {
      // Re-entering mounts the content again, but its real geometry is not
      // established yet: a `content-visibility: auto` subtree can still be
      // reporting its intrinsic fallback on the frame it is inserted. Keep the
      // last trusted height as the wrapper's height until real layout is
      // observed, and publish no measurement in the meantime.
      layoutConfirmedRef.current = false;
      setLayoutConfirmed(false);
      setIsNearViewport(true);
      return;
    }

    // Measured now, while the content is still in the DOM, so the placeholder
    // that replaces it occupies exactly the same space. A row that was never
    // mounted has no content in the DOM — its element is already the placeholder,
    // and capturing that would record an estimate as this row's real height.
    const element = elementRef.current;
    const knownHeight = measuredHeightRef.current;
    if (element && element.firstElementChild) {
      const height = element.offsetHeight;
      // Never let a height shorter than the last trusted one replace it: that
      // is the skipped-intrinsic box (or an in-flight transition), not this
      // row's real geometry. Only a confirmed measurement may move the cache.
      if (height > 0 && (knownHeight === null || height >= knownHeight - 1)) {
        measuredHeightRef.current = height;
        setMeasuredHeight(height);
      }
    }
    layoutConfirmedRef.current = false;
    setLayoutConfirmed(false);
    setIsNearViewport(false);
  }, []);

  useEffect(() => {
    const element = elementRef.current;
    if (!lazyRows || !element) return undefined;
    return lazyRows.observe(element, handleNearViewportChange);
  }, [lazyRows, handleNearViewportChange]);

  const isMounted = lazyRows === null || isNearViewport;

  useEffect(() => {
    // The no-observer fallback has no mount transitions at all, so there is
    // nothing to confirm and it keeps the pre-existing "always mounted" reading.
    if (!isMounted || layoutConfirmed || lazyRows === null) return undefined;
    const container = elementRef.current;
    if (!container) return undefined;

    let cancelled = false;
    let frameHandle: number | null = null;
    let frames = 0;
    let resizeObserver: ResizeObserver | null = null;

    const confirm = (height: number) => {
      layoutConfirmedRef.current = true;
      setLayoutConfirmed(true);
      if (height > 0) {
        measuredHeightRef.current = height;
        setMeasuredHeight(height);
      }
    };

    const attempt = () => {
      if (cancelled || layoutConfirmedRef.current) return;
      const element = elementRef.current;
      if (!element) return;
      const child = element.firstElementChild as HTMLElement | null;
      if (!child) {
        confirm(0);
        return;
      }
      const known = measuredHeightRef.current;
      const childHeight = child.offsetHeight;
      // A real layout is one the browser has rendered and that is at least as
      // tall as the height this row was trusted at. The child, not the wrapper,
      // is read: the wrapper is deliberately held at the last trusted height
      // while pending. A never-measured row has no trusted height, so there the
      // stylesheet's own intrinsic fallback is the marker of a skipped box.
      const fallback = intrinsicFallbackPx(child);
      // A child sitting at exactly its declared intrinsic fallback is still a
      // skipped `content-visibility` box whenever that fallback is not this
      // row's trusted height. Rows shorter than the stylesheet's fallback are
      // the reason this is a comparison rather than a "below H" test: their
      // skipped box is *taller* than their real one, and a one-sided bound
      // would publish the fallback as the measurement.
      const atSkippedFallback = fallback !== null
        && Math.abs(childHeight - fallback) <= 1
        && (known === null || Math.abs(known - fallback) > 1);
      const ready = subtreeLayoutIsReady(child)
        && childHeight > 0
        && !atSkippedFallback
        && (known === null || childHeight >= known - 1);
      if (ready) {
        confirm(childHeight);
        return;
      }
      frames += 1;
      if (frames <= PENDING_LAYOUT_MAX_FRAMES) {
        frameHandle = scheduleFrame(attempt);
      }
    };

    // A content-visibility settle is a size change of the subtree, so the
    // observer re-arms the check even after the frame budget above is spent.
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (!cancelled && !layoutConfirmedRef.current) attempt();
      });
      const child = container.firstElementChild;
      if (child) resizeObserver.observe(child);
    }

    frameHandle = scheduleFrame(attempt);
    return () => {
      cancelled = true;
      if (frameHandle !== null) cancelScheduledFrame(frameHandle);
      resizeObserver?.disconnect();
    };
  }, [isMounted, layoutConfirmed, lazyRows]);

  // The placeholder for a row that has never been measured: the transcript's own
  // average pixels per message, times the messages this row stands for. The flat
  // constant is the fallback until an estimate exists.
  //
  // Latched at the first render that has an estimate, and never moved after. The
  // estimate is a running average, so it keeps moving as rows mount and measure —
  // and a placeholder that resized every time it moved would change the height of
  // content *above* a viewport the reader had left, which browser scroll anchoring
  // then converts into a scrollTop the reader did not ask for. A row's stand-in is
  // therefore fixed once it is known, the way its measured height is; the newest
  // rows rendered by a jump or a page read are the ones that take the fresh value.
  if (placeholderHeightRef.current === null && estimatedHeightPerMessage > 0 && messageCount > 0) {
    placeholderHeightRef.current = estimatedHeightPerMessage * messageCount;
  }
  const placeholderHeight = placeholderHeightRef.current ?? ESTIMATED_ROW_HEIGHT_PX;

  const layoutState: RowLayoutState = isMounted
    ? (lazyRows === null || layoutConfirmed
      ? 'mounted-confirmed-layout'
      : 'mounted-pending-layout')
    : (measuredHeight !== null ? 'measured-placeholder' : 'unmeasured-estimate');

  // A placeholder of a real height is a measurement; a mounted row's real height
  // is one only after its layout is confirmed. Everything else is an estimate.
  const measurementIsTrusted = isMounted
    ? (lazyRows === null || layoutConfirmed)
    : measuredHeight !== null;

  // While a re-mounted row's real layout is still settling, the wrapper keeps the
  // last trusted height. It is an exact height, not a minimum: it has to hold
  // content shorter than the CSS intrinsic fallback steady as well as taller
  // content steady, and the child's fallback box must not resize the row.
  const holdLastKnownHeight = isMounted && lazyRows !== null && !layoutConfirmed && measuredHeight !== null;

  return (
    <div
      ref={elementRef}
      data-message-timestamp={timestamp || undefined}
      data-message-anchor-id={anchorId || undefined}
      data-row-measured={measurementIsTrusted ? 'true' : undefined}
      data-row-layout-state={layoutState}
      style={isMounted
        ? (holdLastKnownHeight ? { height: measuredHeight } : undefined)
        : { height: measuredHeight ?? placeholderHeight }}
    >
      {isMounted ? children : null}
    </div>
  );
}
