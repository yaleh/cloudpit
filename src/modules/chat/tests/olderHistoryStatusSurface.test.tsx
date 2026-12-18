import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import React, { useState } from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, describe, it, vi } from 'vitest';

import { OlderHistoryBar } from '@/modules/chat/transcript/history';
import { selectOlderHistory } from '@/modules/chat-session';
import type { OlderHistoryInput } from '@/modules/chat-session';
import enChat from '@/modules/i18n/locales/en/chat.json';

/**
 * The pane-level operation status.
 *
 * The in-flow bar is the only older-history control, and it lives in the scroll
 * content: an anchor restore that keeps the reader's row in place can carry the
 * bar out of the pane while a read is pending or failed. The status notice is
 * therefore the operation's surface, not a success toast:
 *
 * - `loading` is drawn the moment the selector enters its in-flight arm — the
 *   accepted operation, never the settled window — and is sticky;
 * - `error` is drawn for the unresolved failure and stays through ordinary
 *   scrolling; only the next attempt replaces it, and its Retry is the same
 *   bounded replay the bar offers;
 * - success stays transient (4 s, gesture-dismissible) and keeps the three
 *   operations apart: network page, Load all, and a local reveal that never
 *   claims a network read;
 * - through all of it there is exactly one `[data-older-history]` control and
 *   the notice is not a second one.
 *
 * Run: npx vitest run src/modules/chat/tests/olderHistoryStatusSurface.test.tsx
 */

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
  vi.unstubAllGlobals();
});

const base: OlderHistoryInput = {
  isLoadingMoreMessages: false,
  isLoadingAllMessages: false,
  hasMoreMessages: true,
  allMessagesLoaded: false,
  heldMessageCount: 20,
  drawnMessageCount: 20,
  totalMessages: 4800,
};

type HarnessProps = {
  overrides?: Partial<OlderHistoryInput>;
  loadAllJustFinished?: boolean;
  onRetry?: () => void;
};

/** The bar inside a transcript pane, the way the pane mounts it. */
const renderInPane = ({
  overrides = {},
  loadAllJustFinished = false,
  onRetry,
}: HarnessProps = {}) =>
  render(
    <div className="chat-messages-pane">
      <OlderHistoryBar
        olderHistory={selectOlderHistory({ ...base, ...overrides })}
        isLoadingAllMessages={Boolean(overrides.isLoadingAllMessages)}
        loadAllJustFinished={loadAllJustFinished}
        onLoadOlderPage={() => undefined}
        onLoadAllMessages={() => undefined}
        onRetry={onRetry}
        onShowEarlier={() => undefined}
        onShowAll={() => undefined}
      />
    </div>,
  );

const noticeOf = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-older-history-notice]');

const attr = (name: string): string | null => noticeOf()?.getAttribute(name) ?? null;

const noticeText = (): string => (noticeOf()?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The single control invariant: the notice must never become a second marker. */
const assertOneControl = () => {
  assert.equal(
    document.querySelectorAll('[data-older-history]').length,
    1,
    'exactly one in-flow older-history control must remain',
  );
  assert.notEqual(
    noticeOf()?.hasAttribute('data-older-history'),
    true,
    'the notice is a status, not a second older-history control',
  );
};

describe('loading is the accepted operation, not the settled window', () => {
  it('an accepted older page draws the loading status immediately', () => {
    const view = renderInPane();
    assert.equal(noticeOf(), null, 'a settled page draws no operation status');

    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, isLoadingMoreMessages: true })}
          isLoadingAllMessages={false}
          loadAllJustFinished={false}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );

    assert.ok(noticeOf(), 'the accepted read must report itself before any window grows');
    assert.equal(attr('data-older-history-notice'), 'loading');
    assert.equal(attr('data-older-history-notice-source'), 'page');
    assert.equal(attr('data-older-history-notice-sticky'), 'true');
    assert.equal(attr('data-older-history-notice-shown'), '20');
    assert.equal(attr('data-older-history-notice-total'), '4800');
    assert.ok(noticeText().includes('Loading older messages'), noticeText());
    assertOneControl();
  });

  it('a full-transcript read is a distinct loading reading', () => {
    renderInPane({ overrides: { isLoadingAllMessages: true } });
    assert.equal(attr('data-older-history-notice'), 'loading');
    assert.equal(attr('data-older-history-notice-source'), 'all');
    assert.ok(noticeText().includes('Loading all messages'), noticeText());
    assertOneControl();
  });

  it('the loading status survives the bar leaving the pane', () => {
    const view = renderInPane();
    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, isLoadingMoreMessages: true })}
          isLoadingAllMessages={false}
          loadAllJustFinished={false}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );
    const pane = view.container.querySelector<HTMLElement>('.chat-messages-pane')!;
    const bar = view.container.querySelector<HTMLElement>('[data-older-history]')!;
    // The restore carried the control above the pane: the bar has no box in
    // view, while the status remains a fixed, portalled reading.
    pane.getBoundingClientRect = () => ({ top: 0, bottom: 400, left: 0, right: 1200, width: 1200, height: 400, x: 0, y: 0, toJSON: () => ({}) });
    bar.getBoundingClientRect = () => ({ top: -180, bottom: -140, left: 0, right: 1200, width: 1200, height: 40, x: 0, y: -180, toJSON: () => ({}) });

    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, isLoadingMoreMessages: true })}
          isLoadingAllMessages={false}
          loadAllJustFinished={false}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );

    assert.equal(attr('data-older-history-notice'), 'loading', 'the pending operation must stay readable off-pane');
    assertOneControl();
  });
});

describe('failure is persistent and actionable', () => {
  it('an unresolved failure stays through ordinary scrolling and offers one Retry', () => {
    const onRetry = vi.fn();
    renderInPane({ overrides: { olderPageError: 'failed' }, onRetry });

    assert.equal(attr('data-older-history-notice'), 'error');
    assert.equal(attr('data-older-history-notice-source'), 'older');
    assert.equal(attr('data-older-history-notice-sticky'), 'true');
    assert.ok(noticeText().includes("Couldn't load older messages"), noticeText());

    // Ordinary reading input must not erase an unresolved failure.
    fireEvent.wheel(window);
    fireEvent.pointerDown(window);
    fireEvent.keyDown(window);
    assert.ok(noticeOf(), 'scroll/key gestures must not dismiss the failure status');
    assert.equal(attr('data-older-history-notice'), 'error');

    const retry = noticeOf()!.querySelector('button');
    assert.ok(retry, 'the failure status must offer the manual replay');
    fireEvent.click(retry!);
    assert.equal(onRetry.mock.calls.length, 1, 'the notice Retry replays the failed read exactly once');
    assertOneControl();
  });

  it('a failed full-transcript read has its own copy', () => {
    renderInPane({
      overrides: { olderPageError: 'failed', olderPageFailureSource: 'all' },
      onRetry: () => undefined,
    });
    assert.equal(attr('data-older-history-notice'), 'error');
    assert.equal(attr('data-older-history-notice-source'), 'all');
    assert.ok(noticeText().includes("Couldn't load all messages"), noticeText());
    assertOneControl();
  });

  it('zero progress names the still-changing history', () => {
    renderInPane({ overrides: { olderPageError: 'zero-progress' }, onRetry: () => undefined });
    assert.equal(
      document.querySelector('[data-older-history-notice-error]')?.getAttribute('data-older-history-notice-error'),
      'zero-progress',
    );
    assert.ok(noticeText().includes('the history is still changing'), noticeText());
  });

  it('the Retry on the status is the operation replay, not a second page control', () => {
    const onRetry = vi.fn();
    renderInPane({ overrides: { olderPageError: 'failed' }, onRetry });
    const inBar = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-older-history] button'));
    assert.equal(inBar.filter((button) => button.textContent === 'Retry').length, 1);
    const inNotice = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-older-history-notice] button'));
    assert.equal(inNotice.length, 1, 'the status carries one bounded replay action');
    assert.equal(
      document.querySelectorAll('[data-older-history-notice] [data-older-history]').length,
      0,
      'the Retry is not marked as an older-history control',
    );
  });
});

describe('success stays transient and keeps the operations apart', () => {
  it('a page success is dismissible by the reader taking the pane back', () => {
    const view = renderInPane();
    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, isLoadingMoreMessages: true })}
          isLoadingAllMessages={false}
          loadAllJustFinished={false}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );
    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, heldMessageCount: 55, drawnMessageCount: 55 })}
          isLoadingAllMessages={false}
          loadAllJustFinished={false}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );
    assert.equal(attr('data-older-history-notice'), 'page');
    assert.ok(noticeText().includes('Showing 55 of 4800 messages'), noticeText());
    assert.equal(attr('data-older-history-notice-sticky'), null);

    fireEvent.wheel(window);
    assert.equal(noticeOf(), null, 'a transient success reading still yields to the reader');
    assertOneControl();
  });

  it('Load all reports its own completed reading', () => {
    const view = renderInPane({ overrides: { isLoadingAllMessages: true } });
    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({
            ...base,
            allMessagesLoaded: true,
            heldMessageCount: 48,
            drawnMessageCount: 20,
            totalMessages: 48,
          })}
          isLoadingAllMessages={false}
          loadAllJustFinished
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );
    assert.equal(attr('data-older-history-notice'), 'all');
    assert.equal(noticeText(), 'All messages loaded');
    assertOneControl();
  });

  it('a local reveal reports held rows and never claims a network read', () => {
    function LocalHarness() {
      const [drawn, setDrawn] = useState(100);
      return (
        <div className="chat-messages-pane">
          <OlderHistoryBar
            olderHistory={selectOlderHistory({
              ...base,
              hasMoreMessages: false,
              heldMessageCount: 4800,
              drawnMessageCount: drawn,
              totalMessages: 4800,
            })}
            isLoadingAllMessages={false}
            loadAllJustFinished={false}
            onLoadOlderPage={() => undefined}
            onLoadAllMessages={() => undefined}
            onShowEarlier={() => setDrawn(300)}
            onShowAll={() => setDrawn(4800)}
          />
        </div>
      );
    }
    render(<LocalHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
    assert.equal(attr('data-older-history-notice'), 'local');
    assert.equal(attr('data-older-history-notice-source'), 'earlier');
    assert.ok(noticeText().includes('300 of 4800 messages already loaded'), noticeText());
    assert.ok(
      !noticeText().includes('Loading'),
      'a local widening must never present itself as a network read',
    );
    assertOneControl();

    fireEvent.click(screen.getByRole('button', { name: 'Show all messages' }));
    assert.equal(attr('data-older-history-notice'), 'local');
    assert.equal(attr('data-older-history-notice-source'), 'all');
    assert.equal(noticeText(), 'All messages shown');
    assert.notEqual(noticeText(), 'All messages loaded', 'local Show all is not a network Load all');
    assertOneControl();
  });
});
