import assert from 'node:assert/strict';

import { test, vi } from 'vitest';

import {
  OUTLINE_REFRESH_TTL_MS,
  createOutlineState,
  ensureSessionOutline,
  previewOf,
  projectInputOutline,
  selectOutlineJump,
} from '@/modules/chat-session';
import type { NormalizedMessage, SessionTurnOutline } from '@/shared/types';

/**
 * The input outline's state machine and its merge, tested as pure functions.
 *
 * These are the criteria's subject: the store only wires this controller to a session slot,
 * and the drawer only renders what the projection produces. Three behaviours are pinned here
 * that the old one-shot cache could not express:
 *
 *   (1) a `{ready:false}` answer is NOT terminal. It records `not-indexed` and the next
 *       `ensure` asks again — that is how a session that navigates before its provider
 *       transcript exists recovers instead of freezing an empty list into the tab;
 *   (2) a `{ready:true, turns:[]}` answer IS terminal within the TTL — an indexed, empty
 *       conversation is a legitimate answer and must not be re-read on every open;
 *   (3) concurrent `ensure` calls share one read, a failed refresh keeps the previous turns,
 *       and a pending entry's jump is local (its id names no server row).
 */

const message = (overrides: Partial<NormalizedMessage>): NormalizedMessage => ({
  id: 'row-1',
  sessionId: 'session-1',
  timestamp: '2026-12-10T03:44:27.000Z',
  provider: 'agy',
  kind: 'text',
  role: 'user',
  content: 'a question',
  ...overrides,
});

const EMPTY_READY: SessionTurnOutline = { ready: true, total: 0, turns: [] };
const EMPTY_NOT_READY: SessionTurnOutline = { ready: false, total: 0, turns: [] };

test('AC2: a not-indexed answer is not terminal — two ensures perform two reads', async () => {
  const state = createOutlineState();
  const read = vi.fn(async () => EMPTY_NOT_READY);
  const args = { state, sessionId: 's-not-indexed', read, now: () => 1_000, maxAgeMs: OUTLINE_REFRESH_TTL_MS };

  await ensureSessionOutline(args);
  assert.equal(state.status, 'not-indexed', 'an unbound session must be recorded as not-indexed');

  await ensureSessionOutline(args);
  assert.equal(read.mock.calls.length, 2, 'the next ensure must ask again, never reuse a not-indexed answer');
  assert.equal(state.status, 'not-indexed');
});

test('AC2: an indexed, empty session is cached within the TTL — two ensures perform one read', async () => {
  const state = createOutlineState();
  const read = vi.fn(async () => EMPTY_READY);
  const args = { state, sessionId: 's-ready-empty', read, now: () => 1_000, maxAgeMs: OUTLINE_REFRESH_TTL_MS };

  await ensureSessionOutline(args);
  await ensureSessionOutline(args);

  assert.equal(state.status, 'ready');
  assert.equal(read.mock.calls.length, 1, 'a ready empty outline is authoritative within the window');
});

test('AC6: two concurrent ensures share one request', async () => {
  const state = createOutlineState();
  let release!: (outline: SessionTurnOutline) => void;
  const read = vi.fn(() => new Promise<SessionTurnOutline>((resolve) => { release = resolve; }));
  const args = { state, sessionId: 's-concurrent', read, now: () => 0, maxAgeMs: OUTLINE_REFRESH_TTL_MS };

  const first = ensureSessionOutline(args);
  const second = ensureSessionOutline(args);
  assert.equal(read.mock.calls.length, 1, 'the second call must join the in-flight read');
  assert.equal(state.status, 'loading');

  release(EMPTY_READY);
  await Promise.all([first, second]);
  assert.equal(state.status, 'ready');
  assert.equal(read.mock.calls.length, 1);
});

test('AC6: the TTL expires into one read, and force reads once regardless of freshness', async () => {
  const state = createOutlineState();
  const read = vi.fn(async () => EMPTY_READY);
  let clock = 0;
  const args = { state, sessionId: 's-ttl', read, now: () => clock, maxAgeMs: 1_000 };

  await ensureSessionOutline(args);
  assert.equal(read.mock.calls.length, 1);

  clock = 500;
  await ensureSessionOutline(args);
  assert.equal(read.mock.calls.length, 1, 'inside the TTL the read is skipped');

  clock = 1_500;
  await ensureSessionOutline(args);
  assert.equal(read.mock.calls.length, 2, 'past the TTL the read runs again');

  await ensureSessionOutline({ ...args, force: true });
  assert.equal(read.mock.calls.length, 3, 'force reads even when the answer is fresh');
});

test('AC5: a failed refresh keeps the turns already read', async () => {
  const state = createOutlineState();
  const turn = { id: 'u-1', index: 0, timestamp: '2026-12-10T03:44:27.000Z', preview: 'first question' };
  const read = vi
    .fn<() => Promise<SessionTurnOutline>>()
    .mockResolvedValueOnce({ ready: true, total: 1, turns: [turn] })
    .mockRejectedValueOnce(new Error('HTTP 500'));
  const args = { state, sessionId: 's-retain', read, now: () => 0, maxAgeMs: 0 };

  await ensureSessionOutline(args);
  await ensureSessionOutline({ ...args, force: true });

  assert.equal(state.status, 'error');
  assert.match(String(state.error), /HTTP 500/);
  assert.deepEqual(state.outline?.turns, [turn], 'the drawer must not trade a list for an error');
});

test('AC7: a pending entry jumps locally, a confirmed entry jumps through the server', () => {
  assert.deepEqual(
    selectOutlineJump({ id: 'live:session-1:7', pending: true }),
    { kind: 'local', anchorId: 'live:session-1:7' },
  );
  assert.deepEqual(
    selectOutlineJump({ id: 'agy-user-3' }),
    { kind: 'server', anchorId: 'agy-user-3' },
  );
});

test('AC8: the client preview rule matches the server buildTurnPreview on the same inputs', () => {
  // Same expression as `sessions.service.ts`'s buildTurnPreview: whitespace collapse,
  // trim, 80-character cut; empty content is the empty string.
  assert.equal(previewOf(undefined), '');
  assert.equal(previewOf(''), '');
  assert.equal(previewOf('   \n\t '), '');
  assert.equal(previewOf('  hello   world \n again '), 'hello world again');
  assert.equal(previewOf('no\nline\nbreaks'), 'no line breaks');
  assert.equal(previewOf('x'.repeat(79)), 'x'.repeat(79), '79 characters are under the cap');
  assert.equal(previewOf('y'.repeat(81)), 'y'.repeat(80), '81 characters are cut to 80');
});

test('AC1/AC8: the projection uses the server criterion and address, and the server wins overlaps', () => {
  const serverTurn = { id: 'agy-user-3', index: 0, timestamp: 'T1', preview: 'server preview' };
  const entries = projectInputOutline({
    outline: { ready: true, total: 1, turns: [serverTurn] },
    messages: [
      // Same address as the server turn: the server's preview must win, no duplicate.
      message({ id: 'agy-user-3', timestamp: 'T1', content: 'client copy' }),
      // Host-opened turn: `text`/`user` but carries an origin.
      message({ id: 'agy-origin-1', origin: { trigger: 'background-task' } as NormalizedMessage['origin'] }),
      // A non-tool row that is not a user prompt.
      message({ id: 'agy-assistant-1', role: 'assistant' }),
      // A live optimistic echo: its id names nothing the server can resolve.
      message({ id: 'live:session-1:1', content: 'optimistic echo' }),
      // An anchor-bearing row whose address is the anchor, not the row id.
      message({ id: 'agy-row-9', transcriptAnchorId: 'agy-anchor-9', timestamp: 'T2', content: 'second question' }),
      // A resident queued input the server has not indexed yet.
      message({ id: 'live:session-1:2', kind: 'command_lifecycle', content: 'queued question', timestamp: 'T3' }),
    ],
  });

  assert.deepEqual(entries.map((entry) => entry.id), ['agy-user-3', 'agy-anchor-9', 'live:session-1:2']);
  assert.equal(entries[0].preview, 'server preview', 'the indexed server turn wins at an overlapping address');
  assert.equal(entries[1].preview, 'second question');
  assert.equal(entries[1].pending, undefined);
  assert.equal(entries[2].pending, true, 'a queued resident row is a pending entry');
  assert.ok(entries.every((entry) => entry.id !== 'agy-origin-1'), 'an origin turn is not a person input');
  assert.ok(entries.every((entry) => entry.id !== 'live:session-1:1'), 'a live text row is not a server address');
});
