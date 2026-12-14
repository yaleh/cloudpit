/**
 * The no-rewind fallback, on the wire.
 *
 * THE CLAIM. "Edit as new message" copies the text back and sends it as an
 * ordinary `chat.send`: no `anchorId`, no `replacesAnchorId`, no `chat.edit-send`.
 * The conversation is not rewound, so nothing in the frame may claim that it
 * was. This is the negative control for the fallback: if someone reroutes it
 * through `editingAnchorId` (the true rewind path), the first assertion below
 * goes red on the frame type and the second on the anchor.
 *
 * WHAT IS REAL. The shipped `useChatProviderState` and `useChatComposerState`,
 * wired the way `ChatInterface` wires them; `/api/providers/capabilities` is a
 * stubbed HTTP answer that says dsh cannot rewind, exactly as the shipped matrix
 * does. The positive control beside it (a real anchored edit) proves the same
 * composer still produces `chat.edit-send` when a rewind-capable path is used —
 * so the test discriminates between the two, rather than only asserting an
 * absence.
 *
 * Run: npx vitest run src/modules/chat/tests/editAsNewFallbackWire.test.tsx
 */

import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { resetChatDrafts } from '@/shared/api/chatDrafts';
import { resetUserPreferences, writeUserPreference } from '@/shared/settings/userSettings';
import type { ChatMessage, Project, ProjectSession, ServerEvent } from '@/shared/types';

const PROJECT: Project = {
  projectId: 'project-agy',
  displayName: 'Repo',
  fullPath: '/repo',
};

const SESSION: ProjectSession = { id: 'session-dsh' };
const CODEBUDDY_SESSION: ProjectSession = { id: 'session-codebuddy', __provider: 'codebuddy' };
const AGY_SESSION: ProjectSession = { id: 'session-agy', __provider: 'agy' };

/**
 * The capability matrix, stubbed rather than fetched. dsh is a measured
 * no-rewind provider (its ACP surface has no fork/edit facet); codebuddy and
 * agy are true-rewind providers. Phase 2 makes every agy prompt an anchor, so
 * agy is a positive control here as well as the provider whose failed
 * replacement this file pins.
 */
const CAPABILITIES = {
  providers: [
    {
      provider: 'dsh',
      permissionModes: ['acceptEdits', 'default', 'plan'],
      defaultPermissionMode: 'acceptEdits',
      supportsMessageEditing: false,
      supportsSessionForking: false,
      supportsEffort: false,
    },
    {
      provider: 'codebuddy',
      permissionModes: ['bypassPermissions', 'default'],
      defaultPermissionMode: 'bypassPermissions',
      supportsMessageEditing: true,
      supportsSessionForking: false,
      supportsEffort: false,
    },
    {
      provider: 'agy',
      permissionModes: ['acceptEdits', 'default', 'plan'],
      defaultPermissionMode: 'acceptEdits',
      supportsMessageEditing: true,
      supportsSessionForking: false,
      supportsEffort: false,
    },
  ],
};

const state = vi.hoisted(() => ({
  sent: [] as Array<Record<string, unknown>>,
  /**
   * The frame listener the composer's delivery machine installed. The failure
   * leg hands it a `protocol_error`, which is exactly how the shipped gateway
   * refuses a replacement (`EDIT_NOT_SUPPORTED`, `EDIT_REWIND_FAILED`, …).
   */
  listeners: [] as Array<(event: ServerEvent) => void>,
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
      sessionActiveModel: () => okJson({ success: true, data: null }),
      setSessionActiveModel: () => okJson({ success: true, data: null }),
      setSessionActiveEffort: () => okJson({ success: true, data: null }),
      createSession: () => okJson({
        success: true,
        data: { sessionId: 'server-minted-session', sessionName: 'new chat' },
      }),
      createModel: () => okJson({ success: true, data: null }),
      updateModel: () => okJson({ success: true, data: null }),
      removeModel: () => okJson({ success: true, data: null }),
    },
  },
}));

/** The two hooks wired the way `ChatInterface` wires them. */
const renderWiredChat = async (session: ProjectSession | null, provider: string) => {
  writeUserPreference('selectedProvider', provider);
  const { useChatProviderState } = await import('@/modules/chat-session');
  const { useChatComposerState } = await import('@/modules/chat-composer');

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
      subscribe: (listener: (event: ServerEvent) => void) => {
        state.listeners.push(listener);
        return () => {
          state.listeners = state.listeners.filter((entry) => entry !== listener);
        };
      },
    });
    return { providerState, composerState };
  }, { initialProps: { selectedSession: session } });
};

const USER_MESSAGE = {
  type: 'user',
  content: 'the original question',
  timestamp: '2026-08-23T10:00:00.000Z',
} as unknown as ChatMessage;

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  resetChatDrafts();
  state.sent = [];
  state.listeners = [];
});

afterEach(() => {
  vi.resetModules();
});

test('dsh: the fallback fills the composer and sends chat.send with no anchor', async () => {
  const { result } = await renderWiredChat(SESSION, 'dsh');
  await waitFor(() => {
    assert.equal(result.current.providerState.provider, 'dsh');
    assert.equal(result.current.providerState.supportsMessageEditing, false);
    assert.equal(result.current.providerState.providerCapabilitiesLoaded, true);
  });

  await act(async () => {
    result.current.composerState.beginEditAsNewMessage(USER_MESSAGE);
  });

  assert.equal(result.current.composerState.input, 'the original question');
  assert.equal(
    result.current.composerState.editingAnchorId,
    null,
    'the fallback must not enter the rewind state',
  );
  assert.deepEqual(result.current.composerState.editAsNewSource, { content: 'the original question' });

  await act(async () => {
    result.current.composerState.submitComposerMessage();
  });
  await waitFor(() => {
    assert.equal(state.sent.length, 1, 'the new message went out');
  });

  const frame = state.sent[0];
  assert.equal(frame.type, 'chat.send', 'the fallback is a new message, never chat.edit-send');
  assert.equal(frame.anchorId, undefined, 'no anchor — nothing is being replaced');
  const options = (frame.options ?? {}) as Record<string, unknown>;
  assert.equal(
    'replacesAnchorId' in options,
    false,
    'the optimistic row must not be tagged as a replacement',
  );
  assert.equal(result.current.composerState.editAsNewSource, null, 'the banner retires with the send');
});

test('dsh: cancelling the fallback leaves no banner and no edit state', async () => {
  const { result } = await renderWiredChat(SESSION, 'dsh');
  await waitFor(() => {
    assert.equal(result.current.providerState.supportsMessageEditing, false);
  });

  await act(async () => {
    result.current.composerState.beginEditAsNewMessage(USER_MESSAGE);
  });
  await act(async () => {
    result.current.composerState.cancelEditAsNewMessage();
  });

  assert.equal(result.current.composerState.input, '');
  assert.equal(result.current.composerState.editAsNewSource, null);
  assert.equal(result.current.composerState.editingAnchorId, null);
});

test('positive control: a true anchored edit still sends chat.edit-send', async () => {
  const { result } = await renderWiredChat(CODEBUDDY_SESSION, 'codebuddy');
  await waitFor(() => {
    assert.equal(result.current.providerState.provider, 'codebuddy');
    assert.equal(result.current.providerState.supportsMessageEditing, true);
  });

  await act(async () => {
    result.current.composerState.beginEditMessage({
      ...USER_MESSAGE,
      transcriptAnchorId: 'cb-row-u1',
    } as ChatMessage);
  });
  assert.equal(result.current.composerState.editingAnchorId, 'cb-row-u1');

  await act(async () => {
    await result.current.composerState.handleSubmit({ preventDefault: () => undefined } as never);
  });
  await waitFor(() => {
    assert.equal(state.sent.length, 1);
  });

  // The discriminating reading: the same composer emits the rewind frame here,
  // so `chat.send` above cannot be satisfied by an implementation that rerouted
  // the fallback through this path.
  assert.equal(state.sent[0].type, 'chat.edit-send');
  assert.equal(state.sent[0].anchorId, 'cb-row-u1');
});

test('agy: a refused chat.edit-send keeps the draft and the anchor, and the retry stays an edit', async () => {
  const { result } = await renderWiredChat(AGY_SESSION, 'agy');
  await waitFor(() => {
    assert.equal(result.current.providerState.provider, 'agy');
    assert.equal(result.current.providerState.supportsMessageEditing, true);
    assert.equal(result.current.providerState.providerCapabilitiesLoaded, true);
  });

  await act(async () => {
    result.current.composerState.beginEditMessage({
      ...USER_MESSAGE,
      transcriptAnchorId: 'agy-user-2',
    } as ChatMessage);
  });
  assert.equal(result.current.composerState.editingAnchorId, 'agy-user-2');

  await act(async () => {
    await result.current.composerState.handleSubmit({ preventDefault: () => undefined } as never);
  });
  await waitFor(() => {
    assert.equal(state.sent.length, 1);
  });
  assert.equal(state.sent[0].type, 'chat.edit-send', 'the first press is a replacement');

  // The server refuses the replacement — a fork/version/profile failure is
  // reported as a `protocol_error`, and its `history_truncated` never arrives.
  // The composer must keep everything the retry needs.
  await act(async () => {
    for (const listener of state.listeners) {
      listener({
        kind: 'protocol_error',
        sessionId: AGY_SESSION.id,
        code: 'EDIT_NOT_SUPPORTED',
        error: 'agy cannot fork this message',
      } as unknown as ServerEvent);
    }
  });
  // The server ANSWERED and refused the replacement. The dock must not claim an
  // unreachable server: `sendFailed` stays false and the transcript's own
  // protocol-error row carries the reason. What the retry needs — the draft and
  // the replacement anchor — is restored by the `refused` settle.
  await waitFor(() => {
    assert.equal(
      result.current.composerState.editingAnchorId,
      'agy-user-2',
      'the refused settle restores the replacement anchor',
    );
  });
  assert.equal(result.current.composerState.sendFailed, false, 'a refusal is not a dead server');
  assert.equal(result.current.composerState.input, 'the original question', 'the draft survives the refusal');
  assert.equal(
    result.current.composerState.editingAnchorId,
    'agy-user-2',
    'the replacement anchor survives the refusal, so a retry is still an edit',
  );

  await act(async () => {
    await result.current.composerState.handleSubmit({ preventDefault: () => undefined } as never);
  });
  await waitFor(() => {
    assert.equal(state.sent.length, 2);
  });

  // The discriminating reading: the retry replaces the same message. An
  // implementation that quietly dropped the anchor would send `chat.send` here
  // and leave the original turn (and everything after it) in place.
  assert.equal(state.sent[1].type, 'chat.edit-send');
  assert.equal(state.sent[1].anchorId, 'agy-user-2');
  assert.equal(
    state.sent.some((frame) => frame.type === 'chat.send'),
    false,
    'a refused edit must never degrade into a new-message send',
  );
});
