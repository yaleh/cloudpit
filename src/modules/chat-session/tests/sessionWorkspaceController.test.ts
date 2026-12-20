/**
 * Criterion for the session workspace owner.
 *
 * The workspace is driven without React where the fact is pure, and through the
 * real `useChatRealtimeHandlers` + `useSessionStore` pair for the ChatInterface
 * frame path. The arms are:
 *
 *   1. two independent sessions keep independent history/realtime projections,
 *      and switching the selection never clears or relabels either one;
 *   2. a sequenced frame is consumed once per `(sessionId, runId, seq)`, the
 *      cursor is run-aware, and the subscribe target carries it;
 *   3. activity transitions are written by the owner (status/complete, plus the
 *      stale idle-ack guard) and published to the app-level projection;
 *   4. the real hook writes every frame through the workspace over ONE
 *      app-scoped subscription — re-render and session switch add no second one;
 *   5. a viewport owner command is exercised and the transcript snapshot keeps
 *      both its identity and its version: the two owners are separate.
 *
 * Run: npx vitest run src/modules/chat-session/tests/sessionWorkspaceController.test.ts
 */
import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import type { NormalizedMessage, ProjectSession, ServerEvent } from '@/shared/types';

const sessionMessages = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
      sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    },
    runningSessions: () => Promise.resolve({ ok: false }),
  },
}));

const { useChatRealtimeHandlers, useSessionStore } = await import('@/modules/chat-session');
const { createSessionWorkspace, isSessionWorkspace } = await import('@/modules/chat-session/store/workspace/sessionWorkspaceStore');
const {
  beginViewportOperation,
  captureViewportAuthorization,
  completeViewportOperation,
  createTranscriptViewportOperationOwner,
  currentViewportOwner,
  isViewportAuthorizationCurrent,
  noteViewportInput,
} = await import('@/modules/chat-session/scroll/transcriptViewportOperationOwner');

const SESSION_A = { id: 'session-a', name: 'A', provider: 'claude' } as ProjectSession;

const row = (id: string, role: 'user' | 'assistant', content: string, sessionId: string): NormalizedMessage => ({
  id,
  kind: 'text',
  role,
  content,
  sessionId,
  provider: 'claude',
  timestamp: '2026-01-01T00:00:00.000Z',
} as NormalizedMessage);

const contents = (workspace: ReturnType<typeof createSessionWorkspace>, sessionId: string): string[] =>
  workspace.getTranscriptSnapshot(sessionId).map((message) => message.content ?? '');

const serveHistory = (pages: Record<string, NormalizedMessage[]>): void => {
  sessionMessages.mockImplementation((sessionId: string) => Promise.resolve({
    ok: true,
    json: async () => ({
      success: true,
      data: {
        messages: pages[sessionId] ?? [],
        total: (pages[sessionId] ?? []).length,
        hasMore: false,
        startIndex: 0,
      },
    }),
  }));
};

/** A fake of the page's one socket fan-out: registrations and deliveries are readable. */
function makeConnection() {
  const listeners: Array<(event: ServerEvent) => void> = [];
  let registrations = 0;
  const subscribe = (listener: (event: ServerEvent) => void) => {
    registrations += 1;
    listeners.push(listener);
    return () => {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    };
  };
  return {
    subscribe,
    registrations: () => registrations,
    listeners: () => listeners.length,
    dispatch: (event: ServerEvent) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

beforeEach(() => {
  sessionMessages.mockReset();
});

test('two sessions keep independent history/realtime projections and switching never relabels them', async () => {
  serveHistory({
    'session-a': [row('a1', 'user', 'a-question', 'session-a'), row('a2', 'assistant', 'a-answer', 'session-a')],
    'session-b': [row('b1', 'user', 'b-question', 'session-b')],
  });
  const workspace = createSessionWorkspace();

  await workspace.fetchFromServer('session-a', { limit: null });
  await workspace.fetchFromServer('session-b', { limit: null });
  workspace.setActiveSession('session-a');

  assert.deepEqual(contents(workspace, 'session-a'), ['a-question', 'a-answer']);
  assert.deepEqual(contents(workspace, 'session-b'), ['b-question']);

  // A live row for the unselected session lands there and nowhere else.
  workspace.ingestFrame({
    kind: 'text',
    sessionId: 'session-b',
    id: 'b-live',
    provider: 'claude',
    role: 'assistant',
    content: 'b-live',
    timestamp: '2026-01-01T00:00:05.000Z',
  } as ServerEvent);
  assert.deepEqual(contents(workspace, 'session-b'), ['b-question', 'b-live']);
  assert.deepEqual(contents(workspace, 'session-a'), ['a-question', 'a-answer']);

  // Switching moves the pointer; it does not move, clear or rewrite the rows.
  workspace.setActiveSession('session-b');
  assert.equal(workspace.getActiveSessionId(), 'session-b');
  assert.deepEqual(contents(workspace, 'session-a'), ['a-question', 'a-answer']);
  assert.deepEqual(contents(workspace, 'session-b'), ['b-question', 'b-live']);
});

test('frame ordering and the replay cursor are per (session, run, seq)', () => {
  const workspace = createSessionWorkspace();
  workspace.setActiveSession('session-a');
  const delta = (seq: number, content: string, runId = 'run-1'): ServerEvent => ({
    kind: 'stream_delta',
    sessionId: 'session-a',
    runId,
    seq,
    content,
    blockKey: 'turn-1',
    timestamp: '2026-01-01T00:00:01.000Z',
  });

  assert.equal(workspace.ingestFrame(delta(1, 'Hel')), true);
  // The subscribe attach/replay overlap re-delivers the same logical frame.
  assert.equal(workspace.ingestFrame(delta(1, 'Hel')), false);
  assert.equal(workspace.ingestFrame(delta(2, 'lo')), true);
  workspace.ingestFrame({ kind: 'stream_end', sessionId: 'session-a', blockKey: 'turn-1' });

  assert.deepEqual(contents(workspace, 'session-a'), ['Hello']);
  assert.deepEqual(workspace.getReplayCursor('session-a'), { runId: 'run-1', seq: 2 });
  assert.deepEqual(workspace.getSubscribeTarget('session-a'), { sessionId: 'session-a', lastSeq: 2, runId: 'run-1' });

  // A later run restarts `seq`: the cursor is replaced, not folded into the old mark.
  workspace.ingestFrame(delta(1, 'again', 'run-2'));
  assert.deepEqual(workspace.getReplayCursor('session-a'), { runId: 'run-2', seq: 1 });

  // Another session reusing the same sequence is retained independently.
  const other = (): ServerEvent => ({
    kind: 'text', sessionId: 'session-b', id: 'b1', runId: 'run-1', seq: 1,
    provider: 'claude', role: 'assistant', content: 'other', timestamp: '2026-01-01T00:00:02.000Z',
  } as ServerEvent);
  assert.equal(workspace.ingestFrame(other()), true);
  assert.equal(workspace.ingestFrame(other()), false);
  assert.deepEqual(workspace.getReplayCursor('session-b'), { runId: 'run-1', seq: 1 });
  assert.deepEqual(contents(workspace, 'session-b'), ['other']);
});

test('activity transitions are written by the owner and published to the app projection', () => {
  const workspace = createSessionWorkspace();
  const processing: string[] = [];
  const idle: string[] = [];
  workspace.bindRuntime({
    onProcessing: (sessionId) => processing.push(sessionId),
    onIdle: (sessionId) => idle.push(sessionId),
  });

  workspace.ingestFrame({ kind: 'chat_subscribed', sessionId: 's1', isProcessing: true, runId: 'run-1' });
  assert.ok(workspace.getActivity('s1'), 'the ack starts the session');
  workspace.ingestFrame({ kind: 'status', sessionId: 's1', text: 'Running a tool', canInterrupt: false });
  assert.equal(workspace.getActivity('s1')?.statusText, 'Running a tool');
  assert.equal(workspace.getActivity('s1')?.canInterrupt, false);
  assert.ok(processing.includes('s1'));

  workspace.ingestFrame({ kind: 'complete', sessionId: 's1', success: true });
  assert.equal(workspace.getActivity('s1'), undefined);
  assert.ok(idle.includes('s1'));

  // A stale idle ack names a subscribe sent before the newer run started: drop it.
  workspace.ingestFrame({ kind: 'chat_subscribed', sessionId: 's2', isProcessing: true });
  workspace.noteSubscribeSent('s2', Date.now() - 5_000);
  workspace.ingestFrame({ kind: 'chat_subscribed', sessionId: 's2', isProcessing: false });
  assert.ok(workspace.getActivity('s2'), 'the stale ack must not clear the newer run');

  workspace.noteSubscribeSent('s2', Date.now() + 5_000);
  workspace.ingestFrame({ kind: 'chat_subscribed', sessionId: 's2', isProcessing: false });
  assert.equal(workspace.getActivity('s2'), undefined);
});

test('the real realtime hook writes through the workspace over one app-scoped connection', () => {
  const connection = makeConnection();
  const view = renderHook(() => {
    const workspace = useSessionStore();
    useChatRealtimeHandlers({
      isActive: true,
      subscribe: connection.subscribe,
      provider: 'claude',
      selectedSession: SESSION_A,
      currentSessionId: SESSION_A.id,
      setLiveFrame: () => {},
      pendingPermissionRequests: [],
      setPendingPermissionRequests: () => {},
      streamTimerRef: { current: null },
      accumulatedStreamRef: { current: '' },
      lastSeqRef: { current: new Map() },
      statusCheckSentAtRef: { current: new Map() },
      requestLatestMessages: async () => {},
      sessionStore: workspace,
    });
    return workspace;
  });
  const workspace = view.result.current;
  assert.ok(isSessionWorkspace(workspace), 'useSessionStore must hand out the workspace owner');
  assert.equal(connection.registrations(), 1, 'the app subscription is registered once');
  assert.equal(connection.listeners(), 1);

  act(() => {
    connection.dispatch({
      kind: 'text', sessionId: 'session-a', id: 'hook-a', provider: 'claude', role: 'assistant', content: 'hook-a',
    } as ServerEvent);
    connection.dispatch({
      kind: 'text', sessionId: 'session-b', id: 'hook-b', provider: 'claude', role: 'assistant', content: 'hook-b',
    } as ServerEvent);
  });
  assert.deepEqual(contents(workspace, 'session-a'), ['hook-a']);
  assert.deepEqual(contents(workspace, 'session-b'), ['hook-b']);

  // Re-render and session switch reuse the same connection: no second socket listener.
  view.rerender();
  act(() => { workspace.setActiveSession('session-b'); });
  assert.equal(connection.registrations(), 1, 'a re-render or session switch must not re-register');
  assert.equal(connection.listeners(), 1);
});

test('viewport commands never mutate the session transcript snapshot', async () => {
  serveHistory({ 'session-a': [row('a1', 'user', 'a-question', 'session-a')] });
  const workspace = createSessionWorkspace();
  await workspace.fetchFromServer('session-a', { limit: null });

  const before = workspace.getTranscriptSnapshot('session-a');
  const versionBefore = workspace.getVersion();
  const viewport = createTranscriptViewportOperationOwner('project:session-a');
  const operation = beginViewportOperation(viewport, {
    sessionKey: viewport.sessionKey,
    kind: 'prefetch',
    anchor: { identity: 'row:middle', kind: 'message', offset: 42 },
  });
  const authorization = captureViewportAuthorization(operation);
  noteViewportInput(viewport, 'wheel');
  completeViewportOperation(viewport, operation);

  assert.equal(currentViewportOwner(viewport)?.kind, 'user-scroll');
  assert.equal(isViewportAuthorizationCurrent(viewport, authorization), false);
  const after = workspace.getTranscriptSnapshot('session-a');
  assert.equal(after, before, 'the transcript snapshot identity must be untouched by a viewport command');
  assert.deepEqual(after.map((message) => message.content), ['a-question']);
  assert.equal(workspace.getVersion(), versionBefore, 'the workspace never notified for a viewport command');
});
