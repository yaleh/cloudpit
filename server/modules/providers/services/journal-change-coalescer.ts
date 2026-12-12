/**
 * Per-journal change coalescing for the session watcher.
 *
 * A tool-dense DSH turn appends to one `session.v4.jsonl` row by row, and every
 * append is a `change` event. Before this coalescer each event ran the whole
 * per-file synchronizer: a full re-read of the session directory plus a
 * `sessionsDb.createSession` upsert. On 2026-12-12 a single 264-row transcript
 * produced 86 `Session synchronization triggered` blocks — several per second,
 * where one write per quiet period carries the same information.
 *
 * Three rules make that safe:
 *
 *   - a debounce window (`windowMs`) merges events per path, so a burst costs
 *     one index instead of one per event;
 *   - `maxWaitMs` bounds the delay from the FIRST pending event, so a stream
 *     that never goes quiet still gets written (a pure trailing debounce would
 *     starve);
 *   - a task scheduled while its path is already indexing is kept as one
 *     trailing run rather than started concurrently, and the newest task wins.
 *
 * Nothing is dropped: a scheduled task is either merged into a later task for
 * the same path (superseded by a newer state of the same file, which is the
 * point) or RUN. The last event of a storm always produces a run, because the
 * pending entry that holds it is what the timer or the in-flight completion
 * flushes.
 *
 * The module stays dependency-free so it can be unit-tested with no database
 * and no filesystem; the caller owns the work and its error handling.
 */

export type KeyedChangeCoalescerOptions<Task> = {
  /** Quiet period after the last event for one key. */
  windowMs: number;
  /** Upper bound between the first pending event for a key and its run. */
  maxWaitMs: number;
  /** The work. Runs at most once per key at a time. */
  run: (task: Task) => void | Promise<void>;
  /** Time source; overridable so an arm can read the window arithmetic alone. */
  now?: () => number;
};

export type KeyedChangeCoalescer<Task> = {
  /** Queues `task` for `key`, replacing any task not yet run for that key. */
  schedule(key: string, task: Task): void;
  /** Runs the pending task for `key` now, if any (also the trailing flush). */
  flush(key: string): Promise<void>;
  /** Drops every pending task and timer. In-flight work still completes. */
  dispose(): void;
  pendingKeys(): string[];
  /** Readings for criteria: how many events were scheduled and how many runs happened. */
  stats(): { scheduled: number; runs: number };
};

type Pending<Task> = { task: Task; firstQueuedAt: number };

/** The production window: short enough to keep the UI's upsert prompt. */
export const JOURNAL_INDEX_DEBOUNCE_MS = 150;
/** The production cap: a continuous stream is still indexed at least this often. */
export const JOURNAL_INDEX_MAX_WAIT_MS = 1_000;

export function createKeyedChangeCoalescer<Task>(
  options: Partial<KeyedChangeCoalescerOptions<Task>> & Pick<KeyedChangeCoalescerOptions<Task>, 'run'>,
): KeyedChangeCoalescer<Task> {
  const windowMs = options.windowMs ?? JOURNAL_INDEX_DEBOUNCE_MS;
  const maxWaitMs = options.maxWaitMs ?? JOURNAL_INDEX_MAX_WAIT_MS;
  const now = options.now ?? Date.now;
  const pending = new Map<string, Pending<Task>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const inFlight = new Set<string>();
  let scheduled = 0;
  let runs = 0;

  function clearTimer(key: string): void {
    const timer = timers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(key);
    }
  }

  /** Arms (or re-arms) the key's trailing timer, bounded by the max wait. */
  function arm(key: string): void {
    const entry = pending.get(key);
    if (!entry) {
      return;
    }
    const elapsed = now() - entry.firstQueuedAt;
    const delay = Math.min(windowMs, Math.max(0, maxWaitMs - elapsed));
    clearTimer(key);
    timers.set(key, setTimeout(() => {
      void flush(key);
    }, delay));
  }

  async function flush(key: string): Promise<void> {
    clearTimer(key);

    if (inFlight.has(key)) {
      // Keep the pending task; the run that is finishing re-arms it below.
      return;
    }

    const entry = pending.get(key);
    if (!entry) {
      return;
    }
    pending.delete(key);
    inFlight.add(key);
    runs += 1;

    try {
      await options.run(entry.task);
    } catch {
      // The caller owns error reporting (the watcher wraps its work); a thrown
      // run must not become an unhandled rejection or strand the key.
    } finally {
      inFlight.delete(key);
      if (pending.has(key)) {
        arm(key);
      }
    }
  }

  return {
    schedule(key: string, task: Task): void {
      scheduled += 1;
      const entry = pending.get(key);
      if (entry) {
        // Merge: the newest task is the newest state of the same file.
        entry.task = task;
      } else {
        pending.set(key, { task, firstQueuedAt: now() });
      }
      arm(key);
    },
    flush,
    dispose(): void {
      for (const key of timers.keys()) {
        clearTimeout(timers.get(key));
      }
      timers.clear();
      pending.clear();
    },
    pendingKeys: () => [...pending.keys()],
    stats: () => ({ scheduled, runs }),
  };
}
