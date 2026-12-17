import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { describe, it } from 'vitest';

import OlderHistoryBar from '@/modules/chat/transcript/OlderHistoryBar';
import { selectOlderHistory } from '@/modules/chat-session';
import type { OlderHistoryInput } from '@/modules/chat-session';
import enChat from '@/modules/i18n/locales/en/chat.json';

/**
 * One older-history control, one four-state reading.
 *
 * The transcript used to answer "is there older history, and how do I reach it"
 * three ways: a paginated store row, a legacy two-link row that widened a
 * second render window (a local message counter), and a 2.5 s blue `Load all`
 * pill. The window they read could disagree with the store — pagination grew a
 * counter while a live refresh replaced the rows under it — and the top of the
 * transcript then offered different controls from one moment to the next.
 *
 * This file pins the unified answer:
 * - the state table (`loading` / `page` / `local` / `exhausted`) with its
 *   precedence — loading first, then a network page, then a drawn window
 *   narrower than the held rows, else exhausted — and exactly one state at a
 *   time;
 * - the two units the bar reports: `loaded` counts raw persisted rows held (the
 *   progress numerator, which can reach the total) and `shown` counts the folded
 *   rows the transcript draws. A 319-row session that folds to 222 drawn rows
 *   must read `222 / 319` as `20 / 319`-style progress, never a stalled
 *   `222 / 319`;
 * - `loaded <= total` / `shown <= total`, including the observed
 *   realtime-over-total case where 355 client rows sit against 314 persisted
 *   ones (never `Showing 355 of 314`);
 * - the vocabulary split: `Load earlier` / `Load all` in `page`, `Show earlier`
 *   / `Show all` in `local`, and nothing to press in `exhausted`;
 * - the marker: `[data-older-history]` renders once and always carries the
 *   state, so the AC-110 e2e reading does not depend on button copy.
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

const base: OlderHistoryInput = {
  isLoadingMoreMessages: false,
  isLoadingAllMessages: false,
  hasMoreMessages: false,
  allMessagesLoaded: false,
  heldMessageCount: 20,
  drawnMessageCount: 20,
  totalMessages: 4800,
};

const stateOf = (overrides: Partial<OlderHistoryInput>) => selectOlderHistory({ ...base, ...overrides }).state;

const renderBar = (overrides: Partial<OlderHistoryInput> = {}) =>
  render(
    <OlderHistoryBar
      olderHistory={selectOlderHistory({ ...base, ...overrides })}
      isLoadingAllMessages={Boolean(overrides.isLoadingAllMessages)}
      loadAllJustFinished={false}
      onLoadOlderPage={() => undefined}
      onLoadAllMessages={() => undefined}
      onShowEarlier={() => undefined}
      onShowAll={() => undefined}
    />,
  );

/** Every `[data-older-history]` marker in the document, as their state values. */
const markersOf = (view: { container: HTMLElement }): string[] =>
  Array.from(view.container.querySelectorAll<HTMLElement>('[data-older-history]'))
    .map((marker) => marker.getAttribute('data-older-history') ?? 'missing');

const textOf = (view: { container: HTMLElement }): string =>
  (view.container.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The single element matching `selector`, or a failure naming how many were found. */
const oneIn = (view: { container: HTMLElement }, selector: string): HTMLElement => {
  const nodes = view.container.querySelectorAll<HTMLElement>(selector);
  assert.equal(nodes.length, 1, `expected exactly one ${selector}, found ${nodes.length}`);
  return nodes[0] as HTMLElement;
};

/** The button labels the bar offers, in document order. */
const buttonsOf = (view: { container: HTMLElement }): string[] =>
  Array.from(view.container.querySelectorAll('button')).map((button) => button.textContent ?? '');

/**
 * The capsule structure both settled states must publish: one count chip, one
 * progress track carrying the raw-row clamp, the visible `{loaded} / {total}`
 * reading and the same phrase for screen readers. The folded/drawn count is
 * published separately on the marker, never as the progress reading.
 */
const assertCapsule = (
  view: { container: HTMLElement },
  reading: { loaded: number; shown: number; total: number },
) => {
  const { loaded, shown, total } = reading;
  const count = oneIn(view, '[data-older-history-count]');
  const progress = oneIn(view, '[data-older-history-progress]');
  assert.equal(progress.getAttribute('role'), 'progressbar');
  assert.equal(progress.getAttribute('aria-valuemin'), '0');
  assert.equal(progress.getAttribute('aria-valuemax'), String(total));
  assert.equal(progress.getAttribute('aria-valuenow'), String(loaded), 'the track advances by raw persisted rows');
  assert.equal(progress.getAttribute('aria-label'), `Loaded ${loaded} of ${total} messages`);
  assert.ok(
    (count.textContent ?? '').includes(`${loaded} / ${total}`),
    `the count chip must show the tabular ${loaded} / ${total} reading: ${count.textContent}`,
  );
  const srOnly = count.querySelector('.sr-only');
  assert.ok(srOnly, 'the count chip must carry an sr-only phrase');
  assert.equal(srOnly?.textContent, `Loaded ${loaded} of ${total} messages`);
  const marker = oneIn(view, '[data-older-history]');
  assert.equal(marker.getAttribute('data-older-history-loaded'), String(loaded));
  assert.equal(marker.getAttribute('data-older-history-shown'), String(shown));
  assert.equal(marker.getAttribute('data-older-history-total'), String(total));
};

describe('the older-history selector is one four-state reading', () => {
  it('(a) loading wins over every settled state, including a pending older page', () => {
    assert.equal(stateOf({ isLoadingMoreMessages: true }), 'loading');
    assert.equal(stateOf({ isLoadingMoreMessages: true, hasMoreMessages: true }), 'loading');
    assert.equal(
      stateOf({ isLoadingMoreMessages: true, heldMessageCount: 4800, drawnMessageCount: 100 }),
      'loading',
      'a page in flight must not be reported as a local widening',
    );
    assert.equal(stateOf({ isLoadingAllMessages: true, hasMoreMessages: true }), 'loading');
  });

  it('(b) page is a network older page; local is held rows beyond the drawn window', () => {
    assert.equal(stateOf({ hasMoreMessages: true, heldMessageCount: 20, drawnMessageCount: 20 }), 'page');
    assert.equal(
      stateOf({ hasMoreMessages: false, heldMessageCount: 4800, drawnMessageCount: 100 }),
      'local',
      'every row is held, only the drawn window is narrower',
    );
    assert.equal(
      stateOf({ hasMoreMessages: false, heldMessageCount: 4800, drawnMessageCount: 4800 }),
      'exhausted',
    );
    assert.equal(
      stateOf({ hasMoreMessages: true, allMessagesLoaded: true }),
      'exhausted',
      'a fully read store cannot still offer a network page',
    );
  });

  it('(c) exactly one state wins', () => {
    const states = new Set([
      stateOf({}),
      stateOf({ hasMoreMessages: true }),
      stateOf({ heldMessageCount: 4800, drawnMessageCount: 100 }),
      stateOf({ isLoadingMoreMessages: true }),
    ]);
    assert.deepEqual([...states].sort(), ['exhausted', 'loading', 'local', 'page']);
  });

  it('(d) shown never exceeds total — the realtime-over-total fixture (355 rows / 314 persisted)', () => {
    const reading = selectOlderHistory({
      ...base,
      heldMessageCount: 355,
      drawnMessageCount: 355,
      totalMessages: 314,
      hasMoreMessages: true,
    });
    assert.equal(reading.state, 'page', 'the extra live rows must not invent a local window');
    assert.equal(reading.loaded, 314, 'the raw progress clamps to the persisted total');
    assert.equal(reading.shown, 314, 'shown clamps to the persisted total');
    assert.equal(reading.total, 314);
    assert.equal(reading.remaining, 0);

    const view = renderBar({ heldMessageCount: 355, drawnMessageCount: 355, totalMessages: 314, hasMoreMessages: true });
    const text = textOf(view);
    assert.ok(!text.includes('355 of 314'), `the bar must never render a count above its total: ${text}`);
    assert.ok(text.includes('314 of 314'), `the clamped count must still be readable: ${text}`);
    assert.equal(oneIn(view, '[data-older-history]').getAttribute('data-older-history-loaded'), '314');
    assert.equal(oneIn(view, '[data-older-history]').getAttribute('data-older-history-shown'), '314');
    const progress = oneIn(view, '[data-older-history-progress]');
    assert.equal(progress.getAttribute('aria-valuenow'), '314', 'the track clamps to the persisted total');
    assert.equal(progress.getAttribute('aria-valuemax'), '314');
    assert.ok((textOf(view).match(/355 of 314/g) ?? []).length === 0);
  });

  it('(d2) progress counts raw persisted rows held, not folded drawn rows (raw 20 / folded 4 / total 319)', () => {
    const overrides: Partial<OlderHistoryInput> = {
      hasMoreMessages: true,
      loadedMessageCount: 20,
      heldMessageCount: 4,
      drawnMessageCount: 4,
      totalMessages: 319,
    };
    const reading = selectOlderHistory({ ...base, ...overrides });
    assert.equal(reading.state, 'page');
    assert.equal(reading.loaded, 20, 'the progress numerator is the raw persisted rows held');
    assert.equal(reading.shown, 4, 'the folded/drawn count is a separate, smaller reading');
    assert.equal(reading.total, 319);

    const view = renderBar(overrides);
    assertCapsule(view, { loaded: 20, shown: 4, total: 319 });
    const text = textOf(view);
    assert.ok(text.includes('20 / 319'), `the chip must show the raw progress: ${text}`);
    assert.ok(!text.includes('4 / 319'), `the folded count must never be drawn as progress: ${text}`);
    // The reading that used to stall: a folded draw of 4 out of 20 raw rows held
    // must not be reported as `4 / 319` progress.
    assert.equal(oneIn(view, '[data-older-history]').getAttribute('data-older-history'), 'page');
  });

  it('(e) no total reading falls back to the held count', () => {
    const reading = selectOlderHistory({ ...base, totalMessages: 0, heldMessageCount: 120, drawnMessageCount: 120 });
    assert.equal(reading.total, 120);
    assert.equal(reading.shown, 120);
  });
});

describe('the older-history bar is the only surface that renders the reading', () => {
  it('(f) page mode offers Load earlier + Load all, never two of either', () => {
    const view = renderBar({ hasMoreMessages: true, heldMessageCount: 20, drawnMessageCount: 20 });
    assert.deepEqual(markersOf(view), ['page'], 'exactly one marker');
    assert.deepEqual(buttonsOf(view), ['Load earlier messages', 'Load all messages (4800)']);
    assertCapsule(view, { loaded: 20, shown: 20, total: 4800 });
    assert.ok(!textOf(view).includes('Showing last'), 'the legacy two-link row must be gone');
    // The legacy row's doubled separator is gone: the bar uses a laid-out gap,
    // never two pipe characters in the copy.
    assert.ok(!new RegExp('[|] [|]').test(textOf(view)), 'there must be no literal separator pair');
  });

  it('(g) local mode offers Show earlier + Show all and performs no network wording', () => {
    const view = renderBar({ hasMoreMessages: false, heldMessageCount: 4800, drawnMessageCount: 100 });
    assert.deepEqual(markersOf(view), ['local'], 'exactly one marker');
    assert.deepEqual(buttonsOf(view), ['Show earlier messages', 'Show all messages']);
    assertCapsule(view, { loaded: 4800, shown: 100, total: 4800 });
    assert.ok(textOf(view).includes('Loaded 4800 of 4800 messages'), textOf(view));
    assert.equal(
      oneIn(view, '[data-older-history]').getAttribute('data-older-history-shown'),
      '100',
      'the folded drawn window is a separate reading from the raw progress',
    );
  });

  it('(h) loading keeps the count and the actions drawn, announced disabled', () => {
    const view = renderBar({ isLoadingMoreMessages: true, hasMoreMessages: true });
    assert.deepEqual(markersOf(view), ['loading']);
    const count = oneIn(view, '[data-older-history-count]');
    assert.ok(count, 'the count chip must survive the loading state');
    // The progress track may be absent, but if it is drawn it must carry the
    // frozen last reading rather than a blank or a different count.
    const progress = view.container.querySelector('[data-older-history-progress]');
    if (progress) assert.equal(progress.getAttribute('aria-valuenow'), '20');
    // A slow automatic prefetch must not leave the reader without a manual
    // entry: the actions stay drawn with the settled state's labels and are
    // only announced as disabled, so the press that lands here is queued by the
    // dispatcher rather than swallowed.
    assert.deepEqual(buttonsOf(view), ['Load earlier messages', 'Load all messages (4800)']);
    const buttons = Array.from(view.container.querySelectorAll('button'));
    assert.equal(buttons.length, 2);
    for (const button of buttons) {
      assert.equal(button.getAttribute('aria-disabled'), 'true', 'the busy action must be announced disabled');
      assert.equal(
        button.hasAttribute('disabled'),
        false,
        'a real disabled attribute would swallow the press this state exists to queue',
      );
    }
  });

  it('(h2) a full-transcript read keeps its spinner and draws no page action', () => {
    const view = renderBar({ isLoadingAllMessages: true, hasMoreMessages: true });
    assert.deepEqual(markersOf(view), ['loading']);
    // Load all is not a page the dispatcher can queue behind, so its loading
    // state keeps the spinner alone.
    assert.equal(view.container.querySelectorAll('button').length, 0);
  });

  it('(i) exhausted is a bare marker: no chip and nothing to press', () => {
    const view = renderBar({ hasMoreMessages: false, heldMessageCount: 48, drawnMessageCount: 48 });
    assert.deepEqual(markersOf(view), ['exhausted'], 'the instrument still reads "nothing older"');
    assert.equal(view.container.querySelectorAll('[data-older-history-count]').length, 0);
    assert.equal(view.container.querySelectorAll('button').length, 0);
  });

  it('(j) a realtime row beyond the persisted total keeps page/local truthful and clamped', () => {
    const view = renderBar({ hasMoreMessages: false, allMessagesLoaded: true, heldMessageCount: 355, drawnMessageCount: 100, totalMessages: 314 });
    assert.deepEqual(markersOf(view), ['local']);
    assert.ok(!textOf(view).includes('355 of 314'), textOf(view));
    assert.ok(textOf(view).includes('Loaded 314 of 314 messages'), textOf(view));
    assert.equal(
      oneIn(view, '[data-older-history]').getAttribute('data-older-history-shown'),
      '100',
      'only the drawn window is narrower than the held rows',
    );
  });
});

/**
 * The feedback surface the anchor restore made necessary: the control lives in
 * the scroll content, so a prepend that keeps the reader's row in place carries
 * the count and the completed-read chip out of view. The notice is drawn outside
 * that content and is a status — never a second older-history control.
 */
describe('a load that scrolls the bar away still reports itself', () => {
  const noticeOf = () => document.querySelector<HTMLElement>('[data-older-history-notice]');

  /** Renders the bar inside a transcript pane, the way the pane mounts it. */
  const renderInPane = (overrides: Partial<OlderHistoryInput> = {}, finished = false) =>
    render(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, ...overrides })}
          isLoadingAllMessages={Boolean(overrides.isLoadingAllMessages)}
          loadAllJustFinished={finished}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );

  it('an explicit older-page press leaves a count notice outside the scroll content', () => {
    const view = renderInPane({ hasMoreMessages: true, heldMessageCount: 20, drawnMessageCount: 20 });
    fireEvent.click(view.getByRole('button', { name: 'Load earlier messages' }));
    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, hasMoreMessages: true, isLoadingMoreMessages: true, heldMessageCount: 20, drawnMessageCount: 20 })}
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
          olderHistory={selectOlderHistory({ ...base, hasMoreMessages: true, heldMessageCount: 68, drawnMessageCount: 68, totalMessages: 4800 })}
          isLoadingAllMessages={false}
          loadAllJustFinished={false}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );

    const notice = noticeOf();
    assert.ok(notice, 'the press must report itself outside the scroll content');
    assert.equal(notice?.getAttribute('data-older-history-notice'), 'page');
    assert.equal(notice?.getAttribute('role'), 'status');
    assert.ok((notice?.textContent ?? '').includes('Showing 68 of 4800 messages'), notice?.textContent ?? '');
    // The status is not a control, and it must not become a second marker.
    assert.equal(notice?.querySelectorAll('button').length, 0);
    assert.equal(document.querySelectorAll('[data-older-history]').length, 1);
  });

  it('an automatic page reports only when the restore carried the bar out of view', () => {
    const view = renderInPane({ hasMoreMessages: true, heldMessageCount: 20, drawnMessageCount: 20 });
    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, hasMoreMessages: true, isLoadingMoreMessages: true, heldMessageCount: 20, drawnMessageCount: 20 })}
          isLoadingAllMessages={false}
          loadAllJustFinished={false}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );
    // jsdom has no layout: a zero-height bar reads as outside the pane's
    // viewport, which is the scrolled-away case this arm is about.
    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, hasMoreMessages: true, heldMessageCount: 55, drawnMessageCount: 55, totalMessages: 4800 })}
          isLoadingAllMessages={false}
          loadAllJustFinished={false}
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );
    const notice = noticeOf();
    assert.ok(notice, 'the automatic page must leave a notice the bar cannot');
    assert.equal(notice?.getAttribute('data-older-history-notice'), 'page');
    assert.ok((notice?.textContent ?? '').includes('Showing 55 of 4800 messages'), notice?.textContent ?? '');
  });

  it('Load all reports completion from outside the scroll content', () => {
    const view = renderInPane({ hasMoreMessages: true, heldMessageCount: 20, drawnMessageCount: 20 });
    view.rerender(
      <div className="chat-messages-pane">
        <OlderHistoryBar
          olderHistory={selectOlderHistory({ ...base, isLoadingAllMessages: true, hasMoreMessages: true, heldMessageCount: 20, drawnMessageCount: 20 })}
          isLoadingAllMessages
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
          olderHistory={selectOlderHistory({ ...base, allMessagesLoaded: true, heldMessageCount: 48, drawnMessageCount: 20, totalMessages: 48 })}
          isLoadingAllMessages={false}
          loadAllJustFinished
          onLoadOlderPage={() => undefined}
          onLoadAllMessages={() => undefined}
          onShowEarlier={() => undefined}
          onShowAll={() => undefined}
        />
      </div>,
    );
    const notice = noticeOf();
    assert.ok(notice, 'the completed read must be visible outside the bar');
    assert.equal(notice?.getAttribute('data-older-history-notice'), 'all');
    assert.equal(notice?.textContent?.trim(), 'All messages loaded');
    assert.equal(document.querySelectorAll('[data-older-history]').length, 1);
  });
});
