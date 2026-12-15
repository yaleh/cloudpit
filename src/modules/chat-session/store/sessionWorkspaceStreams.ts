/**
 * The session workspace's live stream buffers: one bucket per session, and per
 * block when the provider keys its frames.
 *
 * A single socket carries every running session's deltas interleaved, so a
 * shared buffer would put two replies' text in one row. This sub-owner keeps the
 * accumulation and the coalesced flush, writes each block's row through the
 * store's `updateStreaming`/`finalizeStreaming`, and exposes no write path of its
 * own to a caller outside the workspace.
 */

import type { LLMProvider } from '@/shared/types';
import type { SessionStore } from '@/modules/chat-session/store/sessionStore';

/** A render budget for coalescing delta frames, not a correctness knob. */
const STREAM_FLUSH_INTERVAL_MS = 100;

type StreamBucket = { blockKey?: string; timestamp?: string; text: string };

/** The mirrored readings the binding supplies: the viewed session and its own refs. */
export type SessionStreamSinks = {
  viewSessionId: () => string | null;
  provider: () => LLMProvider;
  timer?: { current: number | null };
  text?: { current: string };
};

export type SessionStreamBuffers = {
  bindSinks(sinks: SessionStreamSinks): void;
  accumulateDelta(sessionId: string, text: string, blockKey?: string, timestamp?: string): void;
  flush(sessionId?: string): void;
  settle(sessionId: string, blockKey?: string): void;
};

export function createSessionStreamBuffers(store: SessionStore): SessionStreamBuffers {
  const buffers = new Map<string, StreamBucket>();
  const dirty = new Map<string, Set<string>>();
  const timers = new Map<string, number>();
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

  const accumulateDelta = (sessionId: string, text: string, blockKey?: string, timestamp?: string) => {
    const key = bucketKeyOf(sessionId, blockKey);
    const existing = buffers.get(key);
    const bucket: StreamBucket = {
      blockKey,
      // The block's own clock: the row must not jump to the bottom on every flush.
      timestamp: existing?.timestamp ?? timestamp,
      text: (existing?.text ?? '') + text,
    };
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
    flush(sessionId);
    const key = bucketKeyOf(sessionId, blockKey);
    buffers.delete(key);
    dirty.get(sessionId)?.delete(key);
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
