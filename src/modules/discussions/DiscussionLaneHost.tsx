/**
 * The discussion lane's host (AC-480).
 *
 * Mounted by `WorkspaceMain` around the chat pane, this is where the lane's
 * state lives: the mainline is `selectedSession`, the visibility actions call
 * the real routes, and starting a discussion navigates to the session the fork
 * created. Every surface below reads it through `DiscussionLaneContext`, so the
 * entry control (`MessageComponent`) and the sidebar collection observe the same
 * reading without a prop threaded through `ChatMessagesPane` — which is the
 * reason this seam is a context rather than another prop.
 *
 * The host holds no discussions of its own making: after a write it re-reads
 * `GET /api/discussions`, so what the UI shows is always the server's list.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import type { Project, ProjectSession } from '@/shared/types';
import {
  DiscussionLaneContext,
  createDiscussion,
  fetchDiscussionList,
  fetchDiscussionSession,
  notifyDiscussionsChanged,
  setDiscussionVisibility,
  type CurrentDiscussion,
  type DiscussionLaneContextValue,
  type DiscussionLaneItem,
} from '@/shared/context/DiscussionLaneContext';

type DiscussionLaneHostProps = {
  selectedSession: ProjectSession | null;
  selectedProject: Project | null;
  /** Opens a session in the workspace; used to show the discussion that was just forked. */
  onNavigateToSession?: (sessionId: string) => void;
  children: ReactNode;
};

export function DiscussionLaneHost({
  selectedSession,
  selectedProject,
  onNavigateToSession,
  children,
}: DiscussionLaneHostProps) {
  const selectedSessionId = selectedSession?.id ?? null;
  const [discussions, setDiscussions] = useState<readonly DiscussionLaneItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [currentDiscussion, setCurrentDiscussion] = useState<CurrentDiscussion | null>(null);

  // The selected session may BE a discussion, addressed by its application id.
  // Resolving it here is what turns the workspace read-only without a second
  // session route: an ordinary session answers null and stays editable.
  useEffect(() => {
    if (!selectedSessionId) {
      setCurrentDiscussion(null);
      return undefined;
    }
    let cancelled = false;
    void fetchDiscussionSession(selectedSessionId).then((discussion) => {
      if (!cancelled) setCurrentDiscussion(discussion);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId]);

  // While viewing a discussion, the sidebar still lists the SOURCE mainline's
  // collection (a discussion is a branch of it, not a new mainline).
  const sourceSessionId = currentDiscussion?.sourceSessionId ?? selectedSessionId;

  const refresh = useCallback(async () => {
    if (!sourceSessionId) {
      setDiscussions([]);
      return;
    }
    const view = await fetchDiscussionList(sourceSessionId).catch(() => null);
    setDiscussions(view?.discussions ?? []);
  }, [sourceSessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const startDiscussion = useCallback(async (input: { anchorId: string; title?: string }) => {
    if (!sourceSessionId) return null;
    setBusy(true);
    try {
      // The mainline's project name is a better default than the route's own
      // "Discussion": the fork inherits a topic, not a placeholder.
      const projectName = selectedProject?.displayName;
      const title = input.title ?? (projectName ? `${projectName} discussion` : undefined);
      const created = await createDiscussion({
        sourceSessionId,
        anchorId: input.anchorId,
        ...(title ? { title } : {}),
      }).catch(() => null);
      if (created !== null) {
        await refresh();
        // The sidebar's collection is a separate tree: tell it a record now exists.
        notifyDiscussionsChanged();
        // Same behaviour as branching from an answer: the reader lands in the
        // new conversation. The discussion is read-only, so this never moves
        // the main line's writable surface.
        onNavigateToSession?.(created.sessionId);
      }
      return created;
    } finally {
      setBusy(false);
    }
  }, [onNavigateToSession, refresh, selectedProject?.displayName, sourceSessionId]);

  const setVisibility = useCallback(async (discussionId: string, visible: boolean) => {
    setBusy(true);
    try {
      await setDiscussionVisibility(discussionId, visible).catch(() => null);
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const openDiscussion = useCallback(async (discussionId: string) => {
    await setVisibility(discussionId, true);
  }, [setVisibility]);

  const returnDiscussion = useCallback(async (discussionId: string) => {
    await setVisibility(discussionId, false);
  }, [setVisibility]);

  const value = useMemo<DiscussionLaneContextValue | null>(() => {
    if (!sourceSessionId) return null;
    return {
      sourceSessionId,
      discussions,
      busy,
      currentDiscussion,
      workspaceReadOnly: currentDiscussion !== null,
      // A discussion is a leaf of the lane tree: starting one FROM a discussion
      // would fork a fork, so the entry is absent there (the view hides it too).
      startDiscussion: async (input) => (currentDiscussion === null ? startDiscussion(input) : null),
      openDiscussion,
      returnDiscussion,
      refresh,
    };
  }, [busy, currentDiscussion, discussions, openDiscussion, refresh, returnDiscussion, sourceSessionId, startDiscussion]);

  return (
    <DiscussionLaneContext.Provider value={value}>
      {currentDiscussion !== null && (
        <div
          role="status"
          data-discussion-readonly-banner="true"
          className="flex-shrink-0 border-b border-amber-300/60 bg-amber-50 px-4 py-1.5 text-[11px] text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          Workspace read-only — this discussion may read the workspace, but write and execution tools are refused.
        </div>
      )}
      {children}
    </DiscussionLaneContext.Provider>
  );
}

export default DiscussionLaneHost;

