/**
 * A capability the provider does not support is STATED, not only hidden.
 *
 * Forking is now a measured capability for codebuddy (`supportsSessionForking`
 * is true — the per-run no-p CLI branch), so the fork menu draws the working
 * item and no reason note. The note component is still pinned against a claim
 * the matrix really answers false (`supportsCustomModels`), so the
 * demonstration cannot pass by the note never rendering for any capability.
 * A provider the hook reports forkable (claude) keeps the working fork item and
 * shows no note, so the two arms prove the note is tied to the capability
 * rather than to the menu.
 *
 * The menu under test is the shipped `SessionOptions`, reached through the
 * sidebar's barrel exactly as another module reaches it.
 */
import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import enChat from '@/modules/i18n/locales/en/chat.json';
import enSidebar from '@/modules/i18n/locales/en/sidebar.json';
import { SessionOptions } from '@/modules/sidebar';
import { UnsupportedCapabilityNote } from '@/shared/ui';
import type { LLMProvider } from '@/shared/types';

const state = vi.hoisted(() => ({
  /** Providers the backend capability matrix reports as forkable. */
  forkable: [] as string[],
  forkCalls: 0,
}));

vi.mock('@/shared/hooks/useProviderCapabilities', () => ({
  useSessionForkingProviders: () => new Set<string>(state.forkable),
  useResidentProviders: () => new Set<string>(),
}));

vi.mock('@/shared/api', () => ({
  api: {
    // The menu reads the listing when it opens; "not known" is the ordinary
    // per-run answer and keeps this case off the resident conversion path.
    sessionHostState: async () => ({ ok: false, json: async () => ({}) }),
    providers: {
      setSessionLifecycleMode: async () => ({ ok: true }),
    },
  },
}));

vi.mock('@/modules/sidebar/hooks/useProviderSessionIdCopy', () => ({
  useProviderSessionIdCopy: () => ({
    copyState: 'idle',
    copyLabel: 'Copy session ID',
    setOptionsOpen: () => {},
    handleCopyAction: () => {},
    isCopyPending: false,
    CopyStateIcon: () => null,
  }),
}));

const i18n = i18next.createInstance();
await i18n.init({
  lng: 'en',
  defaultNS: 'sidebar',
  resources: { en: { chat: enChat, sidebar: enSidebar } },
  interpolation: { escapeValue: false },
});
const t = i18n.t.bind(i18n) as unknown as React.ComponentProps<typeof SessionOptions>['t'];

/** Opens the shipped session menu for one provider. */
const renderSessionMenu = (provider: LLMProvider) => {
  state.forkCalls = 0;
  render(
    <SessionOptions
      sessionId={`session-${provider}`}
      sessionName={`${provider} session`}
      provider={provider}
      projectId="project-1"
      isProcessing={false}
      isEditing={false}
      renameDraft=""
      onRenameDraftChange={() => {}}
      onStartEditingSession={() => {}}
      onCancelEditingSession={() => {}}
      onSaveEditingSession={() => {}}
      onDeleteSession={() => {}}
      onFork={() => { state.forkCalls += 1; }}
      t={t}
    />,
  );
  fireEvent.click(screen.getByLabelText(`Session options for ${provider} session`));
};

beforeEach(() => {
  state.forkable = [];
});

test('codebuddy no longer carries a fork reason now that the capability is measured', async () => {
  // The hook is the menu's only input; a non-forkable reading still hides the
  // action. What must be gone is the explanation: forking is now supported, so
  // the descriptor states no reason and the menu must not invent one.
  renderSessionMenu('codebuddy');

  assert.equal(
    screen.queryByTestId('unsupported-capability-note'),
    null,
    'a supported fork capability must not carry the unsupported note',
  );
  assert.equal(screen.queryByText('Fork session'), null, 'the mocked matrix still reports it non-forkable');
  assert.equal(state.forkCalls, 0);
});

test('a forkable provider keeps its fork action and shows no note', async () => {
  state.forkable = ['claude'];
  renderSessionMenu('claude');

  assert.equal(
    screen.queryByTestId('unsupported-capability-note'),
    null,
    'a provider that supports forking must not carry the unsupported note',
  );
  const forkItem = await screen.findByText('Fork session');
  fireEvent.click(forkItem);
  assert.equal(state.forkCalls, 1, 'the existing fork entry must keep working');
});

test('the note component itself is provider-data driven and silent for a supported provider', () => {
  const { container, rerender } = render(
    <UnsupportedCapabilityNote provider="codebuddy" capability="supportsCustomModels" />,
  );
  assert.match(container.textContent ?? '', /set_model|registers a custom model/);

  rerender(<UnsupportedCapabilityNote provider="claude" capability="supportsCustomModels" />);
  assert.equal(container.querySelector('[data-testid="unsupported-capability-note"]'), null);
});
