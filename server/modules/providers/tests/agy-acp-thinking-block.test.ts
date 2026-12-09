/**
 * agy ACP → NormalizedMessage: a turn's thought is ONE block, distinct from its text block.
 *
 * WHY THIS FILE EXISTS. `agent_thought_chunk` and `agent_message_chunk` used to be
 * normalized with the SAME `blockKey` — the turn's. The store's `updateStreaming` finds a
 * block's row by that key and refuses to write when the row it finds is not a
 * `stream_delta`; the thinking row is `kind: 'thinking'`, so every later `stream_delta` of
 * the body was dropped. The body of the reply never streamed at all. The first fix for that
 * dropped the key from the thought entirely, which kept the body alive but left every
 * `agent_thought_chunk` frame a row of its own: one turn's thought was drawn as N blocks.
 *
 * THE CONTRACT PINNED HERE (and it REPLACES the old "one frame = one row" reading):
 *
 *  1. every `agent_thought_chunk` frame of one turn carries the SAME non-empty stream key,
 *     so the client can fold the frames onto one row instead of appending one per frame;
 *  2. that key is never the turn's TEXT key — `updateStreaming` selects the text row by the
 *     text key, and a thought occupying it would make the body be dropped again (the
 *     regression this file's first version fixed);
 *  3. the text chunk still carries the turn's key, because `stream_end` settles the
 *     streamed row by exactly that key.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-acp-thinking-block.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { agyThoughtBlockKey, normalizeAgyAcpUpdate } from '@/modules/providers/list/agy/acp/agy-acp-normalize.js';

const BLOCK_KEY = 'agy-session-1-7';

const options = () => ({ sessionId: 'session-1', providerSessionId: 'acp-1', blockKey: BLOCK_KEY });

const update = (sessionUpdate: string, text: string) => ({
  sessionUpdate,
  content: { type: 'text', text },
});

/** The five frames one turn's thought arrives in. */
const THOUGHT_FRAMES = [
  'the step decides ',
  'to look at the fixture ',
  'first, then ',
  'compare it with ',
  'the measured reading',
];

test('five thought frames of one turn share one non-empty stream key, so they fold onto one row', () => {
  const rows = THOUGHT_FRAMES.map((frame) => normalizeAgyAcpUpdate(update('agent_thought_chunk', frame), options()));

  for (const row of rows) {
    assert.equal(row.length, 1);
    assert.equal(row[0].kind, 'thinking');
  }

  const keys = rows.map((row) => row[0].blockKey);
  const firstKey = keys[0];
  assert.equal(typeof firstKey, 'string');
  assert.ok(firstKey, 'a thought frame must carry a stream key for the client to fold its frames by');
  for (const key of keys) {
    assert.equal(key, firstKey, 'every frame of one turn\'s thought must carry the same key');
  }
  assert.notEqual(firstKey, BLOCK_KEY, 'the thought must never occupy the turn\'s text block key');
  assert.equal(firstKey, agyThoughtBlockKey(BLOCK_KEY));
});

test('the text chunk of the same turn still carries the key its stream_end settles', () => {
  const body = normalizeAgyAcpUpdate(update('agent_message_chunk', 'the answer'), options());

  assert.equal(body.length, 1);
  assert.equal(body[0].kind, 'stream_delta');
  assert.equal(body[0].blockKey, BLOCK_KEY);
});

test('the two chunks of one turn never share a block key', () => {
  const thought = normalizeAgyAcpUpdate(update('agent_thought_chunk', 'thinking'), options())[0];
  const body = normalizeAgyAcpUpdate(update('agent_message_chunk', 'body'), options())[0];

  assert.notEqual(
    thought.blockKey,
    body.blockKey,
    'a shared key makes the settled thinking row hide every later delta of the body',
  );
});
