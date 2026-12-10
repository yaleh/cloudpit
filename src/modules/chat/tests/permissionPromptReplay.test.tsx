import assert from 'node:assert/strict';

import { fireEvent, render, renderHook } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { test } from 'vitest';

import PermissionRequestsBanner from '@/modules/chat-composer/composer/PermissionRequestsBanner';
import PermissionContext from '@/modules/chat-session/context/PermissionContext';
import { useChatRealtimeHandlers } from '@/modules/chat-session';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { ServerEvent, ProjectSession, PendingPermissionRequest } from '@/shared/types';
import type { SessionStore } from '@/modules/chat-session';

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

/**
 * Renders the approval banner with the provider's descriptor-stated mechanism.
 *
 * The banner reads `alwaysAllowMode` from `PermissionContext` — the same
 * descriptor row the production view supplies — so these cases pin the provider
 * decision without a provider-id branch in the component.
 */
const renderBanner = (alwaysAllowMode: 'scope' | 'remember-entry' | 'none') => {
  const decisions: Array<{ ids: string | string[]; decision: RecordedDecision }> = [];
  const grants: Array<{ entry: string; toolName: string }> = [];
  const request: PendingPermissionRequest = {
    requestId: 'req-1',
    toolName: 'Bash',
    input: { command: 'echo hi' },
    sessionId: 'viewed-session',
    receivedAt: new Date(),
  };
  const handlePermissionDecision = (ids: string | string[], decision: RecordedDecision) => {
    decisions.push({ ids, decision });
  };
  const view = render(
    <PermissionContext.Provider
      value={{ pendingPermissionRequests: [request], handlePermissionDecision, alwaysAllowMode }}
    >
      <PermissionRequestsBanner
        pendingPermissionRequests={[request]}
        handlePermissionDecision={handlePermissionDecision}
        handleGrantToolPermission={(suggestion) => {
          grants.push(suggestion);
          return { success: true };
        }}
      />
    </PermissionContext.Provider>,
  );
  return { view, decisions, grants };
};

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
  const { view, decisions, grants } = renderBanner('remember-entry');

  fireEvent.click(view.getByText('Allow & remember'));

  assert.equal(grants.length, 1, 'Claude still grants its stored allow rule');
  assert.equal(grants[0].toolName, 'Bash');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decision.allow, true);
  assert.equal(typeof decisions[0].decision.rememberEntry, 'string', 'Claude keeps its rememberEntry');
  assert.equal(decisions[0].decision.scope, undefined, 'Claude must not receive a decision scope');
});

test('a provider with no persistent-allow mechanism draws no always action', () => {
  const { view } = renderBanner('none');

  assert.equal(view.queryByText('Always allow'), null, 'agy-style providers must not offer always');
  assert.equal(view.queryByText('Allow & remember'), null, 'nor a Claude remember action');
  assert.ok(view.getByText('Allow once'), 'the once/deny card is still available');
});
