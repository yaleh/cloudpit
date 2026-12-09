import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import WorkSegmentRecord from '@/modules/chat/transcript/WorkSegmentRecord';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/shared/ui';
import type { ChatMessage, WorkSegment } from '@/shared/types';

vi.mock('@/shared/api', () => ({
  api: { providers: { sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }) } },
}));

/**
 * A closed Collapsible must not keep its body in the document's text.
 *
 * `CollapsibleContent` used to render `{children}` in both states, hiding the
 * closed body with `grid-rows-[0fr]` + `overflow-hidden`. That paints nothing but
 * leaves the text in `textContent` / `innerText` / the accessibility tree, so a
 * collapsed raw-parameter block was still copyable, readable by a screen reader
 * and extractable by a snapshot — the defect this file pins. "Closed" has to
 * mean "not mounted", not "mounted at zero height".
 *
 * The product-path arms were the one-off probe (`tmp/scratch-tests/probe-closed-body.test.tsx`):
 * `run_command` now has a dedicated `TOOL_CONFIGS.run_command` entry whose header
 * is the `CommandLine` and whose body is the whole raw input as pretty-printed
 * JSON inside a Collapsible that starts closed. On the live view that row was a standalone message; after a
 * refresh the same row is absorbed into a collapsed work segment, which never
 * mounted its members at all — hence "the JSON disappears on refresh". Both arms
 * below are the same row: closed it must carry no `"CommandLine"` in its text, and
 * its own trigger must bring the parameters back.
 *
 * Geometry note: jsdom has no layout engine, so `getBoundingClientRect()` is
 * always 0 here and cannot witness visibility. The open-state arms assert the
 * mount + `data-state="open"` facts; the geometric clause (`<pre>` height > 0 when
 * open) is read on the same component tree in a real page by the browser probe
 * recorded with this task's evidence (`getBoundingClientRect().height=322`).
 */

const BODY = '{"CommandLine":"x"}';
const PARAMETER_MARKER = '"CommandLine"';
// Per-call execution metadata that must live only in the expanded body.
const METADATA_MARKERS = ['WaitMsBeforeAsync', 'toolSummary'] as const;

const carriesParameter = (container: HTMLElement): boolean =>
  (container.textContent || '').includes(PARAMETER_MARKER);

const carriesMetadata = (container: HTMLElement): boolean => {
  const text = container.textContent || '';
  return METADATA_MARKERS.some((marker) => text.includes(marker));
};

const Tree = ({ defaultOpen = false }: { defaultOpen?: boolean }) => (
  <Collapsible defaultOpen={defaultOpen}>
    <CollapsibleTrigger>toggle</CollapsibleTrigger>
    <CollapsibleContent>
      <pre>{BODY}</pre>
    </CollapsibleContent>
  </Collapsible>
);

describe('a closed Collapsible body is not in the text', () => {
  it('(closed) renders no body text at all', () => {
    const { container } = render(<Tree />);
    expect(carriesParameter(container), `closed textContent=${JSON.stringify(container.textContent || '')}`).toBe(false);
    expect(container.querySelector('pre')).toBeNull();
  });

  it('(open by default) carries the body text and renders the pre', () => {
    const { container } = render(<Tree defaultOpen />);
    expect(carriesParameter(container), `open textContent=${JSON.stringify(container.textContent || '')}`).toBe(true);
    const pre = container.querySelector('pre');
    expect(pre).not.toBeNull();
    expect(pre?.closest('[data-state="open"]')).not.toBeNull();
  });

  it('(closed, then opened by its trigger) carries the body text, and closing again removes it', () => {
    const { container, getByRole } = render(<Tree />);
    const trigger = getByRole('button', { name: 'toggle' });

    fireEvent.click(trigger);
    expect(carriesParameter(container)).toBe(true);
    expect(container.querySelector('pre')).not.toBeNull();
    expect(container.querySelector('pre')?.closest('[data-state="open"]')).not.toBeNull();

    fireEvent.click(trigger);
    expect(carriesParameter(container)).toBe(false);
    expect(container.querySelector('pre')).toBeNull();
  });
});

/* ── product path: run_command → TOOL_CONFIGS.run_command (collapsible, defaultOpen false) ── */

const COMMAND =
  'cd /data/home/yale/work/claudecodeui && git status --porcelain | head -5; echo "--- ahead:"; git rev-list --count origin/develop..HEAD';

const toolRow = {
  type: 'assistant',
  content: '',
  timestamp: '2026-12-09T07:00:00.000Z',
  isToolUse: true,
  toolName: 'run_command',
  toolInput: JSON.stringify(
    { CommandLine: COMMAND, WaitMsBeforeAsync: 10000, toolSummary: 'Final state verification' },
    null,
    2,
  ),
  toolId: 'agy-tool-1',
  toolResult: { content: 'Command exited with code 0.\n', isError: false },
  toolStatus: 'completed',
  transcriptRowId: 'agy-tool-1',
} as unknown as ChatMessage;

const renderRow = () =>
  render(<MessageComponent message={toolRow} prevMessage={null} provider="agy" createDiff={() => []} />);

const segment = {
  key: 'seg-1',
  messages: [toolRow],
  preview: 'run_command',
} as unknown as WorkSegment;

const renderSegment = (expanded: boolean) =>
  render(
    <WorkSegmentRecord
      segment={segment}
      expanded={expanded}
      onToggle={() => {}}
      renderMember={(message) => <MessageComponent message={message} prevMessage={null} provider="agy" createDiff={() => []} />}
    />,
  );

describe('the closed run_command row does not put its parameters in the text', () => {
  it('standalone collapsed row: the header is the command and no JSON/metadata is in the text', () => {
    const { container } = renderRow();
    const text = container.textContent || '';
    // The header summarizes the command (a long line is ellipsized), so a prefix is the reading.
    expect(text, `standalone text=${JSON.stringify(text.slice(0, 300))}`).toContain(COMMAND.slice(0, 80));
    expect(carriesParameter(container), `standalone text=${JSON.stringify(text.slice(0, 300))}`).toBe(false);
    expect(carriesMetadata(container), `standalone text=${JSON.stringify(text.slice(0, 300))}`).toBe(false);
  });

  it('standalone row opened by its own trigger: JSON and execution metadata become readable', () => {
    const { container } = renderRow();
    const trigger = container.querySelector('button[aria-expanded="false"]');
    expect(trigger, `premise: the row must render a closed CollapsibleTrigger; DOM=${container.innerHTML.slice(0, 500)}`).not.toBeNull();

    fireEvent.click(trigger as Element);

    expect(carriesParameter(container), `opened text=${JSON.stringify((container.textContent || '').slice(0, 300))}`).toBe(
      true,
    );
    expect(carriesMetadata(container), `opened text=${JSON.stringify((container.textContent || '').slice(0, 300))}`).toBe(
      true,
    );
    expect(container.querySelector('pre')).not.toBeNull();
  });

  it('collapsed work segment: no JSON or execution metadata in the text', () => {
    const { container } = renderSegment(false);
    expect(carriesParameter(container), `segment text=${JSON.stringify((container.textContent || '').slice(0, 300))}`).toBe(
      false,
    );
    expect(carriesMetadata(container), `segment text=${JSON.stringify((container.textContent || '').slice(0, 300))}`).toBe(
      false,
    );
  });

  it('expanded work segment: the row is mounted collapsed, its parameters stay out of the text until opened', () => {
    const { container } = renderSegment(true);
    expect(carriesParameter(container), `expanded-segment closed-row text=${JSON.stringify((container.textContent || '').slice(0, 300))}`).toBe(
      false,
    );
    expect(carriesMetadata(container), `expanded-segment closed-row text=${JSON.stringify((container.textContent || '').slice(0, 300))}`).toBe(
      false,
    );

    const trigger = container.querySelector('button[aria-expanded="false"]');
    fireEvent.click(trigger as Element);
    expect(carriesParameter(container)).toBe(true);
    expect(carriesMetadata(container)).toBe(true);
  });
});
