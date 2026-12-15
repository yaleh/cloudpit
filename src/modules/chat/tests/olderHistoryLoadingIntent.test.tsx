/**
 * The manual older-history entry while a page is already on its way.
 *
 * A slow automatic prefetch used to be a dead window: the bar replaced its
 * actions with a spinner, and the dispatcher dropped every press made while a
 * page was in flight. So the reader who reached the top exactly when the
 * prefetch armed had nothing to press and no way to ask again.
 *
 * These cases pin the fix at the dispatcher — no React, no DOM, the session
 * owner on the shared hook runtime:
 * - an explicit `control` press that lands during an in-flight page is queued
 *   (one slot, so three presses are still one page);
 * - the settle of that page serves the queued press exactly once;
 * - proximity and direction intent never queue — they are re-derived from the
 *   next report/gesture;
 * - the queue is dropped when the session changes, when the landing leaves no
 *   older page, and when the read fails, so a press can never be served
 *   against the wrong transcript or a dead page.
 *
 * Run: npx vitest run src/modules/chat/tests/olderHistoryLoadingIntent.test.tsx
 */
import assert from 'node:assert/strict';

import { test, vi } from 'vitest';

import { createControllerRuntime } from '@/shared/hooks/hookRuntime';
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import {
  createChatSessionScroll,
  type ChatSessionScroll,
  type ChatSessionScrollArgs,
  type SessionStore,
} from '@/modules/chat-session';
import type { Project, ProjectSession } from '@/shared/types';

type ScrollInputs = Omit<ChatSessionScrollArgs, 'hooks'>;

/** The pane geometry the dispatcher reads; two screens tall. */
const CLIENT_HEIGHT = 400;
/** Inside the two-screen prefetch band, so a proximity report asks for a page. */
const BAND_SCROLL_TOP = 100;

/** A pane whose only behaviour under test is its offset. */
const pane = (scrollTop: number): HTMLDivElement =>
  ({ scrollTop, clientHeight: CLIENT_HEIGHT } as HTMLDivElement);

type Pending = { source: string; resolve: (value: boolean) => void; reject: (error: unknown) => void };

type Harness = {
  press: () => void;
  reportProximity: (gestureRequestedOlderPage?: boolean) => Promise<void>;
  /** Resolves the oldest in-flight page read. */
  settle: (value: boolean) => void;
  /** Rejects the oldest in-flight page read. */
  fail: (error: unknown) => void;
  pending: () => number;
  sources: () => string[];
  calls: () => number;
  setSession: (sessionId: string) => void;
  setSlotHasMore: (hasMore: boolean) => void;
  setAllMessagesLoaded: (loaded: boolean) => void;
  /** Lets the microtasks a settle scheduled run (the drain is async). */
  flush: () => Promise<void>;
  idle: () => void;
};

/**
 * Builds the scroll-owner body with the session's own args and a page read the
 * test holds open, so "in flight" is an explicit state rather than a timing
 * artifact.
 */
function harness(): Harness {
  const container = pane(BAND_SCROLL_TOP);
  let sequence = 0;
  let sessionId = 'session-1';
  let slotHasMore = true;
  let calls = 0;
  const pendingReads: Pending[] = [];
  const sources: string[] = [];

  const sessionScrollHandlerRef: ChatSessionScrollArgs['sessionScrollHandlerRef'] = { current: () => undefined };
  const requestOlderPageRef: MutableRef<() => void | Promise<void>> = { current: () => undefined };
  const inputs: ScrollInputs = {
    isActive: true,
    isJumpActive: () => false,
    isLoadingMoreMessages: false,
    selectedProject: { projectId: 'project-1' } as Project,
    selectedSession: { id: sessionId } as ProjectSession,
    sessionStore: {
      getSessionSlot: (id: string) => (id === sessionId ? { hasMore: slotHasMore } : undefined),
    } as unknown as SessionStore,
    activeSessionIdRef: { current: sessionId },
    allMessagesLoadedRef: { current: false },
    isLoadingMoreRef: { current: false },
    isLoadingNewerRef: { current: false },
    topLoadLockRef: { current: null },
    readInputSequence: () => sequence,
    messagesOffsetRef: { current: 0 },
    scrollContainerRef: { current: container },
    captureReadingPosition: () => null,
    beginOperation: () => ({}) as never,
    isOperationDataCurrent: () => true,
    sessionScrollHandlerRef,
    requestOlderPageRef,
    setHasMoreMessages: vi.fn(),
    setTotalMessages: vi.fn(),
    setDrawnMessageCount: vi.fn(),
    loadOlderMessages: vi.fn((_container: HTMLDivElement, source = 'control') => {
      calls += 1;
      sources.push(source);
      inputs.isLoadingMoreRef.current = true;
      return new Promise<boolean>((resolve, reject) => {
        pendingReads.push({
          source,
          resolve: (value) => {
            inputs.isLoadingMoreRef.current = false;
            resolve(value);
          },
          reject: (error) => {
            inputs.isLoadingMoreRef.current = false;
            reject(error);
          },
        });
      });
    }),
  };

  const runtime = createControllerRuntime<ScrollInputs, ChatSessionScroll>(
    (hooks, args) => createChatSessionScroll({ hooks, ...args }),
    inputs,
  );
  runtime.mount();

  return {
    press: () => { runtime.getSnapshot().loadOlderPage(); },
    reportProximity: async (gestureRequestedOlderPage = false) => {
      await sessionScrollHandlerRef.current(container, gestureRequestedOlderPage, false);
    },
    settle: (value) => {
      const next = pendingReads.shift();
      assert.ok(next, 'a page read must be in flight for the test to settle it');
      next.resolve(value);
    },
    fail: (error) => {
      const next = pendingReads.shift();
      assert.ok(next, 'a page read must be in flight for the test to reject it');
      next.reject(error);
    },
    pending: () => pendingReads.length,
    sources: () => [...sources],
    calls: () => calls,
    setSession: (nextSessionId) => {
      sessionId = nextSessionId;
      inputs.activeSessionIdRef.current = nextSessionId;
      inputs.selectedSession = { id: nextSessionId } as ProjectSession;
      runtime.setInputs(inputs);
    },
    setSlotHasMore: (hasMore) => { slotHasMore = hasMore; },
    setAllMessagesLoaded: (loaded) => { inputs.allMessagesLoadedRef.current = loaded; },
    flush: async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); },
    idle: () => runtime.dispose(),
  };
}

test('a press while a page is in flight is queued and served once when it settles', async () => {
  const h = harness();
  const firstPage = h.reportProximity();
  assert.equal(h.pending(), 1, 'the proximity report must start the in-flight page');

  h.press();
  h.press();
  h.press();
  assert.equal(h.calls(), 1, 'three presses must not start a second page while one is in flight');

  h.settle(true);
  await h.flush();
  assert.deepEqual(h.sources(), ['proximity', 'control'], 'the settle must serve exactly one queued control page');
  assert.equal(h.pending(), 1, 'the queued page is now the in-flight one');

  h.settle(true);
  await firstPage;
  assert.equal(h.calls(), 2, 'the burst is one extra page, not one per press');
  h.idle();
});

test('proximity and direction intent never queue behind an in-flight page', async () => {
  const h = harness();
  const firstPage = h.reportProximity();
  await h.reportProximity();
  assert.equal(h.calls(), 1, 'a repeat proximity report must not start or queue a page');

  h.settle(true);
  await firstPage;
  assert.deepEqual(h.sources(), ['proximity'], 'no control page may be invented from a proximity report');
  h.idle();
});

test('a landing with no older page left drops the queued press', async () => {
  const h = harness();
  const firstPage = h.reportProximity();
  h.press();
  h.setSlotHasMore(false);
  h.setAllMessagesLoaded(true);

  h.settle(false);
  await firstPage;
  await h.flush();
  assert.equal(h.calls(), 1, 'an exhausted landing must not serve the queued press');
  assert.deepEqual(h.sources(), ['proximity']);
  h.idle();
});

test('a failed read drops the queued press', async () => {
  const h = harness();
  const failing = h.reportProximity();
  h.press();

  h.fail(new Error('older page read failed'));
  await assert.rejects(failing, /older page read failed/);
  await h.flush();

  // The next page (from a fresh report) must not serve the press the failure
  // left behind.
  const secondPage = h.reportProximity();
  h.settle(true);
  await secondPage;
  assert.equal(h.calls(), 2, 'the failed page’s queued press must not survive to the next landing');
  h.idle();
});

test('a session switch drops the queued press', async () => {
  const h = harness();
  const firstPage = h.reportProximity();
  h.press();

  h.setSession('session-2');
  h.settle(true);
  await firstPage;
  await h.flush();

  assert.equal(h.calls(), 1, 'a press from the previous session must never be served');
  assert.deepEqual(h.sources(), ['proximity']);
  h.idle();
});
