import { cleanup, render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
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
 * The frontend face of a turn cut off mid-tool-call.
 *
 * Field reading this pins: a rejected Bash row stayed Running (and its elapsed
 * timer kept counting) after the turn was over, because the transcript had a
 * `tool_use` with no matching result. The history read now reports
 * `turnInterrupted`; this file pins that the row produced from that read is a
 * failed one — projected, annotated, rendered — and that the work-segment timer
 * stops. The control arm is the same rows with no marker: there the row must
 * still read Running, so the assertion can fail in both directions.
 */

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
