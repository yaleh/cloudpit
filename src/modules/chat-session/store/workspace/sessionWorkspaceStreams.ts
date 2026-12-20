/**
 * The session workspace's live stream buffers: one bucket per session, and per
 * block when the provider keys its frames.
 *
 * A single socket carries every running session's deltas interleaved, so a
 * shared buffer would put two replies' text in one row. This sub-owner keeps the
 * accumulation and the coalesced flush, writes each block's row through the
 * store's `updateStreaming`/`finalizeStreaming`, and exposes no write path of its
 * own to a caller outside the workspace.
 *
 * Accumulation is idempotent at this boundary. The frame ingest already drops a
 * `(sessionId, runId, seq)` it consumed, but a frame can still reach here after
 * that ledger was reset (a reconnect) or through a path that never saw it. The
 * bucket therefore remembers the last identity it applied and treats a redelivery
 * of the same `(runId, seq)` as a no-op, and a block that has settled is never
 * reopened by a straggling delta.
 */

import type { LLMProvider } from '@/shared/types';
import type { SessionStore } from '@/modules/chat-session/store/session/sessionStore';

/** A render budget for coalescing delta frames, not a correctness knob. */
const STREAM_FLUSH_INTERVAL_MS = 100;

/** The provider's own names for one delta: a run and a monotonic sequence. */
export type DeltaFrameIdentity = { runId?: string; seq?: number };

type StreamBucket = {
  blockKey?: string;
  timestamp?: string;
  text: string;
  /** The last frame identity applied to this bucket, for the redelivery guard. */
  lastSeq?: number;
  lastRunId?: string;
};

/** The mirrored readings the binding supplies: the viewed session and its own refs. */
export type SessionStreamSinks = {
  viewSessionId: () => string | null;
  provider: () => LLMProvider;
  timer?: { current: number | null };
  text?: { current: string };
};

export type SessionStreamBuffers = {
  bindSinks(sinks: SessionStreamSinks): void;
  accumulateDelta(
    sessionId: string,
    text: string,
    blockKey?: string,
    timestamp?: string,
    identity?: DeltaFrameIdentity,
  ): void;
  flush(sessionId?: string): void;
  settle(sessionId: string, blockKey?: string): void;
};

export function createSessionStreamBuffers(store: SessionStore): SessionStreamBuffers {
  const buffers = new Map<string, StreamBucket>();
  const dirty = new Map<string, Set<string>>();
  const timers = new Map<string, number>();
  /**
   * Blocks that have settled, by bucket key. A settled block's row is final, so a
   * delta that arrives afterwards is a replay, never a new segment. Only keyed
   * blocks are recorded: the unkeyed bucket key is the session id, which a later
   * turn legitimately reuses.
   */
  const settled = new Set<string>();
  /** Sessions whose unkeyed turn settled; a new unkeyed delta clears it. */
  const settledSessions = new Set<string>();
  let sinks: SessionStreamSinks | null = null;
  const isViewed = (sessionId: string) => sessionId === sinks?.viewSessionId();
  const bucketKeyOf = (sessionId: string, blockKey?: string) => (blockKey ? `${sessionId}\u0000${blockKey}` : sessionId);

  const flush = (onlySessionId?: string) => {
    for (const sessionId of onlySessionId ? [onlySessionId] : [...dirty.keys()]) {
      const timer = timers.get(sessionId);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timers.delete(sessionId);
      }
      if (isViewed(sessionId) && sinks?.timer) sinks.timer.current = null;
      const touched = dirty.get(sessionId);
      if (!touched || touched.size === 0) continue;
      for (const key of touched) {
        const bucket = buffers.get(key);
        if (!bucket || !bucket.text) continue;
        if (isViewed(sessionId) && sinks?.text) sinks.text.current = bucket.text;
        store.updateStreaming(sessionId, bucket.text, sinks?.provider() ?? 'claude', {
          blockKey: bucket.blockKey,
          timestamp: bucket.timestamp,
        });
      }
      touched.clear();
    }
  };

  const scheduleFlush = (sessionId: string) => {
    if (timers.has(sessionId)) return;
    const timer = window.setTimeout(() => {
      timers.delete(sessionId);
      flush(sessionId);
    }, STREAM_FLUSH_INTERVAL_MS);
    timers.set(sessionId, timer);
    if (isViewed(sessionId) && sinks?.timer) sinks.timer.current = timer;
  };

  /**
   * Whether this frame was already applied to the bucket it names.
   *
   * The identity is the provider's `(runId, seq)`: a run numbers its frames and a
   * replay resends the same number, while a new run restarts its count and so is
   * never a repeat of the old run's. An unsequenced frame (a legacy provider) has
   * no identity to compare and keeps the append-only behavior.
   */
  const isRedelivered = (existing: StreamBucket | undefined, identity?: DeltaFrameIdentity): boolean => {
    if (!existing || !identity || typeof identity.seq !== 'number' || existing.lastSeq === undefined) {
      return false;
    }
    const sameRun = (existing.lastRunId ?? '') === (identity.runId ?? '');
    return sameRun && identity.seq <= existing.lastSeq;
  };

  const accumulateDelta = (
    sessionId: string,
    text: string,
    blockKey?: string,
    timestamp?: string,
    identity?: DeltaFrameIdentity,
  ) => {
    const key = bucketKeyOf(sessionId, blockKey);
    // A settled block is final: the terminal frame is its whole content, so a
    // redelivered delta must not reopen it.
    if (settled.has(key)) return;
    const existing = buffers.get(key);
    if (isRedelivered(existing, identity)) return;
    if (!blockKey) settledSessions.delete(sessionId);
    const bucket: StreamBucket = {
      blockKey,
      // The block's own clock: the row must not jump to the bottom on every flush.
      timestamp: existing?.timestamp ?? timestamp,
      text: (existing?.text ?? '') + text,
    };
    if (typeof identity?.seq === 'number') {
      bucket.lastSeq = identity.seq;
      bucket.lastRunId = identity.runId;
    } else if (existing?.lastSeq !== undefined) {
      bucket.lastSeq = existing.lastSeq;
      bucket.lastRunId = existing.lastRunId;
    }
    buffers.set(key, bucket);
    let touched = dirty.get(sessionId);
    if (!touched) {
      touched = new Set();
      dirty.set(sessionId, touched);
    }
    touched.add(key);
    if (isViewed(sessionId) && sinks?.text) sinks.text.current = bucket.text;
    scheduleFlush(sessionId);
  };

  const settle = (sessionId: string, blockKey?: string) => {
    const key = bucketKeyOf(sessionId, blockKey);
    // Settle after settle is a no-op: the row is already final, and calling the
    // store again could only find a later turn's stream row and settle that.
    if (blockKey ? settled.has(key) : settledSessions.has(sessionId)) return;
    flush(sessionId);
    buffers.delete(key);
    dirty.get(sessionId)?.delete(key);
    if (blockKey) settled.add(key);
    else settledSessions.add(sessionId);
    if (isViewed(sessionId)) {
      if (sinks?.text) sinks.text.current = '';
      if (sinks?.timer) sinks.timer.current = null;
    }
    // Settles in place: the row keeps the id the transcript keys it by.
    store.finalizeStreaming(sessionId, { blockKey });
  };

  return {
    bindSinks: (next) => { sinks = next; },
    accumulateDelta,
    flush,
    settle,
  };
}
