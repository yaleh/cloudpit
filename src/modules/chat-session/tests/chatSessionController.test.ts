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

import { beforeEach, test, vi } from 'vitest';

import type { NormalizedMessage, Project, ProjectSession } from '@/shared/types';
import type { SessionStore } from '@/modules/chat-session/hooks/sessionStore';

const { createChatSessionController } = await import(
  '@/modules/chat-session/hooks/chatSessionController'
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
