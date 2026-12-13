/**
 * Discussion lane wiring criterion (AC-480, app-tree half).
 *
 * This file mounts the SHIPPED application tree, not the new files in isolation:
 * the real `WorkspaceMain` (with real `ChatInterface`, `ChatMessagesPane` and
 * `MessageComponent` under it) beside the real `SidebarContent` and its real
 * discussion collection. What is asserted is therefore what a user sees and what
 * the app does:
 *
 *   · the assistant answer bar carries a "start a discussion" entry, and pressing
 *     it POSTs the conversation/ anchor to the real route and navigates to the
 *     session the route answers with;
 *   · the sidebar collection is FOLDED on first render, expands into rows marked
 *     read-only, and its Open/Return actions POST to the route (no local filter);
 *   · a discussion created in the chat tree reaches the sidebar tree through the
 *     same re-read, not through shared component state.
 *
 * Only modules that are NOT part of this wiring are doubled (other tabs, the
 * chat session/provider/composer hooks, the plugin list, and the provider fork
 * the route would perform). The transport is a fake `fetch` that behaves like
 * the shipped route: it stores records and answers list/open/return from them,
 * so a client-side-only implementation cannot pass.
 *
 * Negative control (recorded in the task body): removing the host mount from
 * `WorkspaceMain`, or turning the collection into a local filter, makes the
 * "entry appears" / "open reached the API" readings fail.
 *
 * Run:
 *   npx vitest run src/modules/discussions/tests/discussionLaneWiring.test.tsx
 */
import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { beforeEach, test, vi } from 'vitest';

import enChat from '@/modules/i18n/locales/en/chat.json';
import enCommon from '@/modules/i18n/locales/en/common.json';
import enSidebar from '@/modules/i18n/locales/en/sidebar.json';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type {
  AppTab,
  ChatMessage,
  Project,
  ProjectSession,
  SidebarProjectListProps,
} from '@/shared/types';
import { SidebarContent } from '@/modules/sidebar';
import { WorkspaceMain } from '@/modules/project-workspace';

const SESSION_ID = 'source-session-wiring';
const PROJECT: Project = {
  projectId: 'project-wiring',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Wiring Repo',
  isStarred: false,
};
const SESSION: ProjectSession = { id: SESSION_ID };

/**
 * The assistant answer that carries the lane entry. Its anchor is the branch
 * point: `forkAnchorId`, the provider's id for the turn-ending assistant row.
 * The real providers never stamp `transcriptAnchorId` on an assistant row (it
 * belongs to the user input row), so a fixture that carried one there would be
 * testing a shape the product cannot produce.
 */
const ANSWER_ANCHOR = 'a2-uuid';
const ANSWER_ROW = {
  type: 'assistant',
  content: 'first answer',
  timestamp: '2026-08-23T10:00:03.000Z',
  forkAnchorId: ANSWER_ANCHOR,
} as unknown as ChatMessage;
const PROMPT_ROW = {
  type: 'user',
  content: 'first question',
  timestamp: '2026-08-23T10:00:00.000Z',
  transcriptAnchorId: 'u1-uuid',
} as unknown as ChatMessage;

type WireDiscussion = {
  id: string;
  sessionId: string;
  sourceSessionId: string;
  anchorId: string;
  readOnly: true;
  lifecycle: 'active' | 'ended';
  sidebarVisible: boolean;
  createdAt: string;
};

/**
 * The fake server's state. Hoisted because the module doubles below run before
 * the file body; the fetch stub (set per case) reads and mutates it.
 */
const wire = vi.hoisted(() => ({
  discussions: [] as WireDiscussion[],
  calls: [] as string[],
}));

/**
 * One response with the surface `authenticatedFetch` touches. The discussion
 * routes answer JSON; the workspace's lifecycle poll reads `data.sessions`.
 */
function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function toItem(record: WireDiscussion) {
  return {
    discussionId: record.id,
    sessionId: record.sessionId,
    sourceSessionId: record.sourceSessionId,
    anchorId: record.anchorId,
    readOnly: record.readOnly,
    active: record.lifecycle === 'active',
    updatedAt: Date.parse(record.createdAt),
  };
}

/**
 * A transport that behaves like the discussion route: it owns the records, and
 * every listing is answered from them. Nothing here decides containment or
 * visibility in React — an implementation that did would diverge from this.
 */
function installDiscussionRoute(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost');
    const method = init?.method ?? 'GET';

    if (url.pathname === '/api/discussions' && method === 'GET') {
      const sourceSessionId = url.searchParams.get('sourceSessionId') ?? '';
      const rows = wire.discussions.filter((record) => record.sourceSessionId === sourceSessionId);
      const opened = rows.filter((record) => record.sidebarVisible).map(toItem);
      const anchors = [...new Set(rows.map((record) => record.anchorId))];
      return jsonResponse({
        sourceSessionId,
        collection: rows.length === 0
          ? null
          : { sourceSessionId, collapsed: true, anchors, discussions: rows.map(toItem) },
        discussions: rows.map(toItem),
        opened,
        counts: { discussions: rows.length, opened: opened.length },
      });
    }

    // The application-session-id lookup the page uses to learn it is viewing a
    // discussion. An ordinary session id answers 404 (null on the client).
    const bySession = url.pathname.match(/^\/api\/discussions\/by-session\/([^/]+)$/);
    if (bySession && method === 'GET') {
      const sessionId = decodeURIComponent(bySession[1] ?? '');
      const record = wire.discussions.find((entry) => entry.sessionId === sessionId);
      if (record === undefined) return jsonResponse({ error: 'DISCUSSION_SESSION_NOT_FOUND' }, 404);
      return jsonResponse({
        discussion: record,
        session: {
          discussionId: record.id,
          sessionId: record.sessionId,
          sourceSessionId: record.sourceSessionId,
          anchorId: record.anchorId,
          readOnly: true,
        },
      });
    }

    if (url.pathname === '/api/discussions' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { sourceSessionId: string; anchorId: string };
      wire.calls.push(`POST /api/discussions ${body.anchorId}`);
      const record: WireDiscussion = {
        id: `discussion-${wire.discussions.length + 1}`,
        sessionId: 'discussion-session-1',
        sourceSessionId: body.sourceSessionId,
        anchorId: body.anchorId,
        readOnly: true,
        lifecycle: 'active',
        sidebarVisible: false,
        createdAt: '2026-08-23T10:05:00.000Z',
      };
      wire.discussions.push(record);
      return jsonResponse({ discussion: record }, 201);
    }

    const action = url.pathname.match(/^\/api\/discussions\/([^/]+)\/(open|return)$/);
    if (action && method === 'POST') {
      wire.calls.push(`POST ${url.pathname}`);
      const record = wire.discussions.find((entry) => entry.id === action[1]);
      if (record === undefined) return jsonResponse({ error: 'DISCUSSION_NOT_FOUND' }, 404);
      record.sidebarVisible = action[2] === 'open';
      return jsonResponse({ discussion: record });
    }

    // Everything else the surrounding tree asks for (the lifecycle poll, the
    // features reading) gets an empty, successful answer.
    return jsonResponse({ success: true, data: { sessions: [], features: {} } });
  }) as typeof fetch;
}

/* ─── Module doubles: the other tabs and the chat session plumbing ─────────── */

const state = vi.hoisted(() => ({
  messages: [] as ChatMessage[],
}));

vi.mock('@/modules/auth', () => ({ useAuth: () => ({ token: null }) }));

vi.mock('@/modules/task-master', () => ({
  useTasksSettings: () => ({ tasksEnabled: false, isTaskMasterInstalled: null }),
  useTaskMasterProjectSync: () => undefined,
  NextTaskBanner: () => null,
  TaskMasterPanel: () => null,
}));

vi.mock('@/modules/quay', () => ({
  isQuayTabVisible: () => false,
  useEnsureQuayTabVisible: () => undefined,
  useQuayStatus: () => ({
    view: { status: 'idle' },
    refresh: () => undefined,
    windowHours: 24,
    setWindowHours: () => undefined,
    ganttRefreshing: false,
  }),
  QuayPanel: () => null,
  SessionPulse: () => null,
}));

vi.mock('@/modules/architecture', () => ({
  isArchitectureTabVisible: () => false,
  useEnsureArchitectureTabVisible: () => undefined,
  useArchitectureChatBridge: () => undefined,
  ArchitecturePanel: () => null,
}));

vi.mock('@/modules/browser-use', () => ({
  useBrowserUseEnabled: () => false,
  BrowserUsePanel: () => null,
}));

vi.mock('@/modules/cockpit', () => ({
  CockpitColumnRegion: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CockpitHeaderButton: () => null,
}));

vi.mock('@/modules/command-palette', () => ({
  usePaletteOpsRegister: () => undefined,
  // The markdown renderer offers "open in editor"/"reveal" actions through the
  // palette; this criterion never presses them, so no-ops are the whole contract.
  usePaletteOps: () => ({
    openFile: () => {},
    openFileInEditor: () => {},
    openDirectory: () => {},
    openSettings: () => {},
    refreshProjects: () => {},
  }),
}));

vi.mock('@/modules/file-tree', () => ({
  FileTree: () => null,
  loadProjectFileIndex: async () => [],
}));

vi.mock('@/modules/code-editor', () => ({ EditorSidebar: () => null }));

vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({
    plugins: [],
    loading: false,
    pluginsError: null,
    refreshPlugins: async () => {},
    installPlugin: async () => ({ success: true }),
    uninstallPlugin: async () => ({ success: true }),
    updatePlugin: async () => ({ success: true }),
    togglePlugin: async () => ({ success: true, error: null }),
  }),
  PluginIcon: () => null,
  PluginTabContent: () => null,
}));

/* The sidebar's own children: the collection is the subject, the rest is chrome. */
vi.mock('@/modules/sidebar/SidebarHeader', () => ({ default: () => null }));
vi.mock('@/modules/sidebar/SidebarFooter', () => ({ default: () => null }));
vi.mock('@/modules/sidebar/projects/SidebarProjectList', () => ({ default: () => null }));
vi.mock('@/modules/sidebar/SidebarRecentConversations', () => ({ default: () => null }));

/* ─── ChatInterface's session/provider/composer plumbing ──────────────────── */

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
vi.mock('@/shared/voice/voiceDebug', () => ({
  isVoiceDebugEnabled: () => false,
  isVoiceTrimEnabled: () => false,
  isVoiceVadEnabled: () => true,
  resolveVoiceVadMode: () => 'vad',
  voiceDebugFlushSilenceSec: () => undefined,
}));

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
    supportsSessionForking: true,
  }),
}));

vi.mock('@/modules/chat-session/hooks/useChatSessionState', () => ({
  useChatSessionState: () => {
    const messages = state.messages;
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
    beginEditMessage: () => undefined,
    cancelEditMessage: () => undefined,
    draftScope: SESSION_ID,
    sendFailed: false,
  }),
}));

/* ─── i18n + jsdom gaps ───────────────────────────────────────────────────── */

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['common', 'chat', 'sidebar'],
  defaultNS: 'common',
  resources: { en: { common: enCommon, chat: enChat, sidebar: enSidebar } },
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

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
Element.prototype.scrollIntoView = () => {};

/* ─── The mounted tree ───────────────────────────────────────────────────── */

const noop = () => undefined;
const t = i18next.t.bind(i18next) as unknown as SidebarProjectListProps['t'];

const projectListProps = {
  currentTime: new Date('2026-08-23T10:06:00.000Z'),
  activeRename: null,
  projects: [PROJECT],
  filteredProjects: [PROJECT],
  selectedProject: PROJECT,
  selectedSession: SESSION,
} as unknown as SidebarProjectListProps;

const sidebarProps: React.ComponentProps<typeof SidebarContent> = {
  isPWA: false,
  isMobile: false,
  isLoading: false,
  projects: [PROJECT],
  runningSessionsCount: 0,
  archivedProjects: [],
  archivedSessions: [],
  archivedSessionsCount: 0,
  isArchivedSessionsLoading: false,
  recentConversations: [],
  recentConversationsTotal: 0,
  recentConversationsHasMore: false,
  isRecentConversationsLoading: false,
  isLoadingMoreRecentConversations: false,
  recentConversationsError: false,
  searchFilter: '',
  onSearchFilterChange: noop,
  onClearSearchFilter: noop,
  searchMode: 'projects',
  onSearchModeChange: noop,
  conversationResults: null,
  isSearching: false,
  searchProgress: null,
  onRestoreArchivedProject: noop,
  onLoadMoreRecentConversations: noop,
  onRetryRecentConversations: noop,
  onArchivedSessionClick: noop,
  onRestoreArchivedSession: noop,
  onDeleteArchivedSession: noop,
  onConversationResultClick: noop,
  onRefresh: noop,
  isRefreshing: false,
  onCreateProject: noop,
  onCollapseSidebar: noop,
  onGoHome: noop,
  updateAvailable: false,
  restartRequired: false,
  releaseInfo: null,
  latestVersion: null,
  currentVersion: '1.0.0',
  onShowVersionModal: noop,
  onShowSettings: noop,
  projectListProps,
  t,
};

function mountApp(
  onNavigateToSession: (sessionId: string) => void,
  selectedSession: ProjectSession = SESSION,
) {
  return render(
    <UiPreferencesProvider>
      <div>
        {/* The two trees the app mounts separately, rendered side by side: the
            sidebar never descends from the workspace. */}
        <SidebarContent {...sidebarProps} />
        <WorkspaceMain
          projects={[PROJECT]}
          selectedProject={PROJECT}
          selectedSession={selectedSession}
          activeTab={'chat' as AppTab}
          setActiveTab={noop}
          ws={null}
          sendMessage={noop}
          isMobile={false}
          onMenuClick={noop}
          isLoading={false}
          onNavigateToSession={onNavigateToSession}
          onSessionEstablished={noop}
          onShowSettings={noop}
          externalMessageUpdate={0}
          newSessionTrigger={0}
          onProjectSelect={noop}
          onProjectsRefresh={noop}
        />
      </div>
    </UiPreferencesProvider>,
  );
}

const startDiscussionButton = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>('button[data-action="start-discussion"]');

const collection = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-discussion-collection]');

const collectionToggle = (container: HTMLElement) =>
  collection(container)?.querySelector<HTMLButtonElement>('button[aria-expanded]') ?? null;

const itemRows = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-discussion-item]')];

beforeEach(() => {
  installMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 });
  state.messages = [PROMPT_ROW, ANSWER_ROW];
  wire.calls = [];
  wire.discussions = [
    {
      id: 'discussion-existing',
      sessionId: 'discussion-session-existing',
      sourceSessionId: SESSION_ID,
      anchorId: 'a-existing',
      readOnly: true,
      lifecycle: 'active',
      sidebarVisible: false,
      createdAt: '2026-08-23T10:04:00.000Z',
    },
  ];
  installDiscussionRoute();
});

test('the assistant answer offers the lane entry and creates through the real route', async () => {
  const navigations: string[] = [];
  const view = mountApp((sessionId) => navigations.push(sessionId));

  await waitFor(() => {
    assert.ok(
      startDiscussionButton(view.container),
      `the assistant bar must offer the discussion entry; DOM: ${view.container.innerHTML.slice(0, 800)}`,
    );
  });

  fireEvent.click(startDiscussionButton(view.container)!);

  await waitFor(() => {
    assert.ok(
      wire.calls.includes(`POST /api/discussions ${ANSWER_ANCHOR}`),
      `the entry must POST this conversation and this anchor; calls: ${wire.calls.join(', ')}`,
    );
  });
  // The route answered with a discussion session; the reader is taken there.
  await waitFor(() => {
    assert.deepEqual(navigations, ['discussion-session-1']);
  });
});

test('the sidebar collection starts folded, opens, and drives open/return through the API', async () => {
  const view = mountApp(noop);

  const block = await waitFor(() => {
    const found = collection(view.container);
    assert.ok(found, 'the sidebar must mount the discussion collection for a mainline with discussions');
    return found!;
  });

  // Folded by default: the header is present, no row is drawn.
  assert.equal(collectionToggle(view.container)?.getAttribute('aria-expanded'), 'false');
  assert.equal(itemRows(view.container).length, 0, 'a folded collection must draw no row');
  assert.equal(block.getAttribute('data-discussion-collapsed'), 'true');

  // Expanding is presentation only — the rows come from the server list.
  fireEvent.click(collectionToggle(view.container)!);
  await waitFor(() => {
    assert.equal(itemRows(view.container).length, 1, 'expanding must reveal the mainline\'s discussions');
  });
  const row = itemRows(view.container)[0]!;
  assert.equal(row.getAttribute('data-discussion-readonly'), 'true');
  assert.ok(
    row.querySelector('[data-discussion-readonly-marker]'),
    'an opened discussion must be marked read-only in the sidebar',
  );
  assert.equal(row.getAttribute('data-discussion-opened'), 'false');

  // Open: a real POST, and the row is re-read from the server's opened list.
  fireEvent.click(row.querySelector<HTMLButtonElement>('[data-discussion-action="open"]')!);
  await waitFor(() => {
    assert.ok(
      wire.calls.includes('POST /api/discussions/discussion-existing/open'),
      `open must reach the API; calls: ${wire.calls.join(', ')}`,
    );
    assert.equal(itemRows(view.container)[0]?.getAttribute('data-discussion-opened'), 'true');
  });

  // Return: reversible, and again the server's answer is what is shown.
  fireEvent.click(itemRows(view.container)[0]!.querySelector<HTMLButtonElement>('[data-discussion-action="return"]')!);
  await waitFor(() => {
    assert.ok(wire.calls.includes('POST /api/discussions/discussion-existing/return'));
    assert.equal(itemRows(view.container)[0]?.getAttribute('data-discussion-opened'), 'false');
    assert.equal(itemRows(view.container).length, 1, 'returning hides the opened reading, never the history');
  });
});

test('a discussion page is read-only: banner, enabled composer, no edit/resend — the mainline stays editable', async () => {
  const discussionSession = { id: 'discussion-session-existing' } as ProjectSession;
  const discussionView = mountApp(noop, discussionSession);

  await waitFor(() => {
    assert.ok(
      discussionView.container.querySelector('[data-discussion-readonly-banner]'),
      'the discussion page must declare that the workspace is read-only',
    );
  });

  const textarea = discussionView.container.querySelector<HTMLTextAreaElement>(
    '[data-slot="prompt-input-textarea"]',
  );
  assert.ok(textarea, 'the composer input must stay mounted on a discussion page');
  assert.equal(textarea.disabled, false, 'the reader may keep asking questions in a discussion');

  assert.equal(
    discussionView.container.querySelector('button[aria-label="Edit and resend"]'),
    null,
    'editing/rewriting an existing discussion message must not be offered',
  );

  // The mainline is a DIFFERENT page and keeps its editable behaviour: the
  // read-only contract above is not allowed to leak into it.
  const mainlineView = mountApp(noop);
  await waitFor(() => {
    assert.ok(
      mainlineView.container.querySelector('button[aria-label="Edit and resend"]'),
      'an ordinary session must keep offering Edit and resend',
    );
  });
  assert.equal(mainlineView.container.querySelector('[data-discussion-readonly-banner]'), null);
});

test('a discussion created in the chat tree reaches the sidebar tree', async () => {
  const view = mountApp(noop);
  await waitFor(() => assert.ok(startDiscussionButton(view.container)));
  await waitFor(() => assert.ok(collection(view.container)));

  fireEvent.click(startDiscussionButton(view.container)!);
  await waitFor(() => {
    assert.ok(wire.calls.includes(`POST /api/discussions ${ANSWER_ANCHOR}`));
  });

  // The sidebar's collection re-reads after the write: the count moves from
  // one to two without the chat tree sharing any component state with it.
  await waitFor(() => {
    const count = collection(view.container)?.querySelector('[data-discussion-count]');
    assert.equal(count?.textContent?.trim(), '2', 'the sidebar must see the discussion the chat tree created');
  });
});
