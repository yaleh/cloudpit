import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';

/**
 * One agy turn, one row per segment: live and refreshed transcripts are identical.
 *
 * OBSERVED (2026-12-09, the turn at session `fa7c8f24…` steps 2942–3015): the assistant's
 * body was drawn once BEFORE the turn's Think block and once AFTER it. The live tab had
 * one 2841-character row — every segment the driver sent, accumulated into the one
 * `blockKey` a whole turn shared — while the persisted transcript had one 2741-character
 * row. Refreshing the page dropped the realtime rows and showed the body once, which is
 * what proved the duplicate was client-side.
 *
 * THE CONTRACT PINNED HERE:
 *
 *  1. live: three segments (77-char narration, 23-char narration, the 2741-char body)
 *     delivered under three block keys are three assistant text rows, in that order;
 *  2. mixed (history fetched while the live rows are still present): the same three
 *     rows in the same order — the segment's live row is stamped with its FIRST frame,
 *     so it sits beside the history row that replaces it and folds into it;
 *  3. reloaded (a fresh store fed only the history read): the same three rows, character
 *     for character (`JSON.stringify(before) === after`);
 *  4. the same holds when neither side draws a Think row (`ce6f8ee9f`'s shape).
 *
 * The narration steps are the real turn's shape: they narrate AND call a tool, which is
 * why the old normalization dropped them and why fixing that is what makes the reload
 * sequence match. Lengths are the real turn's (77 / 23 / 2741) and the text stays in
 * sync with `fake-agy.mjs`'s `FAKE_AGY_SEGMENTS` arm, which the page criterion drives.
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
/** The turn's identity; each segment appends `-<segment>` to it, as the driver names blocks. */
const TURN = 'agy-session-1-1';
const NARRATION_ONE = '已确认候选 ID 空闲：`quay task view` 返回 `not found`，现在按方案 A 写入正文内容，随后用 task_get 复核完毕。';
const NARRATION_TWO = '任务对象已创建，ID 未被占用。现在写入正文。';
const BODY_PREFIX = '任务已经写入存储盘，并通过 `task_get` 核查完毕。';
const BODY = (BODY_PREFIX + '本条结论已在存储盘上复核，正文按方案 A 逐字保留。'.repeat(200)).slice(0, 2741);

const THOUGHT_ONE = '先确认候选 ID 空闲，再写入正文。';
const THOUGHT_TWO = '对象已创建，按方案 A 写正文。';
const THOUGHT_THREE = '正文已写入存储盘，用 task_get 复核。';

const BASE = Date.parse('2026-12-09T02:41:00.000Z');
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

const assistantRow = (id: string, content: string, offsetMs: number) => msg({
  id,
  kind: 'text',
  role: 'assistant',
  content,
  timestamp: at(offsetMs),
});

const thinkingRow = (id: string, content: string, offsetMs: number, blockKey?: string) => msg({
  id,
  kind: 'thinking',
  role: 'assistant',
  content,
  timestamp: at(offsetMs),
  ...(blockKey ? { blockKey } : {}),
});

const toolRow = (id: string, offsetMs: number) => msg({
  id,
  kind: 'tool_use',
  role: 'assistant',
  toolId: id,
  toolName: 'run_command',
  toolInput: { CommandLine: `echo ${id}` },
  timestamp: at(offsetMs),
});

const historyOf = (messages: NormalizedMessage[]) => ({
  ok: true,
  json: async () => ({ data: { messages, total: messages.length, hasMore: false } }),
});

/** The rows a reader sees: assistant prose, in draw order. */
const assistantTexts = (rows: NormalizedMessage[]): string[] =>
  rows
    .filter((row) => row.kind === 'text' && row.role === 'assistant')
    .map((row) => row.content ?? '');

const describeRows = (rows: NormalizedMessage[]) =>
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

type SegmentDelivery = {
  /** The segment's own block key (`<turn>-<segment>`). */
  blockKey: string;
  /** Prose the segment streams. */
  text: string;
  /** The persisted step's instant (the history row's `created_at`). */
  stepOffsetMs: number;
  /** A Think block delivered before the segment's prose, or null. */
  thought?: string;
  /** Whether the step also called a tool (the shape that used to lose the prose). */
  toolId?: string;
};

/** `agy-assistant-<step>` / `agy-tool-<step>-0` — the ids the AC1 normalization mints. */
const stepIdsFor = (segments: SegmentDelivery[]) => {
  let step = 1;
  return segments.map((segment) => {
    const ids = { assistant: `agy-assistant-${step}`, tool: `agy-tool-${step}-0` };
    step += segment.toolId ? 2 : 1;
    return ids;
  });
};

/**
 * Delivers one turn's segments exactly as the driver forwards them: a thought, two
 * chunk flushes (the second at the boundary instant), the segment's `stream_end`, then
 * the tool frame that closes it. The first flush is stamped BEFORE the persisted step's
 * instant, which is the real ordering — the chunk is delivered while the step is still
 * being written, so `created_at` is later.
 */
async function deliverLiveTurn(
  view: Awaited<ReturnType<typeof freshStore>>,
  segments: SegmentDelivery[],
  ids: ReturnType<typeof stepIdsFor>,
) {
  const store = view.result.current;
  segments.forEach((segment, index) => {
    if (segment.thought) {
      act(() => {
        store.appendRealtime(SID, thinkingRow(
          `rt-think-${segment.blockKey}`,
          segment.thought!,
          segment.stepOffsetMs - 300,
          `${segment.blockKey}#thought`,
        ));
      });
    }
    const splitAt = Math.ceil(segment.text.length / 2);
    act(() => {
      store.updateStreaming(SID, segment.text.slice(0, splitAt), 'agy', {
        blockKey: segment.blockKey,
        timestamp: at(segment.stepOffsetMs - 200),
      });
      // The boundary flush carries a later frame; the block must keep its own clock.
      store.updateStreaming(SID, segment.text, 'agy', {
        blockKey: segment.blockKey,
        timestamp: at(segment.stepOffsetMs),
      });
      store.finalizeStreaming(SID, { blockKey: segment.blockKey });
    });
    if (segment.toolId) {
      act(() => {
        store.appendRealtime(SID, toolRow(ids[index].tool, segment.stepOffsetMs));
      });
    }
  });
}

/**
 * The persisted transcript the AC1 normalization produces for the same turn: each
 * narration step carries prose AND its tool call at the step's own instant, with the
 * prose row first; the body step carries prose only.
 */
function historyForTurn(segments: SegmentDelivery[], ids: ReturnType<typeof stepIdsFor>): NormalizedMessage[] {
  const rows: NormalizedMessage[] = [userRow('u1', -1000)];
  segments.forEach((segment, index) => {
    if (segment.thought) {
      rows.push(thinkingRow(`agy-thinking-${index + 1}`, segment.thought, segment.stepOffsetMs));
    }
    rows.push(assistantRow(ids[index].assistant, segment.text, segment.stepOffsetMs));
    if (segment.toolId) {
      rows.push(toolRow(ids[index].tool, segment.stepOffsetMs));
    }
  });
  return rows;
}

const WITH_THINKING: SegmentDelivery[] = [
  { blockKey: `${TURN}-1`, text: NARRATION_ONE, stepOffsetMs: 1000, thought: THOUGHT_ONE, toolId: 'tool-1' },
  { blockKey: `${TURN}-2`, text: NARRATION_TWO, stepOffsetMs: 3000, thought: THOUGHT_TWO, toolId: 'tool-2' },
  { blockKey: `${TURN}-3`, text: BODY, stepOffsetMs: 5000, thought: THOUGHT_THREE },
];

const WITHOUT_THINKING: SegmentDelivery[] = WITH_THINKING.map((segment) => ({ ...segment, thought: undefined }));

/** Live-only, mixed (refresh keeps live rows), and reloaded (fresh store, history only). */
async function readAllThree(segments: SegmentDelivery[]) {
  const ids = stepIdsFor(segments);
  const history = historyForTurn(segments, ids);

  const liveView = await freshStore([userRow('u1', -1000)]);
  await deliverLiveTurn(liveView, segments, ids);
  const live = assistantTexts(liveView.result.current.getMessages(SID));

  sessionMessages.mockResolvedValue(historyOf(history));
  await act(async () => {
    await liveView.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
  });
  const mixed = assistantTexts(liveView.result.current.getMessages(SID));

  const reloadedView = await freshStore(history);
  const reloaded = assistantTexts(reloadedView.result.current.getMessages(SID));

  return { live, mixed, reloaded };
}

describe('a segmented agy turn keeps the same prose rows across a refresh', () => {
  it('draws [narration, narration, body] live, when the history lands, and after a reload', async () => {
    // The fixture is the real turn's shape: three prose segments of 77 / 23 / 2741.
    assert.equal(NARRATION_ONE.length, 77);
    assert.equal(NARRATION_TWO.length, 23);
    assert.equal(BODY.length, 2741);

    const { live, mixed, reloaded } = await readAllThree(WITH_THINKING);
    const expected = [NARRATION_ONE, NARRATION_TWO, BODY];

    assert.deepEqual(live, expected, 'live must draw the three segments once each, in order');
    assert.equal(
      JSON.stringify(mixed),
      JSON.stringify(live),
      `the history landing beside the live rows must not change the prose sequence`,
    );
    assert.equal(
      JSON.stringify(reloaded),
      JSON.stringify(live),
      'the reloaded transcript must be character-identical to the live one',
    );
    assert.equal(reloaded.length, live.length, 'the refresh must not add or drop a prose row');
  });

  it('holds the same parity when neither side draws a thinking row', async () => {
    const ids = stepIdsFor(WITHOUT_THINKING);
    const liveView = await freshStore([userRow('u1', -1000)]);
    await deliverLiveTurn(liveView, WITHOUT_THINKING, ids);

    const liveRows = liveView.result.current.getMessages(SID);
    assert.equal(
      liveRows.filter((row) => row.kind === 'thinking').length,
      0,
      `this arm's live fixture must carry no Think row; got: ${describeRows(liveRows)}`,
    );
    const before = assistantTexts(liveRows);
    assert.deepEqual(before, [NARRATION_ONE, NARRATION_TWO, BODY]);

    const history = historyForTurn(WITHOUT_THINKING, ids);
    assert.equal(
      history.filter((row) => row.kind === 'thinking').length,
      0,
      'this arm\'s history fixture must carry no Think row',
    );

    sessionMessages.mockResolvedValue(historyOf(history));
    await act(async () => {
      await liveView.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
    });
    const mixedRows = liveView.result.current.getMessages(SID);
    assert.equal(
      mixedRows.filter((row) => row.kind === 'thinking').length,
      0,
      `the mixed transcript must still carry no Think row; got: ${describeRows(mixedRows)}`,
    );
    assert.equal(
      JSON.stringify(assistantTexts(mixedRows)),
      JSON.stringify(before),
      `without Think rows the mixed sequence must still be identical; got: ${describeRows(mixedRows)}`,
    );

    const reloadedView = await freshStore(history);
    const reloadedRows = reloadedView.result.current.getMessages(SID);
    assert.equal(
      reloadedRows.filter((row) => row.kind === 'thinking').length,
      0,
      'the reloaded transcript must still carry no Think row',
    );
    assert.equal(
      JSON.stringify(assistantTexts(reloadedRows)),
      JSON.stringify(before),
      `without Think rows the reloaded sequence must still be identical; got: ${describeRows(reloadedRows)}`,
    );
  });
});
