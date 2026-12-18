/**
 * A running Bash command is expandable on its own, not only once output exists.
 *
 * The row used to bind "can expand" and "has output" to one reading, so a call
 * still in flight (no `tool_result` yet, therefore no output) was painted
 * non-interactive: no `role=button`, no `tabindex`, an invisible chevron and a
 * truncated command with no `title`. The fix splits the two readings —
 * `canExpand = open || hasOutput || isRunning` — and gives the open-but-empty
 * row a waiting/empty state body instead of an output block.
 *
 * The arms below read the DOM the user gets:
 *   (a) running, no result → expandable; open shows the full command and a
 *       `waiting` state, never a `<pre>`;
 *   (b) running with provider partial output (the Codex path) → open shows it;
 *   (c) completed with no output and never opened → not expandable (no fold is
 *       invented for rows the user never opened);
 *   (d) running → completed races keep the open row readable: `waiting` becomes
 *       `empty`, and closing it removes the fold entirely;
 *   (e) export renders no waiting/empty state at all, while real output still
 *       exports as `<pre>`.
 *
 * Run: bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/bashRunningRow.test.tsx
 */

import { cleanup, fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';

import { TranscriptRenderContext } from '@/modules/chat-session';
import { BashCommandDisplay } from '@/modules/chat/tools/BashCommandDisplay';
import enChat from '@/modules/i18n/locales/en/chat.json';

await i18next.use(initReactI18next).init({
  lng: 'en',
  // Off on purpose: a key that never reached the bundle must read as the key.
  fallbackLng: false,
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
});

afterEach(cleanup);

const LONG_COMMAND = 'node scripts/check.js --one --two --three --four --five --six --seven --eight';

const header = (root: HTMLElement) => root.querySelector('[role="button"]') as HTMLElement | null;

/** The command span is the only `span` carrying the command as its `title`. */
const commandSpan = (root: HTMLElement) => root.querySelector('span[title]') as HTMLElement;

const chevron = (root: HTMLElement) => root.querySelector('svg.lucide-chevron-right') as SVGElement;

describe('a running Bash command is expandable without output', () => {
  it('(a) running, no result: expandable header, full-command title, waiting body', () => {
    const view = render(<BashCommandDisplay command={LONG_COMMAND} status="running" />);
    const root = view.container;

    const button = header(root);
    expect(button).not.toBeNull();
    expect(button?.getAttribute('tabindex')).toBe('0');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(commandSpan(root).getAttribute('title')).toBe(LONG_COMMAND);
    expect(chevron(root).getAttribute('class') ?? '').not.toContain('opacity-0');
    expect(root.querySelector('pre')).toBeNull();

    fireEvent.click(button as HTMLElement);

    expect(header(root)?.getAttribute('aria-expanded')).toBe('true');
    expect(commandSpan(root).getAttribute('class')).toContain('whitespace-pre-wrap');
    expect(root.querySelector('[data-bash-output-state="waiting"]')).not.toBeNull();
    expect(root.querySelector('pre')).toBeNull();
  });

  it('(b) running with provider partial output (Codex arm): opening shows it', () => {
    const view = render(
      <BashCommandDisplay command="npm run dev" status="running" output="vite v6 ready in 1200 ms" />,
    );
    const root = view.container;

    fireEvent.click(header(root) as HTMLElement);

    expect(root.querySelector('pre')?.textContent).toContain('vite v6 ready in 1200 ms');
    expect(root.querySelector('[data-bash-output-state]')).toBeNull();
  });

  it('(c) completed, no output, never opened: no fold is invented', () => {
    const view = render(<BashCommandDisplay command="true" status="completed" />);

    expect(header(view.container)).toBeNull();
    expect(view.container.querySelector('[data-bash-output-state]')).toBeNull();
    expect(chevron(view.container).getAttribute('class') ?? '').toContain('opacity-0');
  });
});

describe('the open row carries the empty-output boundary state', () => {
  it('(d) waiting becomes empty when the command finishes, and closing removes the fold', () => {
    const view = render(<BashCommandDisplay command="true" status="running" />);
    const root = view.container;

    fireEvent.click(header(root) as HTMLElement);
    expect(root.querySelector('[data-bash-output-state="waiting"]')).not.toBeNull();

    view.rerender(<BashCommandDisplay command="true" status="completed" />);

    expect(root.querySelector('[data-bash-output-state="empty"]')).not.toBeNull();
    expect(root.querySelector('[data-bash-output-state="waiting"]')).toBeNull();
    expect(root.querySelector('pre')).toBeNull();

    fireEvent.click(header(root) as HTMLElement);

    expect(root.querySelector('[data-bash-output-state]')).toBeNull();
    expect(header(root)).toBeNull();
  });
});

describe('export never claims to be waiting', () => {
  const exported = (node: React.ReactNode) => (
    <TranscriptRenderContext.Provider value={{ isExporting: true }}>{node}</TranscriptRenderContext.Provider>
  );

  it('(e) running with no output renders no state body; output still renders <pre>', () => {
    const empty = render(exported(<BashCommandDisplay command="sleep 1" status="running" />));
    expect(empty.container.querySelector('[data-bash-output-state]')).toBeNull();
    expect(empty.container.querySelector('pre')).toBeNull();
    empty.unmount();

    const withOutput = render(exported(<BashCommandDisplay command="echo hi" status="completed" output="hi" />));
    expect(withOutput.container.querySelector('pre')?.textContent).toContain('hi');
  });
});
