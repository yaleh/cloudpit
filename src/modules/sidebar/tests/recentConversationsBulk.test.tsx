import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import React from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

import type * as SharedApiModule from '@/shared/api';
import type { RecentConversationListItem, SessionRowActions } from '@/shared/types';

const createSessionSelection = vi.fn();
const bulkSessions = vi.fn();

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedApiModule>();
  return {
    ...actual,
    api: { ...actual.api, createSessionSelection, bulkSessions },
    // The mocked endpoints answer with `{ json() }`, so the envelope reader is
    // the passthrough rather than the real fetch-Response validator.
    readApiJson: async (response: { json: () => Promise<unknown> }) => response.json(),
  };
});

const { default: SidebarRecentConversations } = await import('@/modules/sidebar/SidebarRecentConversations');

// The real i18next interpolates `{{count}}`; mirror that so the rendered
// `N selected · M protected` text is what the component actually produces.
const t = ((key: string, options?: { defaultValue?: string; count?: number }) => {
  const template = options?.defaultValue ?? key;
  return options?.count === undefined ? template : template.replace('{{count}}', String(options.count));
}) as unknown as TFunction;
const NOW = new Date('2026-08-21T10:00:00.000Z');
const noop = () => {};
const onRetry = vi.fn();

const conversation = (
  sessionId: string,
  sessionTitle: string,
  overrides: Partial<RecentConversationListItem> = {},
): RecentConversationListItem => ({
  sessionId,
  provider: 'claude',
  projectId: 'project-1',
  projectDisplayName: 'project one',
  sessionTitle,
  lastActivity: '2026-08-21T09:30:00.000Z',
  ...overrides,
});

const conversations = [
  conversation('c1', 'Untitled Session'),
  conversation('c2', 'Fix parser'),
  conversation('c3', 'Temp work', { ephemeralKind: 'tmp', projectId: 'project-tmp', projectDisplayName: 'tmp project' }),
  conversation('c4', 'Old chat', { lastActivity: '2020-01-01T00:00:00.000Z' }),
];

const actions: SessionRowActions = {
  activeRename: null,
  activeSessions: new Set<string>(),
  attentionSessionIds: new Set<string>(),
  onRenameDraftChange: noop,
  onStartEditingSession: noop,
  onCancelEditingSession: noop,
  onSaveEditingSession: noop,
  onDeleteSession: noop,
};

const renderList = () => render(
  <SidebarRecentConversations
    conversations={conversations}
    total={conversations.length}
    hasMore={false}
    isLoading={false}
    isLoadingMore={false}
    hasError={false}
    selectedSession={null}
    currentTime={NOW}
    sessionActions={actions}
    onConversationSelect={noop}
    onLoadMore={noop}
    onRetry={onRetry}
    t={t}
  />,
);

const rowTitles = (): string[] => screen.getAllByTestId('recent-conversation-row')
  .map((row) => row.textContent ?? '');

beforeEach(() => {
  vi.clearAllMocks();
  createSessionSelection.mockResolvedValue({
    json: async () => ({
      success: true,
      data: { selectionToken: 'tok', count: 12, protected: { running: 1, liveHost: 0 } },
    }),
  });
  bulkSessions.mockResolvedValue({
    json: async () => ({
      success: true,
      data: { completed: 1, skipped: 0, skippedByReason: { running: 0, liveHost: 0, notFound: 0, notOwner: 0 } },
    }),
  });
});

test('AC8: facets narrow the Conversations list and "select all matching" uses a server selection token', async () => {
  renderList();
  assert.equal(rowTitles().length, 4);

  fireEvent.click(screen.getByTestId('conversation-facet-untitled'));
  assert.deepEqual(rowTitles().map((title) => title.includes('Untitled Session')), [true]);

  fireEvent.click(screen.getByTestId('select-all-matching'));
  await waitFor(() => expect(createSessionSelection).toHaveBeenCalledWith(expect.objectContaining({ untitled: true })));
  // AC4: the bar shows both the frozen facet size and how many rows a bulk
  // action would refuse to touch.
  assert.equal(screen.getByTestId('selection-count').textContent, '12 selected · 1 protected');

  fireEvent.click(screen.getByTestId('bulk-archive'));
  await waitFor(() => expect(bulkSessions).toHaveBeenCalledWith({ selectionToken: 'tok', action: 'archive' }));
  await waitFor(() => expect(screen.getByTestId('bulk-result').textContent).toBe('archive: 1 done, 0 skipped'));

  // Temporary facet: the whole point of the cleanup center's entry into Conversations.
  fireEvent.click(screen.getByTestId('conversation-facet-untitled'));
  fireEvent.click(screen.getByTestId('conversation-facet-temporary'));
  const temporaryRows = rowTitles();
  assert.equal(temporaryRows.length, 1);
  assert.match(temporaryRows[0], /Temp work/);

  // Older-than-30d is a separate facet, and provider/project are the two selects.
  fireEvent.click(screen.getByTestId('conversation-facet-temporary'));
  fireEvent.click(screen.getByTestId('conversation-facet-older-30d'));
  assert.deepEqual(rowTitles().map((title) => title.includes('Old chat')), [true]);
  assert.ok(screen.getByTestId('conversation-facet-provider'));
  assert.ok(screen.getByTestId('conversation-facet-project'));
});

test('AC4/AC5: an all-protected selection disables Delete with a reason; a successful bulk re-pulls the list', async () => {
  // Three live rows: a running run and two live hosts protect every selected row.
  createSessionSelection.mockResolvedValueOnce({
    json: async () => ({
      success: true,
      data: { selectionToken: 'tok-live', count: 3, protected: { running: 1, liveHost: 2 } },
    }),
  });
  // The result reports the per-reason skip counts (AC4) — the UI renders them,
  // not just the bare total.
  bulkSessions.mockResolvedValueOnce({
    json: async () => ({
      success: true,
      data: { completed: 1, skipped: 2, skippedByReason: { running: 1, liveHost: 1, notFound: 0, notOwner: 0 } },
    }),
  });
  renderList();
  fireEvent.click(screen.getByTestId('conversation-facet-temporary'));
  fireEvent.click(screen.getByTestId('select-all-matching'));

  await waitFor(() => expect(screen.getByTestId('selection-count').textContent).toBe('3 selected · 3 protected'));
  assert.equal(
    screen.getByTestId('bulk-delete').hasAttribute('disabled'),
    true,
    'M === N must disable Delete',
  );
  assert.match(screen.getByTestId('selection-all-protected').textContent ?? '', /live host/);

  // Archive still runs; the result message carries the reason counts and the
  // success path re-pulls the recent conversations (AC5).
  fireEvent.click(screen.getByTestId('bulk-archive'));
  await waitFor(() => expect(bulkSessions).toHaveBeenCalledWith({ selectionToken: 'tok-live', action: 'archive' }));
  await waitFor(() => expect(screen.getByTestId('bulk-result').textContent)
    .toBe('archive: 1 done, 2 skipped (running 1, live-host 1)'));
  expect(onRetry).toHaveBeenCalledTimes(1);
});
