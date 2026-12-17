/**
 * Intrinsic-size geometry for a lazily mounted transcript row.
 *
 * `content-visibility: auto` can lay a freshly mounted subtree out at its
 * `contain-intrinsic-size` fallback for a frame, so that box is not a
 * measurement. The fallback can sit on a descendant (a work segment's
 * `.chat-message` header) rather than on the row's own wrapper, so the checks
 * below walk the whole subtree.
 */

/** Frame budget before a pending row stops polling; a later resize re-arms it. */
export const PENDING_LAYOUT_MAX_FRAMES = 240;

type VisibilityCheck = (options?: { contentVisibilityAuto?: boolean }) => boolean;

/** Chromium's own report of whether a `content-visibility` subtree is still skipped. */
export function subtreeLayoutIsReady(child: HTMLElement): boolean {
  const check = (child as HTMLElement & { checkVisibility?: VisibilityCheck }).checkVisibility;
  if (typeof check !== 'function') return true;
  try {
    return check.call(child, { contentVisibilityAuto: true }) !== false;
  } catch {
    return true;
  }
}

/** `requestAnimationFrame`, with a timer fallback for environments that lack it. */
export function scheduleFrame(callback: () => void): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
  return setTimeout(callback, 16) as unknown as number;
}

export function cancelScheduledFrame(handle: number): void {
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
export function intrinsicFallbacksPx(root: HTMLElement): number[] {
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
export function atSkippedIntrinsicFallback(fallbacks: readonly number[], height: number, knownHeight: number | null): boolean {
  return fallbacks.some(
    (fallback) => Math.abs(height - fallback) <= 1 && (knownHeight === null || Math.abs(knownHeight - fallback) > 1),
  );
}
