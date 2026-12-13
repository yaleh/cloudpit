import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render, waitFor, screen } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';

import enChat from '@/modules/i18n/locales/en/chat.json';
import enSidebar from '@/modules/i18n/locales/en/sidebar.json';
import SidebarSessionItem from '@/modules/sidebar/projects/SidebarSessionItem';
import WebSocketContext from '@/shared/context/WebSocketContext';
import { SessionProtectionProvider } from '@/shared/context/SessionProtectionContext';
import type {
  Project,
  SessionAddress,
  SessionWithProvider,
} from '@/shared/types';

/**
 * The sidebar half of the unified session-address contract.
 *
 * The desktop session menu and the mobile bottom sheet used to read a
 * provider-native id and word the action per provider. They now share
 * `useSessionAddressCopy`: one "Copy address" label, one clipboard payload
 * (`address.value`), one state vocabulary (loading/copied/error/unavailable).
 *
 * Both surfaces read the SAME `/api/session-hosts/:id` answer here, so "the two
 * copy the same value" is a reading of the product path, not of two fixtures
 * that happen to agree.
 */

const SESSION_ID = 'session-sidebar-address';
const ADDRESS = 'thread-7c4a9e1f';
const HOST_ID = 'host-sidebar-address';
const HOST_PID = 5150;

const state = vi.hoisted(() => ({
  compact: false,
  address: null as unknown as SessionAddress,
  clipboard: [] as string[],
}));

vi.mock('@/modules/sidebar/hooks/useCompactSidebar', () => ({
  useCompactSidebar: () => state.compact,
}));

vi.mock('@/shared/hooks/useServerFeatures', () => ({
  useServerFeatures: () => ({ status: 'loaded', cockpitEnabled: false }),
}));

vi.mock('@/shared/hooks/useProviderCapabilities', () => ({
  useSessionForkingProviders: () => new Set<string>(),
  useResidentProviders: () => new Set<string>(),
}));

// The Resident mark's own store is not what this file reads; an empty snapshot
// keeps the row render network-free without touching the address path. The
// module's pure readers stay real so the mark sees the same empty snapshot.
vi.mock('@/shared/hooks/useSessionHosts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useSessionHosts: () => ({
      snapshot: { hosts: [], sessions: [] },
      error: null,
      loading: false,
      refresh: async () => {},
      start: async () => {},
      close: async () => {},
      forceClose: async () => {},
    }),
  };
});

vi.mock('@/shared/api', () => ({
  api: {
    // Both surfaces reach the address through this one read.
    sessionHostState: () => Promise.resolve({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          hosts: [
            {
              hostId: HOST_ID,
              provider: 'codex',
              mode: 'resident',
              state: 'idle',
              pid: HOST_PID,
              startedAt: 0,
              closeReason: null,
              closeDetail: null,
              bindings: [
                {
                  appSessionId: SESSION_ID,
                  providerSessionId: ADDRESS,
                  state: 'idle',
                  leases: [],
                  lastActivityAt: 0,
                  peerName: null,
                  address: state.address,
                },
              ],
            },
          ],
          sessions: [],
        },
      }),
    }),
    runningSessions: () => Promise.resolve({ ok: true, json: async () => ({ data: { sessions: [] } }) }),
    sessionHosts: {
      list: () => Promise.resolve({ ok: true, json: async () => ({ success: true, data: { hosts: [], sessions: [] } }) }),
    },
  },
  readApiJson: (response: { json: () => Promise<unknown> }) => response.json(),
}));

const i18n = i18next.createInstance();
await i18n.init({
  lng: 'en',
  defaultNS: 'sidebar',
  resources: { en: { sidebar: enSidebar, chat: enChat } },
  interpolation: { escapeValue: false },
});
const t = i18n.t.bind(i18n) as unknown as React.ComponentProps<typeof SidebarSessionItem>['t'];

const PROJECT: Project = {
  projectId: 'project-1',
  displayName: 'Project',
  fullPath: '/tmp/project-1',
  sessions: [{ id: SESSION_ID, summary: 'Address session', lastActivity: '2026-01-01T00:00:00.000Z' }],
} as unknown as Project;

const SESSION = {
  id: SESSION_ID,
  summary: 'Address session',
  lastActivity: '2026-01-01T00:00:00.000Z',
  __provider: 'codex',
} as unknown as SessionWithProvider;

const connection = {
  ws: null,
  subscribe: () => () => {},
  isConnected: true,
  sendMessage: () => {},
} as unknown as React.ComponentProps<typeof WebSocketContext.Provider>['value'];

const renderWithProviders = (node: React.ReactNode) => render(
  <I18nextProvider i18n={i18n}>
    <WebSocketContext.Provider value={connection}>
      <SessionProtectionProvider>{node}</SessionProtectionProvider>
    </WebSocketContext.Provider>
  </I18nextProvider>,
);

const renderItem = () => renderWithProviders(
  <SidebarSessionItem
    project={PROJECT}
    session={SESSION}
    selectedSession={null}
    isProcessing={false}
    needsAttention={false}
    currentTime={new Date('2026-01-01T00:00:00.000Z')}
    isEditing={false}
    renameDraft=""
    onRenameDraftChange={() => {}}
    onStartEditingSession={() => {}}
    onCancelEditingSession={() => {}}
    onSaveEditingSession={() => {}}
    onProjectSelect={() => {}}
    onSessionSelect={() => {}}
    onDeleteSession={() => {}}
    t={t}
  />,
);

const visibleText = (node: Element | null | undefined): string => (node?.textContent ?? '').trim();

beforeEach(() => {
  state.compact = false;
  state.clipboard = [];
  state.address = {
    value: ADDRESS,
    available: true,
    reason: null,
    kind: 'queue-thread',
    lifetime: 'thread',
  };
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => { state.clipboard.push(text); } },
  });
});

afterEach(() => {
  cleanup();
});

describe('desktop session menu and mobile sheet share one address action', () => {
  test('the desktop menu copies the server address value and says "Copy address"', async () => {
    renderItem();
    fireEvent.click(screen.getByLabelText('Session options for Address session'));

    const copyItem = await screen.findByText(enChat.resident.statusBar.copyAddress);
    assert.ok(copyItem, 'the menu must render the unified copy label');

    await act(async () => {
      fireEvent.click(copyItem);
    });

    assert.deepEqual(state.clipboard, [ADDRESS]);
    assert.equal(visibleText(await screen.findByText(enChat.resident.statusBar.addressCopied)), enChat.resident.statusBar.addressCopied);
  });

  test('the mobile sheet copies the SAME value through the same controller', async () => {
    state.compact = true;
    renderItem();

    fireEvent.click(screen.getByLabelText('Session options for Address session'));
    const copyButton = document.querySelector<HTMLButtonElement>('[data-session-address-copy]');
    assert.ok(copyButton, 'the mobile sheet must render the address control');

    await waitFor(() => {
      assert.equal(visibleText(copyButton), enChat.resident.statusBar.copyAddress);
    });

    await act(async () => {
      fireEvent.click(copyButton);
    });

    assert.deepEqual(state.clipboard, [ADDRESS], 'the mobile sheet must copy the same address.value as the desktop menu');
  });

  test('neither surface renders a provider-specific session-id action', async () => {
    renderItem();
    fireEvent.click(screen.getByLabelText('Session options for Address session'));
    await screen.findByText(enChat.resident.statusBar.copyAddress);

    const text = document.body.textContent ?? '';
    assert.doesNotMatch(text, /Copy\s+(Claude|Codex|agy|Antigravity)\s+session ID/i);
    assert.doesNotMatch(text, /send_message/);
  });

  test('an unavailable address disables the control and shows the stable reason on both surfaces', async () => {
    state.address = {
      value: null,
      available: false,
      reason: 'thread-not-deliverable',
      kind: 'queue-thread',
      lifetime: 'thread',
    };

    renderItem();
    fireEvent.click(screen.getByLabelText('Session options for Address session'));
    const reason = enChat.resident.statusBar.addressReason.threadNotDeliverable;
    await screen.findByText(reason);

    cleanup();
    state.compact = true;
    renderItem();
    fireEvent.click(screen.getByLabelText('Session options for Address session'));
    const copyButton = document.querySelector<HTMLButtonElement>('[data-session-address-copy]');
    assert.ok(copyButton);
    await waitFor(() => {
      assert.equal(copyButton.disabled, true);
      assert.equal(visibleText(copyButton), reason);
    });
  });
});
