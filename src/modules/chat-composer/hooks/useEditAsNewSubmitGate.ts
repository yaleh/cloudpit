import { useCallback, useEffect, useRef } from 'react';

/** The already-sent message whose text the composer is holding as a NEW message. */
export type EditAsNewSource = { content: string };

/** Clears the pending as-new copy; the composer passes its `useState` setter. */
export type SetEditAsNewSource = (source: EditAsNewSource | null) => void;

/**
 * The one-shot send permission behind the as-new fallback banner.
 *
 * The fallback loads an already-sent message back into the composer, and the
 * only thing that may send it is the banner's own "Send as new message"
 * confirm. Every other route into the submit path — Enter, the composer form,
 * the dock send, a dictation commit, a queued draft — is an ordinary submit,
 * and an ordinary submit while the banner is up is exactly the accident this
 * gate closes: the person pressed send intending a replacement and the frame
 * appended a second turn.
 *
 * The banner describes a row of ONE conversation. Moving to another scope —
 * another session, or a new chat's project draft — retires it, so a send in the
 * new scope is never held behind a confirmation about text from somewhere else.
 * The draft text itself is swapped by the scope machine; only this posture has
 * to be dropped here.
 */
export function useEditAsNewSubmitGate(
  source: EditAsNewSource | null,
  setSource: SetEditAsNewSource,
  draftScope: string | null,
) {
  const confirmedRef = useRef(false);
  const scopeRef = useRef(draftScope);

  useEffect(() => {
    if (scopeRef.current === draftScope) {
      return;
    }
    scopeRef.current = draftScope;
    confirmedRef.current = false;
    setSource(null);
  }, [draftScope, setSource]);

  /**
   * Begins one submit: consumes the confirmation and reports whether the send
   * may proceed. Refusing does not clear the banner, so the person can confirm
   * again; the one-shot flag never survives into a later ordinary submit.
   */
  const beginSubmit = useCallback(() => {
    const confirmed = confirmedRef.current;
    confirmedRef.current = false;
    return source === null || confirmed;
  }, [source]);

  /** Marks the next submit as the banner's explicit confirmation. */
  const confirmSend = useCallback(() => {
    if (source !== null) {
      confirmedRef.current = true;
    }
  }, [source]);

  return { beginSubmit, confirmSend };
}
