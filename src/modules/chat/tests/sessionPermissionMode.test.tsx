import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { ComposerRecoveryPermissionModeNotice } from '@/modules/chat-composer';
import { readRecoveryPermissionModeNotice } from '@/modules/chat/utils/recoveryPermissionModeNotice';
import { resetChatDrafts } from '@/shared/api/chatDrafts';
import { resetUserPreferences, writeUserPreference } from '@/shared/settings/userSettings';
import type { Project, ProjectSession } from '@/shared/types';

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

/**
 * The permission mode used to live in two localStorage keys, one per session
 * (`permissionMode-<sessionId>`) and one per provider for the "default mode of a
 * new chat" preference (`permissionMode-last-<provider>`). Both are gone: the
 * mode is a session attribute the server records when a message actually
 * carries it, and switching the mode in the composer is not a write of any
 * kind. These tests drive the real hooks, so what they pin is the behaviour the
 * composer has, not a description of it.
 *
 * The two halves of the rule are covered here: what an open session shows, and
 * what a brand-new chat does with a pick that has nothing to attach to yet.
 */

const PROJECT: Project = {
  projectId: 'project-1',
  displayName: 'Project One',
  fullPath: '/tmp/project-one',
};

const SESSION: ProjectSession = { id: 'session-1' };

/**
 * The capability matrix, stubbed rather than fetched.
 *
 * `defaultPermissionMode` is deliberately *not* the first entry: with the real
 * claude matrix both are `default`, so a test written against it could not tell
 * "fell back to the provider default" apart from "kept the initial state".
 */
const CAPABILITIES = {
  providers: [
    {
      provider: 'claude',
      permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
      defaultPermissionMode: 'acceptEdits',
      supportsMessageEditing: true,
      supportsSessionForking: true,
      supportsEffort: false,
    },
  ],
};

const state = vi.hoisted(() => ({
  /** Every request the client makes, so "nothing was written" is checkable. */
  calls: [] as string[],
  activeModel: { success: true, data: null } as unknown,
  createdSessionId: 'server-minted-session',
  sent: [] as Array<Record<string, unknown>>,
}));

const okJson = (data: unknown) => Promise.resolve({
  ok: true,
  json: async () => data,
});

vi.mock('@/shared/api', () => ({
  api: {
    user: {
      preferences: () => okJson({ success: true, preferences: {} }),
      savePreferences: () => okJson({ success: true, preferences: {} }),
      drafts: () => okJson({ success: true, drafts: [] }),
      saveDraft: () => okJson({ success: true }),
      deleteDraft: () => okJson({ success: true }),
    },
    commands: {
      list: () => okJson({ success: true, builtIn: [], custom: [], commands: [] }),
      execute: () => okJson({ success: true }),
    },
    files: { search: () => okJson({ success: true, files: [] }) },
    getFileIndex: () => okJson({ files: [], truncated: false }),
    assets: { uploadFiles: () => okJson({ success: true, attachments: [] }) },
    providers: {
      skills: () => okJson({ success: true, data: { skills: [] } }),
      models: () => okJson({ success: true, data: null }),
      capabilities: () => okJson({ success: true, data: CAPABILITIES }),
      sessionActiveModel: (provider: string, sessionId: string) => {
        state.calls.push(`read:${provider}:${sessionId}`);
        return okJson(state.activeModel);
      },
      setSessionActiveModel: () => {
        state.calls.push('write:model');
        return okJson({ success: true, data: null });
      },
      setSessionActiveEffort: () => {
        state.calls.push('write:effort');
        return okJson({ success: true, data: null });
      },
      createSession: () => {
        state.calls.push('create:session');
        return okJson({
          success: true,
          data: { sessionId: state.createdSessionId, sessionName: 'brand new chat' },
        });
      },
      createModel: () => okJson({ success: true, data: null }),
      updateModel: () => okJson({ success: true, data: null }),
      removeModel: () => okJson({ success: true, data: null }),
    },
  },
}));

const renderProviderState = async (session: ProjectSession | null) => {
  const { useChatProviderState } = await import(
    '@/modules/chat-session'
  );
  return renderHook(() =>
    useChatProviderState({ selectedSession: session, selectedProject: PROJECT }),
  );
};

/**
 * The two hooks wired the way `ChatInterface` wires them, which is the only
 * place the whole rule is visible: the provider hook decides which mode the
 * composer holds, and the composer is what puts it on the wire.
 */
const renderWiredChat = async (session: ProjectSession | null) => {
  const { useChatProviderState } = await import(
    '@/modules/chat-session'
  );
  const { useChatComposerState } = await import(
    '@/modules/chat-composer'
  );

  return renderHook(({ selectedSession }: { selectedSession: ProjectSession | null }) => {
    const providerState = useChatProviderState({
      selectedSession,
      selectedProject: PROJECT,
    });
    const composerState = useChatComposerState({
      selectedProject: PROJECT,
      selectedSession,
      currentSessionId: selectedSession?.id ?? null,
      provider: providerState.provider,
      permissionMode: providerState.permissionMode,
      cyclePermissionMode: providerState.cyclePermissionMode,
      resolvePermissionModeForProvider: providerState.resolvePermissionModeForProvider,
      currentProviderModel: providerState.currentProviderModel,
      currentProviderEffort: providerState.currentProviderEffort,
      isLoading: false,
      canAbortSession: false,
      sendMessage: (message: unknown) => {
        state.sent.push(message as Record<string, unknown>);
      },
      scrollToBottom: () => undefined,
      addMessage: () => undefined,
      setIsUserScrolledUp: () => undefined,
      setPendingPermissionRequests: providerState.setPendingPermissionRequests,
    });
    return { providerState, composerState };
  }, { initialProps: { selectedSession: session } });
};

const legacyPermissionModeKeys = () => Object.keys(localStorage)
  .filter((key) => key.startsWith('permissionMode-'));

beforeEach(() => {
  localStorage.clear();
  // Two module-level singletons outlive localStorage.clear(), so one test's
  // writes would otherwise leak into the next.
  resetUserPreferences();
  resetChatDrafts();
  state.calls = [];
  state.sent = [];
  state.activeModel = { success: true, data: null };
});

afterEach(() => {
  vi.resetModules();
});

test('已有会话显示服务端记录的权限模式，而不是本机遗留的值', async () => {
  // A leftover local value for this very session: it must not be preferred
  // over what the server says, and it must not survive the mount either.
  localStorage.setItem('permissionMode-session-1', 'bypassPermissions');
  localStorage.setItem('permissionMode-last-claude', 'plan');
  state.activeModel = {
    success: true,
    data: { model: 'claude-opus-5', effort: null, permissionMode: 'plan', source: 'session' },
  };

  const { result } = await renderProviderState(SESSION);

  await waitFor(() => {
    assert.equal(result.current.permissionMode, 'plan');
  });
  assert.deepEqual(
    legacyPermissionModeKeys(),
    [],
    'the legacy keys are removed rather than migrated, so nothing local can answer for a session',
  );
});

test('服务端未记录（null）时回落 provider 默认模式', async () => {
  state.activeModel = {
    success: true,
    data: { model: 'claude-opus-5', effort: null, permissionMode: null, source: 'session' },
  };

  const { result } = await renderProviderState(SESSION);

  // `null` is not a mode: it means "this session never sent one", which is
  // answered with the provider's own default.
  await waitFor(() => {
    assert.equal(result.current.permissionMode, 'acceptEdits');
  });
});

test('切换模式：不触发任何写请求，也不触碰 localStorage', async () => {
  state.activeModel = {
    success: true,
    data: { model: 'claude-opus-5', effort: null, permissionMode: 'plan', source: 'session' },
  };

  const { result } = await renderProviderState(SESSION);
  await waitFor(() => {
    assert.equal(result.current.permissionMode, 'plan');
  });

  const callsBeforeSwitch = state.calls.length;
  await act(async () => {
    result.current.selectPermissionMode('bypassPermissions');
  });

  // The pick is visible immediately, and it went nowhere: the mode becomes a
  // session attribute when a message carries it, not when the menu is used.
  assert.equal(result.current.permissionMode, 'bypassPermissions');
  assert.deepEqual(state.calls.slice(callsBeforeSwitch), []);
  assert.deepEqual(legacyPermissionModeKeys(), []);
  assert.equal(localStorage.getItem('permissionMode-session-1'), null);
  assert.equal(localStorage.getItem('permissionMode-last-claude'), null);
});

test('全新聊天：模式只留在内存，并随首条消息发出', async () => {
  const { result } = await renderWiredChat(null);

  // The composer opens on the provider default — there is no stored "last mode"
  // to inherit, which is the preference this task deliberately drops.
  await waitFor(() => {
    assert.equal(result.current.providerState.permissionMode, 'acceptEdits');
  });

  await act(async () => {
    result.current.providerState.selectPermissionMode('bypassPermissions');
  });
  assert.equal(result.current.providerState.permissionMode, 'bypassPermissions');

  await act(async () => {
    result.current.composerState.setInput('brand new chat');
  });
  await act(async () => {
    await result.current.composerState.handleSubmit(
      { preventDefault: () => undefined } as never,
    );
  });

  assert.equal(state.sent.length, 1, 'the first message went out');
  const frame = state.sent[0];
  assert.equal(frame.type, 'chat.send');
  assert.equal(frame.sessionId, state.createdSessionId);
  assert.deepEqual(
    (frame.options as Record<string, unknown>)?.permissionMode,
    'bypassPermissions',
    'the composer\'s pick rides the first message to the server, which is what records it',
  );
  assert.deepEqual(
    legacyPermissionModeKeys(),
    [],
    'nothing about a new chat\'s pick is written to storage',
  );
});

test('agy 新聊天默认 bypassPermissions（resident 姿态；能力矩阵未加载时同）', async () => {
  // The capability mock above carries only claude, so agy resolves from
  // FALLBACK_PERMISSION_MODES: its first entry is the default. A resident agy
  // process has nobody guaranteed to answer a permission card, so it opens in
  // the same posture the other resident providers pin; the broker auto-answers
  // pending requests under it.
  writeUserPreference('selectedProvider', 'agy');

  const { result } = await renderProviderState(null);

  await waitFor(() => {
    assert.equal(result.current.provider, 'agy');
  });
  await waitFor(() => {
    assert.equal(result.current.permissionMode, 'bypassPermissions');
  });
  // The asking modes are still available: the default is a default, not a removal.
  assert.ok(result.current.availablePermissionModes.includes('default'));
  assert.ok(result.current.availablePermissionModes.includes('acceptEdits'));
  // The quick-exit resolver must keep `bypassPermissions`, not fall back to
  // acceptEdits — otherwise the banner's button would lie about where it goes.
  assert.equal(
    result.current.resolvePermissionModeForProvider('agy', 'bypassPermissions'),
    'bypassPermissions',
    'the capability-matrix resolver must accept bypass for agy',
  );

  // And the same fallback decides the first message's payload.
  const { result: wired } = await renderWiredChat(null);
  await waitFor(() => {
    assert.equal(wired.current.providerState.provider, 'agy');
  });
  await waitFor(() => {
    assert.equal(wired.current.providerState.permissionMode, 'bypassPermissions');
  });
});

test('codebuddy 新聊天默认 bypassPermissions（resident 姿态，能力矩阵未加载时同）', async () => {
  // The capability mock above carries only claude, so codebuddy resolves from
  // FALLBACK_PERMISSION_MODES: its first entry is the default. This is the
  // first-paint posture a codebuddy resident is opened under.
  writeUserPreference('selectedProvider', 'codebuddy');

  const { result } = await renderProviderState(null);

  await waitFor(() => {
    assert.equal(result.current.provider, 'codebuddy');
  });
  await waitFor(() => {
    assert.equal(result.current.permissionMode, 'bypassPermissions');
  });
  // The asking mode is still available: the default is a default, not a removal.
  assert.ok(result.current.availablePermissionModes.includes('default'));

  // Sending the first message carries it, which is what makes the resident
  // process open under bypass instead of falling back to the CLI's asking mode.
  const { result: wired } = await renderWiredChat(null);
  await waitFor(() => {
    assert.equal(wired.current.providerState.provider, 'codebuddy');
  });
  await waitFor(() => {
    assert.equal(wired.current.providerState.permissionMode, 'bypassPermissions');
  });
});

/**
 * Restore-time provenance arms.
 *
 * The session row records a mode and, since `codebuddy-resident-mode-source`,
 * where it came from. A mode the user did not choose (`inherited`/`legacy`) must
 * be explained and offered an exit; an `explicit` asking mode must not be
 * touched, and an unknown provenance must keep the pre-column behaviour.
 *
 * The notice is the shipped component fed by the shipped derivation (the same
 * expression `ChatInterface` uses), so the assertion is about what the page
 * draws, not a re-implementation of it.
 */
const CODEBUDDY_SESSION: ProjectSession = { id: 'session-1', __provider: 'codebuddy' };

const restoredSelection = (modeSource: unknown) => ({
  success: true,
  data: {
    model: 'codebuddy-model',
    effort: null,
    permissionMode: 'default',
    ...(modeSource === undefined ? {} : { modeSource }),
    source: 'session',
  },
});

const noticeFor = (providerState: {
  permissionMode: string;
  recordedPermissionModeSource: string | null;
  defaultPermissionMode: string;
}) => readRecoveryPermissionModeNotice({
  displayedMode: providerState.permissionMode,
  modeSource: providerState.recordedPermissionModeSource,
  defaultMode: providerState.defaultPermissionMode,
});

test('legacy Always Ask 会话恢复时显示逐项审批提示，且不静默改写模式', async () => {
  writeUserPreference('selectedProvider', 'codebuddy');
  state.activeModel = restoredSelection('legacy');

  const { result } = await renderProviderState(CODEBUDDY_SESSION);
  await waitFor(() => {
    assert.equal(result.current.permissionMode, 'default');
  });
  assert.equal(
    result.current.recordedPermissionModeSource,
    'legacy',
    'the provenance is read from the answer, not inferred from the mode',
  );

  const notice = noticeFor(result.current);
  assert.ok(notice, 'a legacy Always Ask mode must produce the restore notice');
  assert.equal(notice.defaultMode, 'bypassPermissions');
  const view = render(
    <ComposerRecoveryPermissionModeNotice notice={notice} onSwitchToDefault={() => undefined} />,
  );
  assert.match(
    view.getByTestId('recovery-permission-mode-notice').textContent ?? '',
    /one by one/,
    'the page states that tools will need approval one by one',
  );
  assert.equal(
    result.current.permissionMode,
    'default',
    'reading the notice must not rewrite the recorded mode',
  );
});

test('inherited Always Ask 与 legacy 一样显示提示；缺失/未知来源保持现状', async () => {
  writeUserPreference('selectedProvider', 'codebuddy');

  state.activeModel = restoredSelection('inherited');
  const { result: inherited } = await renderProviderState(CODEBUDDY_SESSION);
  await waitFor(() => {
    assert.equal(inherited.current.permissionMode, 'default');
  });
  assert.ok(noticeFor(inherited.current), 'an inherited asking mode must be explained');

  state.activeModel = restoredSelection(undefined);
  const { result: missing } = await renderProviderState(CODEBUDDY_SESSION);
  await waitFor(() => {
    assert.equal(missing.current.permissionMode, 'default');
  });
  assert.equal(missing.current.recordedPermissionModeSource, null);
  assert.equal(noticeFor(missing.current), null, 'no provenance stated keeps the old behaviour');

  state.activeModel = restoredSelection('something-new');
  const { result: unknown } = await renderProviderState(CODEBUDDY_SESSION);
  await waitFor(() => {
    assert.equal(unknown.current.permissionMode, 'default');
  });
  assert.equal(unknown.current.recordedPermissionModeSource, null);
  assert.equal(noticeFor(unknown.current), null, 'an unknown provenance is not guessed as explicit');
});

test('一键切换臂：动作选到 capability default 并随下一次 send 送出；explicit 臂无提示且不改值', async () => {
  writeUserPreference('selectedProvider', 'codebuddy');
  state.activeModel = restoredSelection('legacy');

  const { result } = await renderWiredChat(CODEBUDDY_SESSION);
  await waitFor(() => {
    assert.equal(result.current.providerState.permissionMode, 'default');
  });
  const notice = noticeFor(result.current.providerState);
  assert.ok(notice);

  const view = render(
    <ComposerRecoveryPermissionModeNotice
      notice={notice}
      onSwitchToDefault={() => result.current.providerState.selectPermissionMode(
        result.current.providerState.defaultPermissionMode,
      )}
    />,
  );
  act(() => {
    fireEvent.click(view.getByTestId('recovery-permission-mode-switch'));
  });
  assert.equal(
    result.current.providerState.permissionMode,
    'bypassPermissions',
    'the action selects the provider capability default',
  );

  await act(async () => {
    result.current.composerState.setInput('ship it');
  });
  await act(async () => {
    await result.current.composerState.handleSubmit(
      { preventDefault: () => undefined } as never,
    );
  });
  assert.equal(state.sent.length, 1);
  assert.deepEqual(
    (state.sent[0].options as Record<string, unknown>)?.permissionMode,
    'bypassPermissions',
    'the switched mode rides the next send, which records it as explicit',
  );

  // The explicit arm: the same asking mode, but chosen by the user. No warning
  // and no rewrite — an explicit Always Ask is a valid choice, not an accident.
  state.activeModel = restoredSelection('explicit');
  state.sent = [];
  const { result: explicit } = await renderWiredChat(CODEBUDDY_SESSION);
  await waitFor(() => {
    assert.equal(explicit.current.providerState.permissionMode, 'default');
  });
  assert.equal(explicit.current.providerState.recordedPermissionModeSource, 'explicit');
  assert.equal(noticeFor(explicit.current.providerState), null);

  await act(async () => {
    explicit.current.composerState.setInput('keep asking');
  });
  await act(async () => {
    await explicit.current.composerState.handleSubmit(
      { preventDefault: () => undefined } as never,
    );
  });
  assert.equal(state.sent.length, 1);
  assert.deepEqual(
    (state.sent[0].options as Record<string, unknown>)?.permissionMode,
    'default',
    'the explicit asking mode is sent unchanged',
  );
});
