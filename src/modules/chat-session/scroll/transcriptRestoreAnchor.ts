import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { ScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import { resolveTranscriptSemanticAnchor } from '@/modules/chat-session/scroll/transcriptSemanticAnchor';

export type RestorePlacementArgs = {
  pending: ScrollRestoreState;
  container: HTMLDivElement;
  containerRef: MutableRef<HTMLDivElement | null>;
  writeScrollTop: (container: HTMLElement, next: number) => void;
  preserveScrollRange?: (container: HTMLElement, requestedTop: number) => void;
  /** The reader's monotone input sequence, read live for stale-operation checks. */
  inputSequence: () => number;
  /** Revalidates the exact operation generation captured before the request. */
  isOperationCurrent: () => boolean;
  /** Releases this restore into the stable-anchor owner only if it is still current. */
  onSettled: () => void;
};

const HOLD_FRAME_LIMIT = 40;
const HOLD_FUTILE_LIMIT = 3;

/** Restore and hold a semantic row/header at its captured pane-relative offset. */
export function placeRestoreAndHold(args: RestorePlacementArgs): void {
  const { pending, container, containerRef, writeScrollTop, preserveScrollRange, inputSequence, isOperationCurrent, onSettled } = args;
  const anchor = pending.semanticAnchor;
  if (!anchor || inputSequence() !== pending.capturedInputSequence || !isOperationCurrent()) {
    onSettled();
    return;
  }

  const startedInputSequence = inputSequence();
  const placeCurrent = (): { element: HTMLElement; drift: number } | null => {
    const pane = containerRef.current;
    if (!pane) return null;
    const resolved = resolveTranscriptSemanticAnchor(pane, anchor);
    if (resolved.status !== 'resolved') return null;
    const paneTop = pane.getBoundingClientRect().top;
    const currentOffset = resolved.element.getBoundingClientRect().top - paneTop;
    return { element: resolved.element, drift: currentOffset - anchor.offset };
  };

  const initial = placeCurrent();
  if (!initial || inputSequence() !== startedInputSequence || !isOperationCurrent()) {
    onSettled();
    return;
  }
  if (Math.abs(initial.drift) > 0.5) {
    const requestedTop = container.scrollTop + initial.drift;
    preserveScrollRange?.(container, requestedTop);
    writeScrollTop(container, requestedTop);
  }

  let stableFrames = 0;
  let previousGeometry = '';
  let futileFrames = 0;
  let frame = 0;
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    onSettled();
  };
  const holdAnchor = () => {
    const current = containerRef.current;
    if (!current || inputSequence() !== startedInputSequence || !isOperationCurrent()) {
      finish();
      return;
    }
    const placement = placeCurrent();
    if (!placement) {
      finish();
      return;
    }

    const before = current.scrollTop;
    if (Math.abs(placement.drift) > 0.5) {
      const requestedTop = current.scrollTop + placement.drift;
      preserveScrollRange?.(current, requestedTop);
      writeScrollTop(current, requestedTop);
      futileFrames = current.scrollTop === before ? futileFrames + 1 : 0;
    } else {
      futileFrames = 0;
    }

    const contentHeight = current.querySelector('[data-transcript-content]')?.getBoundingClientRect().height ?? 0;
    const geometry = `${current.scrollHeight}:${current.clientHeight}:${contentHeight}:${placement.element.getBoundingClientRect().height}`;
    stableFrames = geometry === previousGeometry && Math.abs(placement.drift) <= 1
      ? stableFrames + 1
      : 0;
    previousGeometry = geometry;
    frame += 1;
    if (stableFrames < 3 && futileFrames < HOLD_FUTILE_LIMIT && frame < HOLD_FRAME_LIMIT) {
      requestAnimationFrame(holdAnchor);
    } else {
      finish();
    }
  };
  requestAnimationFrame(holdAnchor);
}
