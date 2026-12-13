/**
 * The read path of the session store: pure projections over one slot.
 *
 * Kept apart from `sessionStore.ts` so "who may write a slot" (the store's
 * commands) and "what a renderer may read" are separate surfaces. Nothing here
 * mutates, notifies or caches; `createSessionStore` hands the factory its slot
 * getter, and `useSessionStore`'s binding re-renders when the store bumps.
 */
import { createOutlineState, type OutlineState } from '@/modules/chat-session/utils/session/history/sessionOutlineState';
import type { NormalizedMessage } from '@/shared/types';
import type { TurnInterruptedReading } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';

/** The slot fields a selector may read. Structural, so the store's `SessionSlot` fits. */
export type SessionSlotReads = {
  attached: boolean;
  realtimeMessages: readonly NormalizedMessage[];
  merged: NormalizedMessage[];
  outlineState: OutlineState;
  turnInterrupted: TurnInterruptedReading | null;
};

const EMPTY_MESSAGES: NormalizedMessage[] = [];

export type SessionStoreSelectors = {
  /** Realtime updates held, unrendered, while the session is detached from the tail. */
  getBufferedRealtimeCount(sessionId: string): number;
  /** The rendered transcript rows for one session. */
  getMessages(sessionId: string): NormalizedMessage[];
  /** The latest history read's interrupted-turn marker for one session. */
  getTurnInterrupted(sessionId: string): TurnInterruptedReading | null;
  /** The session's cached outline snapshot (status, turns, freshness). */
  getOutlineState(sessionId: string): OutlineState;
  /** The session's cached user-turn outline, or `null` while it has not been read. */
  getOutline(sessionId: string): OutlineState['outline'] | null;
};

export function createSessionStoreSelectors(
  getSlot: (sessionId: string) => SessionSlotReads | undefined,
): SessionStoreSelectors {
  return {
    getBufferedRealtimeCount(sessionId) {
      const slot = getSlot(sessionId);
      if (!slot || slot.attached) return 0;
      return slot.realtimeMessages.length;
    },
    getMessages(sessionId) {
      return getSlot(sessionId)?.merged ?? EMPTY_MESSAGES;
    },
    getTurnInterrupted(sessionId) {
      return getSlot(sessionId)?.turnInterrupted ?? null;
    },
    getOutlineState(sessionId) {
      return getSlot(sessionId)?.outlineState ?? createOutlineState();
    },
    getOutline(sessionId) {
      return getSlot(sessionId)?.outlineState.outline ?? null;
    },
  };
}
