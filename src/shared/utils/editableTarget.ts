//----------------- EDITABLE KEYBOARD TARGET ------------

/**
 * True when an event target owns keyboard input — a text field, a contenteditable host, or a
 * select. A global key handler must leave the key to that element instead of acting on it.
 * Shared by the cockpit page's arrow/Enter handling and its push-to-talk Space trigger, which
 * previously carried byte-identical private copies of this predicate.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * True when an event target is, or sits inside, an element matching `containerSelector`.
 *
 * The cockpit column needs the opposite reading from {@link isEditableTarget}: it must stay
 * out of the keys of a whole REGION (the session area, where the transcript scrolls natively),
 * not only of text fields. The region owns its keys whether the press lands on its focusable
 * scroller or on a button inside it, so the test is `closest`, not equality.
 */
export function isWithinTarget(
  target: EventTarget | null,
  containerSelector: string,
): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) {
    return false;
  }
  return target.closest(containerSelector) !== null;
}

// ---------------------------
