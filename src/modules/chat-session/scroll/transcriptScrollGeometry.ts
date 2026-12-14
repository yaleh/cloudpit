import { captureTranscriptSemanticAnchor } from '@/modules/chat-session/scroll/transcriptSemanticAnchor';
import type { TranscriptSemanticAnchor } from '@/modules/chat-session/scroll/transcriptSemanticAnchor';
import type { TranscriptViewportAuthorization } from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';

/**
 * The transcript viewport's constants and its one pure DOM read.
 *
 * Kept apart from `useTranscriptScrollController` because they are the
 * contract-shaped half of the viewport: numbers that encode the behaviours the
 * controller implements, and the reading position an older-page restore
 * replays. The controller remains the only writer.
 */

/** How long a jump waits for the widened window to commit before giving up. */
export const SEARCH_SCROLL_BUDGET_MS = 3_000;

/**
 * How far above the bottom the viewport may sit and still count as being at the
 * bottom for the content-growth follow.
 *
 * Far tighter than the 50px "near bottom" band on purpose: that one decides
 * whether a *new row* may pull the view down; this one decides whether content
 * that grew in place is followed, and the 1–50px band is exactly the drift a
 * wheel creates — following it there is the "it dragged me back" failure. It is
 * also the bound a gesture's *direction* is read with.
 */
export const TRANSCRIPT_FOLLOW_TOLERANCE_PX = 1;

/** The band a report has to land inside for a downward move to count as returning. */
export const NEAR_BOTTOM_PX = 50;

/**
 * How long a real input event keeps the transcript's `scroll` events
 * attributable to the user. Input does not move the viewport; the browser moves
 * it and reports the move later, so every scroll inside the window re-arms it and
 * a scroll that arrives outside it is one the browser made on its own.
 */
export const USER_SCROLL_GESTURE_QUIET_MS = 200;

/**
 * The keys a browser scrolls a scroller with. Counted as intent because pressing
 * one is the user asking to move the viewport, even though the movement itself is
 * the browser's.
 *
 * Arrays rather than `Set`s: the architecture ratchet treats a module-level
 * `new Set(...)` as mutable state.
 */
export const SCROLL_INTENT_KEYS: readonly string[] = [
  'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar',
];

/**
 * The up half — the keys a browser moves a scroller's viewport up with. Only an
 * up key detaches at the press: a key towards the bottom ends at the bottom,
 * where the `scroll` it raises is read as the user returning, while an up key
 * takes the viewport somewhere no later signal will confirm. `Home` belongs
 * here and `End` does not: the follow is a claim about one end.
 */
export const SCROLL_UP_INTENT_KEYS: readonly string[] = ['ArrowUp', 'PageUp', 'Home'];

/** The semantic reading anchor an older-page operation must preserve. */
export type ScrollRestoreState = {
  semanticAnchor: TranscriptSemanticAnchor | null;
  capturedInputSequence: number;
  operationAuthorization?: TranscriptViewportAuthorization;
};

/** Captures the first permanent semantic row wrapper at the pane's visible top. */
export function captureScrollRestoreState(container: HTMLDivElement, inputSequence = 0): ScrollRestoreState {
  return {
    semanticAnchor: captureTranscriptSemanticAnchor(container),
    capturedInputSequence: inputSequence,
  };
}
