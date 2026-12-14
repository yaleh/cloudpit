/**
 * The outline state shape and its fresh value — a leaf contract.
 *
 * `sessionOutline` owns the read/refresh rules; the store's selectors need only
 * this shape, and importing it from the hook-shaped module made the store's
 * directory reach back into `hooks/`. Nothing here imports anything local.
 */
import type { SessionTurnOutline } from '@/shared/types';

export type SessionOutlineStatus = 'idle' | 'loading' | 'ready' | 'not-indexed' | 'error';

/** The mutable per-session outline state the store keeps on its session slot. */
export type OutlineState = {
  status: SessionOutlineStatus;
  /** The last successful server answer; kept across a failed refresh. */
  outline: SessionTurnOutline | null;
  /** When `outline` was read, in `now()` milliseconds; `0` means never. */
  fetchedAt: number;
  /** The last refresh's failure message, while `status === 'error'`. */
  error: string | null;
  /** The read currently in flight, for single-flight. */
  inFlight: Promise<SessionTurnOutline | null> | null;
};

/** A fresh, unread state. */
export function createOutlineState(): OutlineState {
  return { status: 'idle', outline: null, fetchedAt: 0, error: null, inFlight: null };
}
