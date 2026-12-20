import assert from 'node:assert/strict';

import { describe, it } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';
import { computeMerged } from '@/modules/chat-session/store/core/sessionStoreRows';
import { pruneRealtimeSupersededByServer } from '@/modules/chat-session/store/session/sessionStoreTokenUsage';
import { createSessionStreamBuffers } from '@/modules/chat-session/store/workspace/sessionWorkspaceStreams';
import type { SessionStore } from '@/modules/chat-session/store/session/sessionStore';

/**
 * WHERE A REPLIED TWICE COMES FROM (agy + claude).
 *
 * The persisted page and the live row are joined by the block identity the
 * provider mints (or, when history carries none, by the same-turn text search):
 *
 *   agy live    `agy-<appSessionId>-<durable step anchor>-<segment>`
 *   agy history `agy-<sessionId>-<turn-opening step_index>-<segment>`
 *   claude live `<message.id>:<block index>`; claude history stamps the same
 *   key from the persisted row's API block index.
 *
 * The two agy halves agree because BOTH are the transcript's durable step
 * counter: the driver reads the step the prompt is about to occupy from the
 * same file before it writes it. They no longer depend on two turn counters
 * agreeing — a conversation resumed into a FRESH driver process used to number
 * its live turns from one again while the transcript kept counting from the
 * top, so the live row named an older turn than the persisted row of the same
 * reply. This file pins the ends:
 *
 *   1. aligned identity — the live copy is retired and the reply draws once;
 *   2. reset serial     — a live key that still names an older turn is NOT
 *                         retired (the join is by identity, never by text), so
 *                         the same prose is drawn twice: that is exactly why
 *                         the driver must mint the durable anchor;
 *   3. claude fallback  — the same-turn text search needs the turn's user row
 *                         in the page; a mid-turn tail window loses it;
 *   4. replay/duplicate — accumulation is keyed by frame identity, and a
 *                         persisted page naming one row id twice is one row.
 *
 * Nothing here mounts React, reads a file or calls the API: the three functions
 * under test are the production reductions, driven with plain rows.
 */

const SID = 'agy-reply-duplicate';
const BODY = 'the same reply drawn from the live row and the persisted page';
const BASE = Date.parse('2026-12-14T20:00:00.000Z');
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

/** A persisted assistant row, as the agy history reader stamps it. */
const serverReply = (id: string, blockKey: string, offsetMs: number) => msg({
  id,
  kind: 'text',
  role: 'assistant',
  content: BODY,
  blockKey,
  timestamp: at(offsetMs),
});

/** A settled live row, as the client holds it after `finalizeStreaming`. */
const liveReply = (blockKey: string, offsetMs: number) => msg({
  id: `live:${SID}:1`,
  kind: 'text',
  role: 'assistant',
  content: BODY,
  blockKey,
  timestamp: at(offsetMs),
});

const assistantTexts = (rows: NormalizedMessage[]): string[] =>
  rows.filter((row) => row.kind === 'text' && row.role === 'assistant').map((row) => row.content ?? '');

describe('agy live/persisted reply identity', () => {
  it('control: aligned turn identity retires the live copy and draws once', () => {
    const server = [
      userRow('u-turn-3', 0),
      serverReply('srv-turn-3', 'agy-3-1', 100),
    ];
    const live = liveReply('agy-3-1', 200);

    const pruned = pruneRealtimeSupersededByServer(server, [live], new Map());
    assert.equal(
      pruned.realtimeMessages.length,
      0,
      'the persisted row of the SAME turn must own the reply',
    );
    assert.equal(
      assistantTexts(computeMerged(pruned.serverMessages, pruned.realtimeMessages)).length,
      1,
    );
  });

  it('driver restart: the durable step anchor retires the live copy of the resumed turn', () => {
    // The transcript is on step 9; the live driver restarted, resumed the
    // conversation, and read the SAME step from the transcript before writing
    // the prompt, so both rows carry `agy-9-1`.
    const server = [
      userRow('u-turn-9', 0),
      serverReply('srv-turn-9', 'agy-9-1', 100),
    ];
    const live = liveReply('agy-9-1', 200);

    const pruned = pruneRealtimeSupersededByServer(server, [live], new Map());
    assert.equal(
      pruned.realtimeMessages.length,
      0,
      'the persisted row of the resumed turn must own the reply',
    );
    assert.equal(
      assistantTexts(computeMerged(pruned.serverMessages, pruned.realtimeMessages)).length,
      1,
      'the reply resumed across a driver restart draws once',
    );
  });

  it('a reset serial alone cannot join: identity, not text, makes the pair', () => {
    // What the driver used to mint in a fresh process: `agy-1-1` for a reply
    // the transcript persisted under `agy-9-1`. The two copies name different
    // turns, so the merge must NOT fold them by their identical prose — the
    // fix belongs in the key the driver mints (the durable step anchor), never
    // in a text guess here.
    const server = [
      userRow('u-turn-9', 0),
      serverReply('srv-turn-9', 'agy-9-1', 100),
    ];
    const live = liveReply('agy-1-1', 200);

    const pruned = pruneRealtimeSupersededByServer(server, [live], new Map());
    assert.equal(
      pruned.realtimeMessages.length,
      1,
      'a mismatched turn identity keeps the live row: the join is by identity',
    );
    assert.equal(
      assistantTexts(computeMerged(pruned.serverMessages, pruned.realtimeMessages)).length,
      2,
      'whether this double-draws follows the driver minting the durable anchor',
    );
  });
});

describe('claude live row + persisted echo identity', () => {
  it('control: a same-turn user row lets the live copy be retired', () => {
    const server = [
      userRow('u-claude-turn', 0),
      msg({ id: 'srv-claude', kind: 'text', role: 'assistant', content: BODY, timestamp: at(100) }),
    ];
    const live = liveReply('msg_claude_123:0', 200);

    const pruned = pruneRealtimeSupersededByServer(server, [live], new Map());
    assert.equal(
      pruned.realtimeMessages.length,
      0,
      'the text fallback finds the echo inside the turn opened by the user row',
    );
    assert.equal(
      assistantTexts(computeMerged(pruned.serverMessages, pruned.realtimeMessages)).length,
      1,
    );
  });

  it('a mid-turn tail window retires the live copy by block identity', () => {
    // A tail page that starts mid-turn: the prompt scrolled out of the window, so
    // the turn-opening user row is not there. A later row (here a tool row)
    // separates the echo from the live copy, so adjacency cannot fold them
    // either. The persisted echo carries the block key the Claude history read
    // stamps on it, which is the page's only turn identity — and that is enough.
    const server = [
      msg({
        id: 'srv-claude',
        kind: 'text',
        role: 'assistant',
        content: BODY,
        blockKey: 'msg_claude_123:0',
        timestamp: at(100),
      }),
      msg({ id: 'srv-tool', kind: 'tool_use', toolId: 'tool-1', toolName: 'Bash', timestamp: at(150) }),
    ];
    const live = liveReply('msg_claude_123:0', 200);

    const pruned = pruneRealtimeSupersededByServer(server, [live], new Map());
    assert.equal(
      pruned.realtimeMessages.length,
      0,
      'the persisted row of the SAME block owns the reply, with no user row on the page',
    );
    assert.equal(
      assistantTexts(computeMerged(pruned.serverMessages, pruned.realtimeMessages)).length,
      1,
      'the reply draws once although the tool row separates echo and live copy',
    );
  });

  it('legacy: an unkeyed persisted echo still misses, which is the fallback this narrows', () => {
    // The pre-fix shape: a provider/history that publishes no block key. There is
    // no identity to join on, so a mid-turn tail window still needs the user row
    // the page does not carry. Pinned so the degradation stays visible.
    const server = [
      msg({ id: 'srv-claude', kind: 'text', role: 'assistant', content: BODY, timestamp: at(100) }),
      msg({ id: 'srv-tool', kind: 'tool_use', toolId: 'tool-1', toolName: 'Bash', timestamp: at(150) }),
    ];
    const live = liveReply('msg_claude_123:0', 200);

    const pruned = pruneRealtimeSupersededByServer(server, [live], new Map());
    assert.equal(
      pruned.realtimeMessages.length,
      1,
      'no persisted key and no user row means no turn range and no echo lookup',
    );
    assert.equal(
      assistantTexts(computeMerged(pruned.serverMessages, pruned.realtimeMessages)).length,
      2,
      'the echo and the live copy stay separated by the tool row',
    );
  });
});

describe('server page identity assumptions', () => {
  it('a page naming one row id twice is one row, adjacent or not', () => {
    const duplicated = serverReply('srv-dup', 'agy-1-1', 100);

    const adjacent = computeMerged([userRow('u1', 0), duplicated, duplicated], []);
    assert.equal(assistantTexts(adjacent).length, 1, 'the later copy of one id is rejected');

    const separated = computeMerged([
      userRow('u1', 0),
      duplicated,
      msg({ id: 'srv-tool', kind: 'tool_use', toolId: 'tool-1', toolName: 'Bash', timestamp: at(150) }),
      duplicated,
    ], []);
    assert.equal(
      assistantTexts(separated).length,
      1,
      'a duplicate id is the same row even with a non-assistant row between the copies',
    );
  });
});

describe('live delta accumulation', () => {
  function buffersWithCapture() {
    const updates: string[] = [];
    const store = {
      updateStreaming: (_sessionId: string, text: string) => { updates.push(text); },
      finalizeStreaming: () => undefined,
    } as unknown as SessionStore;
    return { updates, buffers: createSessionStreamBuffers(store) };
  }

  it('a redelivered frame at the accumulator is a no-op', () => {
    const { updates, buffers } = buffersWithCapture();

    // A reconnect/replay that hands the same frame identity to the client twice.
    buffers.accumulateDelta(SID, 'AB', 'agy-1-1', undefined, { runId: 'run-1', seq: 7 });
    buffers.accumulateDelta(SID, 'AB', 'agy-1-1', undefined, { runId: 'run-1', seq: 7 });
    buffers.flush(SID);

    assert.equal(
      updates.at(-1),
      'AB',
      'the replayed (runId, seq) contributes its text once',
    );
  });

  it('a new frame with the same text is still a new frame', () => {
    const { updates, buffers } = buffersWithCapture();

    buffers.accumulateDelta(SID, 'AB', 'agy-1-1', undefined, { runId: 'run-1', seq: 1 });
    buffers.accumulateDelta(SID, 'AB', 'agy-1-1', undefined, { runId: 'run-1', seq: 2 });
    buffers.flush(SID);

    assert.equal(
      updates.at(-1),
      'ABAB',
      'the guard filters by frame identity, never by message text',
    );
  });

  it('settle after settle is a no-op and a settled block is never reopened', () => {
    const { updates, buffers } = buffersWithCapture();

    buffers.accumulateDelta(SID, 'AB', 'agy-1-1');
    buffers.settle(SID, 'agy-1-1');
    buffers.settle(SID, 'agy-1-1');
    buffers.accumulateDelta(SID, 'AB', 'agy-1-1');
    buffers.flush(SID);

    assert.deepEqual(
      updates,
      ['AB'],
      'the second settle changes nothing—it never reaches the store—and the replayed delta does not resurrect the block',
    );
  });
});

describe('the production dedupe controls still hold', () => {
  it('two named blocks that read the same stay two rows', () => {
    const merged = computeMerged([
      userRow('u1', 0),
      serverReply('srv-1', 'agy-1-1', 100),
      serverReply('srv-2', 'agy-1-2', 200),
    ], []);

    assert.equal(assistantTexts(merged).length, 2, 'two blocks are two rows, however alike');
  });
});
