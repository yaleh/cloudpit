import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { ProjectSession } from '@/shared/types';
import SidebarDiscussionCollection from '@/modules/sidebar/SidebarDiscussionCollection';

const mocks = vi.hoisted(() => ({
  fetchList: vi.fn(),
  fetchSession: vi.fn(),
  setVisibility: vi.fn(),
}));

vi.mock('@/modules/discussions', () => ({
  DISCUSSION_LANE_CHANGED_EVENT: 'discussions:changed',
  fetchDiscussionList: mocks.fetchList,
  fetchDiscussionSession: mocks.fetchSession,
  setDiscussionVisibility: mocks.setVisibility,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; [name: string]: unknown }) => (
      (options?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))
    ),
  }),
}));

const MAINLINE_ID = 'mainline-1';
const DISCUSSION_APP_ID = 'discussion-app-1';
const DISCUSSION_ROW_ID = 'discussion-row-1';
// The provider-native fork id. It must NEVER be a navigation target: opening it
// would surface the editable mainline transcript instead of the read-only
// discussion. Carried on the fixture only so the assertion can name it.
const PROVIDER_FORK_ID = 'provider-fork-1';

const discussionItem = {
  discussionId: DISCUSSION_ROW_ID,
  // The APPLICATION id the URL must carry — never the provider fork id.
  sessionId: DISCUSSION_APP_ID,
  providerSessionId: PROVIDER_FORK_ID,
  sourceSessionId: MAINLINE_ID,
  anchorId: 'anchor-1234',
  readOnly: true,
  active: true,
  updatedAt: 1,
};

const view = {
  sourceSessionId: MAINLINE_ID,
  collection: {
    sourceSessionId: MAINLINE_ID,
    collapsed: true as const,
    anchors: ['anchor-1234'],
    discussions: [],
  },
  discussions: [discussionItem],
  opened: [],
  counts: { discussions: 1, opened: 0 },
};

const openedView = {
  ...view,
  opened: [discussionItem],
  counts: { discussions: 1, opened: 1 },
};

function renderCollection(selectedSessionId: string, onOpenDiscussion?: (sessionId: string) => void) {
  const result = render(
    <SidebarDiscussionCollection
      selectedSession={{ id: selectedSessionId } as ProjectSession}
      {...(onOpenDiscussion ? { onOpenDiscussion } : {})}
    />,
  );
  return result;
}

function expandCollection() {
  fireEvent.click(screen.getByRole('button', { name: /Show discussions|Hide discussions/ }));
}

beforeEach(() => {
  mocks.fetchList.mockReset();
  mocks.fetchSession.mockReset();
  mocks.setVisibility.mockReset();
  mocks.fetchList.mockResolvedValue(view);
  mocks.setVisibility.mockResolvedValue(null);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test('on a discussion page the collection lists the SOURCE mainline and opens by the application id', async () => {
  mocks.fetchSession.mockResolvedValue({
    discussionId: DISCUSSION_ROW_ID,
    sessionId: DISCUSSION_APP_ID,
    sourceSessionId: MAINLINE_ID,
    anchorId: 'anchor-1234',
    readOnly: true,
  });

  const onOpenDiscussion = vi.fn();
  renderCollection(DISCUSSION_APP_ID, onOpenDiscussion);

  // The selected id is the discussion's APPLICATION id; the collection belongs
  // to the SOURCE mainline, so it must resolve and query that id.
  await waitFor(() => {
    assert.deepEqual(mocks.fetchList.mock.calls[0], [MAINLINE_ID]);
  });

  // Collapsed by default (the collection's own contract); expanding reveals the
  // row with its read-only marker.
  const section = document.querySelector('[data-discussion-collection]') as HTMLElement;
  assert.equal(section.getAttribute('data-discussion-collapsed'), 'true');
  assert.equal(document.querySelector('[data-discussion-list]'), null);

  expandCollection();
  await waitFor(() => {
    assert.ok(screen.getByText('Discussion · anchor-1'));
  });
  assert.ok(screen.getByText('Read-only'));

  const openRoute = document.querySelector('[data-discussion-open-route]') as HTMLElement | null;
  assert.ok(openRoute, 'the row carries a navigation target');
  assert.equal(openRoute.getAttribute('data-discussion-open-route'), DISCUSSION_APP_ID);
  assert.notEqual(openRoute.getAttribute('data-discussion-open-route'), PROVIDER_FORK_ID);
  fireEvent.click(openRoute);
  await waitFor(() => {
    assert.deepEqual(onOpenDiscussion.mock.calls[0], [DISCUSSION_APP_ID]);
  });
});

test('on a mainline page the collection queries that mainline directly', async () => {
  mocks.fetchSession.mockResolvedValue(null);

  renderCollection(MAINLINE_ID);

  await waitFor(() => {
    assert.deepEqual(mocks.fetchList.mock.calls[0], [MAINLINE_ID]);
  });
});

test('Open and Return call the server-backed visibility writer and are reversible', async () => {
  mocks.fetchSession.mockResolvedValue(null);
  mocks.fetchList
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(openedView)
    .mockResolvedValueOnce(view);

  renderCollection(MAINLINE_ID);

  await waitFor(() => {
    assert.deepEqual(mocks.fetchList.mock.calls[0], [MAINLINE_ID]);
  });
  expandCollection();
  await waitFor(() => {
    assert.ok(document.querySelector('[data-discussion-action="open"]'));
  });

  // Open → the real client writer, then the list is re-read from the server.
  fireEvent.click(document.querySelector('[data-discussion-action="open"]') as HTMLElement);
  await waitFor(() => {
    assert.deepEqual(mocks.setVisibility.mock.calls[0], [DISCUSSION_ROW_ID, true]);
  });
  await waitFor(() => {
    assert.ok(document.querySelector('[data-discussion-action="return"]'));
  });

  // Return → the opposite write; the round trip is reversible.
  fireEvent.click(document.querySelector('[data-discussion-action="return"]') as HTMLElement);
  await waitFor(() => {
    assert.deepEqual(mocks.setVisibility.mock.calls[1], [DISCUSSION_ROW_ID, false]);
  });
  await waitFor(() => {
    assert.ok(document.querySelector('[data-discussion-action="open"]'));
  });
});

test('without an injected handler the row navigates to /session/<application id> under the router basename', async () => {
  mocks.fetchSession.mockResolvedValue(null);
  const assign = vi.fn();
  const originalLocation = window.location;
  vi.stubGlobal('location', { ...originalLocation, assign });
  (window as Window & { __ROUTER_BASENAME__?: string }).__ROUTER_BASENAME__ = '/app';

  renderCollection(MAINLINE_ID);

  await waitFor(() => {
    assert.deepEqual(mocks.fetchList.mock.calls[0], [MAINLINE_ID]);
  });
  expandCollection();
  await waitFor(() => {
    assert.ok(document.querySelector('[data-discussion-open-route]'));
  });

  fireEvent.click(document.querySelector('[data-discussion-open-route]') as HTMLElement);
  await waitFor(() => {
    assert.deepEqual(assign.mock.calls[0], [`/app/session/${encodeURIComponent(DISCUSSION_APP_ID)}`]);
  });
  assert.ok(!JSON.stringify(assign.mock.calls).includes(PROVIDER_FORK_ID));
});
