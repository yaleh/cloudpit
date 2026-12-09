import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { describe, it, vi } from 'vitest';

import { turnIdentityOfBlock, useSessionStore } from '@/modules/chat-session';
import type { NormalizedMessage } from '@/shared/types';

/**
 * Which turn a live row belongs to, when that turn has no user row of its own.
 *
 * `turnEchoMembership` used to locate a live row's turn by counting the user rows
 * before it, then taking the same-ordinal user row in the persisted page as the
 * turn's opening row. The premise — every turn opens with a `USER_INPUT` row — is
 * false for the turns a host opens on its own behalf: a background-task
 * completion arrives as a `SYSTEM_MESSAGE`, and the agy history read drops that
 * row, so such a turn persists as assistant rows only, with no user row anywhere.
 * Its live reply then borrowed the ordinal of the user turn before it and was
 * searched in THAT turn's range.
 *
 * It reads correct today only because the two turns happen to say different
 * things (`fa7c8f24…` turns `3f835638` / `6c7d4f01`): a first-match search across
 * the borrowed range still lands on the right row. The moment two adjacent turns
 * repeat the same words — "继续", "好", "yes" — the earlier turn's row is taken
 * for the current turn's echo, its identity is handed the live row's block key,
 * and the current turn is retired before it was ever drawn.
 *
 * These cases pin the mechanism, not the wording of a reply:
 *
 *  1. a turn with no user row is attributed to ITS OWN rows, so the surviving
 *     row carries that turn's block key — even when the previous turn said the
 *     same thing (the red baseline below is exactly the first-match collision);
 *  2. the negative control: two adjacent turns that BOTH have a user row and
 *     read the same stay two replies, each with its own turn's key.
 *
 * The store labels the earlier turn's persisted rows with its block key as that
 * turn's own refresh lands (`pruneRealtimeSupersededByServer` carries the key
 * onto the row that supersedes the live copy). That label is the turn identity
 * the location reads: a live row's block names `<turn>-<segment>`, so rows that
 * share the turn half are that turn's, and the rows of a no-user turn are the
 * ones after the last row labelled for a DIFFERENT turn.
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

const SID = 'agy-turn-membership';
const BODY = 'the reply both turns happen to give';

/** A row as the store holds it. Provider `agy`: block keys are `<turn>-<segment>`. */
const msg = (over: Partial<NormalizedMessage>): NormalizedMessage => ({
  provider: 'agy',
  sessionId: SID,
  ...over,
} as NormalizedMessage);

const BASE = Date.parse('2026-12-09T02:15:30.000Z');
const at = (offsetMs: number) => new Date(BASE + offsetMs).toISOString();

const userRow = (id: string, offsetMs: number) => msg({
  id,
  kind: 'text',
  role: 'user',
  content: `prompt ${id}`,
  timestamp: at(offsetMs),
});

const serverReply = (id: string, offsetMs: number, content: string = BODY) => msg({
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

const assistantTexts = (rows: NormalizedMessage[]): string[] =>
  rows
    .filter((row) => row.kind === 'text' && row.role === 'assistant')
    .map((row) => row.content ?? '');

const describeRows = (rows: NormalizedMessage[]) =>
  rows
    .filter((row) => row.role !== 'user')
    .map((row) => `${row.id}[${row.blockKey ?? '-'}]=${JSON.stringify((row.content ?? '').slice(0, 12))}`)
    .join(' → ');

/** The assistant row that was handed `blockKey`, if any — the turn's survivor. */
const rowCarrying = (rows: NormalizedMessage[], blockKey: string): NormalizedMessage | undefined =>
  rows.find((row) => row.blockKey === blockKey);

/**
 * A store with no history, then a turn streamed live and followed by the refresh
 * that persists it. Returns the view so the caller can stream the next turn.
 *
 * The streamed turn is settled (`finalizeStreaming`) into a block-keyed `text`
 * row: that is the state `pruneRealtimeSupersededByServer` reads when it decides
 * whether the persisted page now owns the reply.
 */
async function streamTurnAndRefresh(
  view: Awaited<ReturnType<typeof freshStore>>,
  opts: {
    blockKey: string;
    history: NormalizedMessage[];
    /** The live row's first-frame stamp; must sit after its own server row. */
    liveAt: number;
    /** The live reply's text; defaults to the repeated body. */
    body?: string;
  },
) {
  const body = opts.body ?? BODY;
  vi.setSystemTime(BASE + opts.liveAt);
  act(() => {
    view.result.current.updateStreaming(SID, body, 'agy', {
      blockKey: opts.blockKey,
      timestamp: at(opts.liveAt),
    });
    view.result.current.finalizeStreaming(SID, { blockKey: opts.blockKey });
  });

  sessionMessages.mockResolvedValue(historyOf(opts.history));
  await act(async () => {
    await view.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
  });
}

async function freshStore() {
  sessionMessages.mockResolvedValue(historyOf([]));
  const view = renderHook(() => useSessionStore());
  await act(async () => {
    // First load of the session: nothing persisted yet.
    await view.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
  });
  return view;
}

describe('a turn with no user row is located by its own block identity', () => {
  it('attributes the reply to its own turn even when the previous turn reads the same', async () => {
    const view = await freshStore();

    // Turn one has a user row; it streams and persists, so its server row is
    // labelled with turn one's block key by the ordinary refund path.
    await streamTurnAndRefresh(view, {
      blockKey: 'agy-1-1',
      history: [userRow('u1', 0), serverReply('srv-turn1', 1000)],
      liveAt: 1500,
    });
    const afterTurnOne = view.result.current.getMessages(SID);
    assert.equal(
      rowCarrying(afterTurnOne, 'agy-1-1')?.id,
      'srv-turn1',
      `the first turn's persisted row must carry its block key, got: ${describeRows(afterTurnOne)}`,
    );

    // Turn two was opened by a background-task notification: a SYSTEM_MESSAGE
    // followed by its reply, no USER_INPUT row at all, and the history read
    // drops the notification. Its reply is word-for-word turn one's.
    sessionMessages.mockResolvedValue(historyOf([
      userRow('u1', 0),
      serverReply('srv-turn1', 1000),
      serverReply('srv-turn2', 3000),
    ]));
    vi.setSystemTime(BASE + 4000);
    act(() => {
      view.result.current.updateStreaming(SID, BODY, 'agy', {
        blockKey: 'agy-2-1',
        timestamp: at(4000),
      });
      view.result.current.finalizeStreaming(SID, { blockKey: 'agy-2-1' });
    });
    const liveRows = view.result.current.getMessages(SID);
    assert.equal(
      assistantTexts(liveRows).length,
      2,
      `live: turn one and turn two each draw their reply once, got: ${describeRows(liveRows)}`,
    );
    assert.match(
      String(rowCarrying(liveRows, 'agy-2-1')?.id),
      /^live:/,
      'premise: before the refresh the live reply owns its own key',
    );

    await act(async () => {
      await view.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
    });

    const mixed = view.result.current.getMessages(SID);
    const turnTwo = rowCarrying(mixed, 'agy-2-1');
    assert.equal(
      turnTwo?.id,
      'srv-turn2',
      `the second turn's own persisted row must survive the refresh under its key; `
        + `got: ${describeRows(mixed)}`,
    );
    assert.equal(
      rowCarrying(mixed, 'agy-1-1')?.id,
      'srv-turn1',
      `the first turn must keep ITS key (a first-match collision hands it to turn two); `
        + `got: ${describeRows(mixed)}`,
    );
    assert.equal(
      assistantTexts(mixed).length,
      2,
      `mixed: each turn's reply draws exactly once, got: ${describeRows(mixed)}`,
    );
    assert.equal(
      JSON.stringify(assistantTexts(mixed)),
      JSON.stringify(assistantTexts(liveRows)),
      `the history landing beside the live row must not change the reply sequence, got: ${describeRows(mixed)}`,
    );

  });
});

describe('the no-user turn draws its own reply once across live, mixed and reload', () => {
  /**
   * The real `fa7c8f24…` shape: turns `3f835638` and `6c7d4f01` say DIFFERENT
   * things (2422 vs 153 chars), so the refresh parity below is about turn
   * membership, not about the adjacent-echo collapse (which joins two history
   * rows only when they are word-for-word the same and carry no block key — the
   * identical-text arm above deliberately stops at the attribution reading).
   */
  const PRIOR_BODY = 'the previous turn says something else entirely';

  it('keeps one row per turn, character-identical, from live to reload', async () => {
    const view = await freshStore();

    await streamTurnAndRefresh(view, {
      blockKey: 'agy-1-1',
      history: [userRow('u1', 0), serverReply('srv-turn1', 1000, PRIOR_BODY)],
      liveAt: 1500,
      body: PRIOR_BODY,
    });

    // Turn two (host-opened, no user row) streams its own reply.
    sessionMessages.mockResolvedValue(historyOf([
      userRow('u1', 0),
      serverReply('srv-turn1', 1000, PRIOR_BODY),
      serverReply('srv-turn2', 3000),
    ]));
    vi.setSystemTime(BASE + 4000);
    act(() => {
      view.result.current.updateStreaming(SID, BODY, 'agy', {
        blockKey: 'agy-2-1',
        timestamp: at(4000),
      });
      view.result.current.finalizeStreaming(SID, { blockKey: 'agy-2-1' });
    });
    const live = assistantTexts(view.result.current.getMessages(SID));
    assert.deepEqual(live, [PRIOR_BODY, BODY], 'live: one row per turn');

    await act(async () => {
      await view.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
    });
    const mixedRows = view.result.current.getMessages(SID);
    assert.equal(
      rowCarrying(mixedRows, 'agy-2-1')?.id,
      'srv-turn2',
      `mixed: the host-opened turn's own row survives under its key; got: ${describeRows(mixedRows)}`,
    );
    assert.deepEqual(
      assistantTexts(mixedRows),
      live,
      `mixed: the reply sequence does not change when history lands; got: ${describeRows(mixedRows)}`,
    );

    const reloadedView = await freshStore();
    sessionMessages.mockResolvedValue(historyOf([
      userRow('u1', 0),
      serverReply('srv-turn1', 1000, PRIOR_BODY),
      serverReply('srv-turn2', 3000),
    ]));
    await act(async () => {
      await reloadedView.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
    });
    const reloaded = assistantTexts(reloadedView.result.current.getMessages(SID));
    assert.equal(
      JSON.stringify(reloaded),
      JSON.stringify(live),
      `reload: the transcript is character-identical; got: ${describeRows(reloadedView.result.current.getMessages(SID))}`,
    );
    assert.equal(reloaded.length, 2, 'each turn still draws its reply once after the reload');
  });
});

describe('two adjacent turns that both have a user row stay two replies', () => {
  it('gives each turn its own reply even when they read the same', async () => {
    const view = await freshStore();

    await streamTurnAndRefresh(view, {
      blockKey: 'agy-1-1',
      history: [userRow('u1', 0), serverReply('srv-turn1', 1000)],
      liveAt: 1500,
    });
    await streamTurnAndRefresh(view, {
      blockKey: 'agy-2-1',
      history: [
        userRow('u1', 0),
        serverReply('srv-turn1', 1000),
        userRow('u2', 2000),
        serverReply('srv-turn2', 3000),
      ],
      liveAt: 3500,
    });

    const rows = view.result.current.getMessages(SID);
    assert.equal(
      rowCarrying(rows, 'agy-1-1')?.id,
      'srv-turn1',
      `the first turn keeps its own reply; got: ${describeRows(rows)}`,
    );
    assert.equal(
      rowCarrying(rows, 'agy-2-1')?.id,
      'srv-turn2',
      `the second turn keeps its own reply; got: ${describeRows(rows)}`,
    );
    assert.equal(
      assistantTexts(rows).length,
      2,
      `two turns that read the same are two replies, got: ${describeRows(rows)}`,
    );
  });
});

describe('only a structural segment half names a turn', () => {
  /**
   * An opaque block id (codex names a block by its item id alone) must not be
   * read as "its own turn": its rows never share an id, so identity would never
   * match, and the after-previous boundary would name the page's last row as the
   * previous turn and return an empty range — suppressing the user-ordinal
   * fallback that folds an echo for such providers. `workSegmentAnchorStability`
   * pins the product consequence (a realtime duplicate must still fold); this is
   * the unit-level reading of the rule that keeps it reachable.
   */
  it('returns null for an opaque key and the turn half for a segmented key', () => {
    assert.equal(turnIdentityOfBlock('block-a1'), null);
    assert.equal(turnIdentityOfBlock('item_0f3a91'), null);
    assert.equal(turnIdentityOfBlock(undefined), null);
    assert.equal(turnIdentityOfBlock('agy-2-1'), 'agy-2');
    assert.equal(turnIdentityOfBlock('agy-2-1#thought'), 'agy-2');
    assert.equal(turnIdentityOfBlock('msg_01ABC:3'), 'msg_01ABC');
  });
});

/**
 * A tail page read only from history now names its own turns.
 *
 * Before the history reader stamped a `blockKey`, a page whose window started
 * past the turn-opening row was indistinguishable turn by turn: every assistant
 * row was unlabelled, the user-ordinal fallback found no user row, and
 * `pruneRealtimeSupersededByServer` could not retire a live reply that was
 * already on disk. The rows below are the reader's measured output for the
 * `agy-contract` case of the same name: `agy-<session>-<turn>-<segment>`, the
 * turn half shared with the live driver's own key. A tail page like this can be
 * a session's *first* load — the store has never streamed these turns, so it
 * has no live label to paste back onto them.
 */
describe('a history-only tail page carries its own turn identity', () => {
  /** One persisted assistant row as the history reader stamps it. */
  const historyRow = (
    id: string,
    turn: number,
    segment: number,
    offsetMs: number,
    content: string = BODY,
  ) => msg({
    id,
    kind: 'text',
    role: 'assistant',
    content,
    timestamp: at(offsetMs),
    blockKey: `agy-${SID}-${turn}-${segment}`,
  });

  /**
   * A persisted tool frame of `turn`, as a history read emits it: live tool
   * frames carry no block key, so neither does this row. It sits between the
   * turn's reply and the live copy, which is what makes an unretired live row
   * visible as a duplicate instead of being folded by the adjacent-echo pass.
   */
  const historyToolRow = (id: string, turn: number, offsetMs: number) => msg({
    id,
    kind: 'tool_use',
    toolName: 'run_command',
    toolId: `agy-tool-${turn}`,
    timestamp: at(offsetMs),
  });

  /** Load `page` as a history-only tail, then stream `liveTurn` and refresh. */
  async function loadTailPageAndRefresh(
    page: NormalizedMessage[],
    liveTurn: number,
    liveAt: number,
  ) {
    const view = await freshStore();
    sessionMessages.mockResolvedValue(historyOf(page));
    vi.setSystemTime(BASE + liveAt);
    act(() => {
      view.result.current.updateStreaming(SID, BODY, 'agy', {
        blockKey: `agy-${SID}-${liveTurn}-1`,
        timestamp: at(liveAt),
      });
      view.result.current.finalizeStreaming(SID, { blockKey: `agy-${SID}-${liveTurn}-1` });
    });
    await act(async () => {
      await view.result.current.fetchFromServer(SID, { limit: 20, offset: 0 });
    });
    return view.result.current.getMessages(SID);
  }

  it('A: every host-opened turn draws its reply once, even when all of them read the same', async () => {
    const rows = await loadTailPageAndRefresh(
      [
        historyRow('agy-assistant-21', 2, 1, 1000),
        historyRow('agy-assistant-23', 3, 1, 2000),
        historyRow('agy-assistant-25', 4, 1, 3000),
        historyToolRow('agy-tool-4-0', 4, 3500),
      ],
      4,
      4000,
    );

    assert.deepEqual(
      assistantTexts(rows),
      [BODY, BODY, BODY],
      `one reply per turn, not a row lost to the echo fold or the live copy left beside it; got: ${describeRows(rows)}`,
    );
    assert.equal(
      rowCarrying(rows, `agy-${SID}-4-1`)?.id,
      'agy-assistant-25',
      `the streaming turn's own persisted row survives under its key; got: ${describeRows(rows)}`,
    );
    assert.deepEqual(
      rows.filter((row) => row.kind === 'text').map((row) => row.id),
      ['agy-assistant-21', 'agy-assistant-23', 'agy-assistant-25'],
      `each same-text turn keeps its own row; got: ${describeRows(rows)}`,
    );
    assert.ok(
      !rows.some((row) => String(row.id).startsWith('live:')),
      `the live copy is retired onto its own persisted row; got: ${describeRows(rows)}`,
    );
  });

  it('C: the target persisted row is recognized although the earlier turn reads the same', async () => {
    const rows = await loadTailPageAndRefresh(
      [
        historyRow('agy-assistant-31', 2, 1, 1000),
        historyRow('agy-assistant-33', 3, 1, 2000),
        historyToolRow('agy-tool-3-0', 3, 2500),
      ],
      3,
      3000,
    );

    assert.equal(
      rowCarrying(rows, `agy-${SID}-3-1`)?.id,
      'agy-assistant-33',
      `the target turn's persisted row is the one the live echo joins; got: ${describeRows(rows)}`,
    );
    assert.equal(
      rowCarrying(rows, `agy-${SID}-2-1`)?.id,
      'agy-assistant-31',
      `the earlier turn keeps ITS own row and key; got: ${describeRows(rows)}`,
    );
    assert.equal(
      assistantTexts(rows).length,
      2,
      `live and persisted draw once per turn; got: ${describeRows(rows)}`,
    );
  });

  it('B: identity, not text or position, decides the match', async () => {
    // The negative control: the live row belongs to the earlier turn even though
    // the newer, word-for-word identical row sits below it. If the merge ever
    // widened to a text or position match, this arm would retire onto
    // `agy-assistant-43` instead. It reads the same before and after the history
    // stamp — the fix adds the label, it does not change how a label is used.
    const rows = await loadTailPageAndRefresh(
      [
        historyRow('agy-assistant-41', 2, 1, 1000),
        historyRow('agy-assistant-43', 3, 1, 2000),
      ],
      2,
      3000,
    );

    assert.equal(
      rowCarrying(rows, `agy-${SID}-2-1`)?.id,
      'agy-assistant-41',
      `the live echo joins its own turn's row; got: ${describeRows(rows)}`,
    );
    assert.equal(
      rowCarrying(rows, `agy-${SID}-3-1`)?.id,
      'agy-assistant-43',
      `the later same-text turn is left alone; got: ${describeRows(rows)}`,
    );
    assert.equal(
      assistantTexts(rows).length,
      2,
      `two turns that read the same stay two replies; got: ${describeRows(rows)}`,
    );
  });
});

