import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { ScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import { resolveTranscriptSemanticAnchor } from '@/modules/chat-session/scroll/transcriptSemanticAnchor';
import type { TranscriptSemanticAnchor } from '@/modules/chat-session/scroll/transcriptSemanticAnchor';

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
  /** Called once when the anchored row stays out of the DOM past the bounded wait. */
  onUnresolved?: (residual: UnresolvedAnchorResidual) => void;
};

/**
 * The bounded outcome of a restore whose anchored row never rendered.
 *
 * A restore that cannot find its row is not a successful restore: the reading
 * position is missing, and the only honest report is the identity that was
 * asked for plus how long the bounded wait lasted. Kept structural (no DOM
 * node, no scroll offsets) so it can be recorded on the pane and read in a
 * real browser without becoming a second source of product state.
 */
export type UnresolvedAnchorResidual = {
  kind: TranscriptSemanticAnchor['kind'];
  identity: string;
  framesWaited: number;
};

const HOLD_FRAME_LIMIT = 40;
const HOLD_FUTILE_LIMIT = 3;

/**
 * How many animation frames a restore waits for an anchor that has left the
 * DOM (a data commit in flight, a lazy row remounting) before it reports an
 * unresolved residual. Bounded on purpose: an anchor that never renders is a
 * missing reading position, not a restore that may hold the pane forever.
 */
export const UNRESOLVED_ANCHOR_WAIT_FRAMES = 8;

type AnchorPlacement = { element: HTMLElement; drift: number };

/** Resolve the anchor in the live pane and measure its pane-relative drift. */
function measureAnchor(pane: HTMLElement, anchor: TranscriptSemanticAnchor): AnchorPlacement | null {
  const resolved = resolveTranscriptSemanticAnchor(pane, anchor);
  if (resolved.status !== 'resolved') return null;
  const paneTop = pane.getBoundingClientRect().top;
  const currentOffset = resolved.element.getBoundingClientRect().top - paneTop;
  return { element: resolved.element, drift: currentOffset - anchor.offset };
}

/** The laid-out geometry a hold waits to see unchanged before it hands the pane back. */
function anchorGeometry(pane: HTMLElement, element: HTMLElement): string {
  const contentHeight = pane.querySelector('[data-transcript-content]')?.getBoundingClientRect().height ?? 0;
  return `${pane.scrollHeight}:${pane.clientHeight}:${contentHeight}:${element.getBoundingClientRect().height}`;
}

/** Restore and hold a semantic row/header at its captured pane-relative offset. */
export function placeRestoreAndHold(args: RestorePlacementArgs): void {
  const {
    pending, containerRef, writeScrollTop, preserveScrollRange,
    inputSequence, isOperationCurrent, onSettled, onUnresolved,
  } = args;
  const anchor = pending.semanticAnchor;
  if (!anchor || inputSequence() !== pending.capturedInputSequence || !isOperationCurrent()) {
    onSettled();
    return;
  }

  const startedInputSequence = inputSequence();
  let stableFrames = 0;
  let previousGeometry = '';
  let futileFrames = 0;
  let frame = 0;
  let unresolvedFrames = 0;
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    onSettled();
  };
  /** A newer gesture or a superseding operation is a takeover, not a missing anchor. */
  const isStale = () => inputSequence() !== startedInputSequence || !isOperationCurrent();

  const reportUnresolved = () => {
    onUnresolved?.({ kind: anchor.kind, identity: anchor.identity, framesWaited: unresolvedFrames });
    finish();
  };

  const tick = () => {
    if (settled) return;
    if (isStale()) {
      finish();
      return;
    }
    const current = containerRef.current;
    if (!current) {
      finish();
      return;
    }
    const placement = measureAnchor(current, anchor);
    if (!placement) {
      // The row is not in the DOM on this commit — a lazy remount, a window
      // swap, a row list replaced by the page that is still landing. Wait a
      // bounded number of commits for it rather than calling the position lost.
      unresolvedFrames += 1;
      if (unresolvedFrames >= UNRESOLVED_ANCHOR_WAIT_FRAMES) {
        reportUnresolved();
        return;
      }
      requestAnimationFrame(tick);
      return;
    }
    unresolvedFrames = 0;

    const before = current.scrollTop;
    if (Math.abs(placement.drift) > 0.5) {
      const requestedTop = current.scrollTop + placement.drift;
      preserveScrollRange?.(current, requestedTop);
      writeScrollTop(current, requestedTop);
      futileFrames = current.scrollTop === before ? futileFrames + 1 : 0;
    } else {
      futileFrames = 0;
    }

    const geometry = anchorGeometry(current, placement.element);
    stableFrames = geometry === previousGeometry && Math.abs(placement.drift) <= 1
      ? stableFrames + 1
      : 0;
    previousGeometry = geometry;
    frame += 1;
    if (stableFrames < 3 && futileFrames < HOLD_FUTILE_LIMIT && frame < HOLD_FRAME_LIMIT) {
      requestAnimationFrame(tick);
    } else {
      finish();
    }
  };
  tick();
}

export type ReactivationRestoreArgs = {
  containerRef: MutableRef<HTMLDivElement | null>;
  anchor: TranscriptSemanticAnchor;
  writeScrollTop: (container: HTMLElement, next: number) => void;
  preserveScrollRange?: (container: HTMLElement, requestedTop: number) => void;
  /** A newer trusted input owns the pane from then on; the reactivation yields to it. */
  inputSequence: () => number;
  onUnresolved?: (residual: UnresolvedAnchorResidual) => void;
};

/**
 * Restore the reading anchor captured when the tab was hidden.
 *
 * Hidden-tab geometry can change with no `scroll` report — images finish
 * loading, rows re-measure — so the browser's raw offset is no longer the
 * reader's row. Re-activation is a finite app-owned correction: the captured
 * identity is resolved once and held for a few stable frames, and any trusted
 * input that arrives first takes the pane back immediately. An anchor that
 * never returns is reported as a bounded residual.
 */
export function restoreReadingAnchorBounded(args: ReactivationRestoreArgs): void {
  const { containerRef, anchor, writeScrollTop, preserveScrollRange, inputSequence, onUnresolved } = args;
  const startedInputSequence = inputSequence();
  let stableFrames = 0;
  let previousGeometry = '';
  let frame = 0;
  let unresolvedFrames = 0;

  const tick = () => {
    if (inputSequence() !== startedInputSequence) return;
    const pane = containerRef.current;
    if (!pane) return;
    const placement = measureAnchor(pane, anchor);
    if (!placement) {
      unresolvedFrames += 1;
      if (unresolvedFrames >= UNRESOLVED_ANCHOR_WAIT_FRAMES) {
        onUnresolved?.({ kind: anchor.kind, identity: anchor.identity, framesWaited: unresolvedFrames });
        return;
      }
      requestAnimationFrame(tick);
      return;
    }
    unresolvedFrames = 0;

    if (Math.abs(placement.drift) > 0.5) {
      const requestedTop = pane.scrollTop + placement.drift;
      preserveScrollRange?.(pane, requestedTop);
      writeScrollTop(pane, requestedTop);
    }

    const geometry = anchorGeometry(pane, placement.element);
    stableFrames = geometry === previousGeometry && Math.abs(placement.drift) <= 1
      ? stableFrames + 1
      : 0;
    previousGeometry = geometry;
    frame += 1;
    if (stableFrames < 3 && frame < HOLD_FRAME_LIMIT) requestAnimationFrame(tick);
  };
  tick();
}
