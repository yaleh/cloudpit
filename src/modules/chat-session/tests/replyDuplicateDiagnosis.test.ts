import assert from 'node:assert/strict';

import { describe, it } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';
import { computeMerged } from '@/modules/chat-session/store/sessionStoreRows';
import { pruneRealtimeSupersededByServer } from '@/modules/chat-session/store/sessionStoreTokenUsage';
import { createSessionStreamBuffers } from '@/modules/chat-session/store/sessionWorkspaceStreams';
import type { SessionStore } from '@/modules/chat-session/store/sessionStore';

/**
 * WHERE A REPLIED TWICE COMES FROM (agy + claude).
 *
 * The persisted page and the live row are joined by the block identity the
 * provider mints (or, when history carries none, by the same-turn text search):
 *
 *   agy live    `agy-<appSessionId>-<driver turnSerial>-<segment>`
 *   agy history `agy-<sessionId>-<transcript turn ordinal>-<segment>`
 *   claude live `<message.id>:<block index>`; claude history stamps the same
 *   key from the persisted row's API block index.
 *
 * They agree only while both count the same turns. A conversation resumed into a
 * FRESH driver process numbers its new turns from 1 again, while the transcript
 * reader keeps counting from the top of the file. This file pins the ends:
 *
 *   1. aligned identity — the live copy is retired and the reply draws once;
 *   2. reset serial     — the live copy is NOT retired (its turn identity names
 *                         an older turn), the persisted row carries a different
 *                         identity, and the merge draws the same prose twice;
 *   3. claude fallback  — the same-turn text search needs the turn's user row
 *                         in the page; a mid-turn tail window loses it;
 *   4. replay/duplicate — accumulation is not idempotent, and rows separated by
 *                         a non-assistant row are not folded by adjacency.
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

  it('driver restart: live serial 1 names an older turn, so the live copy survives', () => {
    // The transcript is on turn 9; the current reply is persisted under `agy-9-1`.
    // The live driver restarted and minted `agy-1-1` for this same reply.
    const server = [
      userRow('u-turn-9', 0),
      serverReply('srv-turn-9', 'agy-9-1', 100),
    ];
    const live = liveReply('agy-1-1', 200);

    const pruned = pruneRealtimeSupersededByServer(server, [live], new Map());
    assert.equal(
      pruned.realtimeMessages.length,
      1,
      'CURRENT BEHAVIOUR: the live row is kept because its turn identity names turn 1',
    );

    const merged = computeMerged(pruned.serverMessages, pruned.realtimeMessages);
    assert.equal(
      assistantTexts(merged).length,
      2,
      'CURRENT BEHAVIOUR: the same reply is drawn twice (live `agy-1-1` + persisted `agy-9-1`)',
    );
  });

  it.fails('desired: the reset serial must not draw the same reply twice', () => {
    const server = [
      userRow('u-turn-9', 0),
      serverReply('srv-turn-9', 'agy-9-1', 100),
    ];
    const live = liveReply('agy-1-1', 200);

    const pruned = pruneRealtimeSupersededByServer(server, [live], new Map());
    assert.equal(
      assistantTexts(computeMerged(pruned.serverMessages, pruned.realtimeMessages)).length,
      1,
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
  it('adjacent duplicate server rows collapse, but a row between them keeps both', () => {
    const duplicated = serverReply('srv-dup', 'agy-1-1', 100);

    const adjacent = computeMerged([userRow('u1', 0), duplicated, duplicated], []);
    assert.equal(assistantTexts(adjacent).length, 1, 'adjacent equal text rows fold');

    const separated = computeMerged([
      userRow('u1', 0),
      duplicated,
      msg({ id: 'srv-tool', kind: 'tool_use', toolId: 'tool-1', toolName: 'Bash', timestamp: at(150) }),
      duplicated,
    ], []);
    assert.equal(
      assistantTexts(separated).length,
      2,
      'CURRENT BEHAVIOUR: the same id separated by a non-assistant row is drawn twice',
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

  it('appends a redelivered delta twice (the accumulator has no frame identity)', () => {
    const { updates, buffers } = buffersWithCapture();

    // A reconnect/replay that hands the same delta to the client twice.
    buffers.accumulateDelta(SID, 'AB', 'agy-1-1');
    buffers.accumulateDelta(SID, 'AB', 'agy-1-1');
    buffers.flush(SID);

    assert.equal(
      updates.at(-1),
      'ABAB',
      'CURRENT BEHAVIOUR: accumulation is not idempotent; a redelivered frame repeats prose',
    );
  });

  it('re-emits a settled block; only the store\'s settled guard prevents a resurrect', () => {
    const { updates, buffers } = buffersWithCapture();

    buffers.accumulateDelta(SID, 'AB', 'agy-1-1');
    buffers.settle(SID, 'agy-1-1');
    buffers.accumulateDelta(SID, 'AB', 'agy-1-1');
    buffers.flush(SID);

    assert.deepEqual(
      updates,
      ['AB', 'AB'],
      'the buffer has no settled awareness; `updateStreaming` must refuse the replayed block',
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
