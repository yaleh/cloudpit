/**
 * Selection half of the project-workspace owner: the active tab (persisted in
 * localStorage), the observation reading, and the selection effects — the URL
 * session → owning-project resolution, attention clearing and single-project
 * auto-selection. Composed by `projectsController.ts` on the same hook runtime;
 * every sub-body runs unconditionally so hook order stays stable.
 */
import type { NavigateFunction } from 'react-router-dom';

import { api } from '@/shared/api';
import type { AppTab, LLMProvider, Project, ProjectSession } from '@/shared/types';
import { readSelectedProvider } from '@/shared/settings/selectedProvider';
import { reportView } from '@/shared/api/viewEvents';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import {
  normalizeSessionProvider,
} from '@/modules/project-workspace/hooks/projectsSessionUpsertController';
import type { SessionDetailsApiPayload } from '@/modules/project-workspace/hooks/projectsScanController';

// A readonly list (not a module-level `Set`) so the architecture ratchet reads no
// module-scope mutable state from the owner.
const VALID_TABS: readonly string[] = ['chat', 'files', 'shell', 'git', 'tasks', 'quay', 'architecture', 'browser'];

const isValidTab = (tab: string): tab is AppTab => {
  return VALID_TABS.includes(tab) || tab.startsWith('plugin:');
};

const readPersistedTab = (): AppTab => {
  try {
    const stored = localStorage.getItem('activeTab');
    if (stored && isValidTab(stored)) {
      return stored as AppTab;
    }
  } catch {
    // localStorage unavailable
  }
  return 'chat';
};

export type ProjectsSelectionArgs = {
  hooks: ReactFreeHooks;
  sessionId?: string;
  navigate: NavigateFunction;
  projects: Project[];
  selectedProject: Project | null;
  setSelectedProject: (action: Project | null | ((previous: Project | null) => Project | null)) => void;
  selectedSession: ProjectSession | null;
  setSelectedSession: (action: ProjectSession | null | ((previous: ProjectSession | null) => ProjectSession | null)) => void;
  isLoadingProjects: boolean;
  clearSessionAttention: (targetSessionId?: string | null) => void;
  projectsRef: MutableRef<Project[]>;
  selectedProjectRef: MutableRef<Project | null>;
  selectedSessionRef: MutableRef<ProjectSession | null>;
  sessionIdRef: MutableRef<string | undefined>;
  sessionLookupRef: MutableRef<string | null>;
};

export type ProjectsSelectionRuntime = {
  activeTab: AppTab;
  setActiveTab: (action: AppTab | ((previous: AppTab) => AppTab)) => void;
};

export function createProjectsSelection(args: ProjectsSelectionArgs): ProjectsSelectionRuntime {
  const {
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
  } = args;

  const [activeTab, setActiveTab] = hooks.useState<AppTab>(readPersistedTab);

  hooks.useEffect(() => {
    try {
      localStorage.setItem('activeTab', activeTab);
    } catch {
      // Silently ignore storage errors
    }
  }, [activeTab]);

  /**
   * Observation telemetry (`observation-p0-view-instrumentation`): report the reading the
   * reader is looking at. A selected session is the target only while its chat pane is the
   * active tab; every other tab is reported by name.
   */
  hooks.useEffect(() => {
    if (activeTab === 'chat' && selectedSession?.id) {
      reportView('session', selectedSession.id);
      return;
    }
    reportView('tab', activeTab);
  }, [activeTab, selectedSession?.id]);

  hooks.useEffect(() => {
    sessionLookupRef.current = null;
  }, [sessionId]);

  hooks.useEffect(() => {
    clearSessionAttention(selectedSession?.id ?? sessionId ?? null);
  }, [clearSessionAttention, selectedSession?.id, sessionId]);

  // Auto-select the project when there is only one, so the user lands on the new session page
  hooks.useEffect(() => {
    if (!isLoadingProjects && projects.length === 1 && !selectedProject && !sessionId) {
      setSelectedProject(projects[0]);
    }
  }, [isLoadingProjects, projects, selectedProject, sessionId]);

  hooks.useEffect(() => {
    if (!sessionId) {
      return;
    }

    // Project membership is resolved through `projectId` after the migration.
    for (const project of projects) {
      const match = project.sessions?.find((session) => session.id === sessionId);
      if (match) {
        const normalizedSession = normalizeSessionProvider(match);
        const shouldUpdateProject = selectedProject?.projectId !== project.projectId;
        const shouldUpdateSession =
          selectedSession?.id !== sessionId || selectedSession.__provider !== normalizedSession.__provider;

        if (shouldUpdateProject) {
          setSelectedProject(project);
        }
        if (shouldUpdateSession) {
          setSelectedSession(normalizedSession);
        }
        return;
      }
    }

    if (selectedSession?.id === sessionId) {
      return;
    }

    // Session id is in the URL but not present on any loaded project payload.
    // The payloads are paginated (only each project's first session page is
    // loaded), so this is normal for deep links to older sessions. Never guess
    // the owning project from local state — ask the backend instead; one
    // lookup per URL id.
    if (sessionLookupRef.current === sessionId) {
      return;
    }
    sessionLookupRef.current = sessionId;

    void (async () => {
      let details: SessionDetailsApiPayload['data'] | null = null;
      try {
        const response = await api.sessionDetails(sessionId);
        if (response.ok) {
          const payload = (await response.json()) as SessionDetailsApiPayload;
          details = payload.data ?? null;
        }
      } catch (error) {
        console.error(`Error resolving session ${sessionId}:`, error);
      }

      // The user navigated elsewhere while the lookup was in flight.
      if (sessionIdRef.current !== sessionId) {
        return;
      }

      if (!details) {
        // Unknown session id (or lookup failed). Fall back to hosting a
        // placeholder under the currently selected project so chat state stays
        // alive (without a `selectedSession`, chat clears `currentSessionId`).
        const fallbackProject = selectedProjectRef.current;
        if (!fallbackProject || selectedSessionRef.current?.id === sessionId) {
          return;
        }

        setSelectedSession({
          id: sessionId,
          __provider: readSelectedProvider(),
          __projectId: fallbackProject.projectId,
          summary: '',
        });
        return;
      }

      // The URL carried a provider-native alias id: swap it for the canonical
      // app-facing id and let this effect re-run against the new URL.
      if (typeof details.sessionId === 'string' && details.sessionId && details.sessionId !== sessionId) {
        navigate(`/session/${details.sessionId}`, { replace: true });
        return;
      }

      // A discussion has no sessions row, so the answer may carry `projectId:
      // null`; match the project path instead so a direct discussion load does
      // not fall back to the fleet overview.
      const detailsProjectPath = details.project?.path ?? details.project?.fullPath ?? '';
      const loadedProjectForPath = detailsProjectPath === ''
        ? undefined
        : projectsRef.current.find(
          (candidate) => candidate.path === detailsProjectPath || candidate.fullPath === detailsProjectPath,
        );
      const resolvedProjectId = details.project?.projectId ?? loadedProjectForPath?.projectId;
      if (resolvedProjectId) {
        setSelectedProject((previousProject) => {
          if (previousProject?.projectId === resolvedProjectId) {
            return previousProject;
          }

          const loadedProject = projectsRef.current.find(
            (candidate) => candidate.projectId === resolvedProjectId,
          );
          if (loadedProject) {
            return loadedProject;
          }

          // Owning project is not in the active project list (e.g. archived):
          // carry the Tier-1 readings over from the session-details contract.
          return {
            projectId: resolvedProjectId,
            path: details.project?.path ?? details.project?.fullPath ?? '',
            fullPath: details.project?.fullPath ?? details.project?.path ?? '',
            displayName: details.project?.displayName ?? '',
            isStarred: Boolean(details.project?.isStarred),
            hasQuayConfig: Boolean(details.project?.hasQuayConfig),
            hasArchguardCache: Boolean(details.project?.hasArchguardCache),
            sessions: [],
            sessionMeta: { hasMore: false, total: 0 },
          };
        });
      }

      const resolvedSession: ProjectSession = {
        id: sessionId,
        summary: details.summary ?? '',
        createdAt: details.createdAt ?? undefined,
        lastActivity: details.lastActivity ?? undefined,
        __provider:
          typeof details.provider === 'string' && details.provider.trim()
            ? (details.provider as LLMProvider)
            : readSelectedProvider(),
        __projectId: resolvedProjectId,
      };

      setSelectedSession((previousSession) =>
        previousSession?.id === sessionId
          ? { ...previousSession, ...resolvedSession }
          : resolvedSession,
      );
    })();
  }, [navigate, sessionId, projects, selectedProject, selectedSession?.id, selectedSession?.__provider]);

  return { activeTab, setActiveTab };
}
