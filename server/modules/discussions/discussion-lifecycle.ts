/**
 * Discussion lifecycle and visibility transitions.
 *
 * These are the ONLY writers of a discussion's mutable state, and each one is deliberately
 * narrow:
 *
 *   · `endDiscussion`      active → ended. It writes `lifecycle` and `endedAt` and NOTHING
 *                          else — the record (and therefore its history) stays readable, its
 *                          read-only identity is untouched, and its sidebar visibility is
 *                          untouched.
 *   · `continueDiscussion` ended → active. It resumes the SAME record (same id, source
 *                          session, anchor and fork session), so the original discussion
 *                          context is what continues; it clears `endedAt`.
 *   · `openInMain` /       only `sidebarVisible`. Opening or returning a discussion changes
 *     `returnToLane`       where it is shown, never what it is: read-only status, history and
 *                          lifecycle are unchanged, and neither operation deletes anything.
 *
 * Every transition is idempotent: repeating it returns the current record without a new
 * state row. None of them grants write permission — nothing here can set `readOnly` false
 * (the store's patch surface does not even carry that field).
 */

import type { DiscussionRecord, DiscussionRecordStore } from './discussion-records.js';

export interface DiscussionLifecycleOptions {
  /** Test seam: the clock used for `endedAt`. Defaults to the real wall clock (ISO-8601). */
  readonly now?: () => string;
}

function requireDiscussion(store: DiscussionRecordStore, id: string): DiscussionRecord {
  const record = store.get(id);
  if (record === undefined) {
    throw new Error(`discussion ${id} does not exist`);
  }
  return record;
}

/** Ends a discussion by changing only its active state; history and read-only status stay. */
export function endDiscussion(
  store: DiscussionRecordStore,
  id: string,
  options: DiscussionLifecycleOptions = {},
): DiscussionRecord {
  const current = requireDiscussion(store, id);
  if (current.lifecycle === 'ended') {
    // Idempotent: an already-ended discussion keeps its first endedAt.
    return current;
  }
  const now = (options.now ?? (() => new Date().toISOString()))();
  return store.patchState(id, { lifecycle: 'ended', endedAt: now });
}

/**
 * Continues an ended discussion in its original context: the same record is reactivated, not
 * a new one created, so source session, anchor and fork session are unchanged.
 */
export function continueDiscussion(store: DiscussionRecordStore, id: string): DiscussionRecord {
  const current = requireDiscussion(store, id);
  if (current.lifecycle === 'active') {
    // Idempotent: continuing an active discussion is a no-op.
    return current;
  }
  return store.patchState(id, { lifecycle: 'active', endedAt: null });
}

/** Opens a discussion in the main interface. Visibility only; read-only and history are untouched. */
export function openInMain(store: DiscussionRecordStore, id: string): DiscussionRecord {
  const current = requireDiscussion(store, id);
  if (current.sidebarVisible) {
    return current;
  }
  return store.patchState(id, { sidebarVisible: true });
}

/** Returns a discussion to its lane. Visibility only; the record is never deleted or made writable. */
export function returnToLane(store: DiscussionRecordStore, id: string): DiscussionRecord {
  const current = requireDiscussion(store, id);
  if (!current.sidebarVisible) {
    return current;
  }
  return store.patchState(id, { sidebarVisible: false });
}
