/**
 * agy ACP → NormalizedMessage: thinking and text are different blocks.
 *
 * WHY THIS FILE EXISTS. `agent_thought_chunk` and `agent_message_chunk` used to be
 * normalized with the SAME `blockKey` — the turn's. The store's `updateStreaming` finds a
 * block's row by that key and refuses to write when the row it finds is not a
 * `stream_delta`; the thinking row is `kind: 'thinking'`, so every later `stream_delta` of
 * the body was dropped. The body of the reply never streamed at all.
 *
 * THE CONTRACT PINNED HERE:
 *
 *  1. the thought carries NO `blockKey` — `blockKey` names a TEXT stream block, and the
 *     thought is not one; nothing looks a thinking row up by it, and the store's
 *     adjacent-echo collapse already treats an absent key as "same block";
 *  2. the text chunk carries the turn's key, because `stream_end` settles the streamed row
 *     by exactly that key;
 *  3. the two updates of one turn therefore never collide on the key `updateStreaming`
 *     searches by.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-acp-thinking-block.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeAgyAcpUpdate } from '@/modules/providers/list/agy/acp/agy-acp-normalize.js';

const BLOCK_KEY = 'agy-session-1-7';

const options = () => ({ sessionId: 'session-1', providerSessionId: 'acp-1', blockKey: BLOCK_KEY });

const update = (sessionUpdate: string, text: string) => ({
  sessionUpdate,
  content: { type: 'text', text },
});

test('a thought chunk carries no stream block key, so it cannot swallow the body stream', () => {
  const thought = normalizeAgyAcpUpdate(update('agent_thought_chunk', 'let me look'), options());

  assert.equal(thought.length, 1);
  assert.equal(thought[0].kind, 'thinking');
  assert.equal(thought[0].content, 'let me look');
  assert.equal(
    thought[0].blockKey,
    undefined,
    'a thinking row must not carry the key `updateStreaming` looks a text block up by',
  );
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
