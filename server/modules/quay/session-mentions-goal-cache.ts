/**
 * The in-process `quay goal list --json` cache behind the session mention reading.
 *
 * Goal status and AC → goal ownership move slowly: a goal is written by hand, a criterion's
 * `goal` field changes only when somebody re-files it. Reading 1.28 MB through a CLI spawn on
 * every popover open bought freshness nobody needed, at about 790 ms per open. This cache holds
 * one project's successful reading for {@link SESSION_MENTIONS_GOAL_CACHE_TTL_MS} and shares a
 * single spawn between concurrent readers (single-flight), so a burst of opens costs one child.
 *
 * FAILED READS ARE NOT CACHED. `readGoalRows` answers `null` when the CLI failed or its output
 * was not a goal array; that answer is returned to the caller (which degrades exactly as it did
 * before this cache existed) and is NOT stored — otherwise a transient failure would be pinned
 * as "this project has no goals" for a whole TTL. The next request spawns again immediately.
 *
 * A successful EMPTY array is a reading and is cached like any other: it says the store really
 * holds no goals, which is different from "the read failed".
 *
 * FRESHNESS BEYOND THE TTL: every cache hit also compares the goal carriers' identity
 * (file count + max mtime). A goal written mid-TTL changes that identity, so the very next
 * request re-reads instead of showing a stale status for the rest of the window. An identity
 * that cannot be read is treated as "cannot tell" and fails OPEN to the cached reading — a
 * stat failure must never be mistaken for an empty store. The TTL remains the upper bound.
 *
 * Consumers: `session-mentions.service.ts` (its one verb), `quay.module.ts` (the identity
 * injection) and `server/modules/quay/tests/session-mentions.test.ts` (the TTL / single-flight /
 * failure / identity-invalidation cases).
 */

/** How long one project's successful `goal list --json` reading stays fresh in-process. */
export const SESSION_MENTIONS_GOAL_CACHE_TTL_MS = 60_000;

/** Where one goal reading came from: the TTL cache, or a CLI spawn this request took part in. */
export type SessionMentionsGoalSource = 'cache' | 'cli';

/** One goal reading, with the provenance the session mention response reports. */
export type SessionMentionsGoalCacheReading<T> = {
  /** The rows, or `null` when this request's CLI read failed (never a cached failure). */
  rows: readonly T[] | null;
  source: SessionMentionsGoalSource;
};

/** The two boundaries the cache needs: the project's goal reader and the clock. */
export type SessionMentionsGoalCacheDependencies<T> = {
  /** Reads one project's goal rows; `null` means the read failed. */
  readGoalRows(projectPath: string): Promise<readonly T[] | null>;
  /**
   * A cheap identity for the project's goal carriers (file count + max mtime), or `null` when
   * it cannot be read. A CHANGED identity invalidates a warm entry early; an unreadable one
   * (`null`) means "cannot tell" and fails OPEN — the cached reading is used rather than
   * treating a stat failure as an empty store. Injected so the cache never hard-codes the
   * goal-carrier layout.
   */
  readIdentity(projectPath: string): string | null;
  now(): number;
};

/** The cache's verbs: read a project's goal rows through the cache, or drop its warm entry. */
export type SessionMentionsGoalCache<T> = {
  read(projectPath: string): Promise<SessionMentionsGoalCacheReading<T>>;
  /** Forgets one project's warm entry; the next read spawns the CLI. */
  invalidate(projectPath: string): void;
};

/** One cached successful reading. */
type CachedGoalRows<T> = {
  rows: readonly T[];
  observedAtMs: number;
  /** The carrier identity sampled when the read started, or `null` when it could not be read. */
  identity: string | null;
};

/**
 * Creates the per-project goal cache. Keyed by project PATH (the value the underlying reader
 * takes), so two project ids resolving to the same root share one reading — and one spawn.
 */
export function createSessionMentionsGoalCache<T>(
  dependencies: SessionMentionsGoalCacheDependencies<T>,
): SessionMentionsGoalCache<T> {
  const cached = new Map<string, CachedGoalRows<T>>();
  /** The spawn a request is currently waiting on, so concurrent requests join it. */
  const inFlight = new Map<string, Promise<readonly T[] | null>>();

  /** Samples the carrier identity, turning a throwing reader into the "cannot tell" `null`. */
  const readIdentity = (projectPath: string): string | null => {
    try {
      return dependencies.readIdentity(projectPath);
    } catch {
      return null;
    }
  };

  /**
   * Whether a warm entry may still answer this request. `true` when the carrier identity is
   * unchanged, and also when EITHER side is `null` — an unreadable identity is "cannot tell",
   * not "the store changed", so it must fail OPEN to the cached reading.
   */
  const identityMatches = (entry: CachedGoalRows<T>, projectPath: string): boolean => {
    if (entry.identity === null) {
      return true;
    }
    const current = readIdentity(projectPath);
    return current === null || current === entry.identity;
  };

  const read = async (projectPath: string): Promise<SessionMentionsGoalCacheReading<T>> => {
    const entry = cached.get(projectPath);
    if (
      entry !== undefined
      && dependencies.now() - entry.observedAtMs < SESSION_MENTIONS_GOAL_CACHE_TTL_MS
      && identityMatches(entry, projectPath)
    ) {
      return { rows: entry.rows, source: 'cache' };
    }
    // Either the TTL expired or the carriers changed; either way the entry is no longer a reading.
    cached.delete(projectPath);

    const pending = inFlight.get(projectPath);
    if (pending !== undefined) {
      // This request shared another request's spawn; the data is fresh from the CLI, not cache.
      return { rows: await pending, source: 'cli' };
    }

    // Sample the identity BEFORE the spawn: a carrier that changes during the read then differs
    // from the stored identity on the next request and triggers a re-read. Sampling afterwards
    // could pin the OLD rows under the NEW identity for a whole TTL.
    const identityAtReadStart = readIdentity(projectPath);
    const spawn = dependencies.readGoalRows(projectPath);
    inFlight.set(projectPath, spawn);
    try {
      const rows = await spawn;
      // Only a successful read is remembered; a `null` must be retried, never cached as empty.
      if (rows !== null) {
        cached.set(projectPath, { rows, observedAtMs: dependencies.now(), identity: identityAtReadStart });
      }
      return { rows, source: 'cli' };
    } finally {
      inFlight.delete(projectPath);
    }
  };

  /** Drops one project's warm reading; the next request spawns regardless of identity/TTL. */
  const invalidate = (projectPath: string): void => {
    cached.delete(projectPath);
  };

  return { read, invalidate };
}
