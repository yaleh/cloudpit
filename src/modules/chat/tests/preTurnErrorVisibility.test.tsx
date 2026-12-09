/**
 * A failure before the first prompt is visible ON THE ROW, before any reload.
 *
 * The dispatch now writes a `kind: 'error'` frame and then the terminal
 * `complete` (exitCode 1). This criterion reads the client half of that
 * contract, through the shipped pieces:
 *
 *   - the real `useChatRealtimeHandlers` reports both frames as run failures;
 *   - `findUnansweredUserTurn` chooses exactly the optimistic user row
 *     whose turn produced no assistant answer — and none when one did;
 *   - the shipped `MessageComponent` draws that row as failed, with the stable
 *     code and a retry action;
 *   - the composer's retry re-sends under the SAME client row id instead of
 *     minting a duplicate user row.
 *
 * Run: npx vitest run src/modules/chat/tests/preTurnErrorVisibility.test.tsx
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { useChatComposerState } from '@/modules/chat-composer';
import {
  applyDerivedSendFailure,
  findUnansweredUserTurn,
  useChatRealtimeHandlers,
} from '@/modules/chat-session';
import type { SessionStore } from '@/modules/chat-session';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import { resetUserPreferences } from '@/shared/settings/userSettings';
import type {
  ChatMessage,
  DiffLine,
  LLMProvider,
  PermissionMode,
  Project,
  ProjectSession,
  ServerEvent,
} from '@/shared/types';

const EN_CHAT = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src', 'modules', 'i18n', 'locales', 'en', 'chat.json'), 'utf8'),
) as Record<string, unknown>;

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: false,
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: EN_CHAT } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const SESSION_ID = 'session-pre-turn';
const SESSION: ProjectSession = { id: SESSION_ID };
const PROJECT: Project = {
  projectId: 'project-pre-turn',
  displayName: 'Pre-turn project',
  fullPath: '/tmp/pre-turn',
};

const userRow = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  type: 'user',
  id: 'local_1700000000000_abc123',
  content: 'the message nobody answered',
  timestamp: '2026-12-09T13:39:31.000Z',
  ...overrides,
});

const handlerHarness = () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const failures: Array<{ sessionId: string; code?: string; message?: string; terminal: boolean }> = [];

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'agy' as LLMProvider,
    selectedSession: SESSION,
    currentSessionId: SESSION_ID,
    setLiveFrame: () => undefined,
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => undefined,
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    requestLatestMessages: async () => undefined,
    sessionStore: {
      appendRealtime: () => undefined,
      finalizeStreaming: () => undefined,
    } as unknown as SessionStore,
    onRunFailure: (failure) => failures.push(failure),
  }));

  return {
    failures,
    dispatch: (event: ServerEvent) => listener?.(event),
  };
};

const errorFrame = (): ServerEvent => ({
  kind: 'error',
  provider: 'agy',
  sessionId: SESSION_ID,
  content: 'agy failed before the first prompt',
  code: 'PROVIDER_RUNTIME_ERROR',
} as unknown as ServerEvent);

const failedCompleteFrame = (): ServerEvent => ({
  kind: 'complete',
  provider: 'agy',
  sessionId: SESSION_ID,
  exitCode: 1,
  success: false,
  aborted: false,
} as unknown as ServerEvent);

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetUserPreferences();
  localStorage.clear();
});

test('a pre-turn error marks the optimistic row failed and offers retry', async () => {
  // 1. The realtime handler reports the pre-turn error frame and the failed terminal.
  const { failures, dispatch } = handlerHarness();
  act(() => {
    dispatch(errorFrame());
    dispatch(failedCompleteFrame());
  });

  assert.equal(failures.length, 2, 'both the error frame and the failed complete are reported');
  assert.deepEqual(failures[0], {
    sessionId: SESSION_ID,
    code: 'PROVIDER_RUNTIME_ERROR',
    message: 'agy failed before the first prompt',
    terminal: false,
  });
  assert.equal(failures[1].terminal, true, 'the non-zero complete is the terminal reading');

  // 2. The row selector picks the unanswered optimistic user row — the one the
  //    handler's failure belongs to — and declines when a reply followed.
  const rows = [
    userRow(),
    {
      type: 'error',
      content: 'agy failed before the first prompt',
      errorCode: 'PROVIDER_RUNTIME_ERROR',
      timestamp: '2026-12-09T13:39:31.500Z',
    } as ChatMessage,
  ];
  const unanswered = findUnansweredUserTurn(rows);
  assert.equal(unanswered?.id, 'local_1700000000000_abc123', 'the optimistic user row is the failed turn');
  assert.equal(
    findUnansweredUserTurn([
      userRow(),
      { type: 'assistant', content: 'an answer did arrive', timestamp: '2026-12-09T13:39:32.000Z' } as ChatMessage,
    ]),
    null,
    'a turn that did answer is never marked failed by a later error frame',
  );
  assert.equal(
    findUnansweredUserTurn([
      userRow({ id: 'server_row', content: 'a prompt the provider persisted before it failed' }),
      { type: 'error', content: 'old error', timestamp: '2026-12-09T13:39:32.000Z' } as ChatMessage,
    ])?.id,
    'server_row',
    'a prompt persisted before the failure is still the unanswered turn',
  );

  // 3. The persisted transcript derives the same failure: a user turn answered
  //    only by an error row is failed even after a reload rebuilt it without the
  //    client id the optimistic echo carried.
  const derived = applyDerivedSendFailure([
    { type: 'assistant', content: 'an earlier answer', timestamp: '2026-12-09T13:39:30.000Z' } as ChatMessage,
    userRow({ id: undefined, content: 'the message the provider persisted then failed' }),
    { type: 'error', content: 'agy failed before the first prompt', timestamp: '2026-12-09T13:39:31.500Z' } as ChatMessage,
  ]);
  assert.equal(derived[1].sendFailed, true, 'a user turn answered only by an error is failed');
  assert.equal(derived[0].sendFailed, undefined, 'an earlier answered turn is untouched');
  const answered = applyDerivedSendFailure([
    userRow({ id: undefined }),
    { type: 'error', content: 'a mid-run stderr line', timestamp: '2026-12-09T13:39:31.500Z' } as ChatMessage,
    { type: 'assistant', content: 'the answer did arrive', timestamp: '2026-12-09T13:39:32.000Z' } as ChatMessage,
  ]);
  assert.equal(answered[0].sendFailed, undefined, 'a turn that answered is never marked failed by a later error');

  // 4. The shipped row draws the failure with its code and a retry action.
  const onRetryMessage = vi.fn();
  const failedRow = userRow({
    sendFailed: true,
    sendFailureCode: 'PROVIDER_RUNTIME_ERROR',
    sendFailureMessage: 'agy failed before the first prompt',
  });
  const view = render(
    <UiPreferencesProvider>
      <MessageComponent
        message={failedRow}
        prevMessage={null}
        createDiff={(): DiffLine[] => []}
        provider="agy"
        onRetryMessage={onRetryMessage}
      />
    </UiPreferencesProvider>,
  );

  const failedBadge = view.container.querySelector('[data-send-failed="true"]');
  assert.ok(failedBadge, 'the optimistic row must carry a failed state before any reload');
  assert.match(failedBadge?.textContent ?? '', /Send failed/);
  assert.match(failedBadge?.textContent ?? '', /PROVIDER_RUNTIME_ERROR/);
  assert.equal(
    failedBadge?.querySelector('[data-send-failure-code]')?.getAttribute('data-send-failure-code'),
    'PROVIDER_RUNTIME_ERROR',
  );

  fireEvent.click(view.getByRole('button', { name: /retry/i }));
  assert.equal(onRetryMessage.mock.calls.length, 1, 'the retry action is offered on the failed row');
  assert.equal(
    (onRetryMessage.mock.calls[0][0] as ChatMessage).id,
    'local_1700000000000_abc123',
    'the retry names the SAME client row, which is what keeps it from minting a duplicate user row',
  );
});

test('the composer retries a failed row under the same client id without adding a second row', async () => {
  const sendMessage = vi.fn();
  const addMessage = vi.fn(() => 'a_new_row_that_must_not_appear');
  const restoreUserTurn = vi.fn();

  const view = renderHook(() => useChatComposerState({
    selectedProject: PROJECT,
    selectedSession: SESSION,
    currentSessionId: SESSION_ID,
    provider: 'agy' as LLMProvider,
    permissionMode: 'default' as PermissionMode,
    cyclePermissionMode: () => undefined,
    resolvePermissionModeForProvider: () => 'default' as PermissionMode,
    currentProviderModel: 'v4.1flash',
    currentProviderEffort: 'medium',
    isLoading: false,
    canAbortSession: false,
    sendMessage,
    scrollToBottom: () => undefined,
    setIsUserScrolledUp: () => undefined,
    setPendingPermissionRequests: () => undefined,
    addMessage,
    restoreUserTurn,
    isConnected: true,
    subscribe: () => () => undefined,
  } as never));

  const failedRow = userRow({ sendFailed: true, sendFailureCode: 'PROVIDER_RUNTIME_ERROR' });
  await waitFor(() => {
    assert.equal(typeof view.result.current.handleRetryFailedSend, 'function');
  });

  act(() => {
    view.result.current.handleRetryFailedSend(failedRow);
  });

  await waitFor(() => {
    assert.equal(sendMessage.mock.calls.length, 1, 'retry re-sends the message');
  });

  const frame = sendMessage.mock.calls[0][0] as { content?: string; options?: Record<string, unknown> };
  assert.equal(frame.content, 'the message nobody answered', 'the failed row’s text is what goes out again');
  assert.equal(frame.options?.model, 'v4.1flash', 'the retry sends under the current selection');
  assert.equal(addMessage.mock.calls.length, 0, 'the retry must NOT mint a second user row');
  assert.deepEqual(
    restoreUserTurn.mock.calls.map((call) => call[0]),
    ['local_1700000000000_abc123'],
    'the existing row is re-shown under its own id',
  );
});
