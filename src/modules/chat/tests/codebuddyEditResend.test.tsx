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

import { fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { beforeEach, test, vi } from 'vitest';

import ChatInterface from '@/modules/chat/ChatInterface';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { ChatMessage, Project, ProjectSession } from '@/shared/types';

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

const VISIBLE_MESSAGES = [USER_ROW, ASSISTANT_ROW, UNANCHORED_USER_ROW];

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
      visibleMessageCount: messages.length,
      visibleMessages: messages,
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

test('supportsMessageEditing:false hides the control even on an anchored user row', () => {
  state.supportsMessageEditing = false;
  const { container } = renderInterface();
  assert.equal(editButton(rowFor(container, 'first question')), null);
});
