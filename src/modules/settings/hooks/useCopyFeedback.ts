import { useCallback, useEffect, useRef, useState } from 'react';

import { copyTextToClipboard } from '@/shared/utils';

/** How long a copy button shows its "copied" tick before resetting. */
export const COPIED_TICK_MS = 2000;

export type CopyFeedback = {
  /** True for COPIED_TICK_MS after a copy; reset by a timer. */
  copied: boolean;
  /** Write `text` to the clipboard and start the tick; failures are logged against `label`. */
  copy: (text: string) => Promise<void>;
};

/**
 * The copy-button feedback shared by the settings cards that reveal a one-time value:
 * write the text, show the tick for two seconds, then reset it. `label` names the
 * copied value in the failure log so each call site stays distinguishable.
 */
export function useCopyFeedback(label: string): CopyFeedback {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number | null>(null);

  const clearResetTimer = useCallback(() => {
    if (resetTimer.current !== null) {
      window.clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
  }, []);

  // A card can unmount while its tick is still showing; drop the pending reset with it.
  useEffect(() => () => clearResetTimer(), [clearResetTimer]);

  const copy = useCallback(
    async (text: string) => {
      try {
        await copyTextToClipboard(text);
        setCopied(true);
        // A second copy restarts the two-second window instead of letting the first
        // timer clear the tick early.
        clearResetTimer();
        resetTimer.current = window.setTimeout(() => {
          resetTimer.current = null;
          setCopied(false);
        }, COPIED_TICK_MS);
      } catch (error) {
        console.error(`Failed to copy ${label}:`, error);
      }
    },
    [clearResetTimer, label],
  );

  return { copied, copy };
}
