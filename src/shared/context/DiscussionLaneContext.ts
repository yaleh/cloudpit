/**
 * The discussion lane's client half (AC-480).
 *
 * A discussion is a read-only branch of the conversation currently on screen.
 * Two surfaces reach for it — the assistant's answer bar ("start a discussion
 * here") and the sidebar's discussion collection — and neither may invent its
 * own fetch path: this module is the ONE client of `/api/discussions`, and
 * `DiscussionLaneHost` owns the state both surfaces read.
 *
 * Everything here calls the real route through `authenticatedFetch`; nothing is
 * precomputed or filtered on the client. In particular `opened` and the single
 * collapsed `collection` are the server's own containment reading (AC-477), so
 * the sidebar cannot drift into a frontend-only filter.
 *
 * WHY THIS SEAM LIVES IN `shared/context` (not in `modules/discussions`): the
 * assistant answer bar is rendered by `modules/chat/transcript/MessageComponent`,
 * while the host and the switcher are the discussions feature. If the transcript
 * imported the hook from `@/modules/discussions` and the diamond switcher kept
 * rendering its messages with `@/modules/chat`, the two features would form a
 * `src` DIRECTORY cycle — `chat/transcript -> discussions -> chat` (via the chat
 * barrel) — which the committed `frontend-import-cycle-budget` ratchet pins at
 * zero. The seam a feature *consumes* reads the host's value through this shared
 * context, the same way the cockpit reads the workspace's optimistic-session
 * registration through `@/shared/context/OptimisticSessionContext`; the feature
 * module keeps the host, the switcher and the server client. This file imports
 * nothing from `@/modules/**`, so the shared-layer isolation guard still holds.
 */
import { createContext, useContext } from 'react';

import { authenticatedFetch } from '@/shared/api';

/** One discussion as the list route renders it. `readOnly` is carried, never derived. */
export type DiscussionLaneItem = {
  readonly discussionId: string;
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly anchorId: string;
  readonly readOnly: boolean;
  readonly active: boolean;
  readonly updatedAt: number;
};

/** One mainline's discussions, contained by the server before they reach React. */
export type DiscussionLaneCollection = {
  readonly sourceSessionId: string;
  readonly collapsed: true;
  readonly anchors: readonly string[];
  readonly discussions: readonly DiscussionLaneItem[];
};

/** `GET /api/discussions?sourceSessionId=…`. */
export type DiscussionLaneListView = {
  readonly sourceSessionId: string;
  readonly collection: DiscussionLaneCollection | null;
  readonly discussions: readonly DiscussionLaneItem[];
  readonly opened: readonly DiscussionLaneItem[];
  readonly counts: { readonly discussions: number; readonly opened: number };
};

/** One created discussion, as `POST /api/discussions` answers it. */
export type CreatedDiscussion = {
  readonly id: string;
  /** The app-level session the discussion runs under — where opening it navigates. */
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly anchorId: string;
  readonly readOnly: true;
  readonly lifecycle: 'active' | 'ended';
  readonly sidebarVisible: boolean;
  readonly createdAt: string;
};

/**
 * The discussion the page is CURRENTLY viewing, addressed by its application
 * session id. It is distinct from {@link DiscussionLaneItem} (a row of the
 * mainline's collection): when this is set, the workspace is showing a
 * discussion, so the page is read-only at the tool layer while the composer
 * stays usable.
 */
export type CurrentDiscussion = {
  readonly discussionId: string;
  /** The application session id the URL carries. */
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly anchorId: string;
  readonly readOnly: true;
};

/** The actions and reading a host provides to every surface under it. */
export type DiscussionLaneContextValue = {
  /** The mainline these discussions belong to, or null when nothing is selected. */
  readonly sourceSessionId: string;
  readonly discussions: readonly DiscussionLaneItem[];
  readonly busy: boolean;
  /** The discussion being viewed, or null on the mainline. */
  readonly currentDiscussion: CurrentDiscussion | null;
  /** True while viewing a discussion: the workspace is read-only (tools denied). */
  readonly workspaceReadOnly: boolean;
  /** Starts a discussion anchored at one message; resolves null when it could not be created. */
  startDiscussion(input: { anchorId: string; title?: string }): Promise<CreatedDiscussion | null>;
  /** Marks a discussion opened in the main view (visibility only). */
  openDiscussion(discussionId: string): Promise<void>;
  /** Returns a discussion to its lane (visibility only). */
  returnDiscussion(discussionId: string): Promise<void>;
  /** Re-reads what the server says about this mainline. */
  refresh(): Promise<void>;
};

/**
 * Null means "no discussion lane above this surface": the assistant bar then
 * renders no entry, which is exactly right outside a workspace (and in tests of
 * the transcript alone).
 */
export const DiscussionLaneContext = createContext<DiscussionLaneContextValue | null>(null);

/** The nearest discussion host's value, or null when this tree has none. */
export function useDiscussionLane(): DiscussionLaneContextValue | null {
  return useContext(DiscussionLaneContext);
}

/**
 * The window event a write raises so the OTHER surface re-reads.
 *
 * The chat pane and the sidebar are separate trees: starting a discussion from
 * an answer creates a record the sidebar's collection has no other way to hear
 * about (it re-reads on its own actions and on a session change). One event,
 * raised after a successful write, keeps the two surfaces on the server's
 * reading without polling.
 */
export const DISCUSSION_LANE_CHANGED_EVENT = 'discussions:changed';

/** Raises {@link DISCUSSION_LANE_CHANGED_EVENT} after a discussion write landed. */
export function notifyDiscussionsChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(DISCUSSION_LANE_CHANGED_EVENT));
}

/** Reads a JSON body, or null when the response is not ok. */
async function readJson<T>(response: Response): Promise<T | null> {
  if (!response.ok) return null;
  return (await response.json().catch(() => null)) as T | null;
}

/** Lists one mainline's discussions (real containment happens server-side). */
export async function fetchDiscussionList(sourceSessionId: string): Promise<DiscussionLaneListView | null> {
  const response = await authenticatedFetch(
    `/api/discussions?sourceSessionId=${encodeURIComponent(sourceSessionId)}`,
  );
  return readJson<DiscussionLaneListView>(response);
}

/**
 * Resolves an application discussion session id to the discussion it names.
 *
 * Returns null for every ordinary session id, which is what keeps the mainline
 * page's editable behaviour untouched: only an id the server recognises as a
 * discussion turns the workspace read-only.
 */
export async function fetchDiscussionSession(sessionId: string): Promise<CurrentDiscussion | null> {
  const response = await authenticatedFetch(
    `/api/discussions/by-session/${encodeURIComponent(sessionId)}`,
  );
  const payload = await readJson<{ session?: CurrentDiscussion }>(response);
  const session = payload?.session ?? null;
  return session === null || session.readOnly !== true ? null : session;
}

/** Forks a read-only discussion at `anchorId`. Returns null on any refusal. */
export async function createDiscussion(input: {
  sourceSessionId: string;
  anchorId: string;
  title?: string;
}): Promise<CreatedDiscussion | null> {
  const response = await authenticatedFetch('/api/discussions', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const payload = await readJson<{ discussion?: CreatedDiscussion }>(response);
  return payload?.discussion ?? null;
}

/** Sets one discussion's sidebar visibility. The server owns the only writer. */
export async function setDiscussionVisibility(
  discussionId: string,
  visible: boolean,
): Promise<CreatedDiscussion | null> {
  const action = visible ? 'open' : 'return';
  const response = await authenticatedFetch(
    `/api/discussions/${encodeURIComponent(discussionId)}/${action}`,
    { method: 'POST' },
  );
  const payload = await readJson<{ discussion?: CreatedDiscussion }>(response);
  return payload?.discussion ?? null;
}
