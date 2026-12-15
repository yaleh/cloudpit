import { useEffect } from 'react';
import type { MutableRefObject, RefObject } from 'react';

import type { LazyRowObserver } from '@/modules/chat-transcript';
import {
  PENDING_LAYOUT_MAX_FRAMES,
  atSkippedIntrinsicFallback,
  cancelScheduledFrame,
  intrinsicFallbacksPx,
  scheduleFrame,
  subtreeLayoutIsReady,
} from '@/modules/chat/transcript/lazyRowIntrinsicGeometry';

/** The row state and setters the layout effect publishes into. */
export type LazyRowLayoutLatchArgs = {
  /** The row's wrapper element. */
  elementRef: RefObject<HTMLDivElement | null>;
  /** Whether the row's real content is mounted (the row is near the viewport). */
  isMounted: boolean;
  /** The shared observer; `null` is the always-mounted no-observer fallback. */
  lazyRows: LazyRowObserver | null;
  /** The last height the row's real layout was observed at. */
  measuredHeightRef: MutableRefObject<number | null>;
  /** Whether the currently mounted subtree's real layout has been observed. */
  layoutConfirmedRef: MutableRefObject<boolean>;
  setMeasuredHeight: (height: number) => void;
  setLayoutConfirmed: (confirmed: boolean) => void;
  setCapturedHeightIsConfirmed: (confirmed: boolean) => void;
};

/**
 * Confirms a mounted row's real layout, then keeps its measured height latched
 * on the subtree's live geometry.
 *
 * Mounting and measuring are separate facts: `content-visibility: auto` can lay
 * a freshly mounted subtree out at its `contain-intrinsic-size` fallback for a
 * frame. The observer therefore outlives the confirmation — while pending it
 * re-arms the layout check after the frame budget, and once confirmed it keeps
 * the latch on the subtree's current real height, so a later unmount stands its
 * placeholder in at the real height instead of jumping.
 */
export function useLazyRowLayoutLatch({
  elementRef,
  isMounted,
  lazyRows,
  measuredHeightRef,
  layoutConfirmedRef,
  setMeasuredHeight,
  setLayoutConfirmed,
  setCapturedHeightIsConfirmed,
}: LazyRowLayoutLatchArgs): void {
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
  }, [
    elementRef,
    isMounted,
    lazyRows,
    measuredHeightRef,
    layoutConfirmedRef,
    setMeasuredHeight,
    setLayoutConfirmed,
    setCapturedHeightIsConfirmed,
  ]);
}
