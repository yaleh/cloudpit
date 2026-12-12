import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';

/**
 * One CodeBuddy tool call, drawn 19 times.
 *
 * The server forwards every ACP frame for a call — the preview `tool_call` and
 * each `tool_call_update` progress frame — all carrying the same `toolCallId` as
 * the row's `id`. The store used to append them one by one (`Showing 355 of 314`
 * on a live turn; 150 rows in one work segment), because it only folded
 * block-keyed `text`/`thinking` frames. The normalizer's own comment claimed
 * `id = toolCallId` made the client update that row — no such upsert existed.
 *
 * These cases drive the real store through `appendRealtime`, so the reading is
 * the rows the transcript would draw, not the shape of a handler call.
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

const SID = 'cb4cc44a-0000-4000-8000-000000000000';
const CALL = 'chatcmpl-tool-8824cf57168e383c';
const BASE = Date.parse('2026-12-11T02:38:50.000Z');

const at = (offsetMs: number) => new Date(BASE + offsetMs).toISOString();

const frame = (over: Partial<NormalizedMessage>): NormalizedMessage => ({
  provider: 'codebuddy',
  sessionId: SID,
  ...over,
} as NormalizedMessage);

/** A preview/progress `tool_call` / `tool_call_update` frame, as the normalizer mints it. */
const toolUseFrame = (toolCallId: string, offsetMs: number, toolInput: unknown) => frame({
  id: toolCallId,
  toolId: toolCallId,
  kind: 'tool_use',
  toolName: 'DeferExecuteTool',
  toolInput,
  timestamp: at(offsetMs),
});

/** The terminal frame: the call's own account of how it ended. */
const toolResultFrame = (toolCallId: string, offsetMs: number, content: string) => frame({
  id: toolCallId,
  toolId: toolCallId,
  kind: 'tool_result',
  toolName: 'DeferExecuteTool',
  content,
  isError: false,
  status: 'completed',
  timestamp: at(offsetMs),
});

const rowsOf = (store: { getMessages: (sessionId: string) => NormalizedMessage[] }, kind: NormalizedMessage['kind']) =>
  store.getMessages(SID).filter((row) => row.kind === kind);

const describeRows = (rows: NormalizedMessage[]) => rows.map((row) => `${row.kind}:${row.id}`).join(' → ');

beforeEach(() => {
  sessionMessages.mockReset();
  sessionMessages.mockResolvedValue({
    ok: true,
    json: async () => ({ data: { messages: [], total: 0, hasMore: false } }),
  });
});

afterEach(() => {
  vi.resetModules();
});

async function freshStore() {
  const { useSessionStore } = await import('@/modules/chat-session');
  return renderHook(() => useSessionStore());
}

describe('one CodeBuddy tool call streams as one tool_use row plus its tool_result', () => {
  it('folds 18 preview/progress frames onto one tool_use row and settles one tool_result', async () => {
    const view = await freshStore();
    const store = view.result.current;

    // Frame 0 is the preview; frames 1..17 are progress updates whose fields
    // must win; the last frame is the terminal result.
    const PROGRESS_FRAMES = 17;
    act(() => { store.appendRealtime(SID, toolUseFrame(CALL, 0, { preview: 0 })); });
    for (let index = 1; index <= PROGRESS_FRAMES; index += 1) {
      act(() => {
        store.appendRealtime(SID, toolUseFrame(CALL, index, { preview: index, body: `progress-${index}` }));
      });
    }
    act(() => { store.appendRealtime(SID, toolResultFrame(CALL, PROGRESS_FRAMES + 1, 'tool output')); });

    const rows = store.getMessages(SID);
    const toolUseRows = rowsOf(store, 'tool_use');
    const toolResultRows = rowsOf(store, 'tool_result');

    assert.equal(toolUseRows.length, 1, `one call must draw one tool_use row; got ${describeRows(rows)}`);
    assert.equal(toolResultRows.length, 1, `one call must draw one tool_result row; got ${describeRows(rows)}`);
    assert.equal(rows.length, 2, `the call must draw exactly its two rows; got ${describeRows(rows)}`);

    const [toolUse] = toolUseRows;
    assert.equal(toolUse.id, CALL);
    assert.equal(toolUse.toolId, CALL);
    assert.equal(toolUse.timestamp, at(0), 'the first frame\'s timestamp must survive the fold');
    assert.deepEqual(
      toolUse.toolInput,
      { preview: PROGRESS_FRAMES, body: `progress-${PROGRESS_FRAMES}` },
      'a later frame\'s fields must win',
    );

    assert.equal(toolResultRows[0].id, CALL);
    assert.equal(toolResultRows[0].content, 'tool output', 'the terminal frame is the row that carries the output');
  });

  it('keeps two calls with the same tool name as two separate pairs, in arrival order', async () => {
    const view = await freshStore();
    const store = view.result.current;
    const CALL_A = 'chatcmpl-tool-aaaa';
    const CALL_B = 'chatcmpl-tool-bbbb';

    // Five frames per call: four preview/progress frames and the terminal result.
    for (let index = 0; index < 4; index += 1) {
      act(() => { store.appendRealtime(SID, toolUseFrame(CALL_A, index, { preview: index })); });
    }
    act(() => { store.appendRealtime(SID, toolResultFrame(CALL_A, 4, 'output A')); });
    for (let index = 0; index < 4; index += 1) {
      act(() => { store.appendRealtime(SID, toolUseFrame(CALL_B, 10 + index, { preview: index })); });
    }
    act(() => { store.appendRealtime(SID, toolResultFrame(CALL_B, 14, 'output B')); });

    const rows = store.getMessages(SID);
    assert.deepEqual(
      rowsOf(store, 'tool_use').map((row) => row.id),
      [CALL_A, CALL_B],
      `distinct calls must not merge by tool name; got ${describeRows(rows)}`,
    );
    assert.deepEqual(
      rowsOf(store, 'tool_result').map((row) => row.id),
      [CALL_A, CALL_B],
      `the two results must stay with their own calls; got ${describeRows(rows)}`,
    );
    assert.equal(rows.length, 4, `two calls draw four rows; got ${describeRows(rows)}`);
  });

  it('drops the live row once its persisted copy is on the server — one call, one group across a refresh', async () => {
    const view = await freshStore();
    const store = view.result.current;

    // The persisted transcript names each row by its own id; the live frame
    // names it by the provider's tool-call id. Only `toolId` is common to both.
    sessionMessages.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          messages: [
            frame({
              id: 'tool_use_abc',
              toolId: CALL,
              kind: 'tool_use',
              toolName: 'DeferExecuteTool',
              toolInput: { persisted: true },
              timestamp: at(0),
            }),
            frame({
              id: 'tool_use_def',
              toolId: CALL,
              kind: 'tool_result',
              toolName: 'DeferExecuteTool',
              content: 'persisted output',
              isError: false,
              timestamp: at(1),
            }),
          ],
          total: 2,
          hasMore: false,
        },
      }),
    });
    await act(async () => { await store.fetchFromServer(SID, { limit: 20, offset: 0 }); });

    act(() => { store.appendRealtime(SID, toolUseFrame(CALL, 2, { preview: 2 })); });
    act(() => { store.appendRealtime(SID, toolResultFrame(CALL, 3, 'live output')); });

    const rows = store.getMessages(SID);
    assert.equal(rowsOf(store, 'tool_use').length, 1, `a call must draw one tool_use group across a refresh; got ${describeRows(rows)}`);
    assert.equal(rowsOf(store, 'tool_result').length, 1, `a call must draw one tool_result group across a refresh; got ${describeRows(rows)}`);
    assert.equal(rowsOf(store, 'tool_use')[0].id, 'tool_use_abc', 'the persisted copy is the survivor');
  });

  it('leaves agy tool frames appending — the rule is scoped to the codebuddy frame contract', async () => {
    const view = await freshStore();
    const store = view.result.current;

    // agy's live tool rows are pinned by their own turn-granularity criteria;
    // this task must not change them. Pinned so a later agy change is deliberate.
    act(() => { store.appendRealtime(SID, { ...toolUseFrame(CALL, 0, { preview: 0 }), provider: 'agy' }); });
    act(() => { store.appendRealtime(SID, { ...toolUseFrame(CALL, 1, { preview: 1 }), provider: 'agy' }); });

    assert.equal(rowsOf(store, 'tool_use').length, 2, 'agy tool frames must still append one row per frame');
  });
});
