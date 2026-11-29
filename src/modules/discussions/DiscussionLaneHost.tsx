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
  notifyDiscussionsChanged,
  setDiscussionVisibility,
  type DiscussionLaneContextValue,
  type DiscussionLaneItem,
} from '@/modules/discussions/DiscussionLaneContext';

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
  const sourceSessionId = selectedSession?.id ?? null;
  const [discussions, setDiscussions] = useState<readonly DiscussionLaneItem[]>([]);
  const [busy, setBusy] = useState(false);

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
      startDiscussion: async (input) => startDiscussion(input),
      openDiscussion,
      returnDiscussion,
      refresh,
    };
  }, [busy, discussions, openDiscussion, refresh, returnDiscussion, sourceSessionId, startDiscussion]);

  return <DiscussionLaneContext.Provider value={value}>{children}</DiscussionLaneContext.Provider>;
}

export default DiscussionLaneHost;
