/**
 * One composer model choice is a (model, upstream route) pair.
 *
 * THE CLAIM, IN ONE SENTENCE. The composer's model menu groups rows by ROUTE —
 * the default route plus each upstream provider the catalog names — keeps a
 * custom model as a single row, and sends the clicked row's full identity to
 * the session's model write; the collapsed trigger shows that identity.
 *
 * WHY ROUTE, NOT MODEL. The session already fixes the assistant, so the menu's
 * second axis is where the row runs. A model is a row, never a section: the
 * catalog can hold 29 offers without producing 29 headings. The identity is a
 * `LaunchTarget` (provider + model + binding), carried through catalog row →
 * menu entry → composer callback → `selectProviderModel`.
 *
 * WHAT IS COMPOSED HERE, AND WHAT IS NOT. The real `ChatInterface`, the real
 * `ChatComposer` and the real `ComposerModelMenu` are rendered — the menu's own
 * grouping and the composer's own callback plumbing are the code under test, so
 * a stand-in for either would assert nothing about the shipped path. The
 * session/provider/composer hooks are given their answers directly, the way
 * every `ChatInterface` case in this directory does; only the provider-state
 * hook is doubled where it records what `selectProviderModel` was handed.
 *
 * THE FALSE FORMS ARE READ, NOT ASSUMED. Grouping is read off the shipped
 * markup's `role="group"` labels, and the "no provider === 'codex' branch" arm
 * reads the menu's own source: the menu must be driven by catalog data, so the
 * same catalog expands the same way for a provider named `claude`.
 *
 * Run: npx vitest run src/modules/chat/tests/composerModelProviderOption.test.tsx
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import ChatInterface from '@/modules/chat/ChatInterface';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { LLMProvider, Project, ProjectSession, ProviderModelOption } from '@/shared/types';

const SESSION_ID = 'session-model-provider';

const PROJECT: Project = {
  projectId: 'project-model-provider',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

const SESSION: ProjectSession = { id: SESSION_ID };

/**
 * The catalog the server answers with once it expands built-ins: the bare row
 * and every registered provider's variant share `value` and differ only by
 * `modelProviderId`. `my-model` is a custom entry, already bound to `fjdac`, so
 * it must stay one row. `gpt-5.6-sol` has no variant: nothing may invent one.
 */
const CATALOG: ProviderModelOption[] = [
  { value: 'gpt-5.6-terra', label: 'gpt-5.6-terra' },
  {
    value: 'gpt-5.6-terra',
    label: 'gpt-5.6-terra · fjdac',
    modelProviderId: 'fjdac',
    binding: { id: 'fjdac', label: 'FJDAC Local' },
  },
  { value: 'gpt-5.6-sol', label: 'gpt-5.6-sol' },
  {
    value: 'my-model',
    label: 'my-model · fjdac',
    modelProviderId: 'fjdac',
    binding: { id: 'fjdac', label: 'FJDAC Local' },
    isCustom: true,
    recordId: 7,
  },
];

/**
 * Mutable answers the doubles read: one case can choose the provider, the
 * catalog, and the selection the composer starts from, and read what the model
 * write was handed.
 */
const state = vi.hoisted(() => ({
  provider: 'codex' as LLMProvider,
  options: [] as ProviderModelOption[],
  selection: { model: 'gpt-5.6-terra', modelProviderId: null as string | null },
  calls: [] as Array<{
    provider: LLMProvider;
    model: string;
    sessionId: string | null;
    modelProviderId: string | null;
  }>,
}));

/* ─── Module doubles: nothing here is the thing under test ───────────────── */

vi.mock('@/modules/auth', () => ({ useAuth: () => ({ token: null }) }));

vi.mock('@/modules/task-master', () => ({
  useTasksSettings: () => ({ tasksEnabled: false, isTaskMasterInstalled: null }),
  NextTaskBanner: () => null,
}));

// Only `useWebSocket` is doubled: the module's default export is the real context,
// whose `null` value the pane's own `useContext` reading already tolerates.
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
  // The listen's own mode resolver, resolved from the preference store this mock does not own.
  resolveVoiceVadMode: () => 'vad',
  voiceDebugFlushSilenceSec: () => undefined,
}));

// The one seam this criterion is about at the composer's edge: the shipped
// `ChatInterface` handler calls this, so the double records the exact arguments
// the real hook would have received. Its answers are otherwise the ones the
// other `ChatInterface` cases hand their hooks.
vi.mock('@/modules/chat-session/hooks/useChatProviderState', () => ({
  useChatProviderState: () => ({
    provider: state.provider,
    setProvider: () => undefined,
    providerModels: { [state.provider]: state.selection.model },
    setStoredProviderModel: () => undefined,
    currentProviderEffort: 'medium',
    currentProviderEffortOptions: [],
    currentProviderModel: state.selection.model,
    currentProviderModelProviderId: state.selection.modelProviderId,
    currentProviderModelOptions: state.options,
    permissionMode: 'default',
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => undefined,
    availablePermissionModes: ['default'],
    selectPermissionMode: () => undefined,
    cyclePermissionMode: () => undefined,
    providerModelCatalog: {},
    providerModelsLoading: false,
    providerModelActions: {},
    // Opening the menu is a catalog re-read trigger; this criterion is about
    // the row identity the selection carries, so the trigger is a no-op here.
    requestRuntimeCatalogRefresh: () => false,
    selectProviderModel: async (
      provider: LLMProvider,
      model: string,
      sessionId?: string | null,
      modelProviderId?: string | null,
    ) => {
      state.calls.push({
        provider,
        model,
        sessionId: sessionId ?? null,
        modelProviderId: modelProviderId ?? null,
      });
      return { scope: 'session' as const, model, modelProviderId: modelProviderId ?? null };
    },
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
  state.provider = 'codex';
  state.options = CATALOG;
  state.selection = { model: 'gpt-5.6-terra', modelProviderId: null };
  state.calls = [];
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

/* ─── Readings off the mounted tree ──────────────────────────────────────── */

const MODEL_MENU_LABEL = 'Select model and reasoning effort';

/** The composer's model trigger — the one control the whole reading hangs off. */
const modelTrigger = (): HTMLElement => {
  const trigger = document.querySelector<HTMLElement>(`button[aria-label="${MODEL_MENU_LABEL}"]`);
  assert.ok(trigger, 'premise: the composer must draw its model menu trigger');
  return trigger;
};

/** Opens the popover and then its (initially collapsed) model section. */
const openModelList = () => {
  fireEvent.click(modelTrigger());
  const menu = screen.getByRole('menu', { name: MODEL_MENU_LABEL });
  // The model list starts one click away; that row is labelled with the active
  // selection and toggles the section rather than selecting anything.
  const sectionToggle = within(menu).getByRole('menuitem');
  fireEvent.click(sectionToggle);
  return menu;
};

/** The rows of one route's group, in render order, by their visible labels. */
const groupRowLabels = (menu: HTMLElement, routeLabel: string): string[] => {
  const group = within(menu).getByRole('group', { name: routeLabel });
  return within(group)
    .getAllByRole('menuitemradio')
    .map((row) => (row.textContent ?? '').trim());
};

const routeGroupLabels = (menu: HTMLElement): string[] => within(menu)
  .getAllByRole('group')
  .map((group) => group.getAttribute('aria-label') ?? '');

const routeHeadingCount = (menu: HTMLElement): number =>
  menu.querySelectorAll('[data-composer-route-heading]').length;

/* ─── The readings ───────────────────────────────────────────────────────── */

test('(a) rows are grouped by route: the default keeps the bare models, each binding keeps its own', () => {
  const view = renderInterface();
  const menu = openModelList();

  assert.ok(menu, 'premise: the model menu must be open');
  assert.equal(state.calls.length, 0, 'premise: opening the menu selects nothing');

  assert.deepEqual(
    routeGroupLabels(menu),
    ['Default route', 'FJDAC Local'],
    'the assistant is fixed by the session; its routes are the second axis',
  );
  assert.deepEqual(
    groupRowLabels(menu, 'Default route'),
    ['gpt-5.6-terra', 'gpt-5.6-sol'],
    'the bare rows live under the default route',
  );
  assert.deepEqual(
    groupRowLabels(menu, 'FJDAC Local'),
    ['gpt-5.6-terra', 'my-model'],
    'a built-in variant and a custom entry bound to the same provider share that route',
  );
  assert.equal(routeHeadingCount(menu), 2, 'two routes get two headings');
  assert.equal(
    within(menu).getAllByRole('menuitemradio').length,
    4,
    'the menu renders exactly the catalog rows, never a fabricated one',
  );

  view.unmount();
});

test('(b) selecting a variant sends model + binding id; the trigger shows the human route label', () => {
  const view = renderInterface();
  const menu = openModelList();

  const variant = within(within(menu).getByRole('group', { name: 'FJDAC Local' }))
    .getByRole('menuitemradio', { name: 'gpt-5.6-terra' });
  fireEvent.click(variant);

  assert.deepEqual(
    state.calls,
    [{ provider: 'codex', model: 'gpt-5.6-terra', sessionId: SESSION_ID, modelProviderId: 'fjdac' }],
    'clicking a variant must hand the whole identity to selectProviderModel',
  );
  view.unmount();

  state.calls = [];
  state.selection = { model: 'gpt-5.6-terra', modelProviderId: 'fjdac' };
  const settled = renderInterface();
  assert.equal(
    (modelTrigger().textContent ?? '').trim(),
    'gpt-5.6-terra (FJDAC Local)',
    'the collapsed trigger must show the binding label, not the raw slug',
  );
  settled.unmount();
});

test('(c) selecting the bare row sends no provider id', () => {
  const view = renderInterface();
  const menu = openModelList();

  const bare = within(within(menu).getByRole('group', { name: 'Default route' }))
    .getByRole('menuitemradio', { name: 'gpt-5.6-terra' });
  fireEvent.click(bare);

  assert.deepEqual(
    state.calls,
    [{ provider: 'codex', model: 'gpt-5.6-terra', sessionId: SESSION_ID, modelProviderId: null }],
    'the bare row must carry no binding id — absent means "inherit the provider default"',
  );

  view.unmount();
});

test('(c2) a provider the catalog no longer carries has no route or row', () => {
  state.selection = { model: 'gpt-5.6-terra', modelProviderId: 'gone' };
  const view = renderInterface();
  const menu = openModelList();

  assert.equal(
    within(menu).queryByRole('group', { name: 'gone' }),
    null,
    'a deleted provider must not become a route of its own',
  );
  assert.equal(
    within(menu).queryAllByRole('menuitemradio', { name: 'gpt-5.6-terra (gone)' }).length,
    0,
    'a variant row may only exist for a (model, binding) row the catalog carries',
  );
  assert.equal(
    (modelTrigger().textContent ?? '').trim(),
    'gpt-5.6-terra (gone)',
    'the trigger keeps reporting the session\'s recorded binding',
  );

  view.unmount();
});

test('(c3) a blank provider id is the bare identity, not an empty variant', () => {
  state.options = [
    { value: 'gpt-5.6-terra', label: 'gpt-5.6-terra', modelProviderId: '   ' },
  ];
  const view = renderInterface();
  const menu = openModelList();

  assert.deepEqual(routeGroupLabels(menu), ['Default route'], 'a blank id is the default route');
  assert.deepEqual(
    groupRowLabels(menu, 'Default route'),
    ['gpt-5.6-terra'],
    'a whitespace-only provider id must read as the bare row, never as "()"',
  );
  assert.equal(routeHeadingCount(menu), 0, 'one route needs no heading');

  view.unmount();
});

test('(d) the menu is one model list grouped by route — not by model, and not a provider picker', () => {
  const view = renderInterface();
  const menu = openModelList();

  assert.equal(document.querySelectorAll('select').length, 0, 'the composer must not grow a provider <select>');
  assert.equal(screen.queryAllByRole('combobox').length, 0, 'neither a model nor a provider combobox may appear');

  assert.deepEqual(
    routeGroupLabels(menu),
    ['Default route', 'FJDAC Local'],
    'the group labels are routes, in catalog order',
  );
  assert.equal(
    within(menu).queryByRole('group', { name: 'gpt-5.6-terra' }),
    null,
    'a model must never be a group',
  );
  assert.equal(
    within(menu).queryByRole('group', { name: 'codex' }),
    null,
    'the assistant is fixed by the session and must never become a group',
  );

  view.unmount();
});

test('(d2) expansion follows the catalog, not the provider name: the same rows appear for claude', () => {
  state.provider = 'claude';
  state.calls = [];
  state.options = [
    { value: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
    {
      value: 'claude-sonnet-4-5',
      label: 'claude-sonnet-4-5 · fjdac',
      modelProviderId: 'fjdac',
      binding: { id: 'fjdac', label: 'FJDAC Local' },
    },
  ];
  const view = renderInterface();
  const menu = openModelList();

  assert.deepEqual(routeGroupLabels(menu), ['Default route', 'FJDAC Local']);
  assert.deepEqual(
    groupRowLabels(menu, 'FJDAC Local'),
    ['claude-sonnet-4-5'],
    'the same catalog shape must expand the same way under another provider name',
  );

  fireEvent.click(
    within(within(menu).getByRole('group', { name: 'FJDAC Local' }))
      .getByRole('menuitemradio', { name: 'claude-sonnet-4-5' }),
  );
  assert.deepEqual(
    state.calls,
    [{ provider: 'claude', model: 'claude-sonnet-4-5', sessionId: SESSION_ID, modelProviderId: 'fjdac' }],
    'the binding id must reach the write under any provider, not only codex',
  );

  view.unmount();
});

test('(d3) the menu source carries no provider-name branch and no private suffix parser', () => {
  const source = readFileSync(
    path.join(process.cwd(), 'src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx'),
    'utf8',
  );
  assert.doesNotMatch(
    source,
    /(?:provider|state\.provider)\s*===\s*['"]codex['"]/,
    'the composer model menu must not branch on the provider name',
  );
  assert.doesNotMatch(
    source,
    /['"]codex['"]\s*===\s*provider/,
    'the composer model menu must not branch on the provider name (reversed comparison)',
  );
  assert.match(source, /normalizeModelRoutes/, 'the menu consumes the shared normalizer');
  assert.doesNotMatch(source, /const modelNameOf|const groupModelOptions/, 'the private copy is gone');
});

test('(e) a single-route menu draws no route heading and spells the binding on the row', () => {
  state.options = [
    {
      value: 'my-model',
      label: 'my-model · fjdac',
      modelProviderId: 'fjdac',
      binding: { id: 'fjdac', label: 'FJDAC Local' },
      isCustom: true,
      recordId: 7,
    },
  ];
  state.selection = { model: 'my-model', modelProviderId: 'fjdac' };
  const view = renderInterface();
  const menu = openModelList();

  assert.deepEqual(routeGroupLabels(menu), ['FJDAC Local'], 'the one route still names its identity');
  assert.equal(routeHeadingCount(menu), 0, 'a single route needs no second level');
  assert.deepEqual(
    groupRowLabels(menu, 'FJDAC Local'),
    ['my-model (FJDAC Local)'],
    'with no heading the row carries the binding, so the identity stays visible',
  );
  assert.equal((modelTrigger().textContent ?? '').trim(), 'my-model (FJDAC Local)');

  view.unmount();
});
