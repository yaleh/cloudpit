/**
 * The realtime half of the project-workspace owner: subscribes to the unified
 * websocket stream and applies each `session_upserted` delta to the project
 * list, the selected copies and the attention marks. Composed by
 * `projectsController.ts`; the pure deltas live in
 * `projectsSessionUpsertController.ts`.
 */
import type { NavigateFunction } from 'react-router-dom';

import type {
  IsSessionProcessing,
  LoadingProgress,
  Project,
  ProjectSession,
  ServerEvent,
} from '@/shared/types';
import { mergeProjectSelectionMetadata } from '@/modules/project-workspace/utils/projectSelectionMetadata';
import { isSessionHiddenByProjectFilter } from '@/modules/project-workspace/hooks/useProjectSessionFilter';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import {
  applyHiddenSessionDelta,
  decrementProjectHiddenCount,
  getSessionAliasIds,
  mergeSelectedSessionSummary,
  upsertSessionIntoProjects,
  type SessionUpsertedEvent,
} from '@/modules/project-workspace/hooks/projectsSessionUpsertController';
import { getProjectSessions } from '@/modules/project-workspace/hooks/projectsScanController';

export type ProjectsRealtimeArgs = {
  hooks: ReactFreeHooks;
  subscribe: (listener: (event: ServerEvent) => void) => () => void;
  sessionId?: string;
  navigate: NavigateFunction;
  isSessionProcessing: IsSessionProcessing;
  refreshProjectsSilently: () => Promise<void>;
  markSessionAttention: (targetSessionId?: string | null) => void;
  clearSessionAttention: (targetSessionId?: string | null) => void;
  getKeepSessionIds: () => string[];
  setProjects: (action: Project[] | ((previous: Project[]) => Project[])) => void;
  setSelectedProject: (action: Project | null | ((previous: Project | null) => Project | null)) => void;
  setSelectedSession: (action: ProjectSession | null | ((previous: ProjectSession | null) => ProjectSession | null)) => void;
  setExternalMessageUpdate: (action: number | ((previous: number) => number)) => void;
  setLoadingProgress: (action: LoadingProgress | null | ((previous: LoadingProgress | null) => LoadingProgress | null)) => void;
  loadingProgressTimeoutRef: MutableRef<ReturnType<typeof setTimeout> | null>;
  selectedSessionRef: MutableRef<ProjectSession | null>;
  projectsRef: MutableRef<Project[]>;
  countedHiddenSessionIdsRef: MutableRef<Set<string>>;
  showHiddenRef: MutableRef<ReadonlySet<string>>;
};

export function createProjectsRealtime(args: ProjectsRealtimeArgs): void {
  const {
    hooks,
    subscribe,
    sessionId,
    navigate,
    isSessionProcessing,
    refreshProjectsSilently,
    markSessionAttention,
    clearSessionAttention,
    getKeepSessionIds,
    setProjects,
    setSelectedProject,
    setSelectedSession,
    setExternalMessageUpdate,
    setLoadingProgress,
    loadingProgressTimeoutRef,
    selectedSessionRef,
    projectsRef,
    countedHiddenSessionIdsRef,
    showHiddenRef,
  } = args;

  // Realtime sidebar updates. The backend pushes per-session deltas
  // (`session_upserted`) instead of full project snapshots, so each event is
  // a keyed upsert that can never clobber unrelated client state.
  hooks.useEffect(() => {
    const handleEvent = (event: ServerEvent) => {
      // The project list is maintained purely by incremental `session_upserted`
      // deltas, so anything that happened while the socket was down is missing
      // from it until something else forces a refresh.
      if (event.kind === 'websocket_reconnected') {
        void refreshProjectsSilently();
        return;
      }

      if (event.kind === 'loading_progress') {
        if (loadingProgressTimeoutRef.current) {
          clearTimeout(loadingProgressTimeoutRef.current);
          loadingProgressTimeoutRef.current = null;
        }

        setLoadingProgress(event as unknown as LoadingProgress);

        if (event.phase === 'complete') {
          loadingProgressTimeoutRef.current = setTimeout(() => {
            setLoadingProgress(null);
            loadingProgressTimeoutRef.current = null;
          }, 500);
        }

        return;
      }

      const eventSessionId = typeof event.sessionId === 'string' && event.sessionId
        ? event.sessionId
        : null;
      const viewedSessionId = selectedSessionRef.current?.id ?? sessionId ?? null;

      if (
        eventSessionId
        && eventSessionId !== viewedSessionId
        && event.kind !== 'chat_subscribed'
        && event.kind !== 'loading_progress'
        && event.kind !== 'session_upserted'
        && event.kind !== 'status'
        && event.kind !== 'stream_end'
        && event.kind !== 'permission_resolved'
        && event.kind !== 'permission_cancelled'
        && event.kind !== 'websocket_reconnected'
      ) {
        markSessionAttention(eventSessionId);
      }

      if (event.kind !== 'session_upserted') {
        return;
      }

      const upsert = event as SessionUpsertedEvent;
      if (!upsert.sessionId || !upsert.session) {
        return;
      }

      // A session whose name matches the project's filter stays out of the visible
      // list; it only bumps hiddenCount (once per session id).
      const upsertProject = projectsRef.current.find((project) => (
        upsert.project?.projectId
          ? project.projectId === upsert.project.projectId
          : getProjectSessions(project).some((session) => session.id === upsert.sessionId)
      ));
      const aliasIds = getSessionAliasIds(upsert);
      const knownSession = upsertProject
        ? getProjectSessions(upsertProject).find((session) => aliasIds.has(String(session.id)))
        : undefined;
      const keepIds = new Set(getKeepSessionIds());
      // Judge the session by its current name: a blank delta must not hide it by erasing the known title.
      const judgedSession = {
        ...(knownSession ?? {}),
        ...upsert.session,
        summary: upsert.session.summary?.trim() ? upsert.session.summary : (knownSession?.summary ?? ''),
      } as ProjectSession;
      const isHiddenSession = Boolean(
        upsertProject
        && isSessionHiddenByProjectFilter(
          upsertProject,
          judgedSession,
          keepIds,
          showHiddenRef.current.has(upsertProject.projectId),
        ),
      );
      if (upsertProject && isHiddenSession) {
        // The session may have been marked for attention by its earlier nameless upsert.
        clearSessionAttention(upsert.sessionId);
        const wasCounted = countedHiddenSessionIdsRef.current.has(upsert.sessionId);
        countedHiddenSessionIdsRef.current.add(upsert.sessionId);
        if (!wasCounted || knownSession) {
          setProjects((previousProjects) => applyHiddenSessionDelta(
            previousProjects,
            upsertProject.projectId,
            aliasIds,
            wasCounted,
          ));
        }
        return;
      }
      // A session that was counted as hidden but is now kept visible (it started running) leaves the hidden count.
      const wasCountedHidden = countedHiddenSessionIdsRef.current.delete(upsert.sessionId);
      if (wasCountedHidden && upsertProject) {
        setProjects((previousProjects) => decrementProjectHiddenCount(previousProjects, upsertProject.projectId));
      }

      // The transcript of the currently viewed session changed on disk while
      // no run is active here (e.g. edited from another client or the CLI):
      // signal the chat view to reload its messages.
      const currentSelectedSession = selectedSessionRef.current;
      if (
        currentSelectedSession
        && upsert.sessionId === currentSelectedSession.id
        && !isSessionProcessing(upsert.sessionId)
      ) {
        setExternalMessageUpdate((prev) => prev + 1);
      } else if (!(judgedSession.summary?.trim() === '' && (upsertProject?.sessionFilter?.hide.length ?? 0) > 0)) {
        // A nameless session in a filtered project cannot be judged yet. Marking it for attention would
        // keep it visible once its real (filter-matching) name arrives.
        markSessionAttention(upsert.sessionId);
      }

      setProjects((previousProjects) => upsertSessionIntoProjects(previousProjects, upsert));

      // Session-list changes belong to the sidebar's `projects` collection.
      // Only propagate workspace metadata changes to the selected project so
      // a background session upsert does not wake the main content tree.
      setSelectedProject((previousProject) => {
        if (!previousProject || !upsert.project) {
          return previousProject;
        }
        if (previousProject.projectId !== upsert.project.projectId) {
          return previousProject;
        }
        return mergeProjectSelectionMetadata(previousProject, upsert.project);
      });

      // `selectedSession` is a denormalized copy of one sidebar row; merge only
      // the summary, and only when it really changed.
      setSelectedSession((previousSession) => mergeSelectedSessionSummary(previousSession, upsert, aliasIds));

      const aliasedSelectedSessionId =
        typeof upsert.providerSessionId === 'string' && upsert.providerSessionId !== upsert.sessionId
          ? upsert.providerSessionId
          : null;
      if (!aliasedSelectedSessionId) {
        return;
      }

      const normalizedSelectedSession: ProjectSession = {
        ...upsert.session,
        id: upsert.sessionId,
        __provider: upsert.provider,
        __projectId: upsert.project?.projectId ?? currentSelectedSession?.__projectId,
      };

      setSelectedSession((previousSession) => {
        if (previousSession?.id !== aliasedSelectedSessionId) {
          return previousSession;
        }

        return {
          ...previousSession,
          ...normalizedSelectedSession,
        };
      });

      if (sessionId === aliasedSelectedSessionId) {
        navigate(`/session/${upsert.sessionId}`);
      }
    };

    return subscribe(handleEvent);
  }, [clearSessionAttention, getKeepSessionIds, isSessionProcessing, markSessionAttention, navigate, refreshProjectsSilently, sessionId, showHiddenRef, subscribe]);
}
