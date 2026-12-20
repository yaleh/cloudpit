/**
 * The seam the store's command groups are built against.
 *
 * One `createSessionStore()` owns the per-session slots, the single `notify`
 * path and the bar's per-session failure reading. The command groups receive
 * this interface and never reach a module-level map of their own, so splitting
 * them out of the store file moves code without moving state: every `Map` a
 * command touches is still created per store.
 *
 * The imports are leaves (`sessionStoreSlot`, `olderHistoryState`), which is
 * what lets the store import the command groups without closing a cycle.
 */

import type { SessionSlot } from '@/modules/chat-session/store/core/sessionStoreSlot';
import type {
  OlderPageFailureCode,
  OlderPageFailureSource,
} from '@/modules/chat-session/utils/session/history/olderHistoryState';

export type CanRequestHistory = () => boolean;

export type SessionStoreContext = {
  /** The session's slot, created on demand (the write path's usual door). */
  getSlot(sessionId: string): SessionSlot;
  /** The session's slot if it exists — a settle/edit command must not mint one. */
  findSlot(sessionId: string): SessionSlot | undefined;
  notify(sessionId: string): void;
  /** Records the bar's failure reading for one session (the store owns it). */
  setOlderPageFailure(
    sessionId: string,
    source: OlderPageFailureSource,
    code: OlderPageFailureCode,
  ): void;
  clearOlderPageFailure(sessionId: string): void;
};

/**
 * Serializes history mutations that share a slot so an older-page request
 * calculates its offset after any earlier latest-page refresh completes.
 */
export function enqueueHistoryMutation<T>(
  slot: SessionSlot,
  operation: () => Promise<T>,
): Promise<T> {
  const result = slot._historyMutationQueue.then(operation);
  slot._historyMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
