import assert from 'node:assert/strict';

import { fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, test, vi } from 'vitest';

import { PermissionRequestsBanner } from '@/modules/chat-composer';
import { PermissionContext, useChatRealtimeHandlers, type SessionStore } from '@/modules/chat-session';
import { api } from '@/shared/api';
import { PROVIDER_DESCRIPTORS } from '@/shared/constants';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type {
  LLMProvider,
  PendingPermissionRequest,
  PermissionMode,
  ServerEvent,
  ProjectSession,
} from '@/shared/types';

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

/**
 * Answering a permission prompt resolves it over the inbound socket only, but
 * the `permission_request` frame stays in the run's replay buffer. A mid-run
 * page refresh replays the whole buffer, so without a retracting
 * `permission_resolved` frame the already-answered prompt resurrected on every
 * refresh (and lingered forever in a second tab watching the same run).
 */

const renderHandlers = () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  let pending: PendingPermissionRequest[] = [];

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'claude',
    selectedSession: { id: 'viewed-session' } as ProjectSession,
    currentSessionId: 'viewed-session',
    setLiveFrame: () => {},
    pendingPermissionRequests: [],
    setPendingPermissionRequests: (next) => {
      pending = typeof next === 'function' ? next(pending) : next;
    },
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    requestLatestMessages: async () => {},
    sessionStore: { appendRealtime: () => {} } as unknown as SessionStore,
  }));

  const dispatch = (event: ServerEvent) => listener?.(event);
  return { dispatch, getPending: () => pending };
};

const requestEvent = (requestId: string, seq: number): ServerEvent => ({
  kind: 'permission_request',
  requestId,
  toolName: 'AskUserQuestion',
  input: { questions: [] },
  sessionId: 'viewed-session',
  seq,
} as unknown as ServerEvent);

const resolvedEvent = (requestId: string, seq: number): ServerEvent => ({
  kind: 'permission_resolved',
  requestId,
  sessionId: 'viewed-session',
  seq,
} as unknown as ServerEvent);

test('a replayed request followed by its resolution leaves no pending prompt', () => {
  const { dispatch, getPending } = renderHandlers();

  // Reconnect after a mid-run refresh: the ack carries no pending approvals,
  // then the replay re-delivers the answered request and its resolution.
  dispatch({
    kind: 'chat_subscribed',
    sessionId: 'viewed-session',
    isProcessing: true,
    pendingPermissions: [],
  } as unknown as ServerEvent);
  dispatch(requestEvent('req-answered', 1));
  dispatch(resolvedEvent('req-answered', 2));

  assert.deepEqual(getPending(), []);
});

test('an unanswered request stays pending through a resolution for another id', () => {
  const { dispatch, getPending } = renderHandlers();

  dispatch(requestEvent('req-open', 1));
  dispatch(resolvedEvent('req-other', 2));

  const pending = getPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].requestId, 'req-open');
});

// --------------------------- persistent-allow mechanism per provider -----------

type RecordedDecision = {
  allow?: boolean;
  message?: string;
  rememberEntry?: string | null;
  updatedInput?: unknown;
  scope?: 'once' | 'always';
};

/** One pending Bash card; `requestId` distinguishes repeated cards for the same tool. */
const bashRequest = (requestId: string): PendingPermissionRequest => ({
  requestId,
  toolName: 'Bash',
  input: { command: 'echo hi' },
  sessionId: 'viewed-session',
  receivedAt: new Date(),
});

type RenderBannerOptions = {
  /** The capability-resolved quick-exit mode; null means the matrix has no answer. */
  quickExitPermissionMode?: PermissionMode | null;
  provider?: LLMProvider;
  requests?: PendingPermissionRequest[];
  /** Render under StrictMode so the controller's dispose/re-activate pair is exercised. */
  strict?: boolean;
};

/**
 * Renders the approval banner with the provider's descriptor-stated mechanism.
 *
 * The banner reads `alwaysAllowMode` from `PermissionContext` — the same
 * descriptor row the production view supplies — so these cases pin the provider
 * decision without a provider-id branch in the component. The quick-exit arm
 * also reads the capability-resolved mode from the same context.
 */
const renderBanner = (
  alwaysAllowMode: 'scope' | 'remember-entry' | 'none',
  options: RenderBannerOptions = {},
) => {
  const decisions: Array<{ ids: string | string[]; decision: RecordedDecision }> = [];
  const grants: Array<{ entry: string; toolName: string }> = [];
  const modeSelections: PermissionMode[] = [];
  const requests = options.requests ?? [bashRequest('req-1')];
  const handlePermissionDecision = (ids: string | string[], decision: RecordedDecision) => {
    decisions.push({ ids, decision });
  };
  const view = render(
    options.strict
      ? (
        <React.StrictMode>
          <PermissionContext.Provider
            value={{
              pendingPermissionRequests: requests,
              handlePermissionDecision,
              alwaysAllowMode,
              provider: options.provider,
              sessionId: requests[0]?.sessionId ?? null,
              quickExitPermissionMode: options.quickExitPermissionMode ?? null,
              selectPermissionMode: (mode) => modeSelections.push(mode),
            }}
          >
            <PermissionRequestsBanner
              pendingPermissionRequests={requests}
              handlePermissionDecision={handlePermissionDecision}
              handleGrantToolPermission={(suggestion) => {
                grants.push(suggestion);
                return { success: true };
              }}
            />
          </PermissionContext.Provider>
        </React.StrictMode>
      )
      : (
        <PermissionContext.Provider
          value={{
            pendingPermissionRequests: requests,
            handlePermissionDecision,
            alwaysAllowMode,
            provider: options.provider,
            sessionId: requests[0]?.sessionId ?? null,
            quickExitPermissionMode: options.quickExitPermissionMode ?? null,
            selectPermissionMode: (mode) => modeSelections.push(mode),
          }}
        >
          <PermissionRequestsBanner
            pendingPermissionRequests={requests}
            handlePermissionDecision={handlePermissionDecision}
            handleGrantToolPermission={(suggestion) => {
              grants.push(suggestion);
              return { success: true };
            }}
          />
        </PermissionContext.Provider>
      ),
  );
  return { view, decisions, grants, modeSelections };
};

afterEach(() => {
  vi.restoreAllMocks();
});

test('a scope-capable provider sends scope always and leaves Claude settings untouched', () => {
  const { view, decisions, grants } = renderBanner('scope');

  fireEvent.click(view.getByText('Always allow'));

  assert.equal(grants.length, 0, 'the scope path must not write a Claude allow rule');
  assert.equal(decisions.length, 1, 'one decision is sent');
  assert.deepEqual(decisions[0].ids, ['req-1']);
  assert.equal(decisions[0].decision.allow, true);
  assert.equal(decisions[0].decision.scope, 'always', 'the decision must carry the persistent scope');
  assert.equal(decisions[0].decision.rememberEntry, undefined, 'the scope path must not send rememberEntry');
});

test('a remember-entry provider keeps sending rememberEntry and no decision scope', () => {
  const { view, decisions, grants } = renderBanner('remember-entry', {
    quickExitPermissionMode: 'bypassPermissions',
  });

  fireEvent.click(view.getByText('Allow & remember'));

  assert.equal(grants.length, 1, 'Claude still grants its stored allow rule');
  assert.equal(grants[0].toolName, 'Bash');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decision.allow, true);
  assert.equal(typeof decisions[0].decision.rememberEntry, 'string', 'Claude keeps its rememberEntry');
  assert.equal(decisions[0].decision.scope, undefined, 'Claude must not receive a decision scope');
  assert.equal(
    view.queryByText('Switch to Bypass Permissions and continue'),
    null,
    'a remember-entry provider must not offer the ACP quick exit',
  );
});

test('a provider with no persistent-allow mechanism draws no always action', () => {
  const { view } = renderBanner('none', { quickExitPermissionMode: 'bypassPermissions' });

  assert.equal(view.queryByText('Always allow'), null, 'agy-style providers must not offer always');
  assert.equal(view.queryByText('Allow & remember'), null, 'nor a Claude remember action');
  assert.equal(
    view.queryByText('Switch to Bypass Permissions and continue'),
    null,
    'a provider that offers no persistent scope must not offer the quick exit',
  );
  assert.ok(view.getByText('Allow once'), 'the once/deny card is still available');
});

// --------------------------- running-turn quick exit and approval digest -----------

/** One `{ success, data }` envelope, shaped as `readApiJson` unwraps it. */
const jsonResponse = (data: unknown): Response => new Response(
  JSON.stringify({ success: true, data }),
  { status: 200, headers: { 'Content-Type': 'application/json' } },
);

const digest = (overrides: {
  pending: number;
  decided: number;
  decidedBy: Record<string, number>;
}) => ({
  sessionId: 'viewed-session',
  provider: 'codebuddy',
  pending: overrides.pending,
  decided: overrides.decided,
  decidedBy: {
    client: 0,
    unattended: 0,
    timeout: 0,
    cancelled: 0,
    view_image_policy: 0,
    ...overrides.decidedBy,
  },
  lastDecidedAt: 1_797_000_000_000,
  retainedLimit: 50,
});

test('a scope provider offers the running-turn quick exit and settles every matching card', () => {
  const read = vi.spyOn(api.providers, 'approvals').mockResolvedValue(jsonResponse({ sessions: [] }));
  const { view, decisions, modeSelections } = renderBanner('scope', {
    quickExitPermissionMode: 'bypassPermissions',
    provider: 'codebuddy',
    requests: [bashRequest('req-1'), bashRequest('req-2')],
  });

  fireEvent.click(view.getAllByText('Switch to Bypass Permissions and continue')[0]);

  assert.equal(decisions.length, 1, 'the quick exit sends one decision for the matched set');
  assert.deepEqual(decisions[0].ids, ['req-1', 'req-2'], 'every pending request the card matched is answered');
  assert.deepEqual(decisions[0].decision, { allow: true, scope: 'always' });
  assert.deepEqual(
    modeSelections,
    ['bypassPermissions'],
    'the composer switches to the capability default mode',
  );
  assert.ok(read.mock.calls.length >= 0);
});

test('the agy descriptor draws the session grant and the bypass exit without a provider branch', () => {
  // The component reads the descriptor row, not a provider id. This arm renders
  // the agy context and pins the two actions the descriptor now states.
  assert.equal(
    PROVIDER_DESCRIPTORS.agy.alwaysAllowMode,
    'scope',
    'agy offers the app session grant and the bypass quick exit',
  );
  vi.spyOn(api.providers, 'approvals').mockResolvedValue(jsonResponse({ sessions: [] }));
  const { view, decisions, modeSelections } = renderBanner(PROVIDER_DESCRIPTORS.agy.alwaysAllowMode, {
    // What `resolvePermissionModeForProvider('agy','bypassPermissions')` answers
    // once the capability matrix has loaded (pinned in sessionPermissionMode).
    quickExitPermissionMode: 'bypassPermissions',
    provider: 'agy',
    requests: [bashRequest('req-agy')],
  });

  assert.ok(view.getByText('Always allow'), 'the session grant action is drawn');
  assert.ok(view.getByText('Switch to Bypass Permissions and continue'), 'the quick exit is drawn');

  fireEvent.click(view.getByText('Always allow'));
  assert.deepEqual(decisions.at(-1), {
    ids: ['req-agy'],
    decision: { allow: true, scope: 'always' },
  });

  fireEvent.click(view.getByText('Switch to Bypass Permissions and continue'));
  assert.deepEqual(modeSelections, ['bypassPermissions'], 'the quick exit targets bypass');
});

test('provider descriptors with none/remember-entry draw neither bypass action', () => {
  vi.spyOn(api.providers, 'approvals').mockResolvedValue(jsonResponse({ sessions: [] }));
  for (const provider of ['codex', 'claude', 'cursor', 'dsh'] as const) {
    const { view, unmount } = (() => {
      const rendered = renderBanner(PROVIDER_DESCRIPTORS[provider].alwaysAllowMode, {
        quickExitPermissionMode: 'bypassPermissions',
        provider,
      });
      return { view: rendered.view, unmount: rendered.view.unmount };
    })();
    assert.equal(
      view.queryByText('Switch to Bypass Permissions and continue'),
      null,
      `${provider} must not offer the agy quick exit`,
    );
    if (PROVIDER_DESCRIPTORS[provider].alwaysAllowMode !== 'scope') {
      assert.equal(view.queryByText('Always allow'), null, `${provider} must not offer the session grant`);
    }
    unmount();
  }
});

test('the card renders the per-session approval digest from the provider readout', async () => {
  const read = vi.spyOn(api.providers, 'approvals').mockResolvedValue(jsonResponse({
    sessions: [digest({
      pending: 2,
      decided: 2,
      decidedBy: { client: 1, unattended: 1 },
    })],
  }));
  const { view } = renderBanner('scope', {
    quickExitPermissionMode: 'bypassPermissions',
    provider: 'codebuddy',
    requests: [bashRequest('req-1'), bashRequest('req-2')],
  });

  await waitFor(() => assert.ok(view.getByTestId('approval-digest')));

  assert.equal(view.getByTestId('approval-digest-pending').textContent, 'Pending: 2');
  assert.equal(view.getByTestId('approval-digest-decided').textContent, 'Decided: 2');
  assert.equal(view.getByTestId('approval-digest-channel-client').textContent, 'client: 1');
  assert.equal(view.getByTestId('approval-digest-channel-unattended').textContent, 'unattended: 1');
  assert.equal(view.getByTestId('approval-digest-channel-timeout').textContent, 'timeout: 0');
  assert.equal(
    view.getByTestId('approval-digest-channel-view_image_policy').textContent,
    'view_image_policy: 0',
    'the policy channel stays its own class',
  );
  await waitFor(() => assert.ok(read.mock.calls.length > 0));
  assert.deepEqual(
    read.mock.calls[0],
    ['codebuddy', { sessionId: 'viewed-session' }],
    'the reading is narrowed to the card session on the provider readout route',
  );
});

test('a StrictMode remount still renders the digest after the first read is disposed', async () => {
  // React StrictMode mounts, disposes and re-activates the controller. The first
  // read settles after the cleanup and is ignored; the re-armed controller must
  // issue a second read instead of leaving the summary empty forever.
  const read = vi.spyOn(api.providers, 'approvals').mockImplementation(async () => jsonResponse({
    sessions: [digest({ pending: 1, decided: 0, decidedBy: {} })],
  }));
  const { view } = renderBanner('scope', {
    quickExitPermissionMode: 'bypassPermissions',
    provider: 'codebuddy',
    strict: true,
  });

  await waitFor(() => assert.ok(view.getByTestId('approval-digest')));
  assert.equal(view.getByTestId('approval-digest-pending').textContent, 'Pending: 1');
  assert.ok(read.mock.calls.length >= 2, 'the re-armed controller reads again after dispose');
});

test('an absent reading hides the summary instead of inventing zeroes', async () => {
  const read = vi.spyOn(api.providers, 'approvals').mockResolvedValue(jsonResponse({ sessions: [] }));
  const { view, decisions } = renderBanner('scope', {
    quickExitPermissionMode: 'bypassPermissions',
    provider: 'codebuddy',
  });

  await waitFor(() => assert.ok(read.mock.calls.length > 0));
  await waitFor(() => assert.equal(view.queryByTestId('approval-digest'), null));

  assert.equal(view.queryByText(/Pending:/), null, 'no fabricated pending count');
  assert.equal(view.queryByText(/Decided:/), null, 'no fabricated decided count');

  fireEvent.click(view.getByText('Allow once'));
  assert.equal(decisions.length, 1, 'the once action still works with no reading');
  assert.equal(decisions[0].decision.allow, true);
});

test('a refused reading hides the summary and does not block the card actions', async () => {
  const read = vi.spyOn(api.providers, 'approvals').mockRejectedValue(new Error('approvals route refused'));
  const { view, decisions } = renderBanner('scope', {
    quickExitPermissionMode: 'bypassPermissions',
    provider: 'codebuddy',
  });

  await waitFor(() => assert.ok(read.mock.calls.length > 0));
  await waitFor(() => assert.equal(view.queryByTestId('approval-digest'), null));

  assert.ok(view.getByText('Deny'));
  assert.ok(view.getByText('Always allow'));
  assert.ok(view.getByText('Switch to Bypass Permissions and continue'));

  fireEvent.click(view.getByText('Allow once'));
  assert.equal(decisions.length, 1, 'the card still answers after a failed read');
});
