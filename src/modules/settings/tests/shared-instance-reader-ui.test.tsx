import assert from 'node:assert/strict';

import { render, renderHook, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { beforeEach, expect, test, vi } from 'vitest';

import { ChatInterface } from '@/modules/chat';
import { WorkspaceHeader } from '@/modules/project-workspace';
import SettingsSidebar from '@/modules/settings/SettingsSidebar';
import { useOAuthSettings } from '@/modules/settings/hooks/useOAuthSettings';
import { api } from '@/shared/api';
import enChat from '@/modules/i18n/locales/en/chat.json';
import enCommon from '@/modules/i18n/locales/en/common.json';
import enSettings from '@/modules/i18n/locales/en/settings.json';
import {
  READER_SETTINGS_TABS,
  SharedInstanceAccessProvider,
  resolveSharedInstanceAccess,
  type SharedInstanceAccess,
} from '@/shared/context/SharedInstanceAccessContext';
import type { ChatMessage, Project, ProjectSession } from '@/shared/types';

/**
 * MU-08 (GOAL-067): the shared-instance Reader's read-only UI.
 *
 * THE CLAIM. A Reader sees the conversation — history and the live turn — and the
 * metadata naming it, but every write affordance is ABSENT: there is no composer to
 * send/edit from, no Stop, no permission answer and no edit/fork/retry control. A
 * Writer and an Owner keep the shipped composer and controls, and a single-user
 * install (no access provider) is byte-for-byte the old layout.
 *
 * HIDING IS NOT THE AUTHORIZATION. This criterion covers the UI half only. The
 * request itself is refused by the one server gate (`authorize()` in
 * server/modules/auth/shared-instance/gate.ts, mounted by MU-04/MU-05), whose
 * Reader-not-whitelisted decision is proven independently by
 * `shared-instance-default-deny.test.ts` and `shared-instance-roles.test.ts`.
 *
 * The settings sidebar test pins the ONE role-aware registry policy
 * (`minRole`): a Reader keeps the six personal tabs, a Writer adds the project/model
 * tabs, an Owner keeps every administration tab.
 *
 * The real `ChatInterface` and `SettingsSidebar` render; only their data sources are
 * doubled, the same way the sibling ChatInterface criteria do it.
 */

const PROJECT: Project = {
  projectId: 'project-reader',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Reader Project',
  isStarred: false,
};

const SESSION: ProjectSession = { id: 'session-reader', title: 'Release planning' };

const MESSAGES = [
  {
    type: 'user',
    content: 'Reader sees this question',
    timestamp: '2026-12-18T10:00:00.000Z',
  } as unknown as ChatMessage,
  {
    type: 'assistant',
    content: 'Reader sees this answer',
    timestamp: '2026-12-18T10:00:01.000Z',
  } as unknown as ChatMessage,
];

const READER = resolveSharedInstanceAccess('shared-instance', 'reader');
const WRITER = resolveSharedInstanceAccess('shared-instance', 'writer');
const OWNER = resolveSharedInstanceAccess('shared-instance', 'owner');
const SINGLE_USER = resolveSharedInstanceAccess('single-user', null);

vi.mock('@/modules/auth', () => ({ useAuth: () => ({ token: null, user: null }) }));

vi.mock('@/modules/task-master', () => ({
  useTasksSettings: () => ({ tasksEnabled: true, isTaskMasterInstalled: true }),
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
vi.mock('@/shared/settings/selectedProvider', () => ({ readSelectedProvider: () => 'claude' }));
vi.mock('@/shared/hooks/useSessionHosts', () => ({
  useSessionHosts: () => ({ snapshot: { hosts: [], sessions: [] } }),
  findSessionHostState: () => null,
  findSessionOccupancy: () => null,
}));
vi.mock('@/modules/chat-support/hooks/useVoiceAvailable', () => ({ useVoiceAvailable: () => false }));
vi.mock('@/shared/api', () => ({
  voiceConfigSignature: () => 'reader-ui-fixture',
  api: {
    commands: { list: async () => ({ ok: true, json: async () => ({ commands: [] }) }) },
    settings: {
      oauthGrants: vi.fn(async () => new Response(JSON.stringify({ grants: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
      oauthClients: vi.fn(async () => new Response(JSON.stringify({ clients: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
    },
    quayLanes: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, gantt: null, generatedAt: '' }) }),
    quaySessionMentions: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, sessionId: 's', projectId: 'p', tasks: [], goals: [], generatedAt: '' }),
    }),
  },
}));

vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({
    plugins: [],
    loading: false,
    pluginsError: null,
    refreshPlugins: async () => undefined,
    installPlugin: async () => ({ success: true }),
    uninstallPlugin: async () => ({ success: true }),
    updatePlugin: async () => ({ success: true }),
    togglePlugin: async () => ({ success: true, error: null }),
  }),
  PluginIcon: () => null,
}));
vi.mock('@/modules/chat-voice/voice-realtime', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const stub = {
    phase: 'idle',
    error: null,
    unansweredSeconds: null,
    captions: [],
    deliveries: [],
    delivering: false,
    queuedDepth: 0,
    refusal: null,
    levelRef: { current: 0 },
    connectedAt: null,
    disconnected: false,
    reconnecting: null,
    closedUnshown: 0,
    unrecognizedSeqs: [],
    segmentOutcomes: [],
    pendingMessage: '',
    start: () => undefined,
    startWithFile: () => undefined,
    mute: () => undefined,
    unmute: () => undefined,
    end: () => undefined,
  };
  return {
    ...actual,
    warmMicrophoneSource: () => Promise.resolve(),
    releaseWarmMicrophoneSource: () => undefined,
    useVoiceRealtimeSession: () => stub,
  };
});

vi.mock('@/modules/chat-session/hooks/useChatProviderState', () => ({
  useChatProviderState: () => ({
    provider: 'claude',
    setProvider: () => undefined,
    providerModels: { claude: 'claude-sonnet-4-5' },
    setStoredProviderModel: () => undefined,
    currentProviderEffort: 'medium',
    currentProviderEffortOptions: [{ value: 'medium' }],
    currentProviderModel: 'claude-sonnet-4-5',
    currentProviderModelOptions: [{ value: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' }],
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
    providerCapabilitiesLoaded: true,
    supportsSessionForking: true,
  }),
}));

vi.mock('@/modules/chat-session/hooks/useChatSessionState', () => ({
  useChatSessionState: () => ({
    chatMessages: MESSAGES,
    addMessage: () => undefined,
    markUserTurnUndelivered: () => undefined,
    restoreUserTurn: () => undefined,
    sessionActivity: { statusText: 'Working', canInterrupt: true, startedAt: 0 },
    isProcessing: true,
    canAbortSession: true,
    currentSessionId: SESSION.id,
    setCurrentSessionId: () => undefined,
    isLoadingSessionMessages: false,
    isLoadingMoreMessages: false,
    hasMoreMessages: false,
    totalMessages: MESSAGES.length,
    isUserScrolledUp: false,
    setIsUserScrolledUp: () => undefined,
    tokenBudget: null,
    setTokenBudget: () => undefined,
    visibleMessages: MESSAGES,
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
    jumpToMessage: () => undefined,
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
    draftScope: null,
    sendFailed: false,
  }),
}));

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['common', 'chat', 'settings'],
  defaultNS: 'common',
  resources: { en: { common: enCommon, chat: enChat, settings: enSettings } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

beforeEach(() => {
  vi.clearAllMocks();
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
});

// The header measures its strip and scrolls the active tab into view; jsdom ships neither.
if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
Element.prototype.scrollIntoView = () => undefined;

function renderChat(access: SharedInstanceAccess) {
  const tree = (
    <ChatInterface
      isActive
      selectedProject={PROJECT}
      selectedSession={SESSION}
      ws={null}
      sendMessage={() => undefined}
    />
  );
  return render(
    access === SINGLE_USER
      ? tree
      : <SharedInstanceAccessProvider access={access}>{tree}</SharedInstanceAccessProvider>,
  );
}

/** Every setting tab the sidebar draws (desktop and mobile copies collapse to one set). */
function settingsTabIds(): string[] {
  return Array.from(new Set(
    Array.from(document.querySelectorAll('[data-settings-tab]'))
      .map((element) => element.getAttribute('data-settings-tab') ?? ''),
  ));
}

test('a Reader reads the transcript and its metadata, with no composer or write controls', () => {
  const view = renderChat(READER);
  const text = view.container.textContent ?? '';

  // History and the live turn are visible: the same transcript pane a Writer sees.
  assert.match(text, /Reader sees this question/, 'a Reader must see the conversation history');
  assert.match(text, /Reader sees this answer/, 'a Reader must see the live/assistant output');

  // The metadata line names the project and conversation, and the role, without a secret.
  const notice = view.container.querySelector('[data-chat-readonly="true"]');
  assert.ok(notice, 'a Reader must be told the view is read-only');
  assert.equal(notice.getAttribute('data-reader-role'), 'reader');
  const metadata = view.container.querySelector('[data-reader-metadata]');
  assert.ok(metadata, 'the reader view must carry the metadata it is allowed to see');
  assert.match(metadata.textContent ?? '', /Reader Project/);
  assert.match(metadata.textContent ?? '', /Release planning/);
  assert.doesNotMatch(text, /auth-token|csrf|password|Bearer /i, 'no secret may reach the reader DOM');

  // Every write affordance is absent, not merely disabled.
  assert.equal(view.container.querySelector('textarea'), null, 'a Reader must not get a composer input');
  assert.equal(
    view.container.querySelector('[data-chat-composer]'),
    null,
    'a Reader must not get the composer surface at all',
  );
  assert.doesNotMatch(text, /^\s*Send\s*$/m, 'no Send control may render for a Reader');
  assert.equal(view.container.querySelector('[aria-label="Stop"]'), null, 'the running turn has no Stop for a Reader');

  view.unmount();
});

test('the same UI keeps the shipped composer for a Writer and an Owner', () => {
  for (const access of [WRITER, OWNER]) {
    const view = renderChat(access);
    assert.ok(
      view.container.querySelector('textarea'),
      `${access.role} must keep the composer input`,
    );
    assert.ok(
      view.container.querySelector('[data-chat-composer]'),
      `${access.role} must keep the composer surface`,
    );
    assert.equal(
      view.container.querySelector('[data-chat-readonly]'),
      null,
      `${access.role} must not see the reader notice`,
    );
    view.unmount();
  }
});

test('single-user mode renders the unchanged layout, with no role layout or reader notice', () => {
  const view = renderChat(SINGLE_USER);
  assert.ok(view.container.querySelector('textarea'), 'single-user must keep its composer');
  assert.ok(view.container.querySelector('[data-chat-composer]'), 'single-user must keep the composer surface');
  assert.equal(view.container.querySelector('[data-chat-readonly]'), null, 'single-user must not draw a role layout');

  const sidebar = render(<SettingsSidebar activeTab="agents" onChange={() => undefined} />);
  assert.equal(
    document.querySelector('[data-settings-role-layout]'),
    null,
    'single-user settings must not carry a role layout attribute',
  );
  const tabs = settingsTabIds();
  assert.ok(tabs.includes('api') && tabs.includes('agents'), `single-user must keep the personal and project settings tabs; got ${JSON.stringify(tabs)}`);
  assert.ok(
    !tabs.includes('sharedInstanceUsers'),
    `single-user must not draw the shared-instance Users & Roles tab; got ${JSON.stringify(tabs)}`,
  );
  sidebar.unmount();
  view.unmount();
});

test('a Reader settings sidebar offers only the personal tabs; Writer and Owner keep their matrix', () => {
  const reader = render(
    <SharedInstanceAccessProvider access={READER}>
      <SettingsSidebar activeTab="about" onChange={() => undefined} />
    </SharedInstanceAccessProvider>,
  );
  const readerTabs = settingsTabIds();
  assert.deepEqual(
    [...readerTabs].sort(),
    [...READER_SETTINGS_TABS].sort(),
    `a Reader must see only the personal settings tabs; got ${JSON.stringify(readerTabs)}`,
  );
  assert.ok(
    !readerTabs.includes('agents') && !readerTabs.includes('plugins') && !readerTabs.includes('diagnostics'),
    'a Reader must not see project or instance-administration tabs',
  );
  assert.ok(
    readerTabs.includes('notifications') && readerTabs.includes('api'),
    'a Reader keeps the personal Notifications and API & Tokens tabs',
  );
  const layouts = Array.from(document.querySelectorAll('[data-settings-role-layout]'))
    .map((element) => element.getAttribute('data-settings-role-layout'));
  assert.deepEqual(layouts, ['reader', 'reader'], 'desktop and mobile navigation both carry the reader role layout');
  reader.unmount();

  const writer = render(
    <SharedInstanceAccessProvider access={WRITER}>
      <SettingsSidebar activeTab="agents" onChange={() => undefined} />
    </SharedInstanceAccessProvider>,
  );
  const writerTabs = settingsTabIds();
  assert.ok(writerTabs.includes('api') && writerTabs.includes('agents'), 'a Writer keeps the project and personal tabs');
  assert.ok(!writerTabs.includes('plugins') && !writerTabs.includes('sharedInstanceUsers'), 'a Writer has no Owner administration tabs');
  assert.equal(
    document.querySelector('[data-settings-role-layout]')?.getAttribute('data-settings-role-layout'),
    'writer',
    'a Writer is named in the settings role layout',
  );
  writer.unmount();
  document.body.innerHTML = '';

  const owner = render(
    <SharedInstanceAccessProvider access={OWNER}>
      <SettingsSidebar activeTab="agents" onChange={() => undefined} />
    </SharedInstanceAccessProvider>,
  );
  const ownerTabs = settingsTabIds();
  assert.ok(ownerTabs.includes('plugins') && ownerTabs.includes('sharedInstanceUsers'), 'an Owner keeps every administration tab');
  assert.equal(
    document.querySelector('[data-settings-role-layout]')?.getAttribute('data-settings-role-layout'),
    'owner',
    'an Owner is named in the settings role layout',
  );
  owner.unmount();
  document.body.innerHTML = '';
});

test('the access derivation narrows only a shared-instance reader (no ACL/workspace concept)', () => {
  assert.deepEqual(
    { readOnly: READER.readOnly, canWrite: READER.canWrite, canManageAccounts: READER.canManageAccounts },
    { readOnly: true, canWrite: false, canManageAccounts: false },
  );
  assert.equal(WRITER.readOnly, false);
  assert.equal(WRITER.canWrite, true);
  assert.equal(WRITER.canManageAccounts, false);
  assert.equal(OWNER.canManageAccounts, true);
  assert.equal(SINGLE_USER.readOnly, false);
  assert.equal(SINGLE_USER.mode, 'single-user');
  // No second, finer-grained authorization model: no ACL and no workspace partition.
  assert.doesNotMatch(JSON.stringify(READER), /acl|workspace|tenant|pitlane/i);
});

test('the API tab requests the OAuth client list only when the principal may administer clients', async () => {
  const { rerender } = renderHook(
    ({ canManageOAuthClients }: { canManageOAuthClients: boolean }) => useOAuthSettings({
      confirmRevokeGrantText: 'Revoke?',
      confirmDisableClientText: 'Disable?',
      canManageOAuthClients,
    }),
    { initialProps: { canManageOAuthClients: false } },
  );

  // A Reader/Writer keeps their personal connected-app grants but never asks for the
  // Owner-only client management list: a hidden surface makes no request.
  await waitFor(() => expect(api.settings.oauthGrants).toHaveBeenCalledTimes(1));
  expect(api.settings.oauthClients).not.toHaveBeenCalled();

  // An Owner (or a single-user install) may administer clients, so the list is read.
  rerender({ canManageOAuthClients: true });
  await waitFor(() => expect(api.settings.oauthClients).toHaveBeenCalledTimes(1));
  expect(api.settings.oauthGrants).toHaveBeenCalledTimes(2);
});

test('the workspace header keeps the project name but drops the views that run or install for a Reader', () => {
  const renderHeader = (access: SharedInstanceAccess) => {
    const header = (
      <WorkspaceHeader
        activeTab="chat"
        setActiveTab={() => undefined}
        selectedProject={PROJECT}
        selectedSession={SESSION}
        shouldShowTasksTab
        shouldShowBrowserTab
        isMobile={false}
        onMenuClick={() => undefined}
        readOnly={access.readOnly}
      />
    );
    return render(
      access === SINGLE_USER
        ? header
        : <SharedInstanceAccessProvider access={access}>{header}</SharedInstanceAccessProvider>,
    );
  };
  const tabIds = (): string[] => Array.from(new Set(
    Array.from(document.querySelectorAll('[data-workspace-tab]'))
      .map((element) => element.getAttribute('data-workspace-tab') ?? ''),
  ));

  const reader = renderHeader(READER);
  assert.match(document.body.textContent ?? '', /Reader Project/, 'a Reader must still see the project name');
  assert.deepEqual(
    tabIds().sort(),
    ['chat', 'files', 'git'],
    `a Reader must keep only the read views; got ${JSON.stringify(tabIds())}`,
  );
  reader.unmount();

  const writer = renderHeader(WRITER);
  const writerTabs = tabIds();
  for (const id of ['chat', 'files', 'git', 'browser', 'tasks', 'shell']) {
    assert.ok(writerTabs.includes(id), `a Writer must keep the "${id}" view; got ${JSON.stringify(writerTabs)}`);
  }
  writer.unmount();
});
