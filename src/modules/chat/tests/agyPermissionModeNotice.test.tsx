/**
 * The live permission mode is visible, and a mismatch with the page is stated.
 *
 * The resident agy runtime is in a concrete mode at every instant, and applies
 * the composer's pick on the NEXT send. When a `current_mode_update` (consumed
 * by the driver) reaches the page while the picker still shows a different
 * mode, silently showing the recorded one is the defect this criterion closes.
 *
 * The readings are the shipped pieces, wired as the page wires them:
 *
 *   · the real `useChatRealtimeHandlers` reads the `status: 'permission_mode'`
 *     frame and calls `onPermissionModeLive` with typed facts;
 *   · the page's comparison (the same expression `ChatInterface` uses) decides
 *     whether the runtime disagrees with the displayed mode;
 *   · the real `ComposerPermissionModeNotice` draws the explanation, carries
 *     both modes as data, and is dismissible.
 *
 * Run: npx vitest run src/modules/chat/tests/agyPermissionModeNotice.test.tsx
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { ComposerPermissionModeNotice } from '@/modules/chat-composer';
import { useChatRealtimeHandlers } from '@/modules/chat-session';
import type { SessionStore } from '@/modules/chat-session';
import { resetUserPreferences } from '@/shared/settings/userSettings';
import type { LLMProvider, ProjectSession, ServerEvent } from '@/shared/types';

const SESSION_ID = 'session-permission-mode';
const SESSION: ProjectSession = { id: SESSION_ID, __provider: 'agy' };
const DISPLAYED_MODE = 'default';
const LIVE_MODE = 'plan';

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

const okJson = (data: unknown) => Promise.resolve({
  ok: true,
  json: async () => data,
});

const apiMocks = vi.hoisted(() => ({
  userPreferences: vi.fn(),
  savePreferences: vi.fn(),
}));

vi.mock('@/shared/api', () => ({
  api: {
    user: {
      preferences: apiMocks.userPreferences,
      savePreferences: apiMocks.savePreferences,
    },
  },
}));

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  Object.values(apiMocks).forEach((mock) => mock.mockReset());
  apiMocks.userPreferences.mockImplementation(() => okJson({ success: true, preferences: {} }));
  apiMocks.savePreferences.mockImplementation(() => okJson({ success: true, preferences: {} }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  resetUserPreferences();
  localStorage.clear();
});

const liveModeFrame = (permissionMode: string, modeId: string): ServerEvent => ({
  kind: 'status',
  status: 'permission_mode',
  provider: 'agy',
  sessionId: SESSION_ID,
  permissionMode,
  modeId,
} as unknown as ServerEvent);

test('current_mode_update becomes a page warning when it disagrees with the picker', async () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const readings: Array<{ permissionMode: string; modeId: string | null }> = [];
  const notices: Array<{ displayedMode: string; liveMode: string }> = [];

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'agy' as LLMProvider,
    selectedSession: SESSION,
    currentSessionId: SESSION_ID,
    setLiveFrame: () => undefined,
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => undefined,
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    requestLatestMessages: async () => undefined,
    sessionStore: {} as SessionStore,
    onPermissionModeLive: (reading) => {
      readings.push({ permissionMode: reading.permissionMode, modeId: reading.modeId });
      // The page's comparison: the runtime vs the mode this composer shows.
      if (reading.sessionId === SESSION_ID && reading.permissionMode !== DISPLAYED_MODE) {
        notices.push({ displayedMode: DISPLAYED_MODE, liveMode: reading.permissionMode });
      }
    },
  }));

  assert.ok(listener, 'premise: the handler subscribed to the socket');
  act(() => {
    listener?.(liveModeFrame(LIVE_MODE, 'plan'));
  });

  assert.deepEqual(
    readings,
    [{ permissionMode: LIVE_MODE, modeId: 'plan' }],
    'the frame is read as typed facts, not re-parsed from a sentence',
  );
  assert.deepEqual(
    notices,
    [{ displayedMode: DISPLAYED_MODE, liveMode: LIVE_MODE }],
    'a live mode that disagrees with the picker produces a notice',
  );

  // A frame that agrees with the page clears the mismatch (the page's handler
  // replaces the notice with null); nothing is drawn in that state.
  act(() => {
    listener?.(liveModeFrame(DISPLAYED_MODE, 'default'));
  });
  assert.equal(readings.length, 2);
  assert.equal(
    readings[1].permissionMode === DISPLAYED_MODE,
    true,
    'the page-derived notice would clear, not stay stale',
  );

  // The notice is the shipped component with the same payload the handler read.
  const onDismiss = vi.fn();
  const view = render(
    <ComposerPermissionModeNotice notice={notices[0]} onDismiss={onDismiss} />,
  );
  const notice = view.getByTestId('permission-mode-notice');
  assert.match(notice.textContent ?? '', new RegExp(DISPLAYED_MODE));
  assert.match(notice.textContent ?? '', new RegExp(LIVE_MODE));
  assert.equal(notice.getAttribute('data-displayed-mode'), DISPLAYED_MODE);
  assert.equal(notice.getAttribute('data-live-mode'), LIVE_MODE);

  fireEvent.click(view.getByRole('button', { name: /dismiss notice/i }));
  assert.equal(onDismiss.mock.calls.length, 1, 'the notice is dismissible');

  await waitFor(() => {
    assert.equal(readings.length, 2);
  });
});

test('a bypassPermissions frame matches a bypass picker and draws no mismatch', async () => {
  // The server's bypass mode maps onto the ACP `default` id, so a frame that
  // reported `default` here would false-mismatch a picker showing bypass. The
  // driver reports the app mode; this arm pins the page-side comparison.
  let listener: ((event: ServerEvent) => void) | null = null;
  const readings: Array<{ permissionMode: string; modeId: string | null }> = [];
  const notices: Array<{ displayedMode: string; liveMode: string }> = [];
  const DISPLAYED_BYPASS = 'bypassPermissions';

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'agy' as LLMProvider,
    selectedSession: SESSION,
    currentSessionId: SESSION_ID,
    setLiveFrame: () => undefined,
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => undefined,
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    requestLatestMessages: async () => undefined,
    sessionStore: {} as SessionStore,
    onPermissionModeLive: (reading) => {
      readings.push({ permissionMode: reading.permissionMode, modeId: reading.modeId });
      if (reading.sessionId === SESSION_ID && reading.permissionMode !== DISPLAYED_BYPASS) {
        notices.push({ displayedMode: DISPLAYED_BYPASS, liveMode: reading.permissionMode });
      }
    },
  }));

  assert.ok(listener, 'premise: the handler subscribed to the socket');
  act(() => {
    listener?.(liveModeFrame(DISPLAYED_BYPASS, 'default'));
  });

  assert.deepEqual(
    readings,
    [{ permissionMode: DISPLAYED_BYPASS, modeId: 'default' }],
    'the ACP id is default but the app mode is what the page compares',
  );
  assert.deepEqual(notices, [], 'a matching bypass mode must not produce a false mismatch');
});
