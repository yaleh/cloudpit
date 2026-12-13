/**
 * A send waits for the model it was composed under.
 *
 * Choosing a model is an asynchronous `POST /active-model`, while the send path
 * reads the committed selection. The 2026-12-09 incident sent at 13:39:31 — the
 * write for `v4.1flash` landed at 13:39:32 — so the turn ran on the previous
 * model (`gemini-4-hydrogen-high`). Two readings, each through the shipped hook:
 *
 *   (a) the provider state tracks an in-flight model write and reports the
 *       committed selection to `awaitPendingModelSelection()`;
 *   (b) the composer's real submit path does not hand `chat.send` to the socket
 *       while that write is pending, then carries the NEW model; when the write
 *       fails it sends nothing and says so.
 *
 * Run: npx vitest run src/modules/chat/tests/modelSelectionSendRace.test.tsx
 */
import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { useChatComposerState } from '@/modules/chat-composer';
import { resetUserPreferences } from '@/shared/settings/userSettings';
import type { LLMProvider, PermissionMode, Project, ProjectSession } from '@/shared/types';

const SESSION_ID = 'session-model-race';
const SESSION: ProjectSession = { id: SESSION_ID, __provider: 'agy' };
const PROJECT: Project = {
  projectId: 'project-model-race',
  displayName: 'Model race project',
  fullPath: '/tmp/model-race',
};

const okJson = (data: unknown) => Promise.resolve({
  ok: true,
  json: async () => data,
});

const apiMocks = vi.hoisted(() => ({
  userPreferences: vi.fn(),
  savePreferences: vi.fn(),
  models: vi.fn(),
  capabilities: vi.fn(),
  sessionActiveModel: vi.fn(),
  setSessionActiveModel: vi.fn(),
  setSessionActiveEffort: vi.fn(),
  createModel: vi.fn(),
  updateModel: vi.fn(),
  deleteModel: vi.fn(),
  duplicateModel: vi.fn(),
  setSessionServiceProfile: vi.fn(),
}));

vi.mock('@/shared/api', () => ({
  api: {
    user: {
      preferences: apiMocks.userPreferences,
      savePreferences: apiMocks.savePreferences,
    },
    providers: {
      models: apiMocks.models,
      capabilities: apiMocks.capabilities,
      sessionActiveModel: apiMocks.sessionActiveModel,
      setSessionActiveModel: apiMocks.setSessionActiveModel,
      setSessionActiveEffort: apiMocks.setSessionActiveEffort,
      createModel: apiMocks.createModel,
      updateModel: apiMocks.updateModel,
      deleteModel: apiMocks.deleteModel,
      duplicateModel: apiMocks.duplicateModel,
      setSessionServiceProfile: apiMocks.setSessionServiceProfile,
    },
    sessionHosts: { close: vi.fn() },
  },
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const createDeferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const renderProviderState = async () => {
  const { useChatProviderState } = await import('@/modules/chat-session');
  return renderHook(() => useChatProviderState({ selectedSession: SESSION, selectedProject: null }));
};

const composerProps = (overrides: Record<string, unknown> = {}) => ({
  selectedProject: PROJECT,
  selectedSession: SESSION,
  currentSessionId: SESSION_ID,
  provider: 'agy' as LLMProvider,
  permissionMode: 'default' as PermissionMode,
  cyclePermissionMode: () => undefined,
  resolvePermissionModeForProvider: () => 'default' as PermissionMode,
  currentProviderModel: 'gemini-4-hydrogen-high',
  currentProviderModelProviderId: null,
  currentProviderEffort: 'medium',
  isLoading: false,
  canAbortSession: false,
  sendMessage: () => undefined,
  scrollToBottom: () => undefined,
  setIsUserScrolledUp: () => undefined,
  setPendingPermissionRequests: () => undefined,
  addMessage: () => 'local_race_row',
  ...overrides,
});

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  Object.values(apiMocks).forEach((mock) => mock.mockReset());
  apiMocks.userPreferences.mockImplementation(() => okJson({ success: true, preferences: {} }));
  apiMocks.savePreferences.mockImplementation(() => okJson({ success: true, preferences: {} }));
  apiMocks.models.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.capabilities.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.sessionActiveModel.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.setSessionActiveModel.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.setSessionActiveEffort.mockImplementation(() => okJson({ success: true, data: null }));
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
  vi.resetModules();
  resetUserPreferences();
  localStorage.clear();
});

test('the provider state tracks a pending model write and reports its committed selection', async () => {
  const write = createDeferred<Response>();
  apiMocks.setSessionActiveModel.mockImplementation(() => write.promise);
  // The session currently runs the OLD model.
  apiMocks.sessionActiveModel.mockImplementation(() => okJson({
    success: true,
    data: { model: 'gemini-4-hydrogen-high', source: 'session' },
  }));

  const { result } = await renderProviderState();
  await waitFor(() => {
    assert.equal(result.current.currentProviderModel, 'gemini-4-hydrogen-high');
  });

  act(() => {
    // The person picks the new model; the POST is still in flight.
    void result.current.selectProviderModel('agy', 'v4.1flash', SESSION_ID);
  });

  assert.equal(result.current.modelSelectionPending, true, 'an in-flight model write is reported as pending');

  let outcome: Awaited<ReturnType<typeof result.current.awaitPendingModelSelection>> | undefined;
  const awaited = result.current.awaitPendingModelSelection();
  await act(async () => {
    write.resolve({
      ok: true,
      json: async () => ({ success: true, data: { model: 'v4.1flash', source: 'session' } }),
    } as unknown as Response);
    outcome = await awaited;
  });

  assert.equal(outcome?.ok, true, 'the write succeeded');
  assert.equal(
    outcome && outcome.ok ? outcome.result?.model : null,
    'v4.1flash',
    'awaitPendingModelSelection returns the model the server committed, not the render-time prop',
  );
  assert.equal(result.current.modelSelectionPending, false, 'the pending state clears when the write settles');
  await waitFor(() => {
    assert.equal(result.current.currentProviderModel, 'v4.1flash');
  });
});

test('send waits for a pending model write and uses the new model', async () => {
  const pendingSelection = createDeferred<
    { ok: true; result: { model: string; modelProviderId: string | null } } | { ok: false; error: unknown }
  >();
  const sendMessage = vi.fn();
  const { result } = renderHook(() => useChatComposerState(composerProps({
    sendMessage,
    subscribe: () => () => undefined,
    isConnected: true,
    awaitPendingModelSelection: () => pendingSelection.promise,
  }) as never));

  act(() => {
    result.current.setInput('which model will run this?');
  });

  let submission: Promise<void> | undefined;
  act(() => {
    submission = result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });

  assert.equal(
    sendMessage.mock.calls.length,
    0,
    'the send must not leave while the model write it waits for is still in flight',
  );

  await act(async () => {
    pendingSelection.resolve({
      ok: true,
      result: { model: 'v4.1flash', modelProviderId: 'google-official' },
    });
    await submission;
  });

  assert.equal(sendMessage.mock.calls.length, 1, 'the send goes out once the committed selection is known');
  const frame = sendMessage.mock.calls[0][0] as { options?: Record<string, unknown> };
  assert.equal(frame.options?.model, 'v4.1flash', 'the frame carries the NEW model, never the previous one');
  assert.equal(frame.options?.modelProviderId, 'google-official');
});

test('send aborts when the model write fails', async () => {
  const sendMessage = vi.fn();
  const { result } = renderHook(() => useChatComposerState(composerProps({
    sendMessage,
    subscribe: () => () => undefined,
    isConnected: true,
    awaitPendingModelSelection: async () => ({ ok: false as const, error: new Error('model write refused') }),
  }) as never));

  act(() => {
    result.current.setInput('this message must not go out with the old model');
  });

  await act(async () => {
    await result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });

  assert.equal(sendMessage.mock.calls.length, 0, 'a failed model write aborts the send instead of using the previous model');
  assert.equal(
    result.current.sendNotice,
    'modelSelectionFailed',
    'the composer says why the message did not go out',
  );
  assert.equal(
    result.current.input,
    'this message must not go out with the old model',
    'the draft stays exactly where the user typed it',
  );
});
