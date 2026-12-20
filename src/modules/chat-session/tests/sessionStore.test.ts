/**
 * Criterion for the React-free session store.
 *
 * No React import: the store is created directly and driven by its commands,
 * which is the point of the split. The two arms pin the two rules the binding
 * depends on — a fetched page lands in the slot and projection, and only a
 * change to the ACTIVE session notifies (everything else would re-render the
 * open pane for another session's traffic).
 *
 * Run: npx vitest run src/modules/chat-session/tests/sessionStore.test.ts
 */
import assert from 'node:assert/strict';

import { beforeEach, test, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';

const sessionMessages = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
    },
  },
}));

const { createSessionStore } = await import('@/modules/chat-session/store/session/sessionStore');

const row = (
  id: string,
  role: 'user' | 'assistant',
  content: string,
  sessionId = 'session-a',
): NormalizedMessage => ({
  id,
  kind: 'text',
  role,
  content,
  sessionId,
  provider: 'claude',
  timestamp: '2026-01-01T00:00:00.000Z',
} as NormalizedMessage);

beforeEach(() => {
  sessionMessages.mockReset();
});

test('a fetched page lands in the slot and the merged projection, and bumps the active session', async () => {
  sessionMessages.mockResolvedValue({
    ok: true,
    json: async () => ({
      success: true,
      data: {
        messages: [row('a', 'user', 'hi'), row('b', 'assistant', 'hello')],
        total: 2,
        hasMore: false,
        startIndex: 0,
      },
    }),
  });

  const store = createSessionStore();
  let bumps = 0;
  store.subscribe(() => { bumps += 1; });
  store.setActiveSession('session-a');

  await store.fetchFromServer('session-a', { limit: null });

  assert.deepEqual(store.getMessages('session-a').map((message) => message.content), ['hi', 'hello']);
  assert.equal(store.getSessionSlot('session-a')?.total, 2);
  assert.equal(store.getSessionSlot('session-a')?.attached, true);
  assert.ok(bumps > 0, 'the fetched page must notify the open pane');
});

test('a realtime row for another session is stored without notifying the open pane', () => {
  const store = createSessionStore();
  let bumps = 0;
  store.subscribe(() => { bumps += 1; });
  store.setActiveSession('session-a');

  store.appendRealtime('session-b', row('r-b', 'assistant', 'other', 'session-b'));
  assert.equal(bumps, 0, 'another session must not re-render the open pane');
  assert.equal(store.getMessages('session-b').length, 1);

  store.appendRealtime('session-a', row('r-a', 'assistant', 'mine', 'session-a'));
  assert.equal(bumps, 1);
  assert.deepEqual(store.getMessages('session-a').map((message) => message.content), ['mine']);
});
