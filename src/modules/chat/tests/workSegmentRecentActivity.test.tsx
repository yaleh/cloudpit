import assert from 'node:assert/strict';

import { act, render } from '@testing-library/react';
import { test, vi } from 'vitest';

import type { ChatMessage, WorkSegment } from '@/shared/types';
import WorkSegmentRecord from '@/modules/chat/transcript/WorkSegmentRecord';
import { groupWorkSegments, isWorkSegment } from '@/modules/chat-transcript';

/**
 * The collapsed work-segment header's two recent-activity readings: the most
 * recent TOOL member's input (so a long run names what it is doing, not just
 * "Bash") and whether the run is still in flight (so a stuck run is
 * distinguishable from a progressing one without expanding it).
 *
 * Every fixture's prose carries POISON: a header that guesses either reading
 * from `content`/`displayText` renders it and is caught. The preview is read
 * off the segment `groupWorkSegments` built — not hand-assembled — so the test
 * also pins that the parse happens once in the selector.
 */

const T0 = Date.parse('2026-12-05T12:00:00.000Z');
const POISON = 'SENTINEL-PROSE-DO-NOT-NAME-ME';

const row = (id: string, timestamp: number, overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  type: 'assistant',
  content: POISON,
  displayText: POISON,
  timestamp,
  id,
  blockKey: `block-${id}`,
  ...overrides,
});

const thinkingRow = (id: string, timestamp: number): ChatMessage =>
  row(id, timestamp, { isThinking: true });

const toolRow = (
  id: string,
  timestamp: number,
  toolName: string,
  toolInput: unknown,
  settled = true,
): ChatMessage =>
  row(id, timestamp, {
    isToolUse: true,
    toolName,
    toolInput,
    ...(settled ? { toolResult: { content: '', isError: false } } : {}),
  });

/** The one segment a run of work rows is selected into. */
const segmentOf = (messages: ChatMessage[]): WorkSegment => {
  const items = groupWorkSegments(messages);
  assert.equal(items.length, 1, 'the fixture must select exactly one work segment');
  const segment = items[0];
  assert.ok(isWorkSegment(segment), 'the fixture must select a work segment');
  return segment;
};

const renderMember = (message: ChatMessage, index: number) => (
  <div data-message-key={message.id ?? `row-${index}`}>{message.content ?? ''}</div>
);

const actionOf = (container: HTMLElement): string =>
  container.querySelector('[data-work-segment-action]')?.textContent?.trim() ?? '';

const previewOf = (container: HTMLElement): string =>
  container.querySelector('[data-work-segment-preview]')?.textContent?.trim() ?? '';

const elapsedOf = (container: HTMLElement): number =>
  Number(
    container.querySelector('[data-work-segment-elapsed-ms]')?.getAttribute('data-work-segment-elapsed-ms'),
  );

const runningOf = (container: HTMLElement): boolean =>
  container.querySelector('.work-segment')?.getAttribute('data-work-segment-running') === 'true';

const runningDot = (container: HTMLElement): Element | null =>
  container.querySelector('[data-work-segment-running-dot]');

test('preview is the most recent TOOL member, not the last member', () => {
  // The run interleaves thinking, so `messages.at(-1)` is Thinking — a header
  // that read it would name no activity. The last tool is the Bash command.
  const segment = segmentOf([
    toolRow('a', T0, 'Read', { file_path: '/x/a.ts' }),
    toolRow('b', T0 + 1000, 'Bash', { command: 'rg --json foo src' }),
    thinkingRow('c', T0 + 2000),
  ]);

  assert.equal(segment.preview, 'rg --json foo src', 'the selector must compute the preview once');

  const { container } = render(
    <WorkSegmentRecord segment={segment} expanded={false} renderMember={renderMember} />,
  );

  assert.equal(previewOf(container), 'rg --json foo src', 'the header must show the most recent tool input');
  assert.equal(actionOf(container), 'Thinking', 'the action still names the last member');
  assert.ok(!previewOf(container).includes(POISON), 'the preview must not read the row prose');
});

test('preview collapses whitespace and caps its length', () => {
  const command = `echo ${'x'.repeat(500)}\nsecond line`;
  const segment = segmentOf([
    toolRow('a', T0, 'Read', { file_path: '/x/a.ts' }),
    toolRow('b', T0 + 1000, 'Bash', { command }),
  ]);

  assert.ok(segment.preview.length <= 200, 'the preview must be capped');
  assert.ok(!segment.preview.includes('\n'), 'the preview must be one line');
  assert.ok(segment.preview.startsWith('echo '), 'the preview must still name the command');
});

test('a run with no tool member shows no preview', () => {
  const segment = segmentOf([thinkingRow('a', T0), thinkingRow('b', T0 + 1000)]);
  assert.equal(segment.preview, '');

  const { container } = render(
    <WorkSegmentRecord segment={segment} expanded={false} renderMember={renderMember} />,
  );

  assert.equal(container.querySelector('[data-work-segment-preview]'), null);
  assert.equal(actionOf(container), 'Thinking');
});

test('a tool with no input names nothing rather than falling back to prose', () => {
  // The row's prose is poison, and its input has not arrived. The preview may
  // not be guessed from the text: the header names no activity at all.
  const segment = segmentOf([
    toolRow('a', T0, 'Read', undefined, false),
    toolRow('b', T0 + 1000, 'Read', undefined, false),
  ]);

  assert.equal(segment.preview, '', 'an inputless tool must not be named from its row text');

  const { container } = render(
    <WorkSegmentRecord segment={segment} expanded={false} renderMember={renderMember} />,
  );

  assert.equal(container.querySelector('[data-work-segment-preview]'), null);
  assert.ok(!container.textContent?.includes(POISON), 'the preview must not read the row prose');
});

test('a live tail shows the running dot and elapsed follows the clock', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(T0 + 1000);
    // No toolResult on the tail: the run is still in flight.
    const segment = segmentOf([
      toolRow('a', T0, 'Read', { file_path: '/x/a.ts' }, false),
      toolRow('b', T0 + 500, 'Bash', { command: 'sleep 60' }, false),
    ]);

    const { container } = render(
      <WorkSegmentRecord segment={segment} expanded={false} renderMember={renderMember} />,
    );

    assert.equal(runningOf(container), true, 'the tail is in flight');
    assert.ok(runningDot(container), 'the running dot must be drawn');
    assert.equal(elapsedOf(container), 1000, 'a live run totals from its first member to now');

    act(() => {
      vi.advanceTimersByTime(3000);
    });

    assert.equal(elapsedOf(container), 4000, 'the live total must keep moving');
  } finally {
    vi.useRealTimers();
  }
});

test('a settled tail drops the dot and freezes the elapsed span', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(T0 + 60_000);
    // Every tool call has a result: the run has settled.
    const segment = segmentOf([
      thinkingRow('a', T0),
      toolRow('b', T0 + 1000, 'Read', { file_path: '/x/a.ts' }),
    ]);

    const { container } = render(
      <WorkSegmentRecord segment={segment} expanded={false} renderMember={renderMember} />,
    );

    assert.equal(runningOf(container), false, 'a settled tail is not in flight');
    assert.equal(runningDot(container), null, 'no running dot on a settled run');
    assert.equal(elapsedOf(container), 1000, 'a settled run freezes at its members’ span, not the clock');

    // No ticker may be armed for a settled run: moving the clock must not
    // change the reading or re-render the header.
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    assert.equal(elapsedOf(container), 1000, 'an idle run must not tick');
  } finally {
    vi.useRealTimers();
  }
});
