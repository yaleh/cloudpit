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

const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as unknown as TFunction;
const NOW = new Date('2026-08-21T10:00:00.000Z');
const noop = () => {};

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
    onRetry={noop}
    t={t}
  />,
);

const rowTitles = (): string[] => screen.getAllByTestId('recent-conversation-row')
  .map((row) => row.textContent ?? '');

beforeEach(() => {
  vi.clearAllMocks();
  createSessionSelection.mockResolvedValue({ json: async () => ({ success: true, data: { selectionToken: 'tok', count: 12 } }) });
  bulkSessions.mockResolvedValue({ json: async () => ({ success: true, data: { completed: 1, skipped: 0 } }) });
});

test('AC8: facets narrow the Conversations list and "select all matching" uses a server selection token', async () => {
  renderList();
  assert.equal(rowTitles().length, 4);

  fireEvent.click(screen.getByTestId('conversation-facet-untitled'));
  assert.deepEqual(rowTitles().map((title) => title.includes('Untitled Session')), [true]);

  fireEvent.click(screen.getByTestId('select-all-matching'));
  await waitFor(() => expect(createSessionSelection).toHaveBeenCalledWith(expect.objectContaining({ untitled: true })));
  assert.equal(screen.getByTestId('selection-count').textContent, '12');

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
