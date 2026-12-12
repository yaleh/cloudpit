import { useEffect } from 'react';

/**
 * Clears a transient status value a fixed delay after it becomes non-null.
 *
 * Several controllers show a short-lived "saved"/"error" badge and then drop it
 * on a timer. Written by hand, each one repeats the same three decisions: skip
 * while the value is null, schedule the clear, and cancel the pending timer when
 * the effect is torn down (or the value changes first). This is the one
 * implementation of that effect; the delay stays a per-caller argument because
 * it is presentation policy, not shared behavior.
 *
 * `setValue` is expected to be a `useState` setter (a stable reference), so the
 * timer is restarted only when the value itself changes or the delay changes.
 */
export function useAutoClear<T>(
  value: T | null,
  setValue: (next: T | null) => void,
  delayMs: number,
): void {
  useEffect(() => {
    if (value === null) {
      return;
    }

    const timer = window.setTimeout(() => setValue(null), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, setValue, delayMs]);
}
