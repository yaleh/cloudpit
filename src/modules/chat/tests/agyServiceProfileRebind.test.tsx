/**
 * agy composer: the cross-service-profile model switch.
 *
 * THE CLAIM, IN ONE SENTENCE. Clicking a model row advertised by a DIFFERENT
 * service profile does not silently change the session; the composer asks for an
 * explicit confirmation, closes the resident host, rebinds the profile, and only
 * then moves the selection and the per-provider defaults. Cancel, a running turn
 * and a server refusal each leave the old defaults untouched and say why.
 *
 * THE REAL PATH IS WHAT IS DRIVEN. The real `ChatInterface`, the real
 * `ComposerModelMenu` and the real `useChatProviderState` are rendered; only the
 * transport (`@/shared/api`) is a recorder, so every assertion is about the
 * shipped wiring rather than a doubled controller.
 *
 * THE FOUR ARMS (task `gap-agy-composer-service-profile-rebind`):
 *   AC1 cross-profile row -> `rebind-required`, no active-model write, defaults unchanged
 *   AC2 confirm -> close (non-force) then rebind; composer moves to the new pair; cancel does nothing
 *   AC3 running turn -> no close, no rebind, visible "current turn" notice
 *   AC4 server 409 -> `role="alert"` with the server code, defaults still the old ones
 *
 * Run: npx vitest run src/modules/chat/tests/agyServiceProfileRebind.test.tsx
 */
import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import ChatInterface from '@/modules/chat/ChatInterface';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { LLMProvider, Project, ProjectSession } from '@/shared/types';

const SESSION_ID = 'session-agy-profile-rebind';

const PROJECT: Project = {
  projectId: 'project-agy-profile-rebind',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

const SESSION: ProjectSession = { id: SESSION_ID };

const OFFICIAL_MODEL = 'gemini-4-hydrogen-high';
const GATEWAY_MODEL = 'v4.1flash';
const GATEWAY_PROFILE = 'tokyo-alpha';

/** The agy catalog: an official row (binding-less) and one gateway row. */
const AGY_CATALOG = {
  DEFAULT: OFFICIAL_MODEL,
  OPTIONS: [
    { value: OFFICIAL_MODEL, label: 'Gemini 4 Hydrogen (High)' },
    {
      value: GATEWAY_MODEL,
      label: `${GATEWAY_MODEL} · ${GATEWAY_PROFILE}`,
      binding: { id: GATEWAY_PROFILE, label: 'Tokyo Alpha' },
    },
  ],
};

const GENERIC_CATALOG = { DEFAULT: 'generic-model', OPTIONS: [{ value: 'generic-model', label: 'Generic' }] };

type Call = { name: string; args: unknown[] };

const h = vi.hoisted(() => ({
  calls: [] as Call[],
  /** Whether the shipped session state reports a running turn. */
  isProcessing: false,
  /** What the server answers for the rebind route; null = success. */
  rebindFailure: null as { status: number; code: string; message: string } | null,
}));

/* ─── The transport: a recorder, not the thing under test ────────────────── */

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const ok = (data: unknown) => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data }),
  });
  return {
    ...actual,
    api: {
      providers: {
        models: async (provider: LLMProvider) => ok({
          models: provider === 'agy' ? AGY_CATALOG : GENERIC_CATALOG,
        }),
        capabilities: async () => ok({ providers: [] }),
        sessionActiveModel: async () => ok({
          model: OFFICIAL_MODEL,
          serviceProfileId: 'google-official',
          source: 'session',
        }),
        setSessionActiveModel: async (
          provider: LLMProvider,
          sessionId: string,
          model: string,
          modelProviderId?: string | null,
        ) => {
          h.calls.push({ name: 'setSessionActiveModel', args: [provider, sessionId, model, modelProviderId] });
          return ok({ model, modelProviderId: modelProviderId ?? null, source: 'session' });
        },
        setSessionServiceProfile: async (
          provider: LLMProvider,
          sessionId: string,
          body: { serviceProfileId: string; model: string; closeHost?: boolean },
        ) => {
          h.calls.push({ name: 'setSessionServiceProfile', args: [provider, sessionId, body] });
          if (h.rebindFailure) {
            const failure = h.rebindFailure;
            return {
              ok: false,
              status: failure.status,
              json: async () => ({
                success: false,
                error: { code: failure.code, message: failure.message },
              }),
            };
          }
          return ok({
            model: body.model,
            serviceProfileId: body.serviceProfileId,
            profileLabel: 'Tokyo Alpha',
            changed: true,
          });
        },
      },
      sessionHosts: {
        close: async (sessionId: string, options?: { force?: boolean }) => {
          h.calls.push({ name: 'sessionHosts.close', args: [sessionId, options] });
          return ok({});
        },
      },
    },
  };
});

/* ─── Module doubles: everything here is a host shell around the composer ── */

vi.mock('@/modules/auth', () => ({ useAuth: () => ({ token: null }) }));

vi.mock('@/modules/task-master', () => ({
  useTasksSettings: () => ({ tasksEnabled: false, isTaskMasterInstalled: null }),
  NextTaskBanner: () => null,
}));

vi.mock('@/shared/context/WebSocketContext', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    useWebSocket: () => ({ subscribe: () => () => undefined, isConnected: true }),
  };
});

vi.mock('@/shared/context/SessionProtectionContext', () => ({
  useProcessingSessions: () => new Map(),
  useSessionProtectionActions: () => ({ markSessionProcessing: () => undefined, markSessionIdle: () => undefined }),
}));

vi.mock('@/modules/chat-session/hooks/useSessionStore', () => ({
  useSessionStore: () => ({}),
}));

vi.mock('@/modules/chat-session/hooks/useChatRealtimeHandlers', () => ({
  useChatRealtimeHandlers: () => undefined,
}));

vi.mock('@/modules/chat-composer/composer/useScheduledMessages', () => ({
  useScheduledMessages: () => ({ scheduledMessages: [], schedule: async () => null, cancel: () => undefined }),
}));

vi.mock('@/shared/hooks/useProviderCapabilities', () => ({
  useResidentProviders: () => new Set<string>(),
  useProviderLifecycleDefaults: () => ({}),
}));

vi.mock('@/shared/settings/selectedProvider', () => ({
  readSelectedProvider: () => 'agy' as LLMProvider,
  writeSelectedProvider: () => undefined,
}));

vi.mock('@/shared/hooks/useSessionHosts', () => ({
  useSessionHosts: () => ({ snapshot: { hosts: [], sessions: [] } }),
  findSessionHostState: () => null,
  findSessionOccupancy: () => null,
}));

vi.mock('@/modules/chat-support/hooks/useVoiceAvailable', () => ({ useVoiceAvailable: () => false }));
vi.mock('@/shared/voice/voiceDebug', () => ({
  isVoiceDebugEnabled: () => false,
  isVoiceTrimEnabled: () => false,
  isVoiceVadEnabled: () => true,
  resolveVoiceVadMode: () => 'vad',
  voiceDebugFlushSilenceSec: () => undefined,
}));

vi.mock('@/modules/chat-session/hooks/useChatSessionState', () => ({
  useChatSessionState: () => ({
    chatMessages: [],
    addMessage: () => undefined,
    markUserTurnUndelivered: () => undefined,
    restoreUserTurn: () => undefined,
    sessionActivity: null,
    isProcessing: h.isProcessing,
    canAbortSession: false,
    currentSessionId: SESSION_ID,
    setCurrentSessionId: () => undefined,
    isLoadingSessionMessages: false,
    isLoadingMoreMessages: false,
    hasMoreMessages: false,
    totalMessages: 0,
    isUserScrolledUp: false,
    setIsUserScrolledUp: () => undefined,
    tokenBudget: null,
    setTokenBudget: () => undefined,
    visibleMessageCount: 0,
    visibleMessages: [],
    loadEarlierMessages: () => undefined,
    loadAllMessages: () => undefined,
    loadFullTranscript: async () => [],
    allMessagesLoaded: true,
    isLoadingAllMessages: false,
    loadAllJustFinished: false,
    showLoadAllOverlay: false,
    createDiff: () => [],
    scrollContainerRef: { current: null },
    scrollContentRef: null,
    scrollToBottom: () => undefined,
    scrollToBottomAndReset: () => undefined,
    handleScroll: () => undefined,
    requestLatestMessages: async () => undefined,
  }),
}));

vi.mock('@/modules/chat-composer/hooks/useChatComposerState', () => ({
  useChatComposerState: () => ({
    input: '',
    setInput: () => undefined,
    textareaRef: { current: null },
    inputHighlightRef: { current: null },
    isTextareaExpanded: false,
    slashCommandsCount: 0,
    filteredCommands: [],
    frequentCommands: [],
    commandQuery: '',
    showCommandMenu: false,
    selectedCommandIndex: 0,
    resetCommandMenuState: () => undefined,
    handleCommandSelect: () => undefined,
    handleToggleCommandMenu: () => undefined,
    showFileDropdown: false,
    filteredFiles: [],
    selectedFileIndex: 0,
    renderInputWithMentions: () => null,
    selectFile: () => undefined,
    attachedFiles: [],
    setAttachedFiles: () => undefined,
    fileErrors: new Map<string, string>(),
    getRootProps: () => ({}),
    getInputProps: () => ({}),
    isDragActive: false,
    openAttachmentPicker: () => undefined,
    handleSubmit: () => undefined,
    queuedDraft: null,
    editQueuedDraft: () => undefined,
    deleteQueuedDraft: () => undefined,
    handleVoiceTranscript: () => undefined,
    handleInputChange: () => undefined,
    handleKeyDown: () => undefined,
    handlePaste: () => undefined,
    handleTextareaClick: () => undefined,
    handleTextareaInput: () => undefined,
    syncInputOverlayScroll: () => undefined,
    handleClearInput: () => undefined,
    handleAbortSession: () => undefined,
    handlePermissionDecision: () => undefined,
    handleGrantToolPermission: () => ({ success: true }),
    handleInputFocusChange: () => undefined,
    commandModalPayload: null,
    closeCommandModal: () => undefined,
    showCostModal: () => undefined,
    editingAnchorId: null,
    beginEditMessage: () => undefined,
    cancelEditMessage: () => undefined,
    draftScope: SESSION_ID,
    sendFailed: false,
  }),
}));

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const installMatchMedia = () => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
};

beforeEach(() => {
  installMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 });
  localStorage.clear();
  localStorage.setItem('agy-model', OFFICIAL_MODEL);
  h.calls = [];
  h.isProcessing = false;
  h.rebindFailure = null;
});

afterEach(cleanup);

const renderInterface = () =>
  render(
    <ChatInterface
      isActive
      selectedProject={PROJECT}
      selectedSession={SESSION}
      ws={null}
      sendMessage={() => undefined}
    />,
  );

const MODEL_MENU_LABEL = 'Select model and reasoning effort';

const modelTrigger = (): HTMLElement => {
  const trigger = document.querySelector<HTMLElement>(`button[aria-label="${MODEL_MENU_LABEL}"]`);
  assert.ok(trigger, 'premise: the composer must draw its model menu trigger');
  return trigger;
};

/** Waits until the session's recorded selection (official profile) has loaded. */
const waitForSessionSelection = async () => {
  await waitFor(() => {
    assert.match(modelTrigger().textContent ?? '', /google-official/, 'the session profile is read from the API');
  });
};

/** Opens the popover and its collapsed model section, then clicks the gateway row. */
const pickGatewayModel = () => {
  fireEvent.click(modelTrigger());
  const menu = screen.getByRole('menu', { name: MODEL_MENU_LABEL });
  assert.ok(menu, 'premise: the model menu opened');
  fireEvent.click(screen.getByRole('menuitem'));
  fireEvent.click(screen.getByRole('menuitemradio', { name: GATEWAY_MODEL }));
};

const callNames = () => h.calls.map((call) => call.name);

/* ─── AC1 ────────────────────────────────────────────────────────────────── */

test('AC1 a row from another service profile answers rebind-required without writing the default', async () => {
  renderInterface();
  await waitForSessionSelection();

  pickGatewayModel();

  const dialog = await screen.findByRole('dialog');
  assert.match(dialog.textContent ?? '', /Switch service profile/);
  assert.deepEqual(
    callNames().filter((name) => name === 'setSessionActiveModel'),
    [],
    'a cross-profile pick is not an active-model write',
  );
  assert.deepEqual(
    callNames().filter((name) => name === 'sessionHosts.close' || name === 'setSessionServiceProfile'),
    [],
    'nothing is closed or rebound before the person confirms',
  );
  assert.equal(localStorage.getItem('agy-model'), OFFICIAL_MODEL, 'the default model did not move');
  assert.equal(localStorage.getItem('agy-model-provider'), null, 'the default profile did not move');
  console.log('[frontend rebind] AC1 rebind-required, no write, defaults unchanged');
});

/* ─── AC2 ────────────────────────────────────────────────────────────────── */

test('AC2 confirm closes (non-force) then rebinds and moves the composer; cancel does nothing', async () => {
  renderInterface();
  await waitForSessionSelection();

  // Cancel first: none of the three effects may happen.
  pickGatewayModel();
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
  assert.deepEqual(
    callNames().filter((name) => name === 'sessionHosts.close' || name === 'setSessionServiceProfile'),
    [],
    'cancel performs neither close nor rebind',
  );
  assert.match(modelTrigger().textContent ?? '', /gemini-4-hydrogen-high/i, 'cancel keeps the model');

  // Confirm: close (non-force) BEFORE the rebind; then the composer moves.
  pickGatewayModel();
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Switch profile' }));

  await waitFor(() => {
    assert.match(modelTrigger().textContent ?? '', /v4\.1flash/, 'the composer shows the rebound model');
    assert.match(modelTrigger().textContent ?? '', /Tokyo Alpha/, 'the composer shows the new profile');
  });
  assert.deepEqual(
    h.calls
      .filter((call) => call.name === 'sessionHosts.close' || call.name === 'setSessionServiceProfile')
      .map((call) => call.name),
    ['sessionHosts.close', 'setSessionServiceProfile'],
    'close runs before the rebind',
  );
  const close = h.calls.find((call) => call.name === 'sessionHosts.close');
  assert.equal((close?.args[1] as { force?: boolean } | undefined)?.force, undefined, 'the close is not forced');
  const rebind = h.calls.find((call) => call.name === 'setSessionServiceProfile');
  assert.ok(rebind, 'the rebind request was sent after the close');
  assert.equal((rebind.args[2] as { serviceProfileId: string }).serviceProfileId, GATEWAY_PROFILE);
  assert.equal(localStorage.getItem('agy-model'), GATEWAY_MODEL, 'success commits the default model');
  assert.equal(localStorage.getItem('agy-model-provider'), GATEWAY_PROFILE, 'success commits the default profile');
  console.log('[frontend rebind] AC2 cancel=no-op; confirm=close(non-force)->rebind->selection moved');
});

/* ─── AC3 ────────────────────────────────────────────────────────────────── */

test('AC3 a running turn refuses the switch visibly without closing or rebinding', async () => {
  h.isProcessing = true;
  renderInterface();
  await waitForSessionSelection();

  pickGatewayModel();

  const notice = await screen.findByRole('alert');
  assert.match(notice.textContent ?? '', /current turn is still running/i);
  assert.deepEqual(
    callNames().filter((name) => name === 'sessionHosts.close' || name === 'setSessionServiceProfile'),
    [],
    'a running turn is never closed',
  );
  assert.equal(screen.queryByRole('dialog'), null, 'no confirmation is offered under a running turn');
  assert.equal(localStorage.getItem('agy-model'), OFFICIAL_MODEL);
  console.log('[frontend rebind] AC3 running turn -> visible notice, no close/rebind');
});

/* ─── AC4 ────────────────────────────────────────────────────────────────── */

test('AC4 a server 409 is visible with its code and leaves the defaults alone', async () => {
  h.rebindFailure = {
    status: 409,
    code: 'AGY_PROFILE_REBIND_HOST_BUSY',
    message: 'Session is mid-turn; its service profile cannot change.',
  };
  renderInterface();
  await waitForSessionSelection();

  pickGatewayModel();
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Switch profile' }));

  const notice = await screen.findByRole('alert');
  assert.match(notice.textContent ?? '', /AGY_PROFILE_REBIND_HOST_BUSY/);
  assert.match(notice.textContent ?? '', /mid-turn/);
  assert.equal(localStorage.getItem('agy-model'), OFFICIAL_MODEL, 'the failed switch left the default model');
  assert.equal(localStorage.getItem('agy-model-provider'), null, 'the failed switch left the default profile');
  console.log('[frontend rebind] AC4 409 -> role=alert with server code, defaults unchanged');
});
