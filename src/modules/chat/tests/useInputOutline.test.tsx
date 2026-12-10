import assert from 'node:assert/strict';

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, test, vi } from 'vitest';

import enChat from '@/modules/i18n/locales/en/chat.json';
import { InputOutlineDrawer, useInputOutline } from '@/modules/chat-support';
import type { InputOutlineEntry, InputOutlineResult } from '@/modules/chat-support';
import {
  OUTLINE_REFRESH_TTL_MS,
  createOutlineState,
  ensureSessionOutline,
} from '@/modules/chat-session';
import type { SessionStore } from '@/modules/chat-session';
import type { NormalizedMessage, SessionTurnOutline } from '@/shared/types';

/**
 * The input outline drawer, rendered from the store's normalized rows.
 *
 * AC1 is the P0 defect itself: the old hook read `ChatMessage.transcriptAnchorId`, a field
 * only the Claude provider writes, so an agy/codex/cursor user row (`id: agy-user-3`, no
 * anchor) produced ZERO entries and a fresh input in an open session never appeared. The
 * hook now reads `sessionStore.getMessages(sessionId)` and applies the server's own
 * criterion (`kind === 'text' && role === 'user' && !origin`) and address rule
 * (`transcriptAnchorId ?? id`, live rows excluded).
 *
 * The rest of the file covers the drawer's readiness rendering (loading / error / empty /
 * not-indexed are NOT one "No inputs yet" line), the closed→open refresh wiring, and the
 * pending entry's local jump.
 */

const SESSION_ID = 'agy-session-1';

const userRow = (overrides: Partial<NormalizedMessage>): NormalizedMessage => ({
  id: 'agy-user-3',
  sessionId: SESSION_ID,
  timestamp: '2026-12-10T03:44:27.000Z',
  provider: 'agy',
  kind: 'text',
  role: 'user',
  content: 'first question',
  ...overrides,
});

const readyOutline = (turns: SessionTurnOutline['turns'] = []): SessionTurnOutline => ({
  ready: true,
  total: turns.length,
  turns,
});

const storeWith = (args: {
  messages: NormalizedMessage[];
  outline: SessionTurnOutline | null;
  status?: ReturnType<typeof createOutlineState>['status'];
}): SessionStore => ({
  getMessages: () => args.messages,
  getOutlineState: () => ({
    ...createOutlineState(),
    status: args.status ?? 'ready',
    outline: args.outline,
  }),
  ensureOutline: vi.fn(async () => args.outline),
}) as unknown as SessionStore;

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
  vi.restoreAllMocks();
});

test('AC1: an agy-shaped user row without a transcript anchor is one entry; origin/non-user rows are none', () => {
  const sessionStore = storeWith({
    messages: [
      userRow({}),
      userRow({ id: 'agy-origin-1', content: 'background report', origin: { trigger: 'background-task' } as NormalizedMessage['origin'] }),
      userRow({ id: 'agy-assistant-1', role: 'assistant' }),
      userRow({ id: 'live:agy-session-1:1', content: 'optimistic echo' }),
    ],
    outline: readyOutline(),
  });

  const { result } = renderHook(() => useInputOutline({ isActive: true, sessionId: SESSION_ID, sessionStore }));

  assert.deepEqual(result.current.entries.map((entry) => entry.id), ['agy-user-3']);
  assert.equal(result.current.status, 'ready');
});

test('AC1: a client row sharing the server turn address is listed once, with the server preview', () => {
  const sessionStore = storeWith({
    messages: [userRow({ content: 'client copy' })],
    outline: readyOutline([
      { id: 'agy-user-3', index: 0, timestamp: '2026-12-10T03:44:27.000Z', preview: 'server preview' },
    ]),
  });

  const { result } = renderHook(() => useInputOutline({ isActive: true, sessionId: SESSION_ID, sessionStore }));

  assert.equal(result.current.entries.length, 1);
  assert.equal(result.current.entries[0].preview, 'server preview');
});

test('AC7: a queued resident row is rendered as a pending entry', () => {
  const sessionStore = storeWith({
    messages: [userRow({ id: 'live:agy-session-1:2', kind: 'command_lifecycle', content: 'queued question' })],
    outline: readyOutline(),
  });

  const { result } = renderHook(() => useInputOutline({ isActive: true, sessionId: SESSION_ID, sessionStore }));

  assert.deepEqual(result.current.entries.map((entry) => entry.id), ['live:agy-session-1:2']);
  assert.equal(result.current.entries[0].pending, true);
});

test('AC3: opening the drawer triggers a TTL refresh; reopening within the TTL does not, after expiry it does', async () => {
  const turn = { id: 'agy-user-3', index: 0, timestamp: '2026-12-10T03:44:27.000Z', preview: 'first question' };
  let clock = 0;
  const state = createOutlineState();
  const read = vi.fn(async () => readyOutline([turn]));
  const sessionStore = {
    getMessages: () => [],
    getOutlineState: () => state,
    ensureOutline: (sessionId: string, options?: { maxAgeMs?: number; force?: boolean }) =>
      ensureSessionOutline({
        state,
        sessionId,
        read,
        now: () => clock,
        maxAgeMs: options?.maxAgeMs,
        force: options?.force,
      }),
  } as unknown as SessionStore;

  function Harness() {
    const outline = useInputOutline({ isActive: true, sessionId: SESSION_ID, sessionStore });
    return <InputOutlineDrawer outline={outline} isMobile onJump={() => {}} onLocalJump={() => {}} />;
  }

  const { container } = render(<Harness />);
  const handle = container.querySelector<HTMLButtonElement>('[data-input-outline-handle]');
  assert.ok(handle, 'the drawer handle must render');

  const toggle = () => act(() => { fireEvent.click(handle); });

  toggle(); // closed -> open: one read
  await waitFor(() => assert.equal(read.mock.calls.length, 1));

  toggle(); // open -> closed
  toggle(); // closed -> open, inside the TTL: no read
  await Promise.resolve();
  assert.equal(read.mock.calls.length, 1, 'a reopen inside the TTL must not read again');

  clock = OUTLINE_REFRESH_TTL_MS + 1;
  toggle(); // open -> closed
  toggle(); // closed -> open, past the TTL: one more read
  await waitFor(() => assert.equal(read.mock.calls.length, 2));
});

const outlineResult = (overrides: Partial<InputOutlineResult>): InputOutlineResult => ({
  entries: [],
  status: 'ready',
  refresh: () => {},
  retry: () => {},
  ...overrides,
});

const renderDrawer = (outline: InputOutlineResult) => render(
  <InputOutlineDrawer outline={outline} isMobile onJump={() => {}} onLocalJump={() => {}} />,
);

test('AC5: loading and error are drawn as their own states, not as "No inputs yet"', () => {
  const loading = renderDrawer(outlineResult({ status: 'loading' }));
  assert.ok(loading.container.querySelector('[data-input-outline-loading]'), 'loading must render its own state');
  assert.equal(loading.container.querySelector('[data-input-outline-empty]'), null, 'loading must not fall through to empty');

  const errored = renderDrawer(outlineResult({ status: 'error' }));
  assert.ok(errored.container.querySelector('[data-input-outline-error]'), 'an error must render an error state');
  assert.ok(errored.container.querySelector('[data-input-outline-retry]'), 'the error state must offer retry');
  assert.equal(errored.container.querySelector('[data-input-outline-empty]'), null, 'an error must not claim "No inputs yet"');

  loading.unmount();
  errored.unmount();
});

test('AC5: "No inputs yet" is reserved for a ready outline with no turns', () => {
  const readyEmpty = renderDrawer(outlineResult({ status: 'ready' }));
  assert.ok(readyEmpty.container.querySelector('[data-input-outline-empty]'));
  readyEmpty.unmount();

  const notIndexed = renderDrawer(outlineResult({ status: 'not-indexed' }));
  assert.ok(notIndexed.container.querySelector('[data-input-outline-indexing]'), 'not-indexed has its own state');
  assert.equal(notIndexed.container.querySelector('[data-input-outline-empty]'), null);
  notIndexed.unmount();
});

test('AC5: entries survive a failed refresh and keep a retry above them', () => {
  const entries: InputOutlineEntry[] = [
    { id: 'u-1', timestamp: 'T1', preview: 'first question' },
  ];
  const view = renderDrawer(outlineResult({ status: 'error', entries }));
  assert.ok(view.container.querySelector('[data-input-outline-entry="u-1"]'), 'the previous list must stay visible');
  assert.ok(view.container.querySelector('[data-input-outline-retry]'));
  view.unmount();
});

test('AC7: clicking a pending entry jumps locally and never calls the server jump', () => {
  const serverJump = vi.fn();
  const localJump = vi.fn();
  const entries: InputOutlineEntry[] = [
    { id: 'live:agy-session-1:2', timestamp: 'T3', preview: 'queued question', pending: true },
    { id: 'agy-user-3', timestamp: 'T1', preview: 'first question' },
  ];
  const view = render(
    <InputOutlineDrawer
      outline={outlineResult({ entries })}
      isMobile
      onJump={serverJump}
      onLocalJump={localJump}
    />,
  );

  fireEvent.click(view.container.querySelector('[data-input-outline-entry="live:agy-session-1:2"]')!);
  assert.deepEqual(localJump.mock.calls, [['live:agy-session-1:2']]);
  assert.equal(serverJump.mock.calls.length, 0, 'a live id must never reach the around read');

  fireEvent.click(view.container.querySelector('[data-input-outline-entry="agy-user-3"]')!);
  assert.deepEqual(serverJump.mock.calls, [['agy-user-3']]);
  view.unmount();
});
