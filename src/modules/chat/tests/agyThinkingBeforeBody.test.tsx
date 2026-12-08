import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';

/**
 * The Thinking block of a turn is drawn ONCE, BEFORE the reply it produced.
 *
 * OBSERVED: the thought was rendered after the assistant body, and on a refreshed turn it
 * was rendered twice — once from the server's history and once from the row this client
 * appended for each live `agent_thought_chunk` frame.
 *
 * WHY THE ORDER WAS WRONG. The live thinking row is stamped with the CLIENT clock
 * (`appendRealtime`), while the server's assistant row carries the turn's own
 * `created_at` — an earlier instant. `computeMerged` sorts by timestamp, so the thought
 * could only ever land after the body. Re-stamping live rows to force an order was
 * rejected: `echoSeparatedByToolRow` documents that path as the known-failing legacy
 * shape. So the history read carries the thought (the ordering authority) and the store
 * retires the live row that the history now owns.
 *
 * THE CONTRACT PINNED HERE:
 *
 *  1. live: a thought appended before the body streams is drawn before the body;
 *  2. refreshed: a server page carrying the same thought for the same turn supersedes the
 *     live row, and the surviving row is the server's — drawn once, still before the body;
 *  3. a thought belonging to a DIFFERENT turn is not retired by that page, because turn
 *     membership, not text, is what the retire rule reads.
 */

const sessionMessages = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
      sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    },
  },
}));

const SID = 'session-1';
const THOUGHT = 'the step decides to look at the fixture first';
const BODY = 'the reply the thought produced';
const BASE = Date.parse('2026-01-01T00:00:00.000Z');

const at = (offsetMs: number) => new Date(BASE + offsetMs).toISOString();

const msg = (over: Partial<NormalizedMessage>): NormalizedMessage => ({
  provider: 'agy',
  sessionId: SID,
  ...over,
} as NormalizedMessage);

const userRow = (id: string, offsetMs: number) => msg({
  id,
  kind: 'text',
  role: 'user',
  content: `prompt ${id}`,
  timestamp: at(offsetMs),
});

/** The server's persisted thought row: what `agy-sessions.provider` now emits. */
const serverThinkingRow = (id: string, content: string, offsetMs: number) => msg({
  id,
  kind: 'thinking',
  role: 'assistant',
  content,
  timestamp: at(offsetMs),
});

/** The row this client appends for a live `agent_thought_chunk`. */
const liveThinkingRow = (id: string, content: string, offsetMs: number) => msg({
  id,
  kind: 'thinking',
  role: 'assistant',
  content,
  timestamp: at(offsetMs),
});

const serverBodyRow = (id: string, content: string, offsetMs: number) => msg({
  id,
  kind: 'text',
  role: 'assistant',
  content,
  timestamp: at(offsetMs),
});

const historyOf = (messages: NormalizedMessage[]) => ({
  ok: true,
  json: async () => ({ data: { messages, total: messages.length, hasMore: false } }),
});

/** The rows the transcript draws for one answer: the thought and the reply, in order. */
const describeOrder = (rows: NormalizedMessage[]) =>
  rows
    .filter((row) => row.role !== 'user')
    .map((row) => `${row.kind}:${row.id}`)
    .join(' → ');

beforeEach(() => {
  sessionMessages.mockReset();
  sessionMessages.mockResolvedValue(historyOf([]));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(BASE);
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

async function freshStore(serverRows: NormalizedMessage[]) {
  const { useSessionStore } = await import('@/modules/chat-session');
  sessionMessages.mockResolvedValue(historyOf(serverRows));
  const view = renderHook(() => useSessionStore());
  await act(async () => {
    await view.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
  });
  return view;
}

describe('a turn whose thought is drawn from its own history', () => {
  it('draws the live thought before the reply it produced', async () => {
    // The prompt is on disk; the reply is not yet, so the body arrives as a live stream.
    const view = await freshStore([userRow('u1', -1000)]);
    const store = view.result.current;

    vi.setSystemTime(BASE + 100);
    act(() => {
      store.appendRealtime(SID, liveThinkingRow('rt-think-1', THOUGHT, 100));
    });
    vi.setSystemTime(BASE + 200);
    act(() => {
      store.updateStreaming(SID, BODY, 'agy', { blockKey: 'agy-s1', timestamp: at(200) });
    });

    assert.equal(
      describeOrder(store.getMessages(SID)),
      'thinking:rt-think-1 → stream_delta:' + store.getMessages(SID).find((row) => row.kind === 'stream_delta')?.id,
      'the thought must precede the body it explains',
    );
  });

  it('retires the live thought once the history carries it, and draws it before the body', async () => {
    const view = await freshStore([userRow('u1', -1000)]);
    const store = view.result.current;

    // The live frame lands with the client's clock …
    vi.setSystemTime(BASE + 5000);
    act(() => {
      store.appendRealtime(SID, liveThinkingRow('rt-think-1', THOUGHT, 5000));
    });

    // … and the refresh brings the same turn, thought first, stamped with the server's
    // instant — earlier than that client stamp, which is exactly why the live row sorted
    // after the body.
    sessionMessages.mockResolvedValue(historyOf([
      userRow('u1', -1000),
      serverThinkingRow('agy-thinking-1', THOUGHT, 0),
      serverBodyRow('agy-assistant-1', BODY, 0),
    ]));
    await act(async () => {
      await store.fetchFromServer(SID, { limit: 20, offset: 0 });
    });

    const rows = store.getMessages(SID);
    assert.equal(
      describeOrder(rows),
      'thinking:agy-thinking-1 → text:agy-assistant-1',
      `the history owns both rows of the turn, in its order; got: ${describeOrder(rows)}`,
    );
    assert.equal(
      rows.filter((row) => row.kind === 'thinking').length,
      1,
      `the thought must be drawn once, got: ${describeOrder(rows)}`,
    );
  });

  it('keeps a live thought that the history has not carried yet', async () => {
    // A page whose rows do not include this turn: the live thought is the only copy and
    // must survive the refresh (the same rule the body follows while indexing lags).
    const view = await freshStore([userRow('u1', -1000)]);
    const store = view.result.current;

    vi.setSystemTime(BASE + 5000);
    act(() => {
      store.appendRealtime(SID, liveThinkingRow('rt-think-1', THOUGHT, 5000));
    });

    sessionMessages.mockResolvedValue(historyOf([userRow('u1', -1000)]));
    await act(async () => {
      await store.fetchFromServer(SID, { limit: 20, offset: 0 });
    });

    assert.ok(
      store.getMessages(SID).some((row) => row.id === 'rt-think-1'),
      `an unserved thought must survive the refresh, got: ${describeOrder(store.getMessages(SID))}`,
    );
  });
});
