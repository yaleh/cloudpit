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
import type { SessionStore } from '@/modules/chat-session/store/sessionStore';

const { createChatSessionController } = await import(
  '@/modules/chat-session/hooks/chatSessionController'
);
const { SHORT_WINDOW_FILL_MAX_PAGES } = await import(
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
  Object.defineProperty(element, 'scrollTop', { value: 0, writable: true });
  const target = document.createElement('div');
  target.setAttribute('data-message-anchor-id', 'm-20');
  target.getBoundingClientRect = () => ({ top: 100, height: 40 } as DOMRect);
  element.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  element.appendChild(target);
  return { element, grow: (delta: number) => { height += delta; } };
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
