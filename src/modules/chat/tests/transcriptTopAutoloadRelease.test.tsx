/**
 * The top older-page release, read at the dispatcher rather than through a browser.
 *
 * The transcript's auto-load arms `topLoadLockRef` at the offset the page was
 * asked from (only once an upward gesture reaches the loaded window's top) and
 * used to release it only when the anchor restore carried the viewport below
 * that offset. A reader who stays at the top has nowhere below to move to, so
 * that release never fired and every later gesture up was read as the same
 * arrival. These cases pin the two releases that make the top reachable — a
 * newer trusted input (a new gesture) and a landing whose viewport did not move
 * below the request offset — while keeping the same-gesture hold, the in-flight
 * guard and the one-page-per-gesture rule.
 *
 * No React and no DOM: the session owner runs on the shared hook runtime and the
 * pane is the few geometry fields the dispatcher reads.
 *
 * Run: npx vitest run src/modules/chat/tests/transcriptTopAutoloadRelease.test.tsx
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

/** The pane geometry the dispatcher reads; a long pane two screens tall. */
const CLIENT_HEIGHT = 400;

/** A pane whose only behaviour under test is its offset. */
function pane(scrollTop: number): HTMLDivElement {
  return { scrollTop, clientHeight: CLIENT_HEIGHT } as HTMLDivElement;
}

type Harness = {
  container: HTMLDivElement;
  inputs: ScrollInputs;
  scroll: ChatSessionScroll;
  loadCalls: () => number;
  setSequence: (next: number) => void;
  setLoadingMore: (next: boolean) => void;
  requestIntent: () => Promise<void>;
  reportProximity: (gestureRequestedOlderPage?: boolean, programmatic?: boolean) => Promise<void>;
  idle: () => void;
};

/**
 * Builds the scroll-owner body with the session's own args.
 *
 * `restoreDelta` is what the page landing does to the viewport before
 * `loadOlderMessages` resolves: a positive value stands for the anchor restore
 * carrying the reader down the prepended rows, `0` for a landing at the loaded
 * window's top where the viewport stays where the page was asked from.
 * `settleAfter` is the offset the test moves the pane to before the next
 * report, standing in for a move made after the landing.
 */
function harness(options: { scrollTop: number; restoreDelta: number }): Harness {
  const container = pane(options.scrollTop);
  let sequence = 0;
  let loadCalls = 0;

  const sessionScrollHandlerRef: ChatSessionScrollArgs['sessionScrollHandlerRef'] = { current: () => undefined };
  const requestOlderPageRef: MutableRef<() => void | Promise<void>> = { current: () => undefined };
  const inputs: ScrollInputs = {
    isActive: true,
    isJumpActive: () => false,
    isLoadingMoreMessages: false,
    selectedProject: { projectId: 'project-1' } as Project,
    selectedSession: { id: 'session-1' } as ProjectSession,
    sessionStore: { getSessionSlot: () => undefined } as unknown as SessionStore,
    activeSessionIdRef: { current: 'session-1' },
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
    loadOlderMessages: vi.fn(async () => {
      loadCalls += 1;
      container.scrollTop += options.restoreDelta;
      return true;
    }),
  };

  const runtime = createControllerRuntime<ScrollInputs, ChatSessionScroll>(
    (hooks, args) => createChatSessionScroll({ hooks, ...args }),
    inputs,
  );
  runtime.mount();

  return {
    container,
    inputs,
    scroll: runtime.getSnapshot(),
    loadCalls: () => loadCalls,
    setSequence: (next) => { sequence = next; },
    setLoadingMore: (next) => {
      inputs.isLoadingMoreMessages = next;
      runtime.setInputs(inputs);
    },
    requestIntent: async () => {
      await requestOlderPageRef.current();
    },
    reportProximity: async (gestureRequestedOlderPage = false, programmatic = false) => {
      await sessionScrollHandlerRef.current(container, gestureRequestedOlderPage, programmatic);
    },
    idle: () => runtime.dispose(),
  };
}

test('the same gesture is held: a repeat report before the restore never asks twice', async () => {
  // The restore lands the viewport 1,000px below where the page was requested,
  // which is the mid-transcript shape the armed position was built for. The page
  // is asked for at the loaded window's top edge.
  const h = harness({ scrollTop: 100, restoreDelta: 1_000 });
  h.setSequence(3);

  await h.requestIntent();
  assert.equal(h.loadCalls(), 1, 'the first arrival at the edge asks for one page');
  assert.equal(h.inputs.topLoadLockRef.current?.at, 100, 'the hold is armed at the request offset');

  // The same gesture still moving the pane, before the restore is reported back.
  h.container.scrollTop = 50;
  await h.requestIntent();
  await h.reportProximity();
  assert.equal(h.loadCalls(), 1, 'the gesture that already asked is not a second page');
  assert.equal(h.inputs.topLoadLockRef.current?.at, 100, 'the hold survives the same gesture');
  h.idle();
});

test('a new trusted input releases the hold even at or above the armed offset', async () => {
  const h = harness({ scrollTop: 100, restoreDelta: 1_000 });
  h.setSequence(3);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 1);

  // A new gesture at the top: the input that opens it is newer than the arming
  // sequence. The pane is still inside the trigger edge, so without the release
  // this would be the same arrival and would wait for a down-scroll that never comes.
  h.container.scrollTop = 50;
  h.setSequence(4);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 2, 'a new gesture asks for the next page');
  assert.equal(h.inputs.topLoadLockRef.current?.at, 50, 'the new arrival arms its own hold');
  assert.equal(h.inputs.topLoadLockRef.current?.sequence, 4, 'the hold is stamped with the new gesture');
  h.idle();
});

test('a report releases the armed hold, and the next intent at the edge asks again', async () => {
  const h = harness({ scrollTop: 100, restoreDelta: 500 });
  h.setSequence(7);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 1);
  assert.equal(h.inputs.topLoadLockRef.current?.at, 100);

  // The same gesture's restore carries the viewport below the armed offset
  // (scrollTop 300 > 100): the report releases the hold without asking for a page.
  h.container.scrollTop = 300;
  await h.reportProximity(true);
  assert.equal(h.loadCalls(), 1, 'the release itself never starts a read');
  assert.equal(h.inputs.topLoadLockRef.current, null, 'the release clears the armed position');

  // A plain report mid-window is not a reach for older rows any more.
  h.container.scrollTop = 150;
  await h.reportProximity();
  assert.equal(h.loadCalls(), 1, 'a report above the edge asks for nothing');

  // Once released, an upward intent that arrives at the edge asks again.
  h.container.scrollTop = 50;
  await h.requestIntent();
  assert.equal(h.loadCalls(), 2, 'the next intent at the loaded top loads the next page');
  h.idle();
});

test('the in-flight guard refuses every source while a page is on its way', async () => {
  const h = harness({ scrollTop: 100, restoreDelta: 500 });
  h.setSequence(2);

  h.inputs.isLoadingMoreRef.current = true;
  await h.reportProximity();
  await h.requestIntent();
  h.scroll.loadOlderPage();
  await Promise.resolve();
  assert.equal(h.loadCalls(), 0, 'the ref guard holds the proximity, intent and control entries');
  h.inputs.isLoadingMoreRef.current = false;

  // The same guard seen through the session hook's state mirror, whose update
  // re-renders the dispatcher.
  h.setLoadingMore(true);
  await h.reportProximity();
  await h.requestIntent();
  await Promise.resolve();
  assert.equal(h.loadCalls(), 0, 'the state guard holds them too');
  h.idle();
});

test('the top fallback releases a landing that did not move down, without a request storm', async () => {
  // At the loaded window's top the anchor restore leaves the viewport where the
  // page was asked from: the offset-only release (scrollTop > armedAt) can never
  // fire there, so the landing itself must not leave a hold behind.
  const h = harness({ scrollTop: 0, restoreDelta: 0 });
  h.setSequence(1);

  await h.requestIntent();
  assert.equal(h.loadCalls(), 1, 'the first older page is asked for at the top');
  assert.equal(h.inputs.topLoadLockRef.current, null, 'a landing that did not move down leaves no hold');

  // The same gesture's remaining reports keep asking for nothing: the app's own
  // placements never start a read either.
  h.container.scrollTop = 0;
  for (let report = 0; report < 5; report += 1) {
    await h.reportProximity(true);
    await h.reportProximity(false, true);
  }
  assert.equal(h.loadCalls(), 1, 'repeated reports from the landed gesture do not storm');

  // A new gesture at the top is exactly the case the fix exists for: it asks for
  // the next page, once.
  h.setSequence(2);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 2, 'a new wheel-up at the top loads the next page');
  h.idle();
});
