/**
 * The no-rewind fallback, the affordance.
 *
 * THE CLAIM. A user bubble with no server-stamped `transcriptAnchorId` gets an
 * explicit "Edit as new message" control. The control carries the same text
 * back to the composer; it never claims a rewind. A row that DOES carry an
 * anchor keeps the existing "Edit and resend" control and never grows the
 * fallback — the two are mutually exclusive per row, which is what lets agy
 * (only its first prompt is addressable) draw the rewind pencil on row one and
 * the as-new pencil on every later row.
 *
 * WHAT IS REAL. The shipped `ChatInterface`, `ChatMessagesPane` and
 * `MessageComponent` are rendered; only their data sources are doubled, the
 * same way `codebuddyEditResend.test.tsx` does it. The composer double records
 * `beginEditAsNewMessage`, so the reading is "the button exists and pressing it
 * hands the row's text to the composer".
 *
 * THE WIRE IS PINNED NEXT DOOR. `editAsNewFallbackWire.test.tsx` drives the real
 * composer hook and asserts the frame is `chat.send` with no `anchorId` — the
 * negative control for ever wiring this affordance to the edit-send path.
 *
 * Run: npx vitest run src/modules/chat/tests/editAsNewFallback.test.tsx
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

const SESSION_ID = 'session-agy-edit-as-new';

const PROJECT: Project = {
  projectId: 'project-agy',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

const SESSION: ProjectSession = { id: SESSION_ID };

const state = vi.hoisted(() => ({
  supportsMessageEditing: false,
  /** The matrix has answered for this provider; a false before that is "unknown". */
  providerCapabilitiesLoaded: true,
  provider: 'agy',
  editAsNew: [] as Array<{ content: string }>,
  rewindEdits: [] as Array<{ content: string; anchor: string | undefined }>,
}));

/** A historical user row from a provider that never stamped transcript anchors. */
const USER_ROW = {
  type: 'user',
  content: 'first question',
  timestamp: '2026-08-23T10:00:00.000Z',
} as unknown as ChatMessage;

const ASSISTANT_ROW = {
  type: 'assistant',
  content: 'first answer',
  timestamp: '2026-08-23T10:00:03.000Z',
} as unknown as ChatMessage;

/** A row from a rewind-capable provider, carrying the server-stamped anchor. */
const ANCHORED_USER_ROW = {
  type: 'user',
  content: 'anchored question',
  timestamp: '2026-08-23T10:00:04.000Z',
  transcriptAnchorId: 'cb-row-u1',
} as unknown as ChatMessage;

const VISIBLE_MESSAGES = [USER_ROW, ASSISTANT_ROW, ANCHORED_USER_ROW];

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
vi.mock('@/shared/settings/selectedProvider', () => ({ readSelectedProvider: () => state.provider }));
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
    provider: state.provider,
    setProvider: () => undefined,
    providerModels: { [state.provider]: 'v4.1flash' },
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
    supportsMessageEditing: state.supportsMessageEditing,
    providerCapabilitiesLoaded: state.providerCapabilitiesLoaded,
    supportsSessionForking: false,
  }),
}));

vi.mock('@/modules/chat-session/hooks/useChatSessionState', () => ({
  useChatSessionState: () => {
    const messages = VISIBLE_MESSAGES;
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
    submitComposerMessage: () => undefined,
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
  state.supportsMessageEditing = false;
  state.providerCapabilitiesLoaded = true;
  state.provider = 'agy';
  state.editAsNew = [];
  state.rewindEdits = [];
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

const editAsNewButton = (row: HTMLElement | null) =>
  row?.querySelector('button[aria-label="Edit as new message"]') ?? null;

const rewindButton = (row: HTMLElement | null) =>
  row?.querySelector('button[aria-label="Edit and resend"]') ?? null;

test('a no-rewind provider draws Edit as new message on a historical user row', () => {
  const { container } = renderInterface();

  const userRow = rowFor(container, 'first question');
  const assistantRow = rowFor(container, 'first answer');
  assert.ok(userRow);
  assert.ok(assistantRow);
  assert.ok(editAsNewButton(userRow), 'the fallback must be offered on the prompt');
  assert.equal(editAsNewButton(assistantRow), null, 'an edit is addressed from the prompt, never the answer');
  assert.equal(
    rewindButton(userRow),
    null,
    'a provider with no rewind must not be drawn a true edit control',
  );
});

test('pressing the fallback hands the row text to beginEditAsNewMessage', () => {
  const { container } = renderInterface();
  const button = editAsNewButton(rowFor(container, 'first question'));
  assert.ok(button);
  fireEvent.click(button);
  assert.deepEqual(state.editAsNew, [{ content: 'first question' }]);
  assert.deepEqual(state.rewindEdits, [], 'the fallback is not the rewind path');
});

test('the fallback waits for the capability answer; an unanswered false draws nothing', () => {
  state.providerCapabilitiesLoaded = false;
  const { container } = renderInterface();
  assert.equal(editAsNewButton(rowFor(container, 'first question')), null);
});

test('a provider that can edit per row draws exactly one control on each row', () => {
  state.supportsMessageEditing = true;
  state.provider = 'codebuddy';
  const { container } = renderInterface();

  const anchoredRow = rowFor(container, 'anchored question');
  assert.ok(anchoredRow);
  assert.ok(rewindButton(anchoredRow), 'the true rewind control still works');
  assert.equal(editAsNewButton(anchoredRow), null, 'an editable row must not also show the fallback');

  // The row has no anchor, so this provider cannot replace it — but the same
  // text can still come back as a new message. That is agy's shape too: first
  // prompt editable, later prompts fall back.
  const unanchoredRow = rowFor(container, 'first question');
  assert.ok(
    editAsNewButton(unanchoredRow),
    'a row with no anchor keeps the explicit as-new fallback',
  );
  assert.equal(rewindButton(unanchoredRow), null, 'the true edit control needs an anchor');

  const assistantRow = rowFor(container, 'first answer');
  assert.equal(editAsNewButton(assistantRow), null, 'an edit is addressed from the prompt, never the answer');
});
