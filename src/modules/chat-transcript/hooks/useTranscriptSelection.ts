import { useCallback, useEffect, useRef } from 'react';

import { setTranscriptSelection } from '@/modules/chat-transcript/utils/transcript/selection/transcriptSelectionStore';

/**
 * The transcript selection that becomes the composer's quoted chip.
 *
 * A selection only counts when BOTH ends lie inside the transcript's content
 * column (`[data-transcript-content]`, the same marker the height model reads).
 * A selection in the textarea, the sidebar or a modal is therefore invisible here,
 * which is what keeps "select text to quote" from firing while someone edits their
 * own draft.
 *
 * A non-empty selection is recorded after it has held still for
 * {@link SELECTION_SETTLE_MS}: dragging across a long answer emits a stream of
 * `selectionchange` events, and each would otherwise re-render the strip. Outside a
 * pointer gesture, a collapsed or out-of-transcript selection clears the state at
 * once — there is no cost to reacting to it, and a stale chip must disappear the
 * moment the highlight does. Repeated events that produce the same text do not
 * update state at all.
 *
 * A pointer gesture that starts in the transcript holds the chip completely still
 * until it ends. The quoted chip can make the composer one line taller, which
 * shrinks the transcript and moves the text under a cursor that has not moved: the
 * browser then recomputes the selection endpoints and the passage the user dragged
 * out changes. The press itself also collapses the previous range before the new one
 * exists, so reacting to that collapse would drop the chip, move the text the user is
 * about to drag, and bring it back on release. So while the button is still down
 * (`pointerdown` inside the transcript, until `pointerup` / `pointercancel` / `blur`)
 * nothing is committed in either direction — neither a live selection nor its
 * disappearance. The release itself is the settle: it reads the selection once, so
 * the chip either updates to the new passage or (for a click, an out-of-transcript
 * selection, a too-short one) clears exactly once. The keyboard path (no
 * `pointerdown`) keeps the ordinary debounce and the immediate clear.
 *
 * Consumers: `ChatInterface` installs the listeners; the floating action and the
 * composer read the recorded passage through `useTranscriptSelectionText`, so
 * the settle itself renders neither the transcript nor the chat shell.
 */

/** A selection must start and end inside this element to count as transcript text. */
const TRANSCRIPT_SELECTOR = '[data-transcript-content]';

/** Shorter selections are a click or a drag artefact, not something worth quoting. */
const MIN_SELECTION_CHARS = 4;

/** The chip keeps the first this-many code points of a long passage. */
export const MAX_QUOTED_SELECTION_CHARS = 600;

/** How long a non-empty selection must hold still before it is recorded. */
export const SELECTION_SETTLE_MS = 200;

type UseTranscriptSelectionOptions = {
  /** Where the selection must lie. Overridable only so a criterion can shrink the region. */
  rootSelector?: string;
  /** The debounce for a non-empty selection, in milliseconds. */
  settleMs?: number;
};

export type UseTranscriptSelectionResult = {
  /** Forgets the recorded passage without touching the browser's selection. */
  clear: () => void;
};

/** The element that owns a selection endpoint, or null when it is outside the document. */
function owningElement(node: Node | null): Element | null {
  if (!node) {
    return null;
  }
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

/** Truncates by code point so a surrogate pair is never split mid-emoji. */
export function truncateQuotedSelection(text: string): string {
  const points = Array.from(text);
  return points.length <= MAX_QUOTED_SELECTION_CHARS
    ? text
    : points.slice(0, MAX_QUOTED_SELECTION_CHARS).join('');
}

export function useTranscriptSelection({
  rootSelector = TRANSCRIPT_SELECTOR,
  settleMs = SELECTION_SETTLE_MS,
}: UseTranscriptSelectionOptions = {}): UseTranscriptSelectionResult {
  // The recorded passage lives in the selection store rather than in this hook's
  // caller: a settle must not re-render the transcript that produced it. The
  // floating action and the composer subscribe to that store themselves.
  // What the last commit put in the store, so a stream of identical
  // `selectionchange` events can be dropped before the store is asked to notify.
  const committedRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True between a `pointerdown` inside the transcript and the end of that pointer
  // gesture. A live selection is not settled while it is true.
  const pointerGestureRef = useRef(false);

  const commit = useCallback((next: string | null) => {
    if (committedRef.current === next) {
      return;
    }
    committedRef.current = next;
    setTranscriptSelection(next);
  }, []);

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    commit(null);
  }, [commit]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }

    const cancelTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const readSelection = () => {
      const selection = window.getSelection?.();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        commit(null);
        return;
      }
      const anchor = owningElement(selection.anchorNode);
      const focus = owningElement(selection.focusNode);
      // Both ends must be transcript text: a selection that starts in the answer and
      // ends in the composer is not a passage anyone meant to quote.
      if (!anchor?.closest(rootSelector) || !focus?.closest(rootSelector)) {
        commit(null);
        return;
      }
      const text = selection.toString().trim();
      if (text.length < MIN_SELECTION_CHARS) {
        commit(null);
        return;
      }
      commit(truncateQuotedSelection(text));
    };

    const onSelectionChange = () => {
      // The pointer is still down inside the transcript: commit nothing, in either
      // direction. A live selection must not settle (the chip would resize the
      // composer and the browser would recompute the selection under the stationary
      // cursor), and a collapsed/short/out-of-transcript one must not clear either —
      // the press itself collapses the previous range before the new one exists, so
      // clearing here would drop the old chip and move the text the user is about to
      // drag. The release below reads the selection and settles it exactly once.
      if (pointerGestureRef.current) {
        cancelTimer();
        return;
      }
      // Outside a gesture a collapsed/empty/foreign selection has no text to settle
      // on: clear at once.
      const selection = window.getSelection?.();
      const hasLiveTranscriptSelection = Boolean(
        selection
        && selection.rangeCount > 0
        && !selection.isCollapsed
        && owningElement(selection.anchorNode)?.closest(rootSelector)
        && owningElement(selection.focusNode)?.closest(rootSelector)
        && selection.toString().trim().length >= MIN_SELECTION_CHARS,
      );
      if (!hasLiveTranscriptSelection) {
        cancelTimer();
        readSelection();
        return;
      }
      cancelTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        readSelection();
      }, settleMs);
    };

    // Capture phase: the transcript's own handlers must not be able to swallow the
    // press that starts a gesture.
    const onPointerDown = (event: PointerEvent) => {
      if (!owningElement(event.target as Node | null)?.closest(rootSelector)) {
        return;
      }
      pointerGestureRef.current = true;
      // A settle scheduled before the press must not fire mid-gesture.
      cancelTimer();
    };

    // The gesture ending IS the settle: read the selection at once, without waiting
    // out SELECTION_SETTLE_MS. `blur` covers the lost-`pointerup` case so the state
    // can never stay stuck in "gesture in progress".
    const endPointerGesture = () => {
      if (!pointerGestureRef.current) {
        return;
      }
      pointerGestureRef.current = false;
      cancelTimer();
      readSelection();
    };

    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', endPointerGesture);
    window.addEventListener('pointercancel', endPointerGesture);
    window.addEventListener('blur', endPointerGesture);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', endPointerGesture);
      window.removeEventListener('pointercancel', endPointerGesture);
      window.removeEventListener('blur', endPointerGesture);
      cancelTimer();
      // The selection owner is going away with the transcript it described.
      setTranscriptSelection(null);
    };
  }, [commit, rootSelector, settleMs]);

  return { clear };
}
