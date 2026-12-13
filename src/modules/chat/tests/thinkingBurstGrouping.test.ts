import assert from 'node:assert/strict';

import { describe, it } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';
import { groupThinkingBursts, thinkingUpdateCountOf } from '@/modules/chat-transcript';

/**
 * One Claude turn through a custom endpoint returns its reasoning as many short
 * `thinking` blocks under one assistant response — the target session carried 14
 * and 20 of them, each a different content index, so the live runtime gave each
 * its own `blockKey` and the history read its own row id. Nothing folded them:
 * the reader got 34 "Thought for a few seconds" rows in a row.
 *
 * The rule under test is the *burst*: adjacent `thinking` rows fold onto one row
 * while nothing but reasoning separates them. A tool call, a visible body / user
 * turn, or a change of subagent (`parentToolUseId`) is a boundary and starts a
 * new group. Text is never compared — the defect readings measured no repeats,
 * no prefixes and no ≥12-char overlaps between adjacent blocks, so a text rule
 * would either merge different thoughts or split one.
 *
 * Each case prints the group count and the per-group update counts, so a red is
 * a reading rather than a boolean.
 */

const SID = 'thinking-burst-session';
const BASE = Date.parse('2026-12-12T00:00:00.000Z');
const at = (offsetMs: number) => new Date(BASE + offsetMs).toISOString();

const msg = (over: Partial<NormalizedMessage> & Pick<NormalizedMessage, 'id' | 'kind'>): NormalizedMessage => ({
  sessionId: SID,
  provider: 'claude',
  timestamp: at(0),
  ...over,
} as NormalizedMessage);

const thinking = (id: string, content: string, offsetMs: number, over: Partial<NormalizedMessage> = {}) =>
  msg({ id, kind: 'thinking', role: 'assistant', content, timestamp: at(offsetMs), ...over });

const userRow = (id: string, offsetMs: number) =>
  msg({ id, kind: 'text', role: 'user', content: `prompt ${id}`, timestamp: at(offsetMs) });

const toolRow = (id: string, offsetMs: number) =>
  msg({
    id,
    kind: 'tool_use',
    role: 'assistant',
    toolName: 'Read',
    toolId: id,
    content: '',
    timestamp: at(offsetMs),
  });

/** The thinking rows of a grouped sequence, with the update count each stands for. */
const thinkingGroups = (rows: NormalizedMessage[]) =>
  rows.filter((row) => row.kind === 'thinking');

const updateCounts = (rows: NormalizedMessage[]) =>
  thinkingGroups(rows).map((row) => thinkingUpdateCountOf(row));

const reading = (label: string, rows: NormalizedMessage[]): void => {
  const groups = thinkingGroups(rows);
  console.log(
    `[${label}] groups=${groups.length} updates=[${updateCounts(rows).join(', ')}] ` +
      `chars=${groups.map((group) => (group.content ?? '').length).join(',')}`,
  );
};

describe('groupThinkingBursts — one turn\'s reasoning updates are one group', () => {
  it('① 14 + 20 adjacent updates fold to one group of 34, text concatenated in order', () => {
    const updates = Array.from({ length: 34 }, (_, index) =>
      thinking(`think-${index}`, `update ${index}; `, index),
    );

    const grouped = groupThinkingBursts(updates);
    reading('14+20 adjacent', grouped);

    assert.equal(thinkingGroups(grouped).length, 1, 'the 34 updates are one burst');
    assert.deepEqual(updateCounts(grouped), [34], 'the group stands for 34 updates');

    const group = thinkingGroups(grouped)[0];
    assert.equal(
      group.content,
      updates.map((update) => update.content ?? '').join(''),
      'the folded content is every update verbatim, in arrival order',
    );
    assert.equal(group.id, 'think-0', 'the group keeps the first update\'s identity');
    assert.equal(group.timestamp, at(0), 'the group keeps the first update\'s timestamp');
  });

  it('② a tool call between two thoughts is a boundary: thinking → tool → thinking is two groups', () => {
    const rows = [
      thinking('a-1', 'first: ', 0),
      thinking('a-2', 'look at the fixture', 1),
      toolRow('call-1', 2),
      thinking('b-1', 'second: ', 3),
      thinking('b-2', 'the call is done', 4),
    ];

    const grouped = groupThinkingBursts(rows);
    reading('tool boundary', grouped);

    assert.equal(thinkingGroups(grouped).length, 2, 'think → act → think is two groups');
    assert.deepEqual(updateCounts(grouped), [2, 2]);
    assert.equal(thinkingGroups(grouped)[0].content, 'first: look at the fixture');
    assert.equal(thinkingGroups(grouped)[1].content, 'second: the call is done');
    assert.ok(
      grouped.some((row) => row.kind === 'tool_use' && row.id === 'call-1'),
      'the tool row is preserved, not swallowed by the fold',
    );
  });

  it('③ a user turn between two thoughts is a boundary: two turns are two groups', () => {
    const rows = [
      userRow('u-1', 0),
      thinking('t-1', 'turn one thought', 1),
      userRow('u-2', 2),
      thinking('t-2', 'turn two thought', 3),
    ];

    const grouped = groupThinkingBursts(rows);
    reading('user-turn boundary', grouped);

    assert.equal(thinkingGroups(grouped).length, 2, 'two user turns never merge their thoughts');
    assert.deepEqual(updateCounts(grouped), [1, 1]);
  });

  it('④ a change of parentToolUseId between adjacent thoughts is a boundary: two subagents are two groups', () => {
    const rows = [
      thinking('s-1', 'agent one thought a', 0, { parentToolUseId: 'task-1' }),
      thinking('s-2', 'agent one thought b', 1, { parentToolUseId: 'task-1' }),
      thinking('s-3', 'agent two thought', 2, { parentToolUseId: 'task-2' }),
    ];

    const grouped = groupThinkingBursts(rows);
    reading('subagent boundary', grouped);

    assert.equal(thinkingGroups(grouped).length, 2, 'different subagents never merge their thoughts');
    assert.deepEqual(updateCounts(grouped), [2, 1]);
    assert.equal(thinkingGroups(grouped)[0].content, 'agent one thought aagent one thought b');
    assert.equal(thinkingGroups(grouped)[1].content, 'agent two thought');
  });

  it('a lone thinking row is emitted as itself (no group wrapper)', () => {
    const lone = thinking('only', 'a single thought', 0);
    const grouped = groupThinkingBursts([lone]);
    assert.equal(thinkingGroups(grouped).length, 1);
    assert.equal(grouped[0], lone, 'a single-update burst must not be re-minted');
    assert.deepEqual(updateCounts(grouped), [1]);
  });
});
