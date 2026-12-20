/**
 * The loaded-window top-edge older-page policy.
 *
 * The auto-load used to arm two screens before the loaded window's top
 * (`OLDER_PAGE_PREFETCH_VIEWPORTS = 2`): a steady scroll asked for the next page
 * long before the reader reached the edge. That contract is superseded. A page is
 * asked for only when an upward gesture actually arrives at the top; ordinary
 * mid-window scrolling, downward input and the app's own prepend restore never
 * start a read. The explicit control, the in-flight guard and the top gesture
 * release stay as they were.
 *
 * The pure planner is read directly, then the session owner's shared dispatcher
 * is driven on the hook runtime (no React, no DOM) for the controller half:
 * exactly one page per arrival, proximity reports that only release, and the
 * short first page that has no native overflow.
 *
 * Run: npx vitest run src/modules/chat/tests/transcriptTopEdgeOlderPagePolicy.test.ts
 */
import assert from 'node:assert/strict';

import { test, vi } from 'vitest';

import { createControllerRuntime } from '@/shared/hooks/hookRuntime';
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import {
  OLDER_PAGE_TOP_EDGE_PX,
  OLDER_MESSAGES_PAGE_SIZE,
  SESSION_MESSAGES_PAGE_SIZE,
  createChatSessionScroll,
  planOlderPageTopEdge,
  resolveTranscriptScrollDirection,
  type ChatSessionScroll,
  type ChatSessionScrollArgs,
  type SessionStore,
} from '@/modules/chat-session';
import type { Project, ProjectSession } from '@/shared/types';

type ScrollInputs = Omit<ChatSessionScrollArgs, 'hooks'>;

/** The pane geometry the dispatcher reads. */
const CLIENT_HEIGHT = 400;

/** A pane whose only behaviour under test is its offset. */
function pane(scrollTop: number, clientHeight = CLIENT_HEIGHT, scrollHeight = 5_000): HTMLDivElement {
  return { scrollTop, clientHeight, scrollHeight } as HTMLDivElement;
}

type Harness = {
  container: HTMLDivElement;
  inputs: ScrollInputs;
  scroll: ChatSessionScroll;
  loadCalls: () => number;
  setSequence: (next: number) => void;
  setLoadingMore: (next: boolean) => void;
  /** The direction intent the listener forwards once the gesture reaches the edge. */
  requestIntent: () => Promise<void>;
  /** A plain pane scroll report: what the app's own restore and mid-window scrolls raise. */
  report: () => Promise<void>;
  idle: () => void;
};

/**
 * Builds the scroll owner with the session's own args.
 *
 * `restoreDelta` is what the page landing does to the viewport before
 * `loadOlderMessages` resolves: a positive value stands for the anchor restore
 * carrying the reader down the prepended rows, `0` for a landing at the loaded
 * window's top where the viewport stays where the page was asked from.
 */
function harness(options: { scrollTop: number; restoreDelta?: number; short?: boolean }): Harness {
  const container = pane(
    options.scrollTop,
    CLIENT_HEIGHT,
    options.short ? CLIENT_HEIGHT : 5_000,
  );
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
      container.scrollTop += options.restoreDelta ?? 0;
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
    report: async () => {
      await sessionScrollHandlerRef.current(container);
    },
    idle: () => runtime.dispose(),
  };
}

test('the top edge triggers and one pixel above it does not', () => {
  assert.equal(
    planOlderPageTopEdge({ scrollTop: OLDER_PAGE_TOP_EDGE_PX, armedAtScrollTop: null }),
    'trigger',
    'a report exactly at the edge is a reach for older rows',
  );
  assert.equal(
    planOlderPageTopEdge({ scrollTop: OLDER_PAGE_TOP_EDGE_PX + 1, armedAtScrollTop: null }),
    'release',
    'one pixel above the edge is not',
  );
  // The pane's height no longer widens the trigger: the same offset answers the
  // same on a short and a tall window, which is what removes the two-screen arm.
  assert.equal(
    planOlderPageTopEdge({ scrollTop: 1_500, armedAtScrollTop: null }),
    'release',
  );
});

test('the two-screen prefetch is gone: a mid-window report never asks for a page', async () => {
  // 2 * clientHeight is exactly where the superseded band armed.
  const h = harness({ scrollTop: 2 * CLIENT_HEIGHT });
  await h.report();
  assert.equal(h.loadCalls(), 0, 'a plain report well below the top is not a read');
  await h.requestIntent();
  assert.equal(h.loadCalls(), 0, 'an upward intent that has not reached the edge is not a read either');

  h.container.scrollTop = OLDER_PAGE_TOP_EDGE_PX;
  await h.requestIntent();
  assert.equal(h.loadCalls(), 1, 'the same intent at the loaded top asks for exactly one page');
  h.idle();
});

test('a short first page with no native overflow still answers an upward intent', async () => {
  // scrollHeight === clientHeight: the browser raises no scroll report at all,
  // so the input itself has to ask. Its offset is 0, which is the top edge.
  const h = harness({ scrollTop: 0, short: true });
  await h.report();
  assert.equal(h.loadCalls(), 0, 'a report alone never starts a read');
  await h.requestIntent();
  assert.equal(h.loadCalls(), 1, 'the intent answers for the un-scrollable pane');
  h.idle();
});

test('a downward input is never older intent', () => {
  assert.equal(resolveTranscriptScrollDirection({ source: 'wheel', deltaY: 120 }), 'newer');
  assert.equal(resolveTranscriptScrollDirection({ source: 'touch', deltaY: -60 }), 'newer');
  assert.equal(resolveTranscriptScrollDirection({ source: 'key', key: 'PageDown' }), 'newer');
  assert.equal(resolveTranscriptScrollDirection({ source: 'wheel', deltaY: -120 }), 'older');
});

test('the same gesture asks once and a proximity report only holds', async () => {
  const h = harness({ scrollTop: 100, restoreDelta: 1_000 });
  h.setSequence(3);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 1, 'the first arrival asks for one page');
  assert.equal(h.inputs.topLoadLockRef.current?.at, 100, 'the hold is armed at the request offset');

  // The same gesture still moving the pane: neither another intent nor the
  // report the prepend raises may ask again.
  h.container.scrollTop = 50;
  await h.requestIntent();
  await h.report();
  assert.equal(h.loadCalls(), 1, 'the same gesture is not a second page');
  assert.equal(h.inputs.topLoadLockRef.current?.at, 100, 'the hold survives the same gesture');
  h.idle();
});

test('the in-flight guard refuses intent and control while a page is on its way', async () => {
  const h = harness({ scrollTop: 0 });
  h.inputs.isLoadingMoreRef.current = true;
  await h.requestIntent();
  h.scroll.loadOlderPage();
  await Promise.resolve();
  assert.equal(h.loadCalls(), 0, 'the ref guard holds the intent and the control entry');

  h.inputs.isLoadingMoreRef.current = false;
  h.setLoadingMore(true);
  await h.requestIntent();
  await Promise.resolve();
  assert.equal(h.loadCalls(), 0, 'the state mirror holds them too');
  h.idle();
});

test('a landing that stayed at the top releases the hold, and a new gesture asks again', async () => {
  const h = harness({ scrollTop: 0, restoreDelta: 0 });
  h.setSequence(1);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 1, 'the first older page is asked for at the top');
  assert.equal(h.inputs.topLoadLockRef.current, null, 'a landing that did not move down leaves no hold');

  for (let report = 0; report < 5; report += 1) {
    await h.report();
  }
  assert.equal(h.loadCalls(), 1, 'the landed gesture’s remaining reports do not storm');

  h.setSequence(2);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 2, 'a new wheel-up at the top loads the next page');
  h.idle();
});

test('a programmatic prepend restore releases the hold but never starts a read', async () => {
  const h = harness({ scrollTop: 100, restoreDelta: 1_000 });
  h.setSequence(3);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 1);
  assert.equal(h.inputs.topLoadLockRef.current?.at, 100);

  // The restore carries the viewport below the request offset; its report is the
  // release, and on its own it asks for nothing even though the old band covered it.
  h.container.scrollTop = 1_100;
  await h.report();
  assert.equal(h.loadCalls(), 1, 'the app’s own placement is not a read');
  assert.equal(h.inputs.topLoadLockRef.current, null, 'the restore released the hold');

  // A later gesture mid-window is still not a read; the next one at the edge is.
  await h.requestIntent();
  assert.equal(h.loadCalls(), 1, 'mid-window intent after the release asks for nothing');
  h.container.scrollTop = 20;
  h.setSequence(4);
  await h.requestIntent();
  assert.equal(h.loadCalls(), 2, 'a new gesture at the loaded top asks for the next page');
  h.idle();
});

test('the page size contract is untouched', () => {
  assert.equal(OLDER_MESSAGES_PAGE_SIZE >= 50, true);
  assert.equal(SESSION_MESSAGES_PAGE_SIZE, 20);
});
