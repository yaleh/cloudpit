import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';

/**
 * The Claude-shaped half of the doubled-reply diagnosis.
 *
 * A Claude persisted row now names its block (`<message.id>:<content block
 * index>`, see `ClaudeSessionsProvider`), so the live row and its persisted
 * echo join by identity instead of by a same-turn text search. That text search
 * needed the turn-opening user row on the page and the two copies adjacent; a
 * mid-turn tail window — no prompt row, a tool row between the echo and the
 * live copy — made it miss, and the reply was drawn twice. The cases below are
 * the ones that shape produces, plus the two controls the rule rests on:
 *
 *  - aligned identity: the echo lands next to the live row, so it retires even
 *    without any adjacency help;
 *  - distinct blocks: two blocks of one turn that read the same words are two
 *    rows, because they carry two different block keys.
 *
 * Every case drives the real session store through its public methods with
 * `Date` pinned, so each states one ordering instead of racing a real clock.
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

const SID = 'claude-reply-duplicate';
const SEGMENT = 'the reply that must be drawn once';
/** The server's name for the turn's first content block. */
const BLOCK_ONE = 'msg_01ABC:0';
/** A second block of the same turn — same message id, next index. */
const BLOCK_TWO = 'msg_01ABC:1';
const BASE = Date.parse('2026-01-01T00:00:00.000Z');

const at = (offsetMs: number) => new Date(BASE + offsetMs).toISOString();

const msg = (over: Partial<NormalizedMessage>): NormalizedMessage => ({
  provider: 'claude',
  sessionId: SID,
  ...over,
} as NormalizedMessage);

const userRow = (id: string, offsetMs: number) => msg({
  id,
  kind: 'text',
  role: 'user',
  content: `prompt ${id}`,
  timestamp: at(offsetMs),
  transcriptAnchorId: `anchor-${id}`,
});

/** A persisted assistant row, carrying the block key the provider stamps on it. */
const echoRow = (id: string, content: string, offsetMs: number, blockKey: string) => msg({
  id,
  kind: 'text',
  role: 'assistant',
  content,
  timestamp: at(offsetMs),
  blockKey,
});

const toolRow = (id: string, offsetMs: number) => msg({
  id,
  kind: 'tool_use',
  toolId: `tool-${id}`,
  toolName: 'Bash',
  toolInput: { command: 'sleep 8' },
  timestamp: at(offsetMs),
});

const historyOf = (messages: NormalizedMessage[]) => ({
  ok: true,
  json: async () => ({ data: { messages, total: messages.length, hasMore: false } }),
});

const rowsWithText = (rows: NormalizedMessage[], content: string) =>
  rows.filter((row) => row.kind !== 'tool_use' && row.content === content && row.role !== 'user');

const describeOrder = (rows: NormalizedMessage[]) =>
  rows.map((row) => `${row.kind}:${row.id}`).join(' → ');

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

/**
 * A store whose slot already holds the prompt row.
 *
 * The server page must be non-empty or the merged result keeps arrival order and
 * the two copies are adjacent by construction — which would hide the defect
 * rather than test for it.
 */
async function freshStore() {
  const { useSessionStore } = await import('@/modules/chat-session');
  sessionMessages.mockResolvedValue(historyOf([userRow('u1', -1000)]));
  const view = renderHook(() => useSessionStore());
  await act(async () => {
    await view.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
  });
  return view;
}

type StoreView = Awaited<ReturnType<typeof freshStore>>;

/**
 * Streams one block and settles it, stamped with the client's clock.
 *
 * A mid-turn refresh really has a client clock ahead of the server's, so the
 * live row sorts AFTER the persisted echo and any tool row between them. That
 * is the shape the identity join, not adjacency, has to handle.
 */
function streamAndSettle(view: StoreView, opts: { blockKey: string; at: number; settleAt: number }) {
  const store = view.result.current;
  vi.setSystemTime(BASE + opts.at);
  act(() => {
    store.updateStreaming(SID, SEGMENT, 'claude', { blockKey: opts.blockKey, timestamp: at(opts.at) });
  });
  vi.setSystemTime(BASE + opts.settleAt);
  act(() => {
    store.updateStreaming(SID, SEGMENT, 'claude', { blockKey: opts.blockKey, timestamp: at(opts.settleAt) });
    store.finalizeStreaming(SID, { blockKey: opts.blockKey });
  });
}

describe('a Claude reply refreshed mid-turn', () => {
  it('draws the reply once when the tail window omits the turn-opening user row', async () => {
    const view = await freshStore();
    const store = view.result.current;

    // The live row is stamped at +800 — after the echo (+640) and the tool row
    // (+641) — so the two copies are not adjacent and the adjacent-echo pass
    // cannot reach them.
    streamAndSettle(view, { blockKey: BLOCK_ONE, at: 800, settleAt: 900 });

    // The refreshed page starts mid-turn: no prompt row. The persisted echo
    // carries the block key the provider stamps on it, which is the page's only
    // turn identity.
    sessionMessages.mockResolvedValue(historyOf([
      echoRow('srv-seg1', SEGMENT, 640, BLOCK_ONE),
      toolRow('srv-tool1', 641),
    ]));
    await act(async () => {
      await store.fetchFromServer(SID, { limit: 20, offset: 0 });
    });

    const rows = store.getMessages(SID);
    const segments = rowsWithText(rows, SEGMENT);
    assert.equal(segments.length, 1, `the reply must be one row, got: ${describeOrder(rows)}`);
    assert.equal(
      segments[0].id,
      'srv-seg1',
      `the persisted row must survive the retirement, got: ${describeOrder(rows)}`,
    );
    assert.equal(segments[0].blockKey, BLOCK_ONE, 'the survivor keeps the block it joined on');
    assert.equal(
      rows.filter((row) => row.kind === 'tool_use').length,
      1,
      `the tool row must still draw, got: ${describeOrder(rows)}`,
    );
  });

  it('retires the live copy even when the echo lands adjacent (aligned identity control)', async () => {
    const view = await freshStore();
    const store = view.result.current;

    streamAndSettle(view, { blockKey: BLOCK_ONE, at: 0, settleAt: 100 });

    // Same block, no tool row between: adjacency alone would also collapse this
    // pair. It is the control the identity rule must not regress.
    sessionMessages.mockResolvedValue(historyOf([
      echoRow('srv-seg1', SEGMENT, 640, BLOCK_ONE),
    ]));
    await act(async () => {
      await store.fetchFromServer(SID, { limit: 20, offset: 0 });
    });

    const rows = store.getMessages(SID);
    assert.equal(
      rowsWithText(rows, SEGMENT).length,
      1,
      `an aligned echo is one row, got: ${describeOrder(rows)}`,
    );
    assert.equal(rowsWithText(rows, SEGMENT)[0].blockKey, BLOCK_ONE);
  });

  it('keeps two blocks that read the same words as two rows (distinct-block control)', async () => {
    const view = await freshStore();
    const store = view.result.current;

    // Two named blocks of one turn, same text, different keys — the shape a
    // text-equality join would fold and silently delete a segment of.
    vi.setSystemTime(BASE + 100);
    act(() => {
      store.updateStreaming(SID, 'same words', 'claude', { blockKey: BLOCK_ONE, timestamp: at(10) });
    });
    vi.setSystemTime(BASE + 200);
    act(() => {
      store.updateStreaming(SID, 'same words', 'claude', { blockKey: BLOCK_TWO, timestamp: at(110) });
    });
    act(() => { store.finalizeStreaming(SID, { blockKey: BLOCK_ONE }); });
    act(() => { store.finalizeStreaming(SID, { blockKey: BLOCK_TWO }); });

    const rows = store.getMessages(SID);
    assert.equal(
      rowsWithText(rows, 'same words').length,
      2,
      `two named blocks are two rows however alike they read, got: ${describeOrder(rows)}`,
    );
    assert.notEqual(
      rowsWithText(rows, 'same words')[0].blockKey,
      rowsWithText(rows, 'same words')[1].blockKey,
    );
  });
});
