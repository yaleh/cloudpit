/**
 * CodeBuddy edit-and-resend, the affordance.
 *
 * THE CLAIM. A CodeBuddy user bubble whose history row carries
 * `transcriptAnchorId` draws "Edit and resend"; its assistant reply does not,
 * and a user row without an anchor (a transcript read before the provider
 * started stamping ids) does not either. The capability is the other half of
 * the gate: with `supportsMessageEditing:false` the control is absent even when
 * the anchor is there, which is the shape that kept CodeBuddy uneditable before
 * the rewind path was mounted.
 *
 * WHAT IS REAL. The shipped `ChatInterface`, `ChatMessagesPane` and
 * `MessageComponent` are rendered; only their data sources are doubled, the
 * same way every other ChatInterface case in this directory does it. The
 * composer double records `beginEditMessage`, so the reading is "the button
 * exists and pressing it hands the server's own anchor to the composer".
 *
 * Run: npx vitest run src/modules/chat/tests/codebuddyEditResend.test.tsx
 */

import assert from 'node:assert/strict';

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { beforeEach, test, vi } from 'vitest';

import ChatInterface from '@/modules/chat/ChatInterface';
import { resetChatDrafts } from '@/shared/api/chatDrafts';
import enChat from '@/modules/i18n/locales/en/chat.json';
import { resetUserPreferences } from '@/shared/settings/userSettings';
import type * as ChatComposerModule from '@/modules/chat-composer';
import type * as ChatSessionModule from '@/modules/chat-session';
import type * as SharedApiModule from '@/shared/api';
import type { ChatMessage, Project, ProjectSession, ServerEvent } from '@/shared/types';

const SESSION_ID = 'session-codebuddy-edit';

const PROJECT: Project = {
  projectId: 'project-codebuddy',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

const SESSION: ProjectSession = { id: SESSION_ID };

const state = vi.hoisted(() => ({
  supportsMessageEditing: true,
  edits: [] as Array<{ content: string; anchor: string | undefined }>,
  messages: null as null | ChatMessage[],
}));

/** The user turn the server stamps with the row's own id. */
const USER_ROW = {
  type: 'user',
  content: 'first question',
  timestamp: '2026-08-23T10:00:00.000Z',
  transcriptAnchorId: 'cb-row-u1',
} as unknown as ChatMessage;

/** A user row read before the provider stamped anchors; it must not be editable. */
const UNANCHORED_USER_ROW = {
  type: 'user',
  content: 'legacy question',
  timestamp: '2026-08-23T10:00:02.000Z',
} as unknown as ChatMessage;

const ASSISTANT_ROW = {
  type: 'assistant',
  content: 'first answer',
  timestamp: '2026-08-23T10:00:03.000Z',
} as unknown as ChatMessage;

/**
 * The durable trace of a turn CodeBuddy aborted as a plain-text
 * `status:"incomplete"` assistant row. It carries the marker and the user
 * prompt an edit replaces, so the client never has to find that prompt in its
 * current page.
 */
const INTERRUPTED_MARKER_ROW = {
  type: 'assistant',
  content: 'Interrupted by user',
  timestamp: '2026-08-23T10:00:04.000Z',
  interrupted: true,
  interruptedBy: 'user',
  editAnchorId: 'cb-row-u1',
  editAnchorContent: 'first question',
} as unknown as ChatMessage;

const VISIBLE_MESSAGES = [USER_ROW, ASSISTANT_ROW, UNANCHORED_USER_ROW];

vi.mock('@/modules/auth', () => ({ useAuth: () => ({ token: null }) }));

/**
 * The HTTP surface the REAL composer reads while it is mounted. The affordance
 * cases above never touch it (their composer is doubled), but the abort/refresh
 * cases below drive `useChatComposerState` itself, so the endpoint doubles stay
 * empty and local-only.
 */
const okJson = (data: unknown) => Promise.resolve({ ok: true, json: async () => data });

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedApiModule>();
  return {
    ...actual,
    api: {
      ...actual.api,
      user: {
        preferences: () => okJson({ success: true, preferences: {} }),
        savePreferences: () => okJson({ success: true, preferences: {} }),
        drafts: () => okJson({ success: true, drafts: [] }),
        saveDraft: () => okJson({ success: true }),
        deleteDraft: () => okJson({ success: true }),
      },
      commands: {
        list: () => okJson({ success: true, builtIn: [], custom: [], commands: [] }),
      },
      files: { search: () => okJson({ success: true, files: [] }) },
      getFileIndex: () => okJson({ files: [], truncated: false }),
      assets: { uploadFiles: () => okJson({ success: true, attachments: [] }) },
      providers: {
        skills: () => okJson({ success: true, data: { skills: [] } }),
        models: () => okJson({ success: true, data: null }),
        capabilities: () => okJson({ success: true, data: { providers: [] } }),
        sessionActiveModel: () => okJson({ success: true, data: null }),
        setSessionActiveModel: () => okJson({ success: true, data: null }),
        setSessionActiveEffort: () => okJson({ success: true, data: null }),
        createSession: () => okJson({ success: true, data: null }),
        createModel: () => okJson({ success: true, data: null }),
        updateModel: () => okJson({ success: true, data: null }),
        removeModel: () => okJson({ success: true, data: null }),
      },
    },
  };
});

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

vi.mock('@/modules/chat-session/hooks/useSessionStore', () => ({ useSessionStore: () => ({}) }));
vi.mock('@/modules/chat-session/hooks/useChatRealtimeHandlers', () => ({ useChatRealtimeHandlers: () => undefined }));
vi.mock('@/modules/chat-composer/composer/useScheduledMessages', () => ({
  useScheduledMessages: () => ({ scheduledMessages: [], schedule: async () => null, cancel: () => undefined }),
}));
vi.mock('@/shared/hooks/useProviderCapabilities', () => ({
  useResidentProviders: () => new Set<string>(),
  useProviderLifecycleDefaults: () => ({}),
}));
vi.mock('@/shared/settings/selectedProvider', () => ({ readSelectedProvider: () => 'codebuddy' }));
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

vi.mock('@/modules/chat-session/hooks/useChatProviderState', () => ({
  useChatProviderState: () => ({
    provider: 'codebuddy',
    setProvider: () => undefined,
    providerModels: { codebuddy: 'hy4std' },
    setStoredProviderModel: () => undefined,
    currentProviderEffort: undefined,
    currentProviderEffortOptions: [],
    currentProviderModel: 'hy4std',
    currentProviderModelOptions: [{ value: 'hy4std', label: 'Hy4' }],
    permissionMode: 'bypassPermissions',
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => undefined,
    availablePermissionModes: ['bypassPermissions'],
    selectPermissionMode: () => undefined,
    cyclePermissionMode: () => undefined,
    providerModelCatalog: {},
    providerModelsLoading: false,
    providerModelActions: {},
    selectProviderModel: async () => undefined,
    selectProviderEffort: async () => undefined,
    resolvePermissionModeForProvider: () => 'bypassPermissions',
    // The whole gate: capability here, anchor on the row.
    supportsMessageEditing: state.supportsMessageEditing,
    supportsSessionForking: false,
  }),
}));

vi.mock('@/modules/chat-session/hooks/useChatSessionState', () => ({
  useChatSessionState: () => {
    const messages = state.messages ?? VISIBLE_MESSAGES;
    return {
      chatMessages: messages,
      addMessage: () => undefined,
      markUserTurnUndelivered: () => undefined,
      restoreUserTurn: () => undefined,
      sessionActivity: null,
      isProcessing: false,
      canAbortSession: false,
      currentSessionId: SESSION_ID,
      setCurrentSessionId: () => undefined,
      isLoadingSessionMessages: false,
      isLoadingMoreMessages: false,
      hasMoreMessages: false,
      totalMessages: messages.length,
      isUserScrolledUp: false,
      setIsUserScrolledUp: () => undefined,
      tokenBudget: null,
      setTokenBudget: () => undefined,
      visibleMessages: messages,
      loadAllMessages: () => undefined,
      loadFullTranscript: async () => [],
      allMessagesLoaded: true,
      isLoadingAllMessages: false,
      loadAllJustFinished: false,
      createDiff: () => [],
      scrollContainerRef: { current: null },
      scrollContentRef: null,
      scrollToBottom: () => undefined,
      scrollToBottomAndReset: () => undefined,
      handleScroll: () => undefined,
      requestLatestMessages: async () => undefined,
    };
  },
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
    beginEditMessage: (message: ChatMessage) => {
      state.edits.push({ content: message.content ?? '', anchor: message.transcriptAnchorId });
    },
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

const installMatchMedia = (): void => {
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
  resetUserPreferences();
  resetChatDrafts();
  state.supportsMessageEditing = true;
  state.edits = [];
  state.messages = null;
});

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

/** The one transcript row carrying a piece of text. */
const rowFor = (container: HTMLElement, marker: string): HTMLElement | null =>
  [...container.querySelectorAll<HTMLElement>('.chat-message')].find((row) =>
    (row.textContent ?? '').includes(marker),
  ) ?? null;

const editButton = (row: HTMLElement | null) =>
  row?.querySelector('button[aria-label="Edit and resend"]') ?? null;

test('an anchored CodeBuddy user row draws Edit and resend; the assistant reply does not', () => {
  const { container } = renderInterface();

  const userRow = rowFor(container, 'first question');
  const assistantRow = rowFor(container, 'first answer');
  assert.ok(userRow);
  assert.ok(assistantRow);
  assert.ok(editButton(userRow), 'a user row with transcriptAnchorId must be editable');
  assert.equal(editButton(assistantRow), null, 'an edit is addressed from the prompt, never the answer');
});

test('pressing the control hands the server-stamped anchor to the composer', () => {
  const { container } = renderInterface();
  const button = editButton(rowFor(container, 'first question'));
  assert.ok(button);
  fireEvent.click(button);
  assert.deepEqual(state.edits, [{ content: 'first question', anchor: 'cb-row-u1' }]);
});

test('a user row without an anchor draws no control', () => {
  const { container } = renderInterface();
  assert.equal(editButton(rowFor(container, 'legacy question')), null);
});

/* ------------------------------------------------------------------ */
/* The interrupted-turn marker and its edit action                    */
/* ------------------------------------------------------------------ */

/**
 * THE CLAIM. A turn CodeBuddy aborted (a persisted `status:"incomplete"`
 * assistant row) must not render as an ordinary answer — its text is
 * "Interrupted by user", which claims the turn finished. It renders as an
 * interruption marker, and its "Edit and resend" action hands the composer the
 * user prompt the server resolved from the row's `parentId` chain, so the send
 * is a replacement (`chat.edit-send`) rather than a plain append.
 */
test('an interrupted assistant row is a marker, not an answer, and edits the prior prompt', () => {
  state.messages = [INTERRUPTED_MARKER_ROW];
  const { container } = renderInterface();

  const marker = container.querySelector<HTMLElement>('[data-interrupted-turn="true"]');
  assert.ok(marker, 'the row is drawn as an interruption marker');
  assert.match(
    marker.textContent ?? '',
    /This turn was interrupted/,
    'the marker says what happened',
  );
  assert.ok(
    !(marker.textContent ?? '').includes('Interrupted by user'),
    'the abort sentence is not painted as the assistant answer',
  );

  const button = marker.querySelector<HTMLButtonElement>('button[aria-label="Edit and resend"]');
  assert.ok(button, 'the marker offers "edit the previous message and resend"');

  fireEvent.click(button);
  assert.deepEqual(
    state.edits,
    [{ content: 'first question', anchor: 'cb-row-u1' }],
    'the composer receives the server-resolved prompt and its anchor',
  );
});

test('the interrupted marker sends chat.edit-send with the resolved anchor', async () => {
  const frames: Array<Record<string, unknown>> = [];
  const composer = await mountRealComposer((frame) => frames.push(frame));

  await act(async () => {
    composer.result.current.beginEditMessage({
      type: 'user',
      content: 'first question',
      timestamp: '2026-08-23T10:00:04.000Z',
      transcriptAnchorId: 'cb-row-u1',
    } as unknown as ChatMessage);
  });
  assert.equal(composer.result.current.editingAnchorId, 'cb-row-u1');

  await act(async () => {
    await composer.result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });
  await waitFor(() => assert.equal(frames.length, 1));

  assert.equal(frames[0].type, 'chat.edit-send', 'an interrupted turn is replaced, never appended');
  assert.equal(frames[0].anchorId, 'cb-row-u1', 'the user prompt the marker resolved is what gets replaced');
});

test('supportsMessageEditing:false hides the control even on an anchored user row', () => {
  state.supportsMessageEditing = false;
  const { container } = renderInterface();
  assert.equal(editButton(rowFor(container, 'first question')), null);
});

/* ------------------------------------------------------------------ */
/* Abort reconciliation: the refresh that restores the anchor         */
/* ------------------------------------------------------------------ */

/**
 * THE CLAIM. An aborted run ends with `complete` like any other, but only a
 * successful/failed run used to reconcile the transcript. After an abort the
 * prompt the user sent was still this client's optimistic `local_…` row — no
 * `transcriptAnchorId` — so the next pencil press on it silently degraded to
 * `chat.send` and appended a second turn instead of replacing the interrupted
 * one. The abort's `complete` must request the latest history exactly once,
 * which replaces the optimistic row with the persisted one (and its anchor).
 *
 * A plain send after the abort is NOT a replacement and must stay one: both the
 * interrupted prompt and the interrupted assistant row are retained.
 */

/** The still-optimistic prompt: the shape on screen between send and abort. */
const OPTIMISTIC_USER_ROW = {
  type: 'user',
  content: 'first question',
  timestamp: '2026-08-23T10:00:00.000Z',
  id: 'local_cb_1',
} as unknown as ChatMessage;

/** The interrupted answer the server keeps after the abort. */
const INTERRUPTED_ASSISTANT_ROW = {
  type: 'assistant',
  content: 'Interrupted by user',
  timestamp: '2026-08-23T10:00:01.000Z',
  id: 'cb-row-a1',
} as unknown as ChatMessage;

/** What the refresh brings back: the same prompt, now stamped by the server. */
const PERSISTED_USER_ROW = {
  type: 'user',
  content: 'first question',
  timestamp: '2026-08-23T10:00:00.000Z',
  id: 'cb-row-u1',
  transcriptAnchorId: 'cb-row-u1',
} as unknown as ChatMessage;

const completeEvent = (overrides: Record<string, unknown>): ServerEvent => ({
  kind: 'complete',
  sessionId: SESSION_ID,
  timestamp: '2026-08-23T10:00:05.000Z',
  ...overrides,
} as unknown as ServerEvent);

type RefreshRequest = { sessionId: string; allowNetwork: boolean | undefined };

/**
 * Mounts the REAL realtime handler beside the shipped ChatInterface, with the
 * transcript served by the same doubled session state the affordance cases use.
 * `requestLatestMessages` is the seam: the double records the call and then
 * hands back the persisted transcript, so the reading is "after the refresh
 * the row is anchored" against the production handler, not a copy of it.
 */
async function mountAbortProbe(options: {
  messages: ChatMessage[];
  refreshedMessages: ChatMessage[];
  selectedSession?: ProjectSession;
  isActive?: boolean;
  onRunFailure?: (failure: { terminal: boolean }) => void;
}) {
  const actualHandlers = await vi.importActual<
    typeof ChatSessionModule
  >('@/modules/chat-session/hooks/useChatRealtimeHandlers');

  const requests: RefreshRequest[] = [];
  let listener: ((event: ServerEvent) => void) | null = null;
  let rerenderProbe: (() => void) | null = null;

  // The complete event settles the stream row; nothing else is appended.
  const store = {
    appendRealtime: () => undefined,
    finalizeStreaming: () => undefined,
  } as unknown as ChatSessionModule.SessionStore;

  state.messages = options.messages;

  const Probe = () => {
    const [, force] = React.useReducer((value: number) => value + 1, 0);
    // The probe is a test seam: it hands the test a way to re-render after the
    // persisted transcript replaces the optimistic rows. Publishing it from an
    // effect keeps the assignment out of render (reassigning a binding owned by
    // the enclosing scope during render is a side effect the lint rule refuses).
    // `requestLatestMessages` runs after mount, so the seam is always set first.
    React.useEffect(() => {
      rerenderProbe = () => force();
      return () => { rerenderProbe = null; };
    }, []);

    actualHandlers.useChatRealtimeHandlers({
      isActive: options.isActive ?? true,
      subscribe: (fn) => {
        listener = fn;
        return () => { listener = null; };
      },
      provider: 'codebuddy',
      selectedSession: options.selectedSession ?? SESSION,
      currentSessionId: SESSION_ID,
      setLiveFrame: () => undefined,
      pendingPermissionRequests: [],
      setPendingPermissionRequests: () => undefined,
      streamTimerRef: { current: null },
      accumulatedStreamRef: { current: '' },
      lastSeqRef: { current: new Map() },
      statusCheckSentAtRef: { current: new Map() },
      onRunFailure: options.onRunFailure,
      requestLatestMessages: async (sessionId, allowNetwork) => {
        requests.push({ sessionId, allowNetwork });
        // What the real refresh does: the persisted transcript replaces the
        // optimistic rows, bringing the server-stamped anchor with it.
        state.messages = options.refreshedMessages;
        rerenderProbe?.();
      },
      sessionStore: store,
    });

    return (
      <ChatInterface
        isActive
        selectedProject={PROJECT}
        selectedSession={SESSION}
        ws={null}
        sendMessage={() => undefined}
      />
    );
  };

  const view = render(<Probe />);
  const dispatch = (event: ServerEvent) => {
    act(() => { listener?.(event); });
  };

  return { ...view, requests, dispatch };
}

/** The shipped composer, so the frame is the one production really emits. */
async function mountRealComposer(
  sendMessage: (frame: Record<string, unknown>) => void,
  initialSession: ProjectSession = SESSION,
) {
  const { useChatComposerState } = await vi.importActual<
    typeof ChatComposerModule
  >('@/modules/chat-composer/hooks/useChatComposerState');

  return renderHook(
    ({ selectedSession }: { selectedSession: ProjectSession }) => useChatComposerState({
      selectedProject: PROJECT,
      selectedSession,
      currentSessionId: selectedSession.id,
      provider: 'codebuddy',
      permissionMode: 'bypassPermissions',
      cyclePermissionMode: () => undefined,
      resolvePermissionModeForProvider: () => 'bypassPermissions',
      currentProviderModel: 'hy4std',
      currentProviderEffort: '',
      isLoading: false,
      canAbortSession: false,
      sendMessage: (message) => sendMessage(message as Record<string, unknown>),
      scrollToBottom: () => undefined,
      addMessage: () => undefined,
      setIsUserScrolledUp: () => undefined,
      setPendingPermissionRequests: () => undefined,
      subscribe: () => () => undefined,
    }),
    { initialProps: { selectedSession: initialSession } },
  );
}

test('an aborted complete refreshes the viewed transcript exactly once and restores the anchor', async () => {
  const { container, requests, dispatch } = await mountAbortProbe({
    messages: [OPTIMISTIC_USER_ROW, INTERRUPTED_ASSISTANT_ROW],
    refreshedMessages: [PERSISTED_USER_ROW, INTERRUPTED_ASSISTANT_ROW],
  });

  assert.equal(
    editButton(rowFor(container, 'first question')),
    null,
    'an optimistic row carries no server anchor, so there is nothing to edit yet',
  );

  dispatch(completeEvent({
    aborted: true,
    success: false,
    content: 'Interrupted by user',
  }));

  assert.deepEqual(
    requests,
    [{ sessionId: SESSION_ID, allowNetwork: true }],
    'the aborted complete refreshes the viewed transcript exactly once',
  );

  const persistedRow = rowFor(container, 'first question');
  assert.ok(persistedRow);
  assert.ok(editButton(persistedRow), 'after the refresh the persisted row must be editable');
  assert.equal(
    state.messages?.[0]?.transcriptAnchorId,
    'cb-row-u1',
    'the refreshed row is the server-stamped one',
  );
  assert.ok(
    rowFor(container, 'Interrupted by user'),
    'the interrupted assistant row is not dropped by the refresh',
  );

  fireEvent.click(editButton(persistedRow)!);
  assert.deepEqual(state.edits, [{ content: 'first question', anchor: 'cb-row-u1' }]);
});

test('the refreshed anchor sends chat.edit-send with the persisted row id', async () => {
  const { requests, dispatch } = await mountAbortProbe({
    messages: [OPTIMISTIC_USER_ROW, INTERRUPTED_ASSISTANT_ROW],
    refreshedMessages: [PERSISTED_USER_ROW, INTERRUPTED_ASSISTANT_ROW],
  });
  dispatch(completeEvent({ aborted: true, success: false, content: 'Interrupted by user' }));
  assert.equal(requests.length, 1);

  const frames: Array<Record<string, unknown>> = [];
  const composer = await mountRealComposer((frame) => frames.push(frame));

  await act(async () => {
    composer.result.current.beginEditMessage(PERSISTED_USER_ROW);
  });
  assert.equal(
    composer.result.current.editingAnchorId,
    'cb-row-u1',
    'the anchor read off the refreshed row is the address an edit is sent to',
  );

  await act(async () => {
    await composer.result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });
  await waitFor(() => assert.equal(frames.length, 1));

  assert.equal(frames[0].type, 'chat.edit-send', 'an addressed edit is never a plain send');
  assert.equal(frames[0].anchorId, 'cb-row-u1', 'the persisted user row is what gets replaced');
});

test('an abort followed by an ordinary send stays chat.send and keeps both turns', async () => {
  const { container, requests, dispatch } = await mountAbortProbe({
    messages: [OPTIMISTIC_USER_ROW, INTERRUPTED_ASSISTANT_ROW],
    refreshedMessages: [PERSISTED_USER_ROW, INTERRUPTED_ASSISTANT_ROW],
  });
  dispatch(completeEvent({ aborted: true, success: false, content: 'Interrupted by user' }));
  assert.equal(requests.length, 1);

  const frames: Array<Record<string, unknown>> = [];
  const composer = await mountRealComposer((frame) => frames.push(frame));

  await act(async () => {
    composer.result.current.setInput('second question');
  });
  assert.equal(
    composer.result.current.editingAnchorId,
    null,
    'typing a new message does not enter the replacement state',
  );

  await act(async () => {
    await composer.result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });
  await waitFor(() => assert.equal(frames.length, 1));

  assert.equal(frames[0].type, 'chat.send', 'a fresh prompt after an abort appends, never replaces');
  assert.equal(frames[0].anchorId, undefined, 'a plain send carries no replacement anchor');
  const options = (frames[0].options ?? {}) as Record<string, unknown>;
  assert.equal(
    'replacesAnchorId' in options,
    false,
    'the optimistic row must not be tagged as a replacement',
  );
  assert.equal(
    frames.some((frame) => frame.type === 'chat.edit-send'),
    false,
    'the abort must not turn a plain send into a truncated transcript',
  );

  assert.ok(rowFor(container, 'first question'), 'the interrupted user turn is retained');
  assert.ok(rowFor(container, 'Interrupted by user'), 'the interrupted assistant turn is retained');
});

test('a non-aborted successful complete still refreshes once', async () => {
  const { requests, dispatch } = await mountAbortProbe({
    messages: VISIBLE_MESSAGES,
    refreshedMessages: VISIBLE_MESSAGES,
  });

  dispatch(completeEvent({ success: true }));

  assert.deepEqual(
    requests,
    [{ sessionId: SESSION_ID, allowNetwork: true }],
    'the successful run refreshes the viewed transcript once — no duplicate request',
  );
});

test('a non-aborted failed complete still refreshes once and reports the failure', async () => {
  const failures: Array<{ terminal: boolean }> = [];
  const { requests, dispatch } = await mountAbortProbe({
    messages: VISIBLE_MESSAGES,
    refreshedMessages: VISIBLE_MESSAGES,
    onRunFailure: (failure) => failures.push(failure),
  });

  dispatch(completeEvent({ success: false, content: 'provider exited 1' }));

  assert.deepEqual(
    requests,
    [{ sessionId: SESSION_ID, allowNetwork: true }],
    'the failed run refreshes the viewed transcript once — no duplicate request',
  );
  assert.equal(failures.length, 1, 'and still states the failure on the optimistic row');
  assert.equal(failures[0].terminal, true);
});

test('an aborted complete for a session that is not on screen does not refresh', async () => {
  const { requests, dispatch } = await mountAbortProbe({
    messages: VISIBLE_MESSAGES,
    refreshedMessages: VISIBLE_MESSAGES,
    selectedSession: { id: 'session-other' } as ProjectSession,
  });

  dispatch(completeEvent({ aborted: true, success: false }));

  assert.deepEqual(requests, [], 'only the viewed conversation is reconciled on abort');
});

/* ------------------------------------------------------------------ */
/* The as-new fallback's send gate                                    */
/* ------------------------------------------------------------------ */

/**
 * THE CLAIM. When the fallback has loaded a sent message back into the box,
 * `editAsNewSource` is set and only the banner's own confirm may send. Every
 * other route into the send path — Enter, the composer form, the dock send, a
 * dictation commit — must not emit a frame while the banner is up; otherwise a
 * person pressing send in the belief that the turn will be replaced gets an
 * append, which is the second half of the 2026-12-13 incident.
 */

/** A sent prompt as the fallback sees it: text only, no anchor required. */
const AS_NEW_SOURCE_MESSAGE = {
  type: 'user',
  content: 'first question',
  timestamp: '2026-08-23T10:00:00.000Z',
} as unknown as ChatMessage;

test('with editAsNewSource set, an ordinary submit sends nothing and keeps the banner', async () => {
  const frames: Array<Record<string, unknown>> = [];
  const composer = await mountRealComposer((frame) => frames.push(frame));

  await act(async () => {
    composer.result.current.beginEditAsNewMessage(AS_NEW_SOURCE_MESSAGE);
  });
  assert.deepEqual(composer.result.current.editAsNewSource, { content: 'first question' });

  // `handleSubmit` is the one funnel for Enter, the composer form and the dock
  // send; the realtime/`submitComposer` path reaches the same function.
  await act(async () => {
    await composer.result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });

  assert.equal(frames.length, 0, 'an unconfirmed submit must not append a new turn');
  assert.deepEqual(
    composer.result.current.editAsNewSource,
    { content: 'first question' },
    'the banner stays up, so the explicit confirmation is still available',
  );
  assert.equal(
    composer.result.current.input,
    'first question',
    'the box keeps the text the banner describes',
  );
});

test('the banner confirm sends exactly one chat.send and retires the banner', async () => {
  const frames: Array<Record<string, unknown>> = [];
  const composer = await mountRealComposer((frame) => frames.push(frame));

  await act(async () => {
    composer.result.current.beginEditAsNewMessage(AS_NEW_SOURCE_MESSAGE);
  });

  await act(async () => {
    composer.result.current.submitComposerMessage();
  });
  await waitFor(() => assert.equal(frames.length, 1, 'the confirmed copy went out exactly once'));

  assert.equal(frames[0].type, 'chat.send');
  assert.equal(frames[0].anchorId, undefined, 'the as-new path never declares a replacement');
  assert.equal(composer.result.current.editAsNewSource, null, 'the banner retires with the send');
});

test('cancelling the fallback retires the banner and sends nothing', async () => {
  const frames: Array<Record<string, unknown>> = [];
  const composer = await mountRealComposer((frame) => frames.push(frame));

  await act(async () => {
    composer.result.current.beginEditAsNewMessage(AS_NEW_SOURCE_MESSAGE);
  });
  await act(async () => {
    composer.result.current.cancelEditAsNewMessage();
  });

  assert.equal(composer.result.current.editAsNewSource, null);
  assert.equal(composer.result.current.input, '');
  assert.equal(frames.length, 0);
});

test('starting a true edit retires the as-new posture', async () => {
  const composer = await mountRealComposer(() => undefined);

  await act(async () => {
    composer.result.current.beginEditAsNewMessage(AS_NEW_SOURCE_MESSAGE);
  });
  assert.ok(composer.result.current.editAsNewSource);

  await act(async () => {
    composer.result.current.beginEditMessage({
      ...AS_NEW_SOURCE_MESSAGE,
      transcriptAnchorId: 'cb-row-u1',
    } as ChatMessage);
  });

  assert.equal(composer.result.current.editAsNewSource, null, 'the two postures are mutually exclusive');
  assert.equal(composer.result.current.editingAnchorId, 'cb-row-u1');
});

test('switching sessions retires the as-new posture instead of carrying it along', async () => {
  const composer = await mountRealComposer(() => undefined, SESSION);

  await act(async () => {
    composer.result.current.beginEditAsNewMessage(AS_NEW_SOURCE_MESSAGE);
  });
  assert.ok(composer.result.current.editAsNewSource);

  composer.rerender({ selectedSession: { id: 'session-other' } as ProjectSession });

  assert.equal(
    composer.result.current.editAsNewSource,
    null,
    'the banner describes one conversation and must not follow the person to another',
  );
});
