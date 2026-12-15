import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import type { ChatMessage } from '@/shared/types';
import type { LazyRowObserver } from '@/modules/chat-transcript';
import {
  PENDING_LAYOUT_MAX_FRAMES,
  atSkippedIntrinsicFallback,
  cancelScheduledFrame,
  intrinsicFallbacksPx,
  scheduleFrame,
  subtreeLayoutIsReady,
} from '@/modules/chat/transcript/lazyRowIntrinsicGeometry';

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

type LazyMessageRowProps = {
  lazyRows: LazyRowObserver | null;
  /** Mirrors the row's `data-message-timestamp`, present even while unmounted. */
  timestamp: ChatMessage['timestamp'] | undefined;
  /** The server-addressable row id used by explicit jumps. */
  anchorId?: string | null;
  /** Unique projected-row viewport identity, distinct from the server jump id. */
  viewportId?: string | null;
  /** Semantic member IDs represented by a collapsed work-segment header. */
  anchorMembers?: readonly string[];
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
  viewportId,
  anchorMembers,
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

    // Capture while the content is still in the DOM. A confirmed layout is
    // always real; an unconfirmed one is real only when its height differs from
    // the estimate the wrapper is standing in at — otherwise it is that estimate
    // being recorded as a measurement, and the taller bogus height would veto
    // the real, shorter layout on re-entry.
    const element = elementRef.current;
    if (element && element.firstElementChild) {
      const height = element.offsetHeight;
      const placeholder = placeholderHeightRef.current ?? ESTIMATED_ROW_HEIGHT_PX;
      const realLayout = layoutConfirmedRef.current || Math.abs(height - placeholder) > 1;
      if (height > 0 && realLayout) {
        measuredHeightRef.current = height;
        setMeasuredHeight(height);
        setCapturedHeightIsConfirmed(true);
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
    if (!isMounted || lazyRows === null) return undefined;
    const container = elementRef.current;
    if (!container) return undefined;

    let cancelled = false;
    let frameHandle: number | null = null;
    let frames = 0;
    let resizeObserver: ResizeObserver | null = null;
    let observedChild: HTMLElement | null = null;

    const confirm = (height: number) => {
      layoutConfirmedRef.current = true;
      setLayoutConfirmed(true);
      if (height > 0) {
        measuredHeightRef.current = height;
        setMeasuredHeight(height);
        setCapturedHeightIsConfirmed(true);
      }
    };

    /**
     * Keeps the latch on the subtree's real layout once it has been confirmed.
     *
     * The row is not remounted to re-measure: a work segment collapsing or a
     * reply streaming changes the mounted subtree's height in place. Recording
     * that height is what lets a later unmount stand its placeholder in at the
     * real height instead of jumping from a stale measurement to the new one.
     */
    const recordRealLayout = (child: HTMLElement) => {
      if (!subtreeLayoutIsReady(child)) return;
      const height = child.offsetHeight;
      if (height <= 0) return;
      const known = measuredHeightRef.current;
      if (known !== null && Math.abs(height - known) <= 1) return;
      measuredHeightRef.current = height;
      setMeasuredHeight(height);
      setCapturedHeightIsConfirmed(true);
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
      const layoutReady = subtreeLayoutIsReady(child);
      const atSkippedFallback = !layoutReady
        && atSkippedIntrinsicFallback(intrinsicFallbacksPx(child), childHeight, known);
      // A visible subtree's height is real even when it is shorter than the
      // last known one: a collapsed work segment is genuinely one compact
      // header, and holding its former expanded height leaves a blank block.
      // The known-height floor only guards a subtree whose visibility is unknown.
      const ready = childHeight > 0
        && !atSkippedFallback
        && (layoutReady || known === null || childHeight >= known - 1);
      if (ready) {
        confirm(childHeight);
        return;
      }
      frames += 1;
      if (frames <= PENDING_LAYOUT_MAX_FRAMES) {
        frameHandle = scheduleFrame(attempt);
      }
    };

    // The observer outlives the confirmation: while pending it re-arms the
    // layout check after the budget, and once confirmed it keeps the latch on
    // the subtree's current real height.
    const observeChild = () => {
      if (typeof ResizeObserver === 'undefined') return;
      const child = container.firstElementChild as HTMLElement | null;
      if (!child || child === observedChild) return;
      resizeObserver?.disconnect();
      observedChild = child;
      resizeObserver = new ResizeObserver(() => {
        if (cancelled) return;
        if (!layoutConfirmedRef.current) {
          attempt();
          return;
        }
        recordRealLayout(child);
      });
      resizeObserver.observe(child);
    };

    observeChild();
    // A remount that swaps the subtree re-binds the observer to the new child
    // instead of watching a detached node.
    const mutationObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      if (cancelled) return;
      observeChild();
      if (!layoutConfirmedRef.current) attempt();
    });
    mutationObserver?.observe(container, { childList: true });

    frameHandle = scheduleFrame(attempt);
    return () => {
      cancelled = true;
      if (frameHandle !== null) cancelScheduledFrame(frameHandle);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [isMounted, lazyRows]);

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
      data-transcript-viewport-id={viewportId || undefined}
      data-transcript-anchor-members={anchorMembers && anchorMembers.length > 0 ? JSON.stringify(anchorMembers) : undefined}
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
