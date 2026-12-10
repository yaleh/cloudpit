import { cleanup, render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initReactI18next } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';

import { normalizedToChatMessages } from '@/modules/chat-session/hooks/useChatMessages';
import {
  applyTurnInterruptedToTranscript,
  INTERRUPTED_TOOL_RESULT_CONTENT,
  type TurnInterruptedReading,
} from '@/modules/chat-session/utils/session/turnInterruptedRows';
import { ToolRenderer } from '@/modules/chat/tools/ToolRenderer';
import { isSegmentRunning } from '@/modules/chat-transcript/utils/transcript/grouping/workSegmentTitle';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { ChatMessage, NormalizedMessage, WorkSegment } from '@/shared/types';

/**
 * The row a tool call draws after a turn stopped mid-call.
 *
 * Two shapes reach the page and both must read the same: a live turn settled by
 * the driver's turn-end sweep (the `tool_use` still carries the provider's
 * `in_progress` status, the result arrives as its own row) and a history read
 * whose transcript ended on the call (the reader attaches the error result to
 * the call it belongs to). The status badge, not the stale lifecycle, is what
 * the person reads.
 *
 * The second suite covers the provider-neutral history marker: a read that
 * names an interrupted call (`turnInterrupted`) is applied to the transcript
 * projection even when no result row was ever written.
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

const SESSION_ID = 'codebuddy-reject-settles-tool-row';
const TOOL_USE_ID = 'call_pending_bash';

const toolUseRow = (): NormalizedMessage => ({
  id: 'row-tool-use',
  sessionId: SESSION_ID,
  provider: 'codebuddy',
  timestamp: '2026-12-11T00:00:00.000Z',
  kind: 'tool_use',
  toolId: TOOL_USE_ID,
  toolName: 'Bash',
  toolInput: { command: 'sleep 1000' },
} as unknown as NormalizedMessage);

const reading: TurnInterruptedReading = {
  toolUseId: TOOL_USE_ID,
  reason: 'transcript-ended-mid-tool-call',
};

/** The rendered transcript pipeline for one history read. */
const project = (marker: TurnInterruptedReading | null): ChatMessage[] =>
  applyTurnInterruptedToTranscript(normalizedToChatMessages([toolUseRow()]), marker);

const segmentWith = (message: ChatMessage): WorkSegment => ({
  _isWorkSegment: true,
  key: 'segment',
  messages: [message],
  preview: 'sleep 1000',
});

const renderBashRow = (message: ChatMessage) => render(
  <ToolRenderer
    toolName="Bash"
    toolInput={String(message.toolInput)}
    mode="input"
    toolResult={message.toolResult}
    toolStatus={message.toolStatus}
  />,
);

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

afterEach(() => {
  cleanup();
});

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

describe('a turn interrupted mid-tool-call', () => {
  it('projects the interrupted call as a failed result, and leaves it Running without the marker', () => {
    const interrupted = project(reading)[0];
    const control = project(null)[0];

    expect(interrupted.isToolUse).toBe(true);
    expect(interrupted.toolResult?.isError).toBe(true);
    expect(String(interrupted.toolResult?.content)).toBe(INTERRUPTED_TOOL_RESULT_CONTENT);
    expect(interrupted.toolStatus).toBe('interrupted');

    // The negative arm: the same normalized row read without the marker is the
    // running row the field bug produced, so a projection that always failed
    // the row could not pass here.
    expect(control.toolResult ?? null).toBeNull();
    expect(control.toolStatus).toBeUndefined();
  });

  it('renders the interrupted row as an error, never as Running', () => {
    const { container, queryByText } = renderBashRow(project(reading)[0]);

    expect(queryByText('Running')).toBeNull();
    expect(queryByText('Error')).not.toBeNull();
    expect(container.querySelector('[data-card-folded-status]')?.getAttribute('data-card-folded-status'))
      .toBe('error');
  });

  it('keeps the row Running without the marker (the arm is discriminating)', () => {
    const { container } = renderBashRow(project(null)[0]);

    expect(container.querySelector('[data-card-folded-status]')?.getAttribute('data-card-folded-status'))
      .toBe('running');
  });

  it('renders a live denied row as an error, not Running (the wire-path arm)', () => {
    // What the driver actually streams on a reject: the opening `tool_use`
    // (which must NOT carry a progress status, or it would pin Running) plus
    // the denied result written at the decision.
    const liveRows = [
      {
        id: 'row-tool-use',
        sessionId: SESSION_ID,
        provider: 'codebuddy',
        timestamp: '2026-12-11T00:00:00.000Z',
        kind: 'tool_use',
        toolId: TOOL_USE_ID,
        toolName: 'Bash',
        toolInput: { command: 'sleep 1000' },
      },
      {
        id: TOOL_USE_ID,
        sessionId: SESSION_ID,
        provider: 'codebuddy',
        timestamp: '2026-12-11T00:00:01.000Z',
        kind: 'tool_result',
        toolId: TOOL_USE_ID,
        content: 'Permission denied for tool: Bash',
        isError: true,
      },
    ] as unknown as NormalizedMessage[];

    const message = normalizedToChatMessages(liveRows)[0];
    expect(message.toolStatus).toBeUndefined();
    expect(message.toolResult?.isError).toBe(true);

    const { container, queryByText } = renderBashRow(message);
    expect(queryByText('Running')).toBeNull();
    expect(queryByText('Error')).not.toBeNull();
    expect(container.querySelector('[data-card-folded-status]')?.getAttribute('data-card-folded-status'))
      .toBe('error');
  });

  it('stops the work segment timer once the call is settled', () => {
    // A live call is the control: the collapsed header keeps counting.
    expect(isSegmentRunning(segmentWith(project(null)[0]))).toBe(true);
    expect(isSegmentRunning(segmentWith(project(reading)[0]))).toBe(false);
  });

  it('reads identically after a refresh — the marker is applied to the read, not the row', () => {
    const first = project(reading)[0];
    const refreshed = project(reading)[0];

    expect(refreshed.toolResult?.isError).toBe(first.toolResult?.isError);
    expect(String(refreshed.toolResult?.content)).toBe(String(first.toolResult?.content));
    expect(refreshed.toolStatus).toBe(first.toolStatus);

    const { container, queryByText } = renderBashRow(refreshed);
    expect(queryByText('Running')).toBeNull();
    expect(container.querySelector('[data-card-folded-status]')).not.toBeNull();
  });
});
