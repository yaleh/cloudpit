import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import { normalizedToChatMessages, useChatRealtimeHandlers, useSessionStore } from '@/modules/chat-session';
import type { SessionStore } from '@/modules/chat-session';
import type { NormalizedMessage, ProjectSession, ServerEvent } from '@/shared/types';
import fixture from '@/modules/chat/tests/fixtures/codebuddyShownExceedsTotal.ws-frames.json';

/**
 * `Showing X of Y messages` has to stay a true reading while a CodeBuddy turn
 * streams: X (the rows the transcript draws) must not overtake Y (the session's
 * persisted total), and one tool call must draw one tool group.
 *
 * Measured on the live app (2026-12-11, :3001, session `cb4cc44a-…`): the header
 * climbed `Showing 116 of 284` → `121` → `169` → `199` → **`355 of 314`**, and a
 * work segment whose 77 distinct tool calls drew 150 rows. One history fetch
 * later it fell to `245 of 348`; the 150 rows were the same call re-drawn 3–19
 * times. Three sibling tasks fixed the producers (live tool-row upsert, live ↔
 * persisted tool identity, and replay-frame folding); this file is the
 * regression gate that pins their result.
 *
 * The fixture is a slice of a REAL CodeBuddy resident turn (six sequential Bash
 * calls, 30 `tool_use` frames for 6 distinct `toolCallId`s, 23 thought chunks),
 * captured over the real WebSocket protocol, plus the REST history page the same
 * turn persisted. It is replayed through the real `useChatRealtimeHandlers` and
 * `useSessionStore`, and the assertions read the rows the transcript would draw
 * — not handler call counts. Failures print the row ids and the per-call count
 * so a red is a reading, not a boolean.
 */

type FixtureFrame = {
  kind: string;
  sessionId?: string;
  id?: string;
  toolId?: string;
  toolName?: string;
  blockKey?: string;
  content?: string;
  [key: string]: unknown;
};

const frames = fixture.frames as unknown as FixtureFrame[];
const history = fixture.history as unknown as {
  messages: NormalizedMessage[];
  total: number;
  hasMore: boolean;
  startIndex: number;
};

const SID = fixture.provenance.sessionId;
const TOOL_IDS = fixture.provenance.slice.distinctToolCallIds;
const TOOL_USE_FRAMES = fixture.provenance.slice.toolUseFrames;
const TOOL_RESULT_FRAMES = fixture.provenance.slice.toolResultFrames;
const THINKING_FRAMES = fixture.provenance.slice.thinking;

const sessionMessages = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
      sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    },
  },
}));

// Module scope keeps the handler's effect from rebinding to a new object.
const selectedSession = { id: SID } as ProjectSession;

const renderChat = () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const streamTimerRef = { current: null as number | null };
  const accumulatedStreamRef = { current: '' };

  const view = renderHook(() => {
    const sessionStore = useSessionStore();

    useChatRealtimeHandlers({
      isActive: true,
      subscribe: (fn) => {
        listener = fn;
        return () => { listener = null; };
      },
      provider: 'codebuddy',
      selectedSession,
      currentSessionId: SID,
      setLiveFrame: () => {},
      pendingPermissionRequests: [],
      setPendingPermissionRequests: () => {},
      streamTimerRef,
      accumulatedStreamRef,
      lastSeqRef: { current: new Map() },
      statusCheckSentAtRef: { current: new Map() },
      requestLatestMessages: async () => {},
      sessionStore,
    });

    return sessionStore;
  });

  return {
    store: view.result.current,
    dispatch: (event: ServerEvent) => listener?.(event),
  };
};

/** A reading of one row, by the identity the transcript groups it under. */
const rowLabel = (row: NormalizedMessage): string => `${row.kind}:${row.toolId ?? row.id}`;

const describeRows = (rows: readonly NormalizedMessage[]): string =>
  rows.map(rowLabel).join(' | ');

const liveRowsOf = (store: SessionStore): NormalizedMessage[] =>
  store.getSessionSlot(SID)?.realtimeMessages ?? [];

const mergedRowsOf = (store: SessionStore): NormalizedMessage[] => store.getMessages(SID);

const totalOf = (store: SessionStore): number => store.getSessionSlot(SID)?.total ?? -1;

/** `shown=…/total=…` plus the rows, the readable form of the defect. */
const countReading = (rows: readonly NormalizedMessage[], total: number): string =>
  `shown=${rows.length}/total=${total}; rows: ${describeRows(rows)}`;

const toolRowsFor = (rows: readonly NormalizedMessage[], kind: 'tool_use' | 'tool_result', callId: string): NormalizedMessage[] =>
  rows.filter((row) => row.kind === kind && row.toolId === callId);

/**
 * One tool call draws one row per kind: a `tool_use` and the `tool_result` that
 * settles it. The old store appended every preview/progress frame, so the same
 * `toolCallId` appeared 3–19 times.
 */
const assertOneGroupPerCall = (rows: readonly NormalizedMessage[], label: string): void => {
  const callIds = [...new Set(rows.filter((row) => row.toolId).map((row) => row.toolId as string))];
  for (const callId of callIds) {
    const uses = toolRowsFor(rows, 'tool_use', callId);
    const results = toolRowsFor(rows, 'tool_result', callId);
    assert.ok(
      uses.length <= 1,
      `${label}: same toolCallId ${callId} drew ${uses.length} tool_use rows (one call must draw one); rows: ${describeRows(rows)}`,
    );
    assert.ok(
      results.length <= 1,
      `${label}: same toolCallId ${callId} drew ${results.length} tool_result rows (one call must draw one); rows: ${describeRows(rows)}`,
    );
  }
};

const replay = (dispatch: (event: ServerEvent) => void, sequence: readonly FixtureFrame[]): void => {
  for (const frame of sequence) dispatch(frame as unknown as ServerEvent);
  act(() => { vi.advanceTimersByTime(500); });
};

const toolFrames = frames.filter((frame) => frame.kind === 'tool_use' || frame.kind === 'tool_result');

beforeEach(() => {
  sessionMessages.mockReset();
  sessionMessages.mockResolvedValue({
    ok: true,
    json: async () => ({ data: history }),
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the fixture is the recorded CodeBuddy turn, not invented frames', () => {
  it('carries the recorded frame census and the defect reading that opened the task', () => {
    assert.equal(new Set(frames.map((frame) => frame.sessionId)).size, 1, 'every frame belongs to the one session');
    assert.equal(frames.filter((frame) => frame.kind === 'tool_use').length, TOOL_USE_FRAMES);
    assert.equal(frames.filter((frame) => frame.kind === 'tool_result').length, TOOL_RESULT_FRAMES);
    assert.equal(frames.filter((frame) => frame.kind === 'thinking').length, THINKING_FRAMES);
    assert.equal(new Set(frames.filter((frame) => frame.toolId).map((frame) => frame.toolId)).size, TOOL_IDS);

    assert.equal(TOOL_USE_FRAMES, 30, 'the slice keeps every recorded tool_use frame');
    assert.equal(TOOL_IDS, 6, 'thirty frames carry six distinct calls — the duplication the defect is made of');
    assert.ok(
      TOOL_USE_FRAMES > TOOL_IDS * 4,
      'the slice must keep many frames per call; a one-frame-per-call fixture cannot reproduce the duplicate rows',
    );
    assert.equal(fixture.provenance.defectReading.frames, 6134);
    assert.equal(fixture.provenance.defectReading.distinctToolCallIds, 77);
    assert.equal(fixture.provenance.defectReading.maxFramesPerToolCall, 19);
  });

  it('mirrors the fixed REST identity: a persisted tool_use is addressed by its callId', () => {
    const persistedTools = history.messages.filter((message) => message.kind === 'tool_use');
    assert.equal(persistedTools.length, TOOL_IDS, 'the history page holds one row per call');
    for (const row of persistedTools) {
      assert.equal(row.toolId, row.id, `persisted tool_use ${row.toolId} must be addressed by its callId; got id=${row.id}`);
      assert.ok(row.toolResult, `persisted tool_use ${row.toolId} must carry the call's output`);
    }
    for (const frame of frames.filter((entry) => entry.kind === 'tool_use' || entry.kind === 'tool_result')) {
      assert.equal(frame.id, frame.toolId, `live ${frame.kind} frame ${frame.toolId} must carry toolCallId as its id`);
    }
  });
});

describe('a recorded CodeBuddy turn replays without duplicating tool rows', () => {
  it('folds 30 tool_use frames and 6 result frames into one group per call, and folds thoughts into one row', () => {
    const { store, dispatch } = renderChat();

    replay(dispatch, frames);

    const live = liveRowsOf(store);
    assertOneGroupPerCall(live, 'live window');

    const distinctCalls = new Set(live.filter((row) => row.kind === 'tool_use').map((row) => row.toolId));
    assert.equal(
      distinctCalls.size,
      TOOL_IDS,
      `the ${TOOL_IDS} recorded calls must each draw a row; rows: ${describeRows(live)}`,
    );

    const toolUses = live.filter((row) => row.kind === 'tool_use');
    assert.equal(
      toolUses.length,
      TOOL_IDS,
      `${TOOL_USE_FRAMES} tool_use frames must draw ${TOOL_IDS} rows, not ${TOOL_USE_FRAMES}; rows: ${describeRows(live)}`,
    );
    assert.ok(
      toolUses.every((row) => row.toolName === 'Bash'),
      'every call in this turn is the same tool name — the rows are separated by toolCallId, not by name',
    );
    assert.equal(
      new Set(toolUses.map((row) => row.toolId)).size,
      TOOL_IDS,
      'same toolName must not merge distinct toolIds; rows: ' + describeRows(live),
    );

    const thoughts = live.filter((row) => row.kind === 'thinking');
    assert.equal(thoughts.length, 1, `${THINKING_FRAMES} thought chunks of one block must draw one row; got ${thoughts.length}`);
    const expectedThought = frames
      .filter((frame) => frame.kind === 'thinking')
      .map((frame) => frame.content ?? '')
      .join('');
    assert.equal(thoughts[0].content, expectedThought, 'the thought row holds every chunk, in arrival order');

    const textRows = live.filter((row) => row.kind === 'text');
    assert.equal(textRows.length, 1, 'the streamed reply must draw one row; got ' + textRows.length);
    assert.equal(textRows[0].content, 'DONE');
    assert.notEqual(textRows[0].blockKey, thoughts[0].blockKey, 'the thought and the reply are distinct blocks');

    // No history has been read, so there is no persisted total to compare to
    // yet; this arm pins the ROWS. The two count arms below pin shown ≤ total.
    assert.equal(totalOf(store), 0, 'no history read yet');
  });

  it('keeps shown within total in the window with no history fetch, with the whole turn persisted', async () => {
    const { store, dispatch } = renderChat();

    await act(async () => { await store.fetchFromServer(SID, { limit: 50, offset: 0 }); });
    assert.equal(totalOf(store), fixture.provenance.slice.historyTotal, 'the history page is the turn persisted');

    // The duplicated-frame storm arrives after the read and before any refresh —
    // the window in which the live app read `Showing 355 of 314`.
    replay(dispatch, toolFrames);

    const merged = mergedRowsOf(store);
    const total = totalOf(store);
    assert.ok(
      merged.length <= total,
      `no-history-refetch window: ${countReading(merged, total)}`,
    );
    const drawn = normalizedToChatMessages(merged).length;
    assert.ok(
      drawn <= total,
      `no-history-refetch window (header reading): shown=${drawn}/total=${total}`,
    );
    assert.equal(total, fixture.provenance.slice.historyTotal, 'the live replay must not move the persisted total');
    assertOneGroupPerCall(merged, 'no-history-refetch window');

    const mergedToolUses = merged.filter((row) => row.kind === 'tool_use');
    assert.equal(mergedToolUses.length, TOOL_IDS, `the turn draws one tool row per call; got ${describeRows(merged)}`);
    assert.deepEqual(
      mergedToolUses.map((row) => row.toolId),
      frames.filter((frame) => frame.kind === 'tool_use').map((frame) => frame.toolId).filter((id, index, all) => all.indexOf(id) === index),
      'calls draw in the order they arrived',
    );
  });

  it('keeps shown within total after a history fetch and again after refreshLatest — no 355→245-sized jump', async () => {
    const { store, dispatch } = renderChat();

    // A reconnect mid-turn: the replay burst arrives before the client has read
    // the history page, then one read lands.
    replay(dispatch, frames);
    assert.equal(totalOf(store), 0, 'the burst is replayed with no persisted page yet');
    assertOneGroupPerCall(liveRowsOf(store), 'replay burst');

    await act(async () => { await store.fetchFromServer(SID, { limit: 50, offset: 0 }); });
    const afterFetch = mergedRowsOf(store);
    const fetchTotal = totalOf(store);
    assert.ok(
      afterFetch.length <= fetchTotal,
      `after one history fetch: ${countReading(afterFetch, fetchTotal)}`,
    );
    assert.equal(fetchTotal, fixture.provenance.slice.historyTotal);
    assertOneGroupPerCall(afterFetch, 'after one history fetch');
    const fetchedLabels = afterFetch.map(rowLabel);

    await act(async () => { await store.refreshLatestFromServer(SID, { limit: 50 }); });
    const afterRefresh = mergedRowsOf(store);
    const refreshTotal = totalOf(store);
    assert.ok(
      afterRefresh.length <= refreshTotal,
      `after refreshLatest: ${countReading(afterRefresh, refreshTotal)}`,
    );
    assert.equal(refreshTotal, fetchTotal, 'refreshLatest reads the same persisted turn, so the total is unchanged');
    assert.deepEqual(
      afterRefresh.map(rowLabel),
      fetchedLabels,
      `the refresh must not add, drop, or re-order rows; before: ${fetchedLabels.join(' | ')}; after: ${describeRows(afterRefresh)}`,
    );
    assertOneGroupPerCall(afterRefresh, 'after refreshLatest');
  });
});
