/**
 * React-free owner of the project workspace's state.
 *
 * Everything the workspace reads or changes — the project list, the selected
 * project/session, attention marks, tabs, the websocket subscription and the
 * sidebar name filter — lives here. The former hook body runs on the shared
 * hook runtime, so the rules can be driven without React in
 * `projectsController.test.ts`; `useProjectsState` is only the binding.
 *
 * The pure project-list algebra lives in `projectsScanController.ts`, the
 * session-event algebra in `projectsSessionUpsertController.ts`, the tab and
 * selection effects in `projectsSelectionController.ts`, and the websocket
 * subscription in `projectsRealtimeController.ts`; this body composes them.
 *
 * Command -> write path (one entry per slot a command writes):
 *   fetchProjects / refreshProjectsSilently -> projects, selectedProject, loading progress
 *   handleSelectProject / handleSelectSession -> selectedProject, selectedSession, activeTab
 *   handleNewSession -> selectedSession, selectedProject, activeTab, newSessionTrigger
 *   handleWebsocketEvent -> projects, attentionSessionIds, selectedSession
 *   markSessionAttention / clearSessionAttention -> attentionSessionIds
 *   toggleSidebar / tab change -> sidebarOpen, activeTab
 *   settings open/close -> showSettings, settingsInitialTab
 *   project session filter commands -> showHiddenProjectIds (see useProjectSessionFilter)
 */
import type { NavigateFunction } from 'react-router-dom';

import { api } from '@/shared/api';
import type { ServerEvent,
  LLMProvider,
  LoadingProgress,
  Project,
  ProjectSession,IsSessionProcessing } from '@/shared/types';
import { mergeProjectSelectionMetadata } from '@/modules/project-workspace/utils/projectSelectionMetadata';
import {
  isSessionHiddenByProjectFilter,
  projectSessionFilterBody,
} from '@/modules/project-workspace/hooks/useProjectSessionFilter';
import {
  createControllerRuntime,
  type ControllerRuntime,
  type ReactFreeHooks,
} from '@/shared/hooks/hookRuntime';
import {
  countLoadedProjectSessions,
  getProjectSessions,
  mergeExpandedSessionPages,
  mergeProjectSessionPage,
  mergeTaskMasterCache,
  projectsHaveChanges,
  removeSessionFromProject,
  serialize,
  type ProjectSessionPage,
} from '@/modules/project-workspace/hooks/projectsScanController';
import {
  projectFromRegistration,
  upsertSessionIntoProject,
  type SessionUpsertedEvent,
} from '@/modules/project-workspace/hooks/projectsSessionUpsertController';
import { createProjectsSelection } from '@/modules/project-workspace/hooks/projectsSelectionController';
import { createProjectsRealtime } from '@/modules/project-workspace/hooks/projectsRealtimeController';

export type UseProjectsStateArgs = {
  sessionId?: string;
  navigate: NavigateFunction;
  /** Subscription to the unified websocket event stream. */
  subscribe: (listener: (event: ServerEvent) => void) => () => void;
  isMobile: boolean;
  isSessionProcessing: IsSessionProcessing;
  /** Running session ids; they are sent as keepSessionIds so a name filter never hides them. */
  runningSessionIds?: ReadonlySet<string>;
};

type FetchProjectsOptions = {
  showLoadingState?: boolean;
};

type RegisterOptimisticSessionArgs = {
  sessionId: string;
  provider: LLMProvider;
  project: Project;
  summary?: string | null;
};

function projectsStateBody(
  hooks: ReactFreeHooks,
  inputs: UseProjectsStateArgs,
) {
  const {
    sessionId,
    navigate,
    subscribe,
    isMobile,
    isSessionProcessing,
    runningSessionIds,
  } = inputs;
  const [projects, setProjects] = hooks.useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = hooks.useState<Project | null>(null);
  const [selectedSession, setSelectedSession] = hooks.useState<ProjectSession | null>(null);
  const [attentionSessionIds, setAttentionSessionIds] = hooks.useState<Set<string>>(new Set());

  const [sidebarOpen, setSidebarOpen] = hooks.useState(false);
  const [isLoadingProjects, setIsLoadingProjects] = hooks.useState(true);
  const [loadingProgress, setLoadingProgress] = hooks.useState<LoadingProgress | null>(null);
  const [showSettings, setShowSettings] = hooks.useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = hooks.useState('agents');
  const [externalMessageUpdate, setExternalMessageUpdate] = hooks.useState(0);
  /**
   * `newSessionTrigger` is an explicit, monotonic intent signal for user-driven
   * New Session actions.
   *
   * It exists because `handleNewSession` can be invoked while the app is already in
   * the same visible state (`selectedSession === null`, `activeTab === 'chat'`,
   * route already `/`). In that case, React/router updates are idempotent and no
   * downstream reset logic runs.
   *
   * Usage across the codebase:
   * 1) Produced here in `handleNewSession` via increment (always changes).
   * 2) Returned from this hook and threaded through:
   *    useProjectsState -> ProjectWorkspaceRoute -> WorkspaceMain -> ChatInterface.
   * 3) Consumed in `useChatSessionState` as an effect dependency to forcibly clear
   *    chat-local state (`currentSessionId`, pending draft message, streaming flags,
   *    pending session storage keys, pagination/scroll artifacts).
   *
   * Keeping this signal dedicated avoids coupling resets to unrelated counters/events
   * (for example websocket/project refresh updates) that could cause accidental resets.
   */
  const [newSessionTrigger, setNewSessionTrigger] = hooks.useState(0);

  const loadingProgressTimeoutRef = hooks.useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Guards the one-time mount fetch below. `fetchProjects` is stable, so the
   * effect only ever re-runs because StrictMode remounts the tree in
   * development — and each extra run costs a full `/api/projects`, which
   * re-scans every provider transcript on the server and re-broadcasts the
   * sidebar's loading progress. Two overlapping scans finish far enough apart
   * that the progress bar replayed from zero, showing the loading screen twice
   * on every refresh.
   */
  const mountFetchStartedRef = hooks.useRef(false);
  /**
   * Ref mirrors for state the websocket subscription handler needs.
   *
   * The subscription is registered once (per `subscribe` identity) and events
   * are dispatched synchronously outside React's render cycle, so the handler
   * must read the latest values through refs instead of stale closures —
   * re-subscribing on every state change would risk missing events.
   */
  const selectedSessionRef = hooks.useRef(selectedSession);
  selectedSessionRef.current = selectedSession;
  const selectedProjectRef = hooks.useRef(selectedProject);
  selectedProjectRef.current = selectedProject;
  const projectsRef = hooks.useRef(projects);
  projectsRef.current = projects;
  const attentionSessionIdsRef = hooks.useRef(attentionSessionIds);
  attentionSessionIdsRef.current = attentionSessionIds;
  const runningSessionIdsRef = hooks.useRef(runningSessionIds);
  runningSessionIdsRef.current = runningSessionIds;
  /** Pushed sessions already counted into a project's hiddenCount, so a repeated delta does not count twice. */
  const countedHiddenSessionIdsRef = hooks.useRef<Set<string>>(new Set());
  const sessionIdRef = hooks.useRef(sessionId);
  sessionIdRef.current = sessionId;
  /** URL session id whose backend lookup already ran (or is in flight) — one attempt per id. */
  const sessionLookupRef = hooks.useRef<string | null>(null);
  /**
   * Generation of the newest `/api/projects` request. Several independent
   * triggers call refreshProjectsSilently (a rename, a service-worker
   * notification, the worktrees view), and the server re-synchronizes sessions
   * before responding, so an older response can land last. Applying it would
   * revert the project list and — since the selected copy is derived from the
   * same payload — the workspace header and document title.
   */
  const projectsRequestIdRef = hooks.useRef(0);

  const markSessionAttention = hooks.useCallback((targetSessionId?: string | null) => {
    if (!targetSessionId) {
      return;
    }

    const viewedSessionId = selectedSessionRef.current?.id ?? sessionId ?? null;
    if (targetSessionId === viewedSessionId) {
      return;
    }

    setAttentionSessionIds((previous) => {
      if (previous.has(targetSessionId)) {
        return previous;
      }

      const next = new Set(previous);
      next.add(targetSessionId);
      return next;
    });
  }, [sessionId]);

  const clearSessionAttention = hooks.useCallback((targetSessionId?: string | null) => {
    if (!targetSessionId) {
      return;
    }

    setAttentionSessionIds((previous) => {
      if (!previous.has(targetSessionId)) {
        return previous;
      }

      const next = new Set(previous);
      next.delete(targetSessionId);
      return next;
    });
  }, []);

  // Running, attention and selected sessions always stay visible under a project's name filter.
  const getKeepSessionIds = hooks.useCallback((): string[] => {
    const keep = new Set<string>([
      ...(runningSessionIdsRef.current ?? []),
      ...attentionSessionIdsRef.current,
    ]);
    const selectedId = selectedSessionRef.current?.id;
    if (selectedId) {
      keep.add(selectedId);
    }
    return [...keep];
  }, []);

  const { activeTab, setActiveTab } = createProjectsSelection({
    hooks,
    sessionId,
    navigate,
    projects,
    selectedProject,
    setSelectedProject,
    selectedSession,
    setSelectedSession,
    isLoadingProjects,
    clearSessionAttention,
    projectsRef,
    selectedProjectRef,
    selectedSessionRef,
    sessionIdRef,
    sessionLookupRef,
  });

  const {
    showHiddenProjectIds,
    showHiddenRef,
    getSessionRequestOptions,
    toggleShowHidden,
    handleSessionFilterSaved,
    reloadShownHiddenProjects,
  } = projectSessionFilterBody(hooks, { projects, setProjects, getKeepSessionIds });

  const handleProjectSessionFilterSaved = hooks.useCallback(async (projectId: string, hide: string[]) => {
    countedHiddenSessionIdsRef.current.clear();
    await handleSessionFilterSaved(projectId, hide);
  }, [handleSessionFilterSaved]);

  const fetchProjects = hooks.useCallback(async ({ showLoadingState = true }: FetchProjectsOptions = {}) => {
    // Claimed before the request starts and read again in `finally`, so the
    // loading flag is only ever cleared by the response that actually wrote
    // `projects`.
    const requestId = (projectsRequestIdRef.current += 1);

    try {
      if (showLoadingState) {
        setIsLoadingProjects(true);
      }
      const response = await api.projects({ keepSessionIds: getKeepSessionIds() });
      const projectData = (await response.json()) as Project[];

      if (projectsRequestIdRef.current !== requestId) {
        return;
      }

      setProjects((prevProjects) => {
        const projectsWithTaskMaster = mergeTaskMasterCache(projectData, prevProjects);
        const mergedProjects = mergeExpandedSessionPages(prevProjects, projectsWithTaskMaster);

        if (prevProjects.length === 0) {
          return mergedProjects;
        }

        return projectsHaveChanges(prevProjects, mergedProjects)
          ? mergedProjects
          : prevProjects;
      });

      // `selectedProject` is a denormalized copy of one row of `projects`, so a
      // refresh that only writes `projects` leaves the workspace header and the
      // document title showing stale metadata — visible after a project rename,
      // which reaches this path via paletteOps.refreshProjects. Re-merging here
      // keeps the copy in step; mergeProjectSelectionMetadata returns the same
      // object when nothing workspace-visible changed, so the main region does
      // not re-render on unrelated refreshes.
      setSelectedProject((previousProject) => {
        if (!previousProject) {
          return previousProject;
        }

        const refreshedProject = projectData.find(
          (project) => project.projectId === previousProject.projectId,
        );
        return refreshedProject
          ? mergeProjectSelectionMetadata(previousProject, refreshedProject)
          : previousProject;
      });

      reloadShownHiddenProjects(projectData);
    } catch (error) {
      console.error('Error fetching projects:', error);
    } finally {
      // Only the newest request clears the flag, and it clears it whether or not
      // it asked for the spinner, because by now it has written the list.
      //
      // A superseded response must leave the spinner up: it returned above
      // without touching `projects`, so clearing here would render the sidebar's
      // "No projects found" empty state over the still-empty initial list until
      // the newest response lands. Anything that refreshes during the first load
      // — the websocket's reconnect re-sync, a command-palette refresh, React's
      // StrictMode double-mount — supersedes the initial fetch and used to
      // trigger exactly that flash.
      if (projectsRequestIdRef.current === requestId) {
        setIsLoadingProjects(false);
      }
    }
  }, [getKeepSessionIds, reloadShownHiddenProjects]);

  const refreshProjectsSilently = hooks.useCallback(async () => {
    // Keep chat view stable while still syncing sidebar/session metadata in background.
    await fetchProjects({ showLoadingState: false });
  }, [fetchProjects]);

  const registerOptimisticSession = hooks.useCallback(({
    sessionId: newSessionId,
    provider,
    project,
    summary,
  }: RegisterOptimisticSessionArgs) => {
    if (!newSessionId || !project?.projectId) {
      return;
    }

    const now = new Date().toISOString();
    const optimisticSession: ProjectSession = {
      id: newSessionId,
      summary: summary ?? '',
      messageCount: 0,
      createdAt: now,
      created_at: now,
      updated_at: now,
      lastActivity: now,
      __provider: provider,
      __projectId: project.projectId,
    };
    // A purely local record that reuses the wire shape to feed
    // `upsertSessionIntoProject`; it is never dispatched onto the socket. It
    // deliberately carries no `providerSessionId` — the row was created moments
    // ago by `POST /api/providers/sessions` and the provider has not reported
    // an id yet, so there is nothing truthful to put there.
    const upsert: SessionUpsertedEvent = {
      kind: 'session_upserted',
      sessionId: newSessionId,
      provider,
      session: optimisticSession,
      project: {
        projectId: project.projectId,
        path: project.path || project.fullPath,
        fullPath: project.fullPath || project.path || '',
        displayName: project.displayName,
        isStarred: Boolean(project.isStarred),
      },
      timestamp: now,
    };

    setProjects((previousProjects) => {
      const existingProject = previousProjects.find((candidate) => candidate.projectId === project.projectId);
      if (!existingProject) {
        return [upsertSessionIntoProject(projectFromRegistration(project), upsert), ...previousProjects];
      }

      const updatedProject = upsertSessionIntoProject(existingProject, upsert);
      if (updatedProject === existingProject) {
        return previousProjects;
      }

      return previousProjects.map((candidate) =>
        candidate.projectId === existingProject.projectId ? updatedProject : candidate,
      );
    });

    setSelectedSession((previousSession) => (
      previousSession?.id === newSessionId
        ? { ...previousSession, ...optimisticSession }
        : optimisticSession
    ));
  }, []);

  // Hydrates TaskMaster details for the given `projectId`. The project
  // identifier comes directly from the DB-driven /api/projects response.
  const hydrateProjectTaskMaster = hooks.useCallback(async (projectId: string) => {
    if (!projectId) {
      return;
    }

    try {
      const response = await api.projectTaskmaster(projectId);
      if (!response.ok) {
        return;
      }

      const data = (await response.json()) as { taskmaster?: Project['taskmaster'] };
      const taskMasterInfo = data.taskmaster;
      if (!taskMasterInfo) {
        return;
      }

      setProjects((previousProjects) =>
        previousProjects.map((project) =>
          project.projectId === projectId
            ? { ...project, taskmaster: taskMasterInfo }
            : project,
        ),
      );

      setSelectedProject((previousProject) => {
        if (!previousProject || previousProject.projectId !== projectId) {
          return previousProject;
        }

        return {
          ...previousProject,
          taskmaster: taskMasterInfo,
        };
      });
    } catch (error) {
      console.error(`Error fetching TaskMaster info for project ${projectId}:`, error);
    }
  }, []);

  const openSettings = hooks.useCallback((tab = 'tools') => {
    setSettingsInitialTab(tab);
    setShowSettings(true);
  }, []);

  hooks.useEffect(() => {
    if (mountFetchStartedRef.current) {
      return;
    }

    mountFetchStartedRef.current = true;
    void fetchProjects();
  }, [fetchProjects]);

  hooks.useEffect(() => {
    if (!selectedProject?.projectId) {
      return;
    }

    void hydrateProjectTaskMaster(selectedProject.projectId);
  }, [hydrateProjectTaskMaster, selectedProject?.projectId]);

  createProjectsRealtime({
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
  });

  hooks.useEffect(() => {
    return () => {
      if (loadingProgressTimeoutRef.current) {
        clearTimeout(loadingProgressTimeoutRef.current);
        loadingProgressTimeoutRef.current = null;
      }
    };
  }, []);

  const handleProjectSelect = hooks.useCallback(
    (project: Project) => {
      setSelectedProject(project);
      setSelectedSession(null);
      navigate('/');

      if (isMobile) {
        setSidebarOpen(false);
      }
    },
    [isMobile, navigate],
  );

  // The landing overview is the "no project selected" state, reached by clearing
  // both selections and going to the root route. The wordmark and the mobile
  // drawer's overview entry both call this; the project list has no other way to
  // un-select a project, so this is the only path back to the overview.
  const handleGoHome = hooks.useCallback(() => {
    setSelectedProject(null);
    setSelectedSession(null);
    navigate('/');
  }, [navigate]);

  const handleSessionSelect = hooks.useCallback(
    (session: ProjectSession) => {
      clearSessionAttention(session.id);
      setSelectedSession(session);

      if (activeTab === 'tasks' || activeTab === 'quay' || activeTab === 'browser') {
        setActiveTab('chat');
      }

      if (isMobile) {
        // Sessions are tagged with the owning project's DB `projectId` when
        // picked from the sidebar (see useSidebarController); compare against
        // the current selection's `projectId` so we know whether to collapse
        // the sidebar after navigation.
        const sessionProjectId = session.__projectId;
        const currentProjectId = selectedProject?.projectId;

        if (sessionProjectId !== currentProjectId) {
          setSidebarOpen(false);
        }
      }

      navigate(`/session/${session.id}`);
    },
    [activeTab, clearSessionAttention, isMobile, navigate, selectedProject?.projectId],
  );

  const handleNewSession = hooks.useCallback(
    (project: Project) => {
      setSelectedProject(project);
      setSelectedSession(null);
      setActiveTab('chat');
      setNewSessionTrigger((previous) => previous + 1);
      navigate('/');

      if (isMobile) {
        setSidebarOpen(false);
      }
    },
    [isMobile, navigate],
  );

  const handleSessionDelete = hooks.useCallback(
    (sessionIdToDelete: string) => {
      clearSessionAttention(sessionIdToDelete);

      if (selectedSession?.id === sessionIdToDelete) {
        setSelectedSession(null);
        navigate('/');
      }

      setProjects((prevProjects) =>
        prevProjects.map((project) => removeSessionFromProject(project, sessionIdToDelete)),
      );
    },
    [clearSessionAttention, navigate, selectedSession?.id],
  );

  const handleSidebarRefresh = hooks.useCallback(async () => {
    try {
      const response = await api.projects({ keepSessionIds: getKeepSessionIds() });
      const freshProjects = (await response.json()) as Project[];
      const projectsWithTaskMaster = mergeTaskMasterCache(freshProjects, projects);
      const mergedProjects = mergeExpandedSessionPages(projects, projectsWithTaskMaster);

      setProjects((prevProjects) =>
        projectsHaveChanges(prevProjects, mergedProjects) ? mergedProjects : prevProjects,
      );

      if (!selectedProject) {
        return;
      }

      const refreshedProject = mergedProjects.find((project) => project.projectId === selectedProject.projectId);
      if (!refreshedProject) {
        return;
      }

      setSelectedProject((previousProject) => (
        previousProject?.projectId === refreshedProject.projectId
          ? mergeProjectSelectionMetadata(previousProject, refreshedProject)
          : previousProject
      ));

      if (!selectedSession) {
        return;
      }

      const refreshedSession = getProjectSessions(refreshedProject).find(
        (session) => session.id === selectedSession.id,
      );

      if (refreshedSession) {
        // Keep provider metadata stable when refreshed payload doesn't include __provider.
        const normalizedRefreshedSession =
          refreshedSession.__provider || !selectedSession.__provider
            ? refreshedSession
            : { ...refreshedSession, __provider: selectedSession.__provider };

        if (serialize(normalizedRefreshedSession) !== serialize(selectedSession)) {
          setSelectedSession(normalizedRefreshedSession);
        }
      }
    } catch (error) {
      console.error('Error refreshing sidebar:', error);
    }
  }, [getKeepSessionIds, projects, selectedProject, selectedSession]);

  const loadMoreProjectSessions = hooks.useCallback(async (projectId: string) => {
    const project = projects.find((candidate) => candidate.projectId === projectId);
    if (!project) {
      return;
    }

    const loadedCount = countLoadedProjectSessions(project);
    const totalCount = Number(project.sessionMeta?.total ?? 0);
    if (totalCount > 0 && loadedCount >= totalCount) {
      return;
    }

    const response = await api.projectSessions(projectId, {
      limit: 20,
      offset: loadedCount,
      ...getSessionRequestOptions(projectId),
    });

    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string | { message?: string } };
      const errorPayload = payload.error;
      const message =
        typeof errorPayload === 'string'
          ? errorPayload
          : errorPayload && typeof errorPayload === 'object' && errorPayload.message
            ? errorPayload.message
            : `Failed to load more sessions for project ${projectId}`;
      throw new Error(message);
    }

    const sessionsPage = (await response.json()) as ProjectSessionPage;

    setProjects((previousProjects) =>
      previousProjects.map((candidate) => {
        if (candidate.projectId !== projectId) {
          return candidate;
        }

        return mergeProjectSessionPage(candidate, sessionsPage);
      }),
    );
  }, [getSessionRequestOptions, projects]);

  // `projectId` is the DB identifier passed from the sidebar's delete flow
  // after the migration away from folder-derived project names.
  const handleProjectDelete = hooks.useCallback(
    (projectId: string) => {
      if (selectedProject?.projectId === projectId) {
        setSelectedProject(null);
        setSelectedSession(null);
        navigate('/');
      }

      setProjects((prevProjects) => prevProjects.filter((project) => project.projectId !== projectId));
    },
    [navigate, selectedProject?.projectId],
  );

  const sidebarSharedProps = hooks.useMemo(
    () => ({
      projects,
      selectedProject,
      selectedSession,
      attentionSessionIds,
      onProjectSelect: handleProjectSelect,
      onSessionSelect: handleSessionSelect,
      onGoHome: handleGoHome,
      onNewSession: handleNewSession,
      onSessionDelete: handleSessionDelete,
      onLoadMoreSessions: loadMoreProjectSessions,
      showHiddenProjectIds,
      onToggleShowHidden: toggleShowHidden,
      // The rule predicate travels with the projects it judges, so the sidebar's
      // Conversations feed applies the same rules without importing this module
      // (which would close a sidebar ↔ project-workspace cycle).
      isSessionHiddenByProjectFilter,
      onSessionFilterSaved: handleProjectSessionFilterSaved,
      onProjectDelete: handleProjectDelete,
      isLoading: isLoadingProjects,
      loadingProgress,
      onRefresh: handleSidebarRefresh,
      onShowSettings: () => setShowSettings(true),
      showSettings,
      settingsInitialTab,
      onCloseSettings: () => setShowSettings(false),
      isMobile,
    }),
    [
      attentionSessionIds,
      handleNewSession,
      handleProjectDelete,
      handleProjectSelect,
      handleGoHome,
      handleSessionDelete,
      loadMoreProjectSessions,
      handleSessionSelect,
      handleSidebarRefresh,
      handleProjectSessionFilterSaved,
      showHiddenProjectIds,
      toggleShowHidden,
      isLoadingProjects,
      isMobile,
      loadingProgress,
      projects,
      settingsInitialTab,
      selectedProject,
      selectedSession,
      showSettings,
    ],
  );

  return {
    projects,
    selectedProject,
    selectedSession,
    activeTab,
    sidebarOpen,
    isLoadingProjects,
    loadingProgress,
    showSettings,
    settingsInitialTab,
    externalMessageUpdate,
    newSessionTrigger,
    setActiveTab,
    setSidebarOpen,
    setShowSettings,
    openSettings,
    fetchProjects,
    refreshProjectsSilently,
    registerOptimisticSession,
    sidebarSharedProps,
    handleProjectSelect,
    handleSessionSelect,
    handleNewSession,
    handleSessionDelete,
    loadMoreProjectSessions,
    handleProjectDelete,
    handleSidebarRefresh,
  };
}

/** The workspace state a subscriber renders; inferred from the owner body. */
export type ProjectsState = ReturnType<typeof projectsStateBody>;

export type ProjectsControllerRuntime = ControllerRuntime<UseProjectsStateArgs, ProjectsState>;

export function createProjectsController(inputs: UseProjectsStateArgs): ProjectsControllerRuntime {
  return createControllerRuntime(projectsStateBody, inputs);
}
