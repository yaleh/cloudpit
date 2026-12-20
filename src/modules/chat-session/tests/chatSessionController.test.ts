/**
 * Criterion for the React-free chat session owner.
 *
 * No React import: the controller is created and mounted directly over a fake
 * store. The arms pin the two pieces of local state the chat pane owns rather
 * than derives — the session pointer and the transcript window — plus the
 * explicit New Session reset signal.
 *
 * Run: npx vitest run src/modules/chat-session/tests/chatSessionController.test.ts
 */
import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import type { NormalizedMessage, Project, ProjectSession } from '@/shared/types';
import type { SessionStore } from '@/modules/chat-session/store/session/sessionStore';

const { createChatSessionController } = await import(
  '@/modules/chat-session/hooks/chatSessionController'
);
const { SHORT_WINDOW_FILL_MAX_PAGES, ATTACHED_LATEST_FILL_MAX_PAGES } = await import(
  '@/modules/chat-session/hooks/chatSessionScrollController'
);
const { OLDER_MESSAGES_PAGE_SIZE } = await import(
  '@/modules/chat-session/utils/session/history/sessionMessagePagination'
);

const SESSION = { id: 'session-1' } as ProjectSession;
const PROJECT = { projectId: 'project-1', path: '/repo', fullPath: '/repo' } as Project;

const message = {
  id: 'm-1',
  kind: 'text',
  role: 'assistant',
  content: 'hello',
  sessionId: 'session-1',
  provider: 'claude',
  timestamp: '2026-01-01T00:00:00.000Z',
} as NormalizedMessage;

const slot = {
  fetchedAt: 1,
  status: 'idle' as const,
  total: 1,
  hasMore: false,
  offset: 1,
  startIndex: 0,
};

function fakeStore(): SessionStore {
  return {
    setActiveSession: vi.fn(),
    getMessages: vi.fn(() => [message]),
    getSessionSlot: vi.fn(() => slot),
    getTurnInterrupted: vi.fn(() => null),
    isStale: vi.fn(() => false),
    fetchFromServer: vi.fn(async () => slot),
    fetchMore: vi.fn(async () => ({ slot, prependedCount: 0 })),
    refreshLatestFromServer: vi.fn(async () => ({ slot, applied: true, changed: false, deferred: false })),
    appendRealtime: vi.fn(),
    updateStreaming: vi.fn(),
    finalizeStreaming: vi.fn(),
  } as unknown as SessionStore;
}

const settle = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const baseInputs = (store: SessionStore, resetStreamingState = vi.fn()) => ({
  isActive: true,
  selectedProject: PROJECT,
  selectedSession: SESSION,
  ws: null,
  sendMessage: vi.fn(),
  externalMessageUpdate: 0,
  newSessionTrigger: 0,
  resetStreamingState,
  statusCheckSentAtRef: { current: new Map<string, number>() },
  lastSeqRef: { current: new Map() },
  sessionStore: store,
});

beforeEach(() => undefined);

test('mounting pins the selected session and renders the store rows', async () => {
  const store = fakeStore();
  const inputs = baseInputs(store);
  const controller = createChatSessionController(inputs);
  controller.mount();
  await settle();

  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.currentSessionId, 'session-1');
  assert.deepEqual(snapshot.chatMessages.map((row) => row.content), ['hello']);
  assert.equal(snapshot.isLoadingSessionMessages, false);
  assert.ok(snapshot.scrollContainerRef, 'the viewport owner is wired');
  controller.dispose();
});

test('a user takeover during jump-to-latest data load prevents the stale bottom placement', async () => {
  const store = fakeStore();
  let resolveLatest!: () => void;
  const jumpToLatest = vi.fn(() => new Promise<void>((resolve) => { resolveLatest = resolve; }));
  const mutableStore = store as unknown as Record<string, unknown>;
  mutableStore.getSessionSlot = vi.fn(() => ({ ...slot, attached: false }));
  mutableStore.jumpToLatest = jumpToLatest;

  const pane = document.createElement('div');
  let top = 200;
  const writes: number[] = [];
  Object.defineProperties(pane, {
    scrollHeight: { configurable: true, get: () => 1200 },
    clientHeight: { configurable: true, get: () => 400 },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (next: number) => { top = next; writes.push(next); },
    },
  });
  document.body.appendChild(pane);

  const controller = createChatSessionController(baseInputs(store));
  (controller.getSnapshot().scrollContainerRef as { current: HTMLDivElement | null }).current = pane;
  controller.mount();
  await settle();

  controller.getSnapshot().scrollToBottomAndReset();
  assert.equal(jumpToLatest.mock.calls.length, 1);
  const writesBeforeTakeover = writes.length;
  pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
  resolveLatest();
  await settle();

  assert.equal(writes.length, writesBeforeTakeover, 'the stale jump continuation must not write over the newer reader position');
  assert.equal(top, 200);
  controller.dispose();
  pane.remove();
});

test('the explicit New Session trigger runs one reset of the local chat state', async () => {
  const store = fakeStore();
  const resetStreamingState = vi.fn();
  const inputs = baseInputs(store, resetStreamingState);
  const controller = createChatSessionController(inputs);
  controller.mount();
  await settle();
  assert.equal(controller.getSnapshot().currentSessionId, 'session-1');

  controller.setInputs({ ...inputs, selectedSession: null, newSessionTrigger: 1 });

  assert.ok(resetStreamingState.mock.calls.length >= 1);
  assert.equal(controller.getSnapshot().currentSessionId, null);
  assert.deepEqual(controller.getSnapshot().chatMessages, []);
  controller.dispose();
});

/* ─────────────── short jump window: newer-content fill ─────────────── */

/** Frames queued by the stubbed scheduler; the test runs them by hand. */
let pendingFrameCallbacks: FrameRequestCallback[] = [];

/**
 * Runs every queued animation frame, then yields to the microtask queue, until
 * no frame is left. Each `readNewerPage` appends a page and schedules the next
 * frame only after its promise resolves, so the loop advances one page per pass.
 */
async function runFillFrames(passes = 8): Promise<void> {
  for (let pass = 0; pass < passes; pass += 1) {
    const callbacks = pendingFrameCallbacks;
    pendingFrameCallbacks = [];
    for (const callback of callbacks) callback(0);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

const fillRow = (index: number): NormalizedMessage => ({
  id: `m-${index}`,
  kind: 'text',
  role: index % 2 === 0 ? 'user' : 'assistant',
  content: `message ${index}`,
  sessionId: 'session-1',
  provider: 'claude',
  timestamp: new Date(2026, 0, 1, 0, 0, index).toISOString(),
} as NormalizedMessage);

/**
 * A store whose held window is 41 rows around the target and whose tail is
 * {@link total} rows long: a short detached window with newer pages behind it.
 * `onPage` lets the test model the pane growing as real rows are drawn.
 */
function fillStore(options: { total: number; endIndex: number; onPage?: () => void }) {
  let messages = Array.from({ length: options.endIndex }, (_, index) => fillRow(index));
  let endIndex = options.endIndex;
  const slot = () => ({
    fetchedAt: 1,
    status: 'idle' as const,
    total: options.total,
    hasMore: true,
    offset: options.total - 0,
    startIndex: 0,
    endIndex,
    attached: endIndex >= options.total,
  });

  return {
    loadWindowAround: vi.fn(async () => slot()),
    loadAfter: vi.fn(async () => {
      const start = messages.length;
      messages = [
        ...messages,
        ...Array.from({ length: OLDER_MESSAGES_PAGE_SIZE }, (_, offset) => fillRow(start + offset)),
      ];
      endIndex = messages.length;
      options.onPage?.();
      return slot();
    }),
    getMessages: vi.fn(() => messages),
    getSessionSlot: vi.fn(() => slot()),
    getTurnInterrupted: vi.fn(() => null),
    isStale: vi.fn(() => false),
    setActiveSession: vi.fn(),
    fetchFromServer: vi.fn(async () => slot()),
    fetchMore: vi.fn(async () => ({ slot: slot(), prependedCount: 0 })),
    refreshLatestFromServer: vi.fn(async () => ({ slot: slot(), applied: true, changed: false, deferred: false })),
    appendRealtime: vi.fn(),
    updateStreaming: vi.fn(),
    finalizeStreaming: vi.fn(),
  } as unknown as SessionStore & {
    loadWindowAround: ReturnType<typeof vi.fn>;
    loadAfter: ReturnType<typeof vi.fn>;
    getMessages: ReturnType<typeof vi.fn>;
    getSessionSlot: ReturnType<typeof vi.fn>;
  };
}

/** A pane of the given content/viewport height, with a target row the jump can land on. */
function shortPane(scrollHeight: number, clientHeight: number) {
  const element = document.createElement('div');
  let height = scrollHeight;
  Object.defineProperty(element, 'scrollHeight', { get: () => height });
  Object.defineProperty(element, 'clientHeight', { get: () => clientHeight });
  Object.defineProperty(element, 'scrollTop', { value: 0, writable: true, configurable: true });
  const target = document.createElement('div');
  target.setAttribute('data-message-anchor-id', 'm-20');
  target.getBoundingClientRect = () => ({ top: 100, height: 40 } as DOMRect);
  element.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  element.appendChild(target);
  return { element, grow: (delta: number) => { height += delta; } };
}

function clampedPane(scrollHeight: number, clientHeight: number) {
  const element = document.createElement('div');
  const writes: Array<{ requested: number; applied: number; scrollHeight: number; clientHeight: number }> = [];
  let height = scrollHeight;
  let top = Math.max(0, scrollHeight - clientHeight);
  Object.defineProperty(element, 'scrollHeight', { get: () => height });
  Object.defineProperty(element, 'clientHeight', { get: () => clientHeight });
  Object.defineProperty(element, 'scrollTop', {
    get: () => top,
    set: (requested: number) => {
      top = Math.max(0, Math.min(requested, height - clientHeight));
      writes.push({ requested, applied: top, scrollHeight: height, clientHeight });
    },
  });
  element.getBoundingClientRect = () => ({ top: 0, height: clientHeight } as DOMRect);
  return { element, writes, grow: (delta: number) => { height += delta; } };
}

beforeEach(() => {
  pendingFrameCallbacks = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    pendingFrameCallbacks.push(callback);
    return pendingFrameCallbacks.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('a short detached jump window reads newer pages until the pane overflows', async () => {
  const pane = shortPane(400, 900);
  // Each newer page draws real rows, which overflows the short pane after one.
  const store = fillStore({ total: 200, endIndex: 41, onPage: () => pane.grow(2000) });
  const controller = createChatSessionController(baseInputs(store));
  controller.mount();
  // Mount with no container, so the initial settle has nothing to write against.
  (controller.getSnapshot().scrollContainerRef as { current: HTMLDivElement | null }).current = pane.element;

  const found = await controller.getSnapshot().jumpToMessage('m-20');
  assert.equal(found, true, 'the target is inside the held window');
  await runFillFrames();

  assert.equal(
    store.loadAfter.mock.calls.length,
    1,
    'one newer page is enough to overflow the short pane, and the fill must stop there',
  );
  assert.equal(
    store.getMessages('session-1').length,
    41 + OLDER_MESSAGES_PAGE_SIZE,
    'the newer page really extended the held window',
  );
  assert.equal(store.getSessionSlot('session-1')?.endIndex, 41 + OLDER_MESSAGES_PAGE_SIZE);
  controller.dispose();
});

test('a short detached jump window never reads past the bounded fill cap', async () => {
  // The pane never overflows: every newer row is drawn inside the same collapsed
  // segment, so the only thing that can stop the loop is the cap.
  const store = fillStore({ total: 100_000, endIndex: 41 });
  const pane = shortPane(400, 900);
  const controller = createChatSessionController(baseInputs(store));
  controller.mount();
  (controller.getSnapshot().scrollContainerRef as { current: HTMLDivElement | null }).current = pane.element;

  await controller.getSnapshot().jumpToMessage('m-20');
  await runFillFrames(SHORT_WINDOW_FILL_MAX_PAGES + 2);

  assert.equal(
    store.loadAfter.mock.calls.length,
    SHORT_WINDOW_FILL_MAX_PAGES,
    'the fill is bounded even when the collapsed segment never grows the pane',
  );
  controller.dispose();
});

test('a jump window that already overflows the pane issues no newer read', async () => {
  const store = fillStore({ total: 200, endIndex: 41 });
  const pane = shortPane(4000, 900);
  const controller = createChatSessionController(baseInputs(store));
  controller.mount();
  (controller.getSnapshot().scrollContainerRef as { current: HTMLDivElement | null }).current = pane.element;

  await controller.getSnapshot().jumpToMessage('m-20');
  await runFillFrames();

  assert.equal(store.loadAfter.mock.calls.length, 0, 'a scrollable window is left to the gesture path');
  controller.dispose();
});

/* ────────── fresh attached-latest first open: older-content fill ────────── */

/**
 * A store whose newest page is `firstPage` rows and whose held window grows
 * backwards by one older page per `fetchMore`. The slot stays attached (the
 * tail is held) until a jump detaches it; `onPage` lets the case model the pane
 * growing as the prepended rows are drawn.
 */
function attachedFillStore(options: {
  total: number;
  firstPage?: number;
  keepHasMore?: boolean;
  detached?: boolean;
  onPage?: () => void;
}) {
  const firstPage = options.firstPage ?? 20;
  let start = Math.max(0, options.total - firstPage);
  let rows = Array.from({ length: options.total - start }, (_, index) => fillRow(start + index));
  let jumped = false;
  const slot = () => ({
    fetchedAt: 1,
    status: 'idle' as const,
    total: options.total,
    hasMore: options.keepHasMore ? true : start > 0,
    offset: options.total - start,
    startIndex: start,
    endIndex: options.total,
    attached: options.detached ? false : !jumped,
  });

  return {
    getMessages: vi.fn(() => rows),
    getSessionSlot: vi.fn(() => slot()),
    getTurnInterrupted: vi.fn(() => null),
    isStale: vi.fn(() => false),
    setActiveSession: vi.fn(),
    fetchFromServer: vi.fn(async () => slot()),
    fetchMore: vi.fn(async () => {
      const from = Math.max(0, start - OLDER_MESSAGES_PAGE_SIZE);
      const prependedCount = start - from;
      rows = [...Array.from({ length: prependedCount }, (_, index) => fillRow(from + index)), ...rows];
      start = from;
      options.onPage?.();
      return { slot: slot(), prependedCount };
    }),
    loadWindowAround: vi.fn(async () => {
      jumped = true;
      start = 0;
      rows = Array.from({ length: options.total }, (_, index) => fillRow(index));
      return slot();
    }),
    loadAfter: vi.fn(async () => slot()),
    refreshLatestFromServer: vi.fn(async () => ({ slot: slot(), applied: true, changed: false, deferred: false })),
    appendRealtime: vi.fn(),
    updateStreaming: vi.fn(),
    finalizeStreaming: vi.fn(),
  } as unknown as SessionStore & {
    fetchFromServer: ReturnType<typeof vi.fn>;
    fetchMore: ReturnType<typeof vi.fn>;
    loadAfter: ReturnType<typeof vi.fn>;
  };
}

/** Mounts the controller with the pane already in the viewport ref, so the first page's fill can see it. */
async function mountWithPane(store: SessionStore, pane: HTMLElement) {
  const controller = createChatSessionController(baseInputs(store));
  (controller.getSnapshot().scrollContainerRef as { current: HTMLDivElement | null }).current = pane as HTMLDivElement;
  controller.mount();
  await settle();
  return controller;
}

test('a fresh short attached-latest open does not repeat clamped bottom writes before it can scroll', async () => {
  const pane = clampedPane(400, 900);
  const store = attachedFillStore({ total: 200, onPage: () => pane.grow(3000) });
  const controller = await mountWithPane(store, pane.element);
  await runFillFrames();

  const clamped = pane.writes.filter((write) => write.scrollHeight <= write.clientHeight);
  assert.ok(
    clamped.length <= 1,
    `the unscrollable first screen should not receive repeated clamped writes; ledger=${JSON.stringify(pane.writes)}`,
  );
  assert.equal(store.fetchMore.mock.calls.length, 1);
  controller.dispose();
});

test('an in-flight first-open page may commit after input takeover but cannot continue filling', async () => {
  const pane = shortPane(400, 900);
  const store = attachedFillStore({ total: 200 });
  let resolvePage!: (result: { slot: typeof slot; prependedCount: number }) => void;
  let canRequest: (() => boolean) | undefined;
  store.fetchMore.mockImplementation((_sessionId: string, options: { canRequest?: () => boolean }) => {
    canRequest = options.canRequest;
    return new Promise((resolve) => { resolvePage = resolve; });
  });
  const controller = await mountWithPane(store, pane.element);
  await runFillFrames();
  assert.equal(store.fetchMore.mock.calls.length, 1, 'the short fresh window starts one older page');
  assert.equal(typeof canRequest, 'function');

  controller.getSnapshot().setIsUserScrolledUp(true);
  assert.equal(canRequest?.(), true, 'input takeover revokes viewport rights, not valid same-session data');
  resolvePage({ slot, prependedCount: OLDER_MESSAGES_PAGE_SIZE });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  assert.equal(store.fetchMore.mock.calls.length, 1, 'takeover must not schedule another automatic page');
  assert.equal(
    pane.element.scrollTop,
    0,
    'the accepted page must not place the viewport after input took ownership',
  );
  controller.dispose();
});

test('a fresh attached-latest first page shorter than the pane reads older pages and keeps the bottom anchor', async () => {
  const pane = shortPane(400, 900);
  const store = attachedFillStore({ total: 200, onPage: () => pane.grow(3000) });
  const controller = await mountWithPane(store, pane.element);
  await runFillFrames();

  assert.equal(
    store.fetchMore.mock.calls.length,
    1,
    'one older page overflows the short first screen, so the fill stops there',
  );
  assert.equal(store.fetchMore.mock.calls[0][1].limit, OLDER_MESSAGES_PAGE_SIZE);
  assert.equal(
    pane.element.scrollTop,
    pane.element.scrollHeight - pane.element.clientHeight,
    'the prepend must leave the viewport on the latest-tail bottom anchor',
  );
  controller.dispose();
});

test('a fresh first page that already fills the pane places once at the bottom without reading older pages', async () => {
  const pane = shortPane(4000, 900);
  let top = 0;
  const writes: number[] = [];
  Object.defineProperty(pane.element, 'scrollTop', {
    get: () => top,
    set: (requested: number) => {
      top = Math.min(requested, 4000 - 900);
      writes.push(requested);
    },
  });
  const store = attachedFillStore({ total: 200 });
  const controller = await mountWithPane(store, pane.element);
  await runFillFrames();

  assert.equal(store.fetchMore.mock.calls.length, 0, 'a scrollable first screen is left to the gesture path');
  assert.equal(pane.element.scrollTop, 4000 - 900);
  assert.equal(writes.length, 1, 'the first-open owner places once after measuring an already-scrollable page');
  controller.dispose();
});

test('a first page that already holds the real history beginning reads no older page', async () => {
  const pane = shortPane(400, 900);
  const store = attachedFillStore({ total: 12 });
  const controller = await mountWithPane(store, pane.element);
  await runFillFrames();

  assert.equal(store.fetchMore.mock.calls.length, 0, 'there is no older page behind the first screen');
  controller.dispose();
});

test('a detached held window is left to the jump fill, not the attached older fill', async () => {
  const pane = shortPane(400, 900);
  const store = attachedFillStore({ total: 200, detached: true });
  const controller = await mountWithPane(store, pane.element);
  await runFillFrames();

  assert.equal(store.fetchMore.mock.calls.length, 0, 'an attached-only fill must not run on a detached window');
  controller.dispose();
});

test('a reader takeover or an applied restore (both detach the viewport) stops the attached fill', async () => {
  const pane = shortPane(400, 900);
  const store = attachedFillStore({ total: 200 });
  const controller = await mountWithPane(store, pane.element);
  // The first page landed and the fill is queued; the viewport is detached
  // before its first measured decision — the same signal a user scroll and an
  // applied prepend restore both write.
  controller.getSnapshot().setIsUserScrolledUp(true);
  await runFillFrames();

  assert.equal(store.fetchMore.mock.calls.length, 0, 'user takeover cancels the automatic older fill');
  controller.dispose();
});

test('a jump into the transcript takes the viewport away from the attached fill', async () => {
  const pane = shortPane(400, 900);
  const store = attachedFillStore({ total: 200 });
  const controller = await mountWithPane(store, pane.element);
  await controller.getSnapshot().jumpToMessage('m-190');
  await runFillFrames(4);

  assert.equal(store.fetchMore.mock.calls.length, 0, 'the jump owns the viewport, so the fill must not page');
  controller.dispose();
});

test('the attached fill is bounded at the page cap when older rows never grow the pane', async () => {
  const pane = shortPane(400, 900);
  const store = attachedFillStore({ total: 100_000, keepHasMore: true });
  const controller = await mountWithPane(store, pane.element);
  await runFillFrames(ATTACHED_LATEST_FILL_MAX_PAGES * 8);

  assert.equal(
    store.fetchMore.mock.calls.length,
    ATTACHED_LATEST_FILL_MAX_PAGES,
    'collapsed older rows may not turn the fill into a full transcript read',
  );
  controller.dispose();
});
