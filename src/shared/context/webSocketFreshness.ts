/**
 * The announced application-heartbeat freshness window as one timer.
 *
 * A transport that dies while the page is backgrounded or the device changes
 * networks does not fire `onclose`: the socket keeps reporting READY and the
 * browser WebSocket error carries no handshake status. The server announces the
 * window it beats within (`unreachableAfterMs` on the `chat_subscribed` hello),
 * so a socket that delivers no frame for that long is provably half-open. This
 * watchdog is the only reader of that fact; it owns exactly one timer and a
 * delivered frame re-arms it.
 */

export type FreshnessWatchdog = {
  /** Records one delivered frame; `announcedMs` re-arms only when the server announced a window. */
  noteFrame(announcedMs: number | null): void;
  /** True while the last announced window has not elapsed (or none was announced). */
  isFresh(): boolean;
  /** Drops the timer without judging the socket (close/teardown). */
  reset(): void;
};

export function createFreshnessWatchdog(options: {
  /** Runs once when the window elapses with no delivered frame. */
  onExpired: () => void;
  now?: () => number;
  /** Test seam; the page uses the global timers. */
  setTimer?: (handler: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}): FreshnessWatchdog {
  // Read `Date.now` through the global at call time (not captured once) so a
  // fake-timer clock substituted after construction still drives this watchdog.
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((handler, ms) => setTimeout(handler, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));

  let lastFrameAt = now();
  let staleAfterMs: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const arm = () => {
    clear();
    const window = staleAfterMs;
    if (window === null) return;
    timer = setTimer(() => {
      timer = null;
      if (now() - lastFrameAt >= window) {
        options.onExpired();
      } else {
        arm();
      }
    }, Math.max(0, window - (now() - lastFrameAt)));
  };

  return {
    noteFrame(announcedMs) {
      lastFrameAt = now();
      if (typeof announcedMs === 'number' && announcedMs > 0) {
        staleAfterMs = announcedMs;
      }
      arm();
    },
    isFresh() {
      return staleAfterMs === null || now() - lastFrameAt < staleAfterMs;
    },
    // A closed/replaced socket forgets the window it announced: the replacement
    // has not spoken for itself until its own subscribe hello arrives.
    reset() {
      clear();
      staleAfterMs = null;
      lastFrameAt = now();
    },
  };
}
