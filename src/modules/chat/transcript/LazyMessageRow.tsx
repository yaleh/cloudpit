import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import type { ChatMessage } from '@/shared/types';
import type { LazyRowObserver } from '@/modules/chat-transcript';

/**
 * Mounts a transcript row's real content only while it is near the viewport,
 * swapping it for a placeholder otherwise.
 */

/** Placeholder height for rows that have never been measured and have no estimate to use. */
const ESTIMATED_ROW_HEIGHT_PX = 100;

/**
 * Mounting and measuring are separate facts. `content-visibility: auto` can lay
 * a freshly mounted subtree out at its `contain-intrinsic-size` fallback for a
 * frame, so that box is not a measurement. `unmeasured-estimate` and
 * `measured-placeholder` have no children; `mounted-pending-layout` has children
 * whose real layout is not observed yet (the wrapper holds the last trusted
 * height and publishes no measurement); `mounted-confirmed-layout` is laid out.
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

/** True when a row's published height is a real measurement, not an estimate or CSS fallback. */
export function rowMeasurementIsTrusted(row: Element): boolean {
  return row.getAttribute(ROW_MEASURED_ATTRIBUTE) === 'true';
}

/** Frame budget before a pending row stops polling; a later resize re-arms it. */
const PENDING_LAYOUT_MAX_FRAMES = 240;

type VisibilityCheck = (options?: { contentVisibilityAuto?: boolean }) => boolean;

/** Chromium's own report of whether a `content-visibility` subtree is still skipped. */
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
 * The declared `contain-intrinsic-size` fallbacks in px across a subtree, or `[]` when none is declared.
 *
 * A row's height can be dominated by a skipped descendant, not only by its own box:
 * a work-segment row wraps a `.chat-message` header (60px of chrome around it), and
 * that header — not the wrapper — carries `content-visibility: auto`, so the
 * wrapper measures the header's fallback while the header's real layout is still
 * skipped. Walking the subtree is what lets both the pending-layout check and the
 * leave capture recognise that height as a fallback rather than a measurement.
 */
function intrinsicFallbacksPx(root: HTMLElement): number[] {
  const fallbacks: number[] = [];
  const visit = (element: Element) => {
    const computed = getComputedStyle(element).containIntrinsicSize;
    if (computed && computed !== 'none') {
      const match = /(\d+(?:\.\d+)?)px/.exec(computed);
      if (match) fallbacks.push(Number(match[1]));
    }
    for (const descendant of Array.from(element.children)) visit(descendant);
  };
  visit(root);
  return fallbacks;
}

/**
 * True when `height` is one of the subtree's skipped `content-visibility`
 * fallbacks rather than a laid-out measurement. A height equal to the fallback is
 * trusted only when it is also the height already known to be real, so a fully
 * rendered row that happens to match its fallback is not mistaken for a skipped one.
 */
function atSkippedIntrinsicFallback(fallbacks: readonly number[], height: number, knownHeight: number | null): boolean {
  return fallbacks.some(
    (fallback) => Math.abs(height - fallback) <= 1 && (knownHeight === null || Math.abs(knownHeight - fallback) > 1),
  );
}

type LazyMessageRowProps = {
  lazyRows: LazyRowObserver | null;
  /** Mirrors the row's `data-message-timestamp`, present even while unmounted. */
  timestamp: ChatMessage['timestamp'] | undefined;
  /** The row's transcript anchor id, published on the persistent wrapper for jumps. */
  anchorId?: string | null;
  /** Tail rows render on first commit; older rows start as placeholders. */
  initiallyNearViewport: boolean;
  /** Running average px per message (0 when nothing is measurable yet). */
  estimatedHeightPerMessage?: number;
  /** Messages this row stands for: 1, or a collapsed work segment's member count. */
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
  /** Whether the cached height came from a confirmed real layout. */
  const [capturedHeightIsConfirmed, setCapturedHeightIsConfirmed] = useState(false);
  const elementRef = useRef<HTMLDivElement | null>(null);
  /** The latched placeholder height, once an estimate is available. */
  const placeholderHeightRef = useRef<number | null>(null);
  /** Mirrors for the observer callbacks, which outlive a render. */
  const measuredHeightRef = useRef<number | null>(null);
  const layoutConfirmedRef = useRef(false);

  const handleNearViewportChange = useCallback((nextIsNearViewport: boolean) => {
    if (nextIsNearViewport) {
      // Re-entering mounts content whose real geometry is not established yet.
      layoutConfirmedRef.current = false;
      setLayoutConfirmed(false);
      setIsNearViewport(true);
      return;
    }

    // Capture while the content is still in the DOM; a never-mounted row's
    // element is already the placeholder, which must not become a height.
    const element = elementRef.current;
    const knownHeight = measuredHeightRef.current;
    const child = element?.firstElementChild as HTMLElement | null;
    if (element && child) {
      const height = element.offsetHeight;
      // Never let a skipped-intrinsic box replace the last trusted height. The
      // fallback can sit on a descendant (a work segment's header), so the whole
      // subtree is consulted, not just the direct child.
      const skipped = atSkippedIntrinsicFallback(intrinsicFallbacksPx(child), height, knownHeight);
      if (height > 0 && !skipped && (knownHeight === null || height >= knownHeight - 1)) {
        measuredHeightRef.current = height;
        setMeasuredHeight(height);
        setCapturedHeightIsConfirmed(layoutConfirmedRef.current);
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
    // The no-observer fallback is always mounted and keeps its pre-existing reading.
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
        setCapturedHeightIsConfirmed(true);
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
      // The child, not the held wrapper, is read. A never-measured row has no
      // trusted height, so a box exactly at its own declared fallback is skipped.
      // The fallback can belong to a descendant (a work segment's header), so the
      // whole subtree is consulted.
      const atSkippedFallback = atSkippedIntrinsicFallback(intrinsicFallbacksPx(child), childHeight, known);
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

    // A settle is a size change, so the observer re-arms the check after the budget.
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

  // The placeholder is latched at the first render that has an estimate: a
  // running average that moved later would resize content above a viewport the
  // reader had left, and scroll anchoring would turn that into an unasked-for
  // scrollTop.
  if (placeholderHeightRef.current === null && estimatedHeightPerMessage > 0 && messageCount > 0) {
    placeholderHeightRef.current = estimatedHeightPerMessage * messageCount;
  }
  const placeholderHeight = placeholderHeightRef.current ?? ESTIMATED_ROW_HEIGHT_PX;

  const layoutState: RowLayoutState = isMounted
    ? (lazyRows === null || layoutConfirmed ? 'mounted-confirmed-layout' : 'mounted-pending-layout')
    : (measuredHeight !== null ? 'measured-placeholder' : 'unmeasured-estimate');

  // A placeholder of a real height is a measurement; a mounted row's height is
  // one only after its layout is confirmed. Everything else is an estimate.
  const measurementIsTrusted = isMounted
    ? (lazyRows === null || layoutConfirmed)
    : measuredHeight !== null;

  // A re-mounted row's wrapper keeps the last confirmed height until the real
  // layout is observed, so the child's fallback box cannot collapse it.
  const holdLastKnownHeight = isMounted
    && lazyRows !== null
    && !layoutConfirmed
    && measuredHeight !== null
    && capturedHeightIsConfirmed;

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
