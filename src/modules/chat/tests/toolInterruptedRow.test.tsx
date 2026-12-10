import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { normalizedToChatMessages } from '@/modules/chat-session';
import { ToolRenderer } from '@/modules/chat/tools/ToolRenderer';
import type { NormalizedMessage } from '@/shared/types';

/**
 * The row a tool call draws after a turn stopped mid-call.
 *
 * Two shapes reach the page and both must read the same: a live turn settled by
 * the driver's turn-end sweep (the `tool_use` still carries the provider's
 * `in_progress` status, the result arrives as its own row) and a history read
 * whose transcript ended on the call (the reader attaches the error result to
 * the call it belongs to). The status badge, not the stale lifecycle, is what
 * the person reads.
 */
const TOOL_ID = 'call-1';

const base = (fields: Partial<NormalizedMessage>): NormalizedMessage => ({
  id: 'row-1',
  sessionId: 'session-1',
  timestamp: '2026-12-10T00:00:00.000Z',
  provider: 'agy',
  ...fields,
} as NormalizedMessage);

const toolUse = (fields: Partial<NormalizedMessage> = {}): NormalizedMessage => base({
  id: 'tool-use-1',
  kind: 'tool_use',
  toolId: TOOL_ID,
  toolName: 'Read',
  toolInput: { file_path: '/tmp/demo.txt' },
  ...fields,
});

const toolResult = (fields: Partial<NormalizedMessage> = {}): NormalizedMessage => base({
  id: 'tool-result-1',
  kind: 'tool_result',
  toolId: TOOL_ID,
  content: 'No result recorded',
  isError: true,
  ...fields,
});

/** Projects one row through the real message projection and renders its tool card. */
function renderToolRow(messages: NormalizedMessage[]): { row: ReturnType<typeof normalizedToChatMessages>[number]; markup: string } {
  const converted = normalizedToChatMessages(messages);
  const row = converted.find((message) => message.isToolUse);
  if (!row) {
    throw new Error('the projection produced no tool row');
  }
  const markup = renderToStaticMarkup(
    React.createElement(ToolRenderer, {
      toolName: row.toolName ?? 'Read',
      toolInput: row.toolInput,
      toolResult: row.toolResult,
      toolId: row.toolId,
      mode: 'input' as const,
      toolStatus: row.toolStatus,
    }),
  );
  return { row, markup };
}

describe('an interrupted tool row', () => {
  it('settles a live row whose lifecycle still says in_progress (the turn-end sweep)', () => {
    const { row, markup } = renderToolRow([
      toolUse({ status: 'in_progress' }),
      toolResult(),
    ]);

    // The projection attached the sweep's result to the call it belongs to.
    expect(row.toolResult?.isError).toBe(true);
    expect(row.toolStatus).toBe('in_progress');
    // The stale lifecycle must not win: the row is an error, never Running.
    expect(markup).toContain('Error');
    expect(markup).not.toContain('Running');
  });

  it('renders the same reading from the history-normalized shape (no live status)', () => {
    const { row, markup } = renderToolRow([
      toolUse(),
      toolResult(),
    ]);

    expect(row.toolResult?.isError).toBe(true);
    expect(markup).toContain('Error');
    expect(markup).not.toContain('Running');
  });

  it('keeps a live call without a result running (the control arm)', () => {
    const { row, markup } = renderToolRow([toolUse({ status: 'in_progress' })]);

    expect(row.toolResult).toBeNull();
    expect(markup).toContain('Running');
    expect(markup).not.toContain('Error');
  });

  it('keeps a completed call completed (no sweep copy)', () => {
    const { markup } = renderToolRow([
      toolUse({ status: 'completed' }),
      toolResult({ content: 'file contents', isError: false }),
    ]);

    // A completed row carries no badge at all (the card only marks non-terminal
    // states); the point is that the sweep did not turn it into an error.
    expect(markup).not.toContain('Running');
    expect(markup).not.toContain('Error');
    expect(markup).not.toContain('No result recorded');
  });
});
