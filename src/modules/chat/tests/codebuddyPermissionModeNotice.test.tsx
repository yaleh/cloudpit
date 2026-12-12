/**
 * CodeBuddy's live permission mode reaches the page and a mismatch is explained.
 *
 * The resident CodeBuddy runtime is in a concrete mode at every instant, and
 * applies the composer's pick on the NEXT send. Once the host publishes that
 * reading as a `status: 'permission_mode'` frame (`codebuddy-live-mode-readback`
 * produces it), a page still showing a different picker mode would be quietly
 * wrong; the notice is what makes the disagreement visible.
 *
 * The readings are the shipped pieces, wired exactly as `ChatInterface` wires
 * them:
 *
 *   · the real `useChatRealtimeHandlers` reads the frame and calls
 *     `onPermissionModeLive` with typed facts (`modeId` verbatim, never parsed
 *     from a sentence), and the control frame never reaches the transcript;
 *   · the real `usePermissionModeNotice` compares it with the displayed mode,
 *     clears on agreement, and resets when the viewed session changes;
 *   · the real `ComposerPermissionModeNotice` draws the explanation.
 *
 * Run: npx vitest run src/modules/chat/tests/codebuddyPermissionModeNotice.test.tsx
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
import { usePermissionModeNotice } from '@/modules/chat/hooks/useComposerControlNotices';
import { resetUserPreferences } from '@/shared/settings/userSettings';
import type { LLMProvider, ServerEvent } from '@/shared/types';

const SESSION_ID = 'codebuddy-permission-mode';
const OTHER_SESSION_ID = 'codebuddy-permission-mode-other';
/** The picker shows the permissive mode; the runtime reports the asking one. */
const DISPLAYED_MODE = 'bypassPermissions';
const LIVE_MODE = 'default';
/**
 * Deliberately unlike `permissionMode`, so "modeId passed verbatim" is proven
 * rather than satisfied by a value that happens to equal the app's mode word.
 */
const LIVE_MODE_ID = 'codebuddy-acp-mode-default';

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

const permissionModeFrame = (options: {
  permissionMode: string;
  modeId: string;
  sessionId?: string;
}): ServerEvent => ({
  kind: 'status',
  status: 'permission_mode',
  provider: 'codebuddy',
  sessionId: options.sessionId ?? SESSION_ID,
  permissionMode: options.permissionMode,
  modeId: options.modeId,
} as unknown as ServerEvent);

type PageProps = {
  displayedMode: string;
  viewSessionId: string | null;
};

/**
 * Mounts the same two hooks `ChatInterface` uses, in the same wiring: the
 * handler publishes a live reading into the notice hook.
 */
function renderPage(initialProps: PageProps) {
  let listener: ((event: ServerEvent) => void) | null = null;
  const readings: Array<{ permissionMode: string; modeId: string | null }> = [];
  const appendRealtime = vi.fn();
  const sessionStore = {
    appendRealtime,
    finalizeStreaming: vi.fn(),
    updateStreaming: vi.fn(),
  } as unknown as SessionStore;

  const hook = renderHook(
    ({ displayedMode, viewSessionId }: PageProps) => {
      const noticeState = usePermissionModeNotice({ displayedMode, viewSessionId });
      useChatRealtimeHandlers({
        isActive: true,
        subscribe: (fn) => {
          listener = fn;
          return () => { listener = null; };
        },
        provider: 'codebuddy' as LLMProvider,
        selectedSession: viewSessionId ? { id: viewSessionId, __provider: 'codebuddy' } : null,
        currentSessionId: viewSessionId,
        setLiveFrame: () => undefined,
        pendingPermissionRequests: [],
        setPendingPermissionRequests: () => undefined,
        streamTimerRef: { current: null },
        accumulatedStreamRef: { current: '' },
        lastSeqRef: { current: new Map() },
        statusCheckSentAtRef: { current: new Map() },
        requestLatestMessages: async () => undefined,
        sessionStore,
        onPermissionModeLive: (reading) => {
          readings.push({ permissionMode: reading.permissionMode, modeId: reading.modeId });
          noticeState.onLive(reading);
        },
      });
      return noticeState;
    },
    { initialProps },
  );

  return {
    hook,
    readings,
    appendRealtime,
    getListener: () => listener,
    emit: (event: ServerEvent) => {
      const current = listener;
      assert.ok(current, 'premise: the handler subscribed to the socket');
      act(() => {
        current?.(event);
      });
    },
  };
}

test('a codebuddy live mode that disagrees with the picker is explained, and agreement clears it', async () => {
  const page = renderPage({ displayedMode: DISPLAYED_MODE, viewSessionId: SESSION_ID });

  page.emit(permissionModeFrame({ permissionMode: LIVE_MODE, modeId: LIVE_MODE_ID }));

  // The frame is read as typed facts; `modeId` is forwarded verbatim, not
  // re-derived from the app-level mode word.
  assert.deepEqual(
    page.readings,
    [{ permissionMode: LIVE_MODE, modeId: LIVE_MODE_ID }],
    'the handler reads the frame as typed facts with modeId verbatim',
  );
  assert.equal(
    page.appendRealtime.mock.calls.length,
    0,
    'the permission_mode control frame is never appended to the transcript',
  );

  await waitFor(() => {
    assert.deepEqual(
      page.hook.result.current.notice,
      { displayedMode: DISPLAYED_MODE, liveMode: LIVE_MODE },
      'a live mode that disagrees with the picker produces a notice',
    );
  });

  // The notice is the shipped component drawing the same payload the page read.
  const notice = page.hook.result.current.notice;
  assert.ok(notice, 'premise: the page holds a notice to render');
  const onDismiss = vi.fn();
  const view = render(<ComposerPermissionModeNotice notice={notice} onDismiss={onDismiss} />);
  const rendered = view.getByTestId('permission-mode-notice');
  assert.match(
    rendered.textContent ?? '',
    /This page shows "bypassPermissions" but the running session is in "default" mode\./,
    'ComposerPermissionModeNotice renders the composer.permissionModeMismatch copy',
  );
  assert.equal(rendered.getAttribute('data-displayed-mode'), DISPLAYED_MODE);
  assert.equal(rendered.getAttribute('data-live-mode'), LIVE_MODE);

  fireEvent.click(view.getByRole('button', { name: /dismiss notice/i }));
  assert.equal(onDismiss.mock.calls.length, 1, 'the notice is dismissible');

  // A frame that agrees with the picker clears the mismatch instead of leaving
  // it stale, and is not appended to the transcript either.
  page.emit(permissionModeFrame({ permissionMode: DISPLAYED_MODE, modeId: 'codebuddy-acp-mode-bypass' }));
  assert.equal(page.readings.length, 2);
  await waitFor(() => {
    assert.equal(
      page.hook.result.current.notice,
      null,
      'an agreeing frame clears the notice',
    );
  });
  assert.equal(
    page.appendRealtime.mock.calls.length,
    0,
    'the agreeing control frame is never appended to the transcript',
  );
});

test('moving the viewed session resets the notice and ignores the old session\'s frames', async () => {
  const page = renderPage({ displayedMode: DISPLAYED_MODE, viewSessionId: SESSION_ID });

  page.emit(permissionModeFrame({ permissionMode: LIVE_MODE, modeId: LIVE_MODE_ID }));
  await waitFor(() => {
    assert.ok(page.hook.result.current.notice, 'premise: a mismatch is showing');
  });

  // The page moves to a different session: the explanation belongs to the old
  // view and must not survive the switch.
  page.hook.rerender({ displayedMode: DISPLAYED_MODE, viewSessionId: OTHER_SESSION_ID });
  await waitFor(() => {
    assert.equal(page.hook.result.current.notice, null, 'switching session resets the notice');
  });

  // A frame for the session we no longer view cannot raise a notice.
  page.emit(permissionModeFrame({ permissionMode: LIVE_MODE, modeId: LIVE_MODE_ID }));
  assert.equal(page.readings.length, 2, 'the handler still forwards every frame it reads');
  await waitFor(() => {
    assert.equal(
      page.hook.result.current.notice,
      null,
      'a reading from a non-viewed session is ignored',
    );
  });
});
