/**
 * A model substitution is visible, and the composer moves onto it.
 *
 * agy can keep a session's already-running model when the requested id is not
 * advertised by the live ACP host, and publishes `status: 'model_fallback'` with
 * the requested/resolved ids and the service profile. Before this criterion that
 * frame was dropped: the composer still showed the model that was asked for, and
 * nothing said the answer was produced by another one.
 *
 * The readings are the shipped pieces, wired as the page wires them:
 *
 *   - the real `useChatRealtimeHandlers` receives the frame and calls the
 *     `onModelFallback` callback;
 *   - the real `useChatProviderState.applyResolvedSessionModel` (the callback's
 *     body) moves the open session's selection to the resolved model;
 *   - the real `ComposerModelFallbackNotice` draws the explanation and its
 *     dismissal.
 *
 * Run: npx vitest run src/modules/chat/tests/agyModelFallbackNotice.test.tsx
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { ComposerModelFallbackNotice } from '@/modules/chat-composer';
import { useChatRealtimeHandlers } from '@/modules/chat-session';
import type { SessionStore } from '@/modules/chat-session';
import { resetUserPreferences } from '@/shared/settings/userSettings';
import type { LLMProvider, ProjectSession, ServerEvent } from '@/shared/types';

const SESSION_ID = 'session-model-fallback';
const SESSION: ProjectSession = { id: SESSION_ID, __provider: 'agy' };
const OLD_MODEL = 'gemini-4-hydrogen-high';
const RESOLVED_MODEL = 'v4.1flash';
const SERVICE_PROFILE_ID = 'google-official';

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
    },
  },
}));

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  Object.values(apiMocks).forEach((mock) => mock.mockReset());
  apiMocks.userPreferences.mockImplementation(() => okJson({ success: true, preferences: {} }));
  apiMocks.savePreferences.mockImplementation(() => okJson({ success: true, preferences: {} }));
  apiMocks.models.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.capabilities.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.sessionActiveModel.mockImplementation(() => okJson({
    success: true,
    data: { model: OLD_MODEL, source: 'session' },
  }));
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

const fallbackFrame = (): ServerEvent => ({
  kind: 'status',
  status: 'model_fallback',
  provider: 'agy',
  sessionId: SESSION_ID,
  content: `Model "${OLD_MODEL}" is not advertised by the live agy ACP session; using "${RESOLVED_MODEL}".`,
  requestedModel: OLD_MODEL,
  resolvedModel: RESOLVED_MODEL,
  serviceProfileId: SERVICE_PROFILE_ID,
} as unknown as ServerEvent);

test('model_fallback updates the session selection and shows a notice', async () => {
  const { useChatProviderState } = await import('@/modules/chat-session');
  const provider = renderHook(() => useChatProviderState({ selectedSession: SESSION, selectedProject: null }));

  await waitFor(() => {
    assert.equal(provider.result.current.currentProviderModel, OLD_MODEL);
  });
  // The per-provider default is what a NEW chat starts on; a substitution this
  // session had to make must not move it.
  const defaultBefore = provider.result.current.providerModels.agy;

  let listener: ((event: ServerEvent) => void) | null = null;
  const notices: Array<{
    requestedModel: string;
    resolvedModel: string;
    serviceProfileId: string | null;
  }> = [];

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
    sessionStore: {} as SessionStore,
    onModelFallback: (fallback) => {
      notices.push({
        requestedModel: fallback.requestedModel,
        resolvedModel: fallback.resolvedModel,
        serviceProfileId: fallback.serviceProfileId,
      });
      // The page's wiring: the callback moves the open session's selection.
      provider.result.current.applyResolvedSessionModel(
        fallback.provider,
        fallback.sessionId,
        fallback.resolvedModel,
        fallback.serviceProfileId,
      );
    },
  }));

  assert.ok(listener, 'premise: the handler subscribed to the socket');
  act(() => {
    listener?.(fallbackFrame());
  });

  assert.deepEqual(
    notices,
    [{ requestedModel: OLD_MODEL, resolvedModel: RESOLVED_MODEL, serviceProfileId: SERVICE_PROFILE_ID }],
    'the fallback frame is read as typed facts, not re-parsed from its sentence',
  );
  await waitFor(() => {
    assert.equal(
      provider.result.current.currentProviderModel,
      RESOLVED_MODEL,
      'the session selection moves to the model the provider actually runs',
    );
  });
  assert.equal(
    provider.result.current.providerModels.agy,
    defaultBefore,
    'the per-provider default for new chats is left alone',
  );

  // The notice is the shipped component with the same payload the handler read.
  const onDismiss = vi.fn();
  const view = render(
    <ComposerModelFallbackNotice notice={notices[0]} onDismiss={onDismiss} />,
  );
  const notice = view.getByTestId('model-fallback-notice');
  assert.match(notice.textContent ?? '', new RegExp(RESOLVED_MODEL));
  assert.match(notice.textContent ?? '', new RegExp(OLD_MODEL));
  assert.equal(notice.getAttribute('data-resolved-model'), RESOLVED_MODEL);

  fireEvent.click(view.getByRole('button', { name: /dismiss notice/i }));
  assert.equal(onDismiss.mock.calls.length, 1, 'the notice is dismissible');
});
