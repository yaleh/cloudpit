import { TRANSCRIPT_FOLLOW_TOLERANCE_PX } from '@/modules/chat-session/scroll/transcriptScrollGeometry';
import type {
  TranscriptViewportAnchor,
  TranscriptViewportOperation,
} from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';

/**
 * The native-first policy the transcript viewport controller applies.
 *
 * The controller decides *who* owns the pane; this module says what an owner
 * kind means and how the pane's inline anchoring policy is flipped. Keeping it
 * here leaves the controller's body the single scroll writer and keeps these
 * small predicates testable on their own.
 */

/** How long after a placement its reports still read as that placement settling, not as input. */
export const PROGRAMMATIC_PLACEMENT_SETTLE_MS = 200;

/**
 * The operation kinds whose settled owner keeps the app correcting the semantic
 * anchor on every layout change.
 *
 * Everything else is native: a plain gesture (`user-scroll`), the explicit idle
 * mode (`native`), and the transient operations that have their own writer
 * (`session-open`, `jump`, `bottom`) never reach the correction paths. This is
 * the native-first boundary — ordinary reading and ordinary row re-measurement
 * are the browser's, and only an operation that deliberately selected a new
 * position owns the pane.
 */
const APP_OWNED_MAINTENANCE_KINDS = ['stable-anchor', 'prefetch', 'explicit-page', 'load-all', 'restore'] as const;

/** The operations that hand the pane back to native anchoring once their placement settles. */
const TRANSIENT_OPERATION_KINDS = ['prefetch', 'explicit-page', 'load-all', 'restore'] as const;

/** The scroll container's laid-out geometry, as of one resize. */
export type TranscriptGeometry = {
  scrollHeight: number;
  clientHeight: number;
};

/**
 * The anchor a settled follow owns the viewport with when it is at the tail.
 *
 * `tail` is a position the viewport can keep by writing the bottom; a concrete
 * `message` anchor keeps a row where it was, which is the right thing for a
 * reader holding a reading position and the wrong thing for one at the bottom
 * (a growing last row would leave the pane behind). Settling an attached pane
 * that sits at its bottom to this anchor is what lets growth be followed at all.
 */
export const TAIL_VIEWPORT_ANCHOR: TranscriptViewportAnchor = { identity: 'tail', kind: 'tail', offset: 0 };

/** Whether the pane currently rests on its own bottom, for a reader who has not left it. */
export function isPanePinnedToTail(pane: HTMLElement, detached: boolean): boolean {
  if (detached) return false;
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight <= TRANSCRIPT_FOLLOW_TOLERANCE_PX;
}

/**
 * Whether the settled owner holds the tail rather than a concrete row.
 *
 * `bootstrap-unresolved` is the anchor an older settle left behind; it is read
 * as the tail too, so a viewport settled by that path is followed rather than
 * left inert forever.
 */
export function isTailAnchoredOwner(owner: TranscriptViewportOperation | null): boolean {
  return owner?.kind === 'stable-anchor'
    && (!owner.anchor || owner.anchor.kind === 'tail' || owner.anchor.kind === 'bootstrap-unresolved');
}

/** Adds temporary scroll range only when the preserved anchor lies beyond the pane's current clamp. */
export function preserveSemanticAnchorScrollRange(pane: HTMLElement, requestedTop: number): void {
  const content = pane.querySelector<HTMLElement>('[data-transcript-content]');
  if (!content) return;
  const dataset = content.dataset as DOMStringMap & {
    transcriptAnchorExtraPaddingBottom?: string;
  };
  const currentExtra = Number(dataset.transcriptAnchorExtraPaddingBottom ?? 0);
  const unadjustedMax = Math.max(0, pane.scrollHeight - pane.clientHeight - currentExtra);
  const nextExtra = Math.max(0, requestedTop - unadjustedMax);
  if (Math.abs(nextExtra - currentExtra) < 0.5) return;

  if (nextExtra > 0) {
    content.style.setProperty('--transcript-anchor-scroll-range', `${nextExtra}px`);
    dataset.transcriptAnchorExtraPaddingBottom = String(nextExtra);
  } else {
    content.style.removeProperty('--transcript-anchor-scroll-range');
    delete dataset.transcriptAnchorExtraPaddingBottom;
  }
}

export function clearSemanticAnchorScrollRange(pane: HTMLElement | null): void {
  const content = pane?.querySelector<HTMLElement>('[data-transcript-content]');
  if (!content) return;
  const dataset = content.dataset as DOMStringMap & {
    transcriptAnchorExtraPaddingBottom?: string;
  };
  if (dataset.transcriptAnchorExtraPaddingBottom !== undefined) {
    content.style.removeProperty('--transcript-anchor-scroll-range');
    delete dataset.transcriptAnchorExtraPaddingBottom;
  }
}

export function useJavaScriptAnchorCorrection(pane: HTMLElement): void {
  if (pane.dataset.transcriptAnchorOverflowValue === undefined) {
    pane.dataset.transcriptAnchorOverflowValue = pane.style.overflowAnchor;
  }
  pane.style.overflowAnchor = 'none';
}

export function restoreNativeAnchorCorrection(pane: HTMLElement | null): void {
  if (!pane || pane.dataset.transcriptAnchorOverflowValue === undefined) return;
  pane.style.overflowAnchor = pane.dataset.transcriptAnchorOverflowValue;
  delete pane.dataset.transcriptAnchorOverflowValue;
}

export function isAppOwnedMaintenanceKind(kind: TranscriptViewportOperation['kind']): boolean {
  return (APP_OWNED_MAINTENANCE_KINDS as readonly TranscriptViewportOperation['kind'][]).includes(kind);
}

export function isTransientOperationKind(kind: TranscriptViewportOperation['kind']): boolean {
  return (TRANSIENT_OPERATION_KINDS as readonly TranscriptViewportOperation['kind'][]).includes(kind);
}

/** The pane dataset key the bounded unresolved-anchor residual is published under. */
export const ANCHOR_RESIDUAL_ATTRIBUTE = 'transcriptAnchorResidual';

/**
 * Record a bounded restore outcome on the pane.
 *
 * A row that never rendered leaves no reading position to hold; publishing the
 * identity and the wait duration keeps that unresolved outcome observable (unit
 * tests and a real browser read the same attribute) instead of letting the
 * restore look like it succeeded.
 */
export function recordUnresolvedAnchorResidual(
  pane: HTMLElement | null,
  residual: { kind: string; identity: string; framesWaited: number },
): void {
  if (!pane) return;
  pane.dataset[ANCHOR_RESIDUAL_ATTRIBUTE] = JSON.stringify(residual);
}

/** Clear a previous unresolved residual when a new restore attempt takes over. */
export function clearUnresolvedAnchorResidual(pane: HTMLElement | null): void {
  if (!pane) return;
  delete pane.dataset[ANCHOR_RESIDUAL_ATTRIBUTE];
}
