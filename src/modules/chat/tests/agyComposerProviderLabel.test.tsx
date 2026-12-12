/**
 * The composer names the session's assistant — including Antigravity (agy).
 *
 * THE CLAIM, IN ONE SENTENCE. The composer's permission heading and its input
 * placeholder read the provider's own name from `PROVIDER_DESCRIPTORS`, so an
 * agy session says Antigravity while Claude, Cursor, Codex and OpenCode keep
 * their labels, and the view carries no provider-name branch.
 *
 * WHY THESE TWO READINGS. The composer surfaces the assistant in exactly two
 * places: the permission menu's heading ("How should {{provider}} actions be
 * approved?") and the textarea's placeholder ("… or ask {{provider}} anything").
 * agy used to fall through the old `provider === 'cursor' | 'codex' | 'opencode'`
 * chain to Claude, so both surfaces lied about the assistant. Reading the
 * rendered markup (not the source) is the point: the descriptor must reach the
 * screen.
 *
 * THE FALSE FORM IS READ, NOT ASSUMED. The source arm pins the mechanism: no
 * strict-equality branch against a provider name may return to the view, which
 * is what made a descriptor-less provider silently fall back to Claude.
 *
 * Run: npx vitest run src/modules/chat/tests/agyComposerProviderLabel.test.tsx
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cleanup, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import ChatInterface from '@/modules/chat/ChatInterface';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { LLMProvider, Project, ProjectSession } from '@/shared/types';

const SESSION_ID = 'session-composer-provider-label';

const PROJECT: Project = {
  projectId: 'project-composer-provider-label',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

const SESSION: ProjectSession = { id: SESSION_ID };

/** The assistant the doubled provider-state hook reports. */
const state = vi.hoisted(() => ({
  provider: 'agy' as LLMProvider,
}));

/* ─── Module doubles: nothing here is the thing under test ───────────────── */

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
  readSelectedProvider: () => state.provider,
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

// The provider identity is the one answer this criterion varies; every other
// answer is the one the other `ChatInterface` cases hand their hooks.
vi.mock('@/modules/chat-session/hooks/useChatProviderState', () => ({
  useChatProviderState: () => ({
    provider: state.provider,
    setProvider: () => undefined,
    providerModels: {},
    setStoredProviderModel: () => undefined,
    currentProviderEffort: 'medium',
    currentProviderEffortOptions: [],
    currentProviderModel: '',
    currentProviderModelProviderId: null,
    currentProviderModelOptions: [],
    permissionMode: 'default',
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => undefined,
    availablePermissionModes: ['default'],
    selectPermissionMode: () => undefined,
    cyclePermissionMode: () => undefined,
    providerModelCatalog: {},
    providerModelsLoading: false,
    providerModelActions: {},
    selectProviderModel: async () => undefined,
    selectProviderEffort: async () => undefined,
    resolvePermissionModeForProvider: () => 'default',
    supportsMessageEditing: true,
    supportsSessionForking: true,
  }),
}));

vi.mock('@/modules/chat-session/hooks/useChatSessionState', () => ({
  useChatSessionState: () => ({
    chatMessages: [],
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
  state.provider = 'agy';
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

/** The composer's two assistant readings, straight off the mounted markup. */
const composerLabels = (): { heading: string; placeholder: string } => {
  const textarea = document.querySelector<HTMLTextAreaElement>('textarea');
  assert.ok(textarea, 'premise: the composer must draw its textarea');
  const placeholder = textarea.getAttribute('placeholder') ?? '';
  const heading = screen
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? '')
    .find((label) => label.startsWith('How should ')) ?? '';
  return { heading, placeholder };
};

/* ─── The readings ───────────────────────────────────────────────────────── */

test('(a) an agy session reads Antigravity in the composer heading and placeholder', () => {
  state.provider = 'agy';
  const view = renderInterface();
  const { heading, placeholder } = composerLabels();

  assert.match(
    heading,
    /\bAntigravity\b/,
    'the permission heading must name the session assistant, not Claude',
  );
  assert.match(
    placeholder,
    /\bAntigravity\b/,
    'the input placeholder must name the session assistant, not Claude',
  );

  view.unmount();
});

test('(b) claude still reads Claude', () => {
  state.provider = 'claude';
  const view = renderInterface();
  const { heading, placeholder } = composerLabels();

  assert.match(heading, /\bClaude\b/, 'claude keeps its own label in the heading');
  assert.match(placeholder, /\bClaude\b/, 'claude keeps its own label in the placeholder');
  assert.doesNotMatch(heading, /Antigravity/, 'the agy label must not leak onto claude');

  view.unmount();
});

test('(c) every selectable provider reads its descriptor display name', () => {
  const cases: Array<[LLMProvider, string]> = [
    ['claude', 'Claude'],
    ['cursor', 'Cursor'],
    ['codex', 'Codex'],
    ['opencode', 'OpenCode'],
    ['agy', 'Antigravity'],
  ];

  for (const [provider, label] of cases) {
    cleanup();
    state.provider = provider;
    const view = renderInterface();
    const { heading, placeholder } = composerLabels();

    assert.match(heading, new RegExp(`\\b${label}\\b`), `${provider}: heading names ${label}`);
    assert.match(placeholder, new RegExp(`\\b${label}\\b`), `${provider}: placeholder names ${label}`);

    view.unmount();
  }
});

test('(d) the composer view carries no provider-name branch', () => {
  const source = readFileSync(
    path.join(process.cwd(), 'src/modules/chat/ChatInterface.tsx'),
    'utf8',
  );

  assert.doesNotMatch(
    source,
    /(?:===|!==)\s*['"](?:claude|codex|cursor|opencode|agy)['"]/,
    'the label must come from PROVIDER_DESCRIPTORS, never from a provider-name comparison',
  );
  assert.doesNotMatch(
    source,
    /['"](?:claude|codex|cursor|opencode|agy)['"]\s*(?:===|!==)/,
    'the label must come from PROVIDER_DESCRIPTORS (reversed comparison is also a branch)',
  );
  assert.match(source, /PROVIDER_DESCRIPTORS\[provider\]/, 'the descriptor table is the one source');
});
