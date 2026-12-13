/**
 * agy edit-and-resend, every user row is an anchor.
 *
 * THE CLAIM. Phase 2 has the server stamp `transcriptAnchorId` on every typed
 * `USER_INPUT` row, so agy's edit affordance must be the true rewind control on
 * EVERY typed prompt — not only the first one Phase 1 detached. A row that is
 * not addressable (an inbound SYSTEM_MESSAGE still draws a user bubble, and a
 * transcript read before the provider stamped ids carries no anchor) keeps the
 * explicit "Edit as new message" fallback instead. A row never borrows the
 * other control: an anchored row must not also offer as-new, and an unanchored
 * row must not be handed to the rewind path. Assistant rows are never editable.
 *
 * WHAT IS REAL. The shipped `ChatInterface`, `ChatMessagesPane` and
 * `MessageComponent` render; only their data sources are doubled the same way
 * the sibling ChatInterface cases do it. The composer double records which
 * entry point a press chose, so the reading distinguishes the two paths rather
 * than merely finding a pencil.
 *
 * The failure half of the same criterion — a refused `chat.edit-send` keeps the
 * draft and the anchor, and a retry stays `chat.edit-send` — lives one door over
 * in `editAsNewFallbackWire.test.tsx`, where the real composer and the real
 * delivery machine are wired.
 *
 * Run: npx vitest run src/modules/chat/tests/agyEditAndResend.test.tsx
 */

import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { beforeEach, test, vi } from 'vitest';

import ChatInterface from '@/modules/chat/ChatInterface';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { ChatMessage, Project, ProjectSession } from '@/shared/types';

const SESSION_ID = 'session-agy-edit-resend';

const PROJECT: Project = {
  projectId: 'project-agy-edit',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

const SESSION: ProjectSession = { id: SESSION_ID };

const state = vi.hoisted(() => ({
  supportsMessageEditing: true,
  rewindEdits: [] as Array<{ content: string; anchor: string | undefined }>,
  editAsNew: [] as Array<{ content: string }>,
  messages: null as null | ChatMessage[],
}));

/** The first typed prompt; for agy its row id is the anchor (`agy-user-0`). */
const FIRST_PROMPT = {
  type: 'user',
  content: 'first question',
  timestamp: '2026-08-23T10:00:00.000Z',
  transcriptAnchorId: 'agy-user-0',
} as unknown as ChatMessage;

const FIRST_ANSWER = {
  type: 'assistant',
  content: 'first answer',
  timestamp: '2026-08-23T10:00:01.000Z',
} as unknown as ChatMessage;

/**
 * The second typed prompt. Phase 2 generalises the anchor here too: T2 could
 * only edit the first prompt, and this row is the one that used to fall back.
 */
const SECOND_PROMPT = {
  type: 'user',
  content: 'second question',
  timestamp: '2026-08-23T10:00:02.000Z',
  transcriptAnchorId: 'agy-user-2',
} as unknown as ChatMessage;

const SECOND_ANSWER = {
  type: 'assistant',
  content: 'second answer',
  timestamp: '2026-08-23T10:00:03.000Z',
} as unknown as ChatMessage;

/**
 * A user bubble with no server-stamped anchor. In an agy transcript this is the
 * inbound SYSTEM_MESSAGE row, which draws as a user row but is not typing; the
 * fallback (not the rewind control) is the only correct affordance.
 */
const UNANCHORED_PROMPT = {
  type: 'user',
  content: 'inbound question',
  timestamp: '2026-08-23T10:00:04.000Z',
} as unknown as ChatMessage;

const VISIBLE_MESSAGES = [
  FIRST_PROMPT,
  FIRST_ANSWER,
  SECOND_PROMPT,
  SECOND_ANSWER,
  UNANCHORED_PROMPT,
];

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

vi.mock('@/modules/chat-session/hooks/useSessionStore', () => ({ useSessionStore: () => ({}) }));
vi.mock('@/modules/chat-session/hooks/useChatRealtimeHandlers', () => ({ useChatRealtimeHandlers: () => undefined }));
vi.mock('@/modules/chat-composer/composer/useScheduledMessages', () => ({
  useScheduledMessages: () => ({ scheduledMessages: [], schedule: async () => null, cancel: () => undefined }),
}));
vi.mock('@/shared/hooks/useProviderCapabilities', () => ({
  useResidentProviders: () => new Set<string>(),
  useProviderLifecycleDefaults: () => ({}),
}));
vi.mock('@/shared/settings/selectedProvider', () => ({ readSelectedProvider: () => 'agy' }));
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
    provider: 'agy',
    setProvider: () => undefined,
    providerModels: { agy: 'v4.1flash' },
    setStoredProviderModel: () => undefined,
    currentProviderEffort: undefined,
    currentProviderEffortOptions: [],
    currentProviderModel: 'v4.1flash',
    currentProviderModelOptions: [{ value: 'v4.1flash', label: 'v4.1flash' }],
    permissionMode: 'acceptEdits',
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => undefined,
    availablePermissionModes: ['acceptEdits'],
    selectPermissionMode: () => undefined,
    cyclePermissionMode: () => undefined,
    providerModelCatalog: {},
    providerModelsLoading: false,
    providerModelActions: {},
    selectProviderModel: async () => undefined,
    selectProviderEffort: async () => undefined,
    resolvePermissionModeForProvider: () => 'acceptEdits',
    // Phase 2 flips agy's editing on; the per-row anchor is the other half.
    supportsMessageEditing: state.supportsMessageEditing,
    providerCapabilitiesLoaded: true,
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
      state.rewindEdits.push({ content: message.content ?? '', anchor: message.transcriptAnchorId });
    },
    cancelEditMessage: () => undefined,
    editAsNewSource: null,
    beginEditAsNewMessage: (message: ChatMessage) => {
      state.editAsNew.push({ content: message.content ?? '' });
    },
    cancelEditAsNewMessage: () => undefined,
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
  state.supportsMessageEditing = true;
  state.rewindEdits = [];
  state.editAsNew = [];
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

const rewindButton = (row: HTMLElement | null) =>
  row?.querySelector('button[aria-label="Edit and resend"]') ?? null;

const asNewButton = (row: HTMLElement | null) =>
  row?.querySelector('button[aria-label="Edit as new message"]') ?? null;

test('every anchored agy prompt draws Edit and resend and never the as-new fallback', () => {
  const { container } = renderInterface();

  const first = rowFor(container, 'first question');
  const second = rowFor(container, 'second question');
  assert.ok(first);
  assert.ok(second);

  // Phase 2: the SECOND prompt is addressable too — the whole point of the
  // fork/projection work. T2's build offered only the first.
  assert.ok(rewindButton(first), 'the first prompt is a rewind anchor');
  assert.ok(rewindButton(second), 'a later prompt is a rewind anchor after Phase 2');
  assert.equal(asNewButton(first), null, 'an anchored row must not also offer as-new');
  assert.equal(asNewButton(second), null, 'an anchored row must not also offer as-new');
});

test('an unanchored user row keeps only Edit as new message', () => {
  const { container } = renderInterface();
  const inbound = rowFor(container, 'inbound question');
  assert.ok(inbound);

  assert.ok(asNewButton(inbound), 'a row with no anchor gets the explicit fallback');
  assert.equal(rewindButton(inbound), null, 'the rewind control needs a server-stamped anchor');
});

test('assistant rows are never edit targets', () => {
  const { container } = renderInterface();
  for (const marker of ['first answer', 'second answer']) {
    const row = rowFor(container, marker);
    assert.ok(row);
    assert.equal(rewindButton(row), null, `${marker} is an answer, not a prompt`);
    assert.equal(asNewButton(row), null, `${marker} is an answer, not a prompt`);
  }
});

test('pressing a later prompt hands its own anchor to the rewind path, not the fallback', () => {
  const { container } = renderInterface();
  const button = rewindButton(rowFor(container, 'second question'));
  assert.ok(button);
  fireEvent.click(button);

  assert.deepEqual(state.rewindEdits, [{ content: 'second question', anchor: 'agy-user-2' }]);
  assert.deepEqual(state.editAsNew, [], 'the anchored path never falls through to as-new');
});

test('pressing an unanchored row hands it to the as-new path, not the rewind path', () => {
  const { container } = renderInterface();
  const button = asNewButton(rowFor(container, 'inbound question'));
  assert.ok(button);
  fireEvent.click(button);

  assert.deepEqual(state.editAsNew, [{ content: 'inbound question' }]);
  assert.deepEqual(state.rewindEdits, [], 'the fallback never enters the rewind state');
});

test('a refused replacement is drawn as a readable error row, not a successful truncation', () => {
  // The shipped realtime handler appends exactly this row shape when the
  // gateway refuses `chat.edit-send` (protocol_error → kind 'error' with the
  // stable code). The criterion reads it as the visible half of the failure.
  state.messages = [
    FIRST_PROMPT,
    {
      type: 'error',
      content: 'agy cannot fork this message',
      errorCode: 'EDIT_NOT_SUPPORTED',
      timestamp: '2026-08-23T10:00:01.000Z',
    } as unknown as ChatMessage,
  ];
  const { container } = renderInterface();
  const row = rowFor(container, 'agy cannot fork this message');
  assert.ok(row, 'the refusal text must be on screen');
  assert.match(
    row!.textContent ?? '',
    /EDIT_NOT_SUPPORTED/,
    'the row must disclose the stable failure code',
  );
});
