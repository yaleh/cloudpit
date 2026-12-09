import { useEffect } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { TFunction } from 'i18next';

import { isEditableTarget } from '@/shared/utils';
import type { CockpitPendingSend, QuayFocusableObject } from '@/shared/types';
import type { CockpitHubConnection } from '@/modules/cockpit/hooks/useCockpitHub';
import type { CockpitView } from '@/modules/cockpit/contract/cockpitView';
import type { CockpitEcho } from '@/modules/cockpit/workspace/hooks/useCockpitEcho';

export type CockpitKeyboardInput = {
  t: TFunction;
  hub: CockpitHubConnection;
  pendingSend: CockpitPendingSend | null;
  view: CockpitView;
  focusables: QuayFocusableObject[];
  focusObject: QuayFocusableObject | null;
  wallPreviewUri: string | null;
  intentInputRef: RefObject<HTMLTextAreaElement | null>;
  openWallEntry: (uri: string) => void;
  closeWallPreview: () => void;
  confirmSend: () => void;
  cancelSend: () => void;
  recordPendingTiming: (source: 'url' | 'intent' | 'pointer' | 'key', input: string) => void;
  setEcho: Dispatch<SetStateAction<CockpitEcho | null>>;
};

/**
 * The cockpit's window keyboard.
 *
 * A confirmation owns Enter and Backspace wherever focus is; the text input owns every key
 * while it has focus. Arrows and Enter/Backspace send hub events — the page never moves focus
 * locally, that is what makes two displays agree by construction.
 */
export function useCockpitKeyboard({
  t,
  hub,
  pendingSend,
  view,
  focusables,
  focusObject,
  wallPreviewUri,
  intentInputRef,
  openWallEntry,
  closeWallPreview,
  confirmSend,
  cancelSend,
  recordPendingTiming,
  setEcho,
}: CockpitKeyboardInput): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // A confirmation owns Enter and Backspace wherever focus is: Enter sends the card,
      // Backspace abandons it.
      if (pendingSend !== null) {
        if (event.key === 'Enter') {
          event.preventDefault();
          confirmSend();
          return;
        }
        if (event.key === 'Backspace') {
          event.preventDefault();
          cancelSend();
          return;
        }
      }

      // The cockpit's text input owns every key while it has focus (arrows and Enter included).
      if (isEditableTarget(event.target)) {
        return;
      }

      // Ordinal addressing: a digit key focuses the declared object carrying that number. The
      // fleet mints its numbers for REGISTERED projects only, so a digit with no declared ordinal
      // names an unnumbered project — a real refusal, echoed with the reason instead of swallowed.
      if (/^[1-9]$/.test(event.key) && view.type === 'fleet') {
        event.preventDefault();
        const ordinal = Number(event.key);
        const target = focusables.find((object) => object.display.ordinal === ordinal);
        if (target !== undefined) {
          hub.dispatch({ type: 'focus', uri: target.uri });
        } else {
          setEcho({
            kind: 'refused',
            text: t('cockpit.ordinalUnavailable', { n: event.key }),
            reason: t('cockpit.ordinalsRegisteredOnly'),
            next: t('cockpit.ordinalUnavailableNext'),
          });
        }
        return;
      }

      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault();
          hub.dispatch({ type: 'move', direction: 'down' });
          break;
        case 'ArrowUp':
          event.preventDefault();
          hub.dispatch({ type: 'move', direction: 'up' });
          break;
        case 'ArrowRight':
          event.preventDefault();
          hub.dispatch({ type: 'move', direction: 'right' });
          break;
        case 'ArrowLeft':
          event.preventDefault();
          hub.dispatch({ type: 'move', direction: 'left' });
          break;
        case 'Enter':
          event.preventDefault();
          // On the wall, Enter opens the focused object's in-place preview. The hub's zoom is
          // a BOARD gesture (`quay://…/board`); an observation URI is not a board address, so
          // the wall's preview is the page's own transition rather than a stated no-op.
          if (view.type === 'wall' && focusObject !== null) {
            openWallEntry(focusObject.uri);
            break;
          }
          recordPendingTiming('key', 'Enter');
          hub.dispatch({ type: 'zoom', direction: 'in' });
          break;
        case 'Backspace':
          event.preventDefault();
          // A preview is the innermost stage: Backspace closes it before it pops the view.
          if (wallPreviewUri !== null) {
            closeWallPreview();
            break;
          }
          recordPendingTiming('key', 'Backspace');
          hub.dispatch({ type: 'back' });
          break;
        case '/':
          // `/` enters the composer. The box deliberately does not take focus on load: an
          // auto-focused textarea swallows the first arrow press, so the stage owns the
          // keyboard until the person asks for the box.
          event.preventDefault();
          intentInputRef.current?.focus();
          break;
        default:
          // Escape is deliberately NOT handled: it aborts a running session turn elsewhere in
          // the app, and the cockpit's "back" is Backspace for exactly that reason.
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    cancelSend,
    closeWallPreview,
    confirmSend,
    focusObject,
    focusables,
    hub,
    intentInputRef,
    openWallEntry,
    pendingSend,
    recordPendingTiming,
    setEcho,
    t,
    view.type,
    wallPreviewUri,
  ]);
}
