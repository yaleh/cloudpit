/**
 * A capability the provider does not support is STATED, not only hidden.
 *
 * The capability matrix (`provider-capabilities.service.ts`) answers
 * `supportsSessionForking:false` for codebuddy, so the session menu has no fork
 * item. Before this criterion the item simply vanished, which reads as a bug to
 * someone hunting for it. Now the same menu carries the reason from the
 * provider descriptor, and the reason is not a second way to fork: it renders
 * no button. A provider whose matrix value is `true` (claude) keeps the working
 * fork item and shows no note, so the two arms prove the note is tied to the
 * capability rather than to the menu.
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

test('a non-forkable provider states why, and offers no fork action', async () => {
  renderSessionMenu('codebuddy');

  const note = await screen.findByTestId('unsupported-capability-note');
  assert.match(note.textContent ?? '', /session\/fork/, 'the note must name the unsupported verb');
  assert.match(note.textContent ?? '', /-32601/, 'the note must carry the measured reason');
  assert.equal(note.querySelector('button'), null, 'the explanation must not be a second fork trigger');

  assert.equal(screen.queryByText('Fork session'), null, 'no fork action may be offered');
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
    <UnsupportedCapabilityNote provider="codebuddy" capability="supportsSessionForking" />,
  );
  assert.match(container.textContent ?? '', /-32601/);

  rerender(<UnsupportedCapabilityNote provider="claude" capability="supportsSessionForking" />);
  assert.equal(container.querySelector('[data-testid="unsupported-capability-note"]'), null);
});
