/**
 * The discussion lane switcher, read through the shipped transcript renderer.
 *
 * THE CLAIM. On a narrow screen the user sees the main line and each discussion
 * as stacked rows — title, source anchor, and the latest transcript line — and
 * switching shows exactly one of them in a single content area. The discussion
 * preview is static until expanded, then scrollable; its reading position is the
 * discussion's own. A round-trip between the lines never carries a draft or a
 * send target across, a discussion has no writable composer at all, and the
 * phone/browser back path returns to the line and position the user left.
 *
 * WHY THE NEGATIVE CONTROL LIVES IN THIS FILE'S SIBLINGS. "Draft isolation" and
 * "send-target ownership" are only meaningful if the opposite implementation
 * fails: sharing one draft scope, or pointing a discussion submit at the main
 * line, must red these assertions. The controller cases below are written so
 * that either mutation flips them; the recorded two-arm run is in the task's
 * Evidence.
 *
 * Run: npx vitest run src/modules/discussions/tests/discussionLaneSwitch.test.tsx
 */

import assert from 'node:assert/strict';

import { act, fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { DiscussionLaneSwitcher } from '@/modules/discussions/DiscussionLaneSwitcher';
import {
  createDiscussionLaneController,
  type DiscussionLaneInput,
  type DiscussionLaneSendDecision,
} from '@/modules/discussions/hooks/useDiscussionLanes';
import enChat from '@/modules/i18n/locales/en/chat.json';

/* ─── The shipped chat namespace: `MessageCopyControl` and `Markdown` both read it ─── */

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: false,
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } } as unknown as Record<string, Record<string, Record<string, string>>>,
  interpolation: { escapeValue: false },
});

/* ─── Fixtures: one main line and one discussion forked from it ───────────── */

const LANES: readonly DiscussionLaneInput[] = [
  {
    id: 'main',
    kind: 'main',
    title: 'Main line',
    messages: [
      { id: 'm1', role: 'user', content: 'What changed in the discussion lane?' },
      { id: 'm2', role: 'assistant', content: 'Main line answer: **the plan** is frozen at the anchor.' },
    ],
  },
  {
    id: 'discussion:a1',
    kind: 'discussion',
    title: 'Discussion',
    anchorLabel: 'from turn 2',
    messages: [
      { id: 'd1', role: 'user', content: 'Why freeze the prefix?' },
      { id: 'd2', role: 'assistant', content: 'Discussion reply: so later main turns cannot leak in.' },
    ],
  },
];

const originalMatchMedia = window.matchMedia;

/** Make the switcher read the narrow breakpoint, the form this task ships. */
function useNarrowViewport(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: ((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia,
  });
}

beforeEach(() => {
  window.history.replaceState({}, '');
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

/* ─── Narrow layout, rows, and the shipped renderer ──────────────────────── */

test('narrow layout stacks both lines and shows only the active one in a single content area', () => {
  useNarrowViewport();
  const { getByTestId, queryByTestId } = render(<DiscussionLaneSwitcher lanes={LANES} />);

  assert.equal(getByTestId('discussion-lane-switcher').getAttribute('data-narrow'), 'true');
  assert.ok(getByTestId('lane-row-main'));
  assert.ok(getByTestId('lane-row-discussion:a1'));

  // The default is a single content area, not a wide side-by-side pair.
  assert.equal(getByTestId('lane-content-main').getAttribute('data-kind'), 'main');
  assert.equal(queryByTestId('lane-content-discussion:a1'), null);

  // Each row carries its source anchor and the latest transcript line.
  assert.match(getByTestId('lane-anchor-discussion:a1').textContent ?? '', /from turn 2/);
  assert.match(getByTestId('lane-latest-main').textContent ?? '', /the plan/);
  assert.match(getByTestId('lane-latest-discussion:a1').textContent ?? '', /leak in/);

  // The preview is the shipped transcript renderer + copy control, not a new one.
  assert.match(getByTestId('lane-preview-main').textContent ?? '', /frozen at the anchor/);
  assert.ok(getByTestId('lane-message-m2').querySelector('button[aria-label]'));
});

/* ─── Main ↔ discussion switching ────────────────────────────────────────── */

test('switching between main and a discussion swaps the content area and marks the active row', () => {
  useNarrowViewport();
  const { getByTestId, queryByTestId } = render(<DiscussionLaneSwitcher lanes={LANES} />);

  fireEvent.click(getByTestId('lane-row-discussion:a1'));
  assert.ok(getByTestId('lane-content-discussion:a1'));
  assert.equal(queryByTestId('lane-content-main'), null);
  assert.equal(getByTestId('lane-row-discussion:a1').getAttribute('data-active'), 'true');
  assert.equal(getByTestId('lane-row-main').getAttribute('data-active'), 'false');
  assert.ok(getByTestId('lane-readonly-notice'));

  fireEvent.click(getByTestId('lane-row-main'));
  assert.ok(getByTestId('lane-content-main'));
  assert.equal(queryByTestId('lane-content-discussion:a1'), null);
});

/* ─── Static preview, expansion, and the lane's own scroll position ──────── */

test('the preview starts static, expands into a scrollable area, and keeps its own position', () => {
  useNarrowViewport();
  const { getByTestId } = render(<DiscussionLaneSwitcher lanes={LANES} />);

  const collapsed = getByTestId('lane-preview-main');
  assert.equal(collapsed.getAttribute('data-expanded'), 'false');
  assert.match(collapsed.className, /overflow-hidden/);

  fireEvent.click(getByTestId('lane-expand-main'));
  const expanded = getByTestId('lane-preview-main');
  assert.equal(expanded.getAttribute('data-expanded'), 'true');
  assert.match(expanded.className, /overflow-y-auto/);

  expanded.scrollTop = 64;
  fireEvent.scroll(expanded);

  fireEvent.click(getByTestId('lane-row-discussion:a1'));
  fireEvent.click(getByTestId('lane-row-main'));

  // Back on the main line: the expansion and the reading position are its own.
  assert.equal(getByTestId('lane-preview-main').getAttribute('data-expanded'), 'true');
  assert.equal(getByTestId('lane-preview-main').scrollTop, 64);
});

/* ─── Draft isolation through the UI ─────────────────────────────────────── */

test('the main draft survives a round-trip and a discussion offers no writable composer', () => {
  useNarrowViewport();
  const { getByTestId, queryByTestId } = render(<DiscussionLaneSwitcher lanes={LANES} />);

  fireEvent.change(getByTestId('lane-draft-input'), { target: { value: 'main draft only' } });
  assert.equal((getByTestId('lane-draft-input') as HTMLTextAreaElement).value, 'main draft only');

  fireEvent.click(getByTestId('lane-row-discussion:a1'));
  // A discussion is read-only: no draft input and no send button exist on it.
  assert.equal(queryByTestId('lane-draft-input'), null);
  assert.equal(queryByTestId('lane-send'), null);

  fireEvent.click(getByTestId('lane-row-main'));
  assert.equal((getByTestId('lane-draft-input') as HTMLTextAreaElement).value, 'main draft only');
});

/* ─── Send-target ownership ──────────────────────────────────────────────── */

test('a submit is owned by the main line and carries the main target', () => {
  useNarrowViewport();
  const onSend = vi.fn();
  const { getByTestId, queryByTestId } = render(<DiscussionLaneSwitcher lanes={LANES} onSend={onSend} />);

  fireEvent.change(getByTestId('lane-draft-input'), { target: { value: 'ship it' } });
  fireEvent.click(getByTestId('lane-send'));

  assert.equal(onSend.mock.calls.length, 1);
  const [decision, text] = onSend.mock.calls[0] as unknown as [DiscussionLaneSendDecision, string];
  assert.equal(decision.laneId, 'main');
  assert.equal(decision.target, 'main');
  assert.equal(decision.allowed, true);
  assert.equal(text, 'ship it');

  fireEvent.click(getByTestId('lane-row-discussion:a1'));
  assert.equal(queryByTestId('lane-send'), null);
});

/* ─── The phone/browser back path ────────────────────────────────────────── */

test('the phone back path returns to the previous line and its reading position', () => {
  useNarrowViewport();
  const { getByTestId, queryByTestId } = render(<DiscussionLaneSwitcher lanes={LANES} />);

  fireEvent.click(getByTestId('lane-expand-main'));
  const mainPreview = getByTestId('lane-preview-main');
  mainPreview.scrollTop = 220;
  fireEvent.scroll(mainPreview);

  fireEvent.click(getByTestId('lane-row-discussion:a1'));
  assert.ok(getByTestId('lane-content-discussion:a1'));
  assert.ok(getByTestId('lane-back'));

  // The phone's back gesture reaches the switcher as a `popstate`.
  act(() => {
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

  assert.ok(getByTestId('lane-content-main'));
  assert.equal(queryByTestId('lane-content-discussion:a1'), null);
  assert.equal(getByTestId('lane-preview-main').scrollTop, 220);
  // The stack is exhausted, so no back control is offered.
  assert.equal(queryByTestId('lane-back'), null);
});

/* ─── Controller-level isolation (the negative-control target) ───────────── */

test('per-lane draft, selection and scroll never cross, and a discussion never targets main', () => {
  const controller = createDiscussionLaneController({ lanes: LANES, narrow: true });

  controller.setDraft('main', 'from main');
  controller.setDraft('discussion:a1', 'from discussion');
  controller.setSelection('main', { messageId: 'm2', text: 'plan' });
  controller.setSelection('discussion:a1', { messageId: 'd2', text: 'leak' });
  controller.setScroll('main', 120);
  controller.setScroll('discussion:a1', 40);

  const snapshot = controller.getSnapshot();
  const main = snapshot.lanes.find((lane) => lane.id === 'main');
  const discussion = snapshot.lanes.find((lane) => lane.id === 'discussion:a1');
  assert.ok(main);
  assert.ok(discussion);

  assert.equal(main.draft, 'from main');
  assert.equal(discussion.draft, 'from discussion');
  assert.deepEqual(main.selection, { messageId: 'm2', text: 'plan' });
  assert.deepEqual(discussion.selection, { messageId: 'd2', text: 'leak' });
  assert.equal(main.scrollTop, 120);
  assert.equal(discussion.scrollTop, 40);

  const mainSend = controller.resolveSend('main');
  const discussionSend = controller.resolveSend('discussion:a1');
  assert.equal(mainSend.allowed, true);
  assert.equal(mainSend.target, 'main');
  assert.equal(discussionSend.allowed, false);
  assert.equal(discussionSend.target, 'discussion:a1');
  assert.notEqual(discussionSend.target, 'main');
  assert.equal(discussionSend.reason, 'read-only');
});
