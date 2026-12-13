/**
 * The session-event algebra split out of `projectsController.ts`:
 * normalization, alias ids, the keyed upsert/remove rules and the pure deltas
 * the websocket handler applies to the project list. No hooks and no state.
 */
import type { LLMProvider, Project, ProjectSession, ServerEvent } from '@/shared/types';

import {
  countLoadedProjectSessions,
  getProjectSessions,
  serialize,
} from '@/modules/project-workspace/hooks/projectsScanController';

/**
 * Shape of the per-session sidebar delta (`kind: session_upserted`). It carries
 * everything needed to upsert one session row in place — no full project-list
 * snapshot is ever pushed.
 *
 * Produced on the wire by exactly one builder,
 * `server/modules/websocket/services/session-upsert-broadcast.service.ts`,
 * which both the on-disk sessions watcher and the chat run registry go through.
 */
export type SessionUpsertedEvent = ServerEvent & {
  sessionId: string;
  providerSessionId?: string | null;
  provider: LLMProvider;
  session: ProjectSession;
  project: {
    projectId: string;
    path: string;
    fullPath: string;
    displayName: string;
    isStarred: boolean;
  } | null;
};

const DEFAULT_PROVIDER: LLMProvider = 'claude';

export const getSessionProvider = (session: ProjectSession): LLMProvider => {
  const provider = session.__provider ?? session.provider;
  return typeof provider === 'string' && provider.trim()
    ? provider as LLMProvider
    : DEFAULT_PROVIDER;
};

export const normalizeSessionProvider = (session: ProjectSession): ProjectSession => ({
  ...session,
  __provider: getSessionProvider(session),
});

export const getSessionAliasIds = (event: SessionUpsertedEvent): Set<string> => {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== 'string') {
      return;
    }

    const trimmed = value.trim();
    if (trimmed) {
      ids.add(trimmed);
    }
  };

  add(event.sessionId);
  add(event.providerSessionId);
  add(event.session?.id);

  return ids;
};

/**
 * Upserts one session into a project's normalized session list.
 *
 * Existing rows are updated in place (summary/lastActivity changes from the
 * watcher); new rows are prepended since the watcher only fires for sessions
 * with fresh activity. `sessionMeta.total` grows only on insert.
 */
export const upsertSessionIntoProject = (project: Project, event: SessionUpsertedEvent): Project => {
  const sessions = project.sessions ?? [];
  const aliasIds = getSessionAliasIds(event);
  const normalizedSession: ProjectSession = {
    ...event.session,
    id: event.sessionId,
    __provider: event.provider,
  };
  const existingIndex = sessions.findIndex((session) => aliasIds.has(String(session.id)));

  let nextSessions: ProjectSession[];
  let inserted = false;
  if (existingIndex >= 0) {
    let changed = false;
    nextSessions = [];

    for (const [index, session] of sessions.entries()) {
      if (index === existingIndex) {
        const updated = { ...session, ...normalizedSession };
        // Never let a later upsert that carries an empty summary blank out a
        // title we already have. Fresh sessions momentarily broadcast an empty
        // custom_name before the disk indexer fills it in, which would
        // otherwise flash the row back to the "New session" placeholder.
        if (!normalizedSession.summary?.trim() && session.summary?.trim()) {
          updated.summary = session.summary;
        }
        if (serialize(session) !== serialize(updated)) {
          changed = true;
        }
        nextSessions.push(updated);
        continue;
      }

      if (aliasIds.has(String(session.id))) {
        changed = true;
        continue;
      }

      nextSessions.push(session);
    }

    if (!changed) {
      return project;
    }
  } else {
    nextSessions = [normalizedSession, ...sessions];
    inserted = true;
  }

  const next: Project = { ...project, sessions: nextSessions };
  if (inserted) {
    const total = Number(project.sessionMeta?.total ?? 0) + 1;
    next.sessionMeta = {
      ...project.sessionMeta,
      total,
      hasMore: countLoadedProjectSessions(next) < total,
    };
  }

  return next;
};

export const projectFromRegistration = (project: Project): Project => ({
  projectId: project.projectId,
  path: project.path || project.fullPath,
  fullPath: project.fullPath || project.path || '',
  displayName: project.displayName,
  isStarred: project.isStarred,
  hasQuayConfig: project.hasQuayConfig,
  hasArchguardCache: project.hasArchguardCache,
  sessions: project.sessions ?? [],
  sessionMeta: project.sessionMeta ?? { hasMore: false, total: countLoadedProjectSessions(project) },
  taskmaster: project.taskmaster,
});

/** Moves a hidden-session delta into one project's rows (pure form of the sidebar write). */
export const applyHiddenSessionDelta = (
  previousProjects: Project[],
  projectId: string,
  aliasIds: Set<string>,
  wasCounted: boolean,
): Project[] => previousProjects.map((project) => {
  if (project.projectId !== projectId) {
    return project;
  }

  const sessions = getProjectSessions(project);
  const remaining = sessions.filter((session) => !aliasIds.has(String(session.id)));
  const removed = remaining.length !== sessions.length;
  if (wasCounted && !removed) {
    return project;
  }

  const total = Math.max(0, Number(project.sessionMeta?.total ?? 0) - (removed ? 1 : 0));
  return {
    ...project,
    sessions: remaining,
    sessionMeta: {
      ...project.sessionMeta,
      total,
      hasMore: remaining.length < total,
      hiddenCount: Number(project.sessionMeta?.hiddenCount ?? 0) + (wasCounted ? 0 : 1),
    },
  };
});

/** Lowers one project's hidden count by one, never below zero. */
export const decrementProjectHiddenCount = (
  previousProjects: Project[],
  projectId: string,
): Project[] => previousProjects.map((project) => (
  project.projectId === projectId
    ? {
      ...project,
      sessionMeta: {
        ...project.sessionMeta,
        hiddenCount: Math.max(0, Number(project.sessionMeta?.hiddenCount ?? 0) - 1),
      },
    }
    : project
));

/**
 * Applies a `session_upserted` delta to the whole project list. A project this
 * client has never seen is created from the event payload.
 */
export const upsertSessionIntoProjects = (
  previousProjects: Project[],
  upsert: SessionUpsertedEvent,
): Project[] => {
  const targetProjectId = upsert.project?.projectId;
  const existingProject = previousProjects.find((project) =>
    targetProjectId ? project.projectId === targetProjectId : getProjectSessions(project).some((session) => session.id === upsert.sessionId),
  );

  if (!existingProject) {
    if (!upsert.project) {
      return previousProjects;
    }

    const newProject: Project = {
      projectId: upsert.project.projectId,
      path: upsert.project.path,
      fullPath: upsert.project.fullPath,
      displayName: upsert.project.displayName,
      isStarred: upsert.project.isStarred,
      sessions: [],
      sessionMeta: { hasMore: false, total: 0 },
    } as Project;

    return [...previousProjects, upsertSessionIntoProject(newProject, upsert)];
  }

  const updatedProject = upsertSessionIntoProject(existingProject, upsert);
  if (updatedProject === existingProject) {
    return previousProjects;
  }

  return previousProjects.map((project) =>
    project.projectId === existingProject.projectId ? updatedProject : project,
  );
};

/**
 * Merges the upsert's summary into the selected session copy, only when the
 * row is an alias target and the incoming summary is non-blank and changed.
 */
export const mergeSelectedSessionSummary = (
  previousSession: ProjectSession | null,
  upsert: SessionUpsertedEvent,
  aliasIds: Set<string>,
): ProjectSession | null => {
  if (!previousSession || !aliasIds.has(String(previousSession.id))) {
    return previousSession;
  }

  const nextSummary = upsert.session.summary;
  if (typeof nextSummary !== 'string' || !nextSummary.trim() || nextSummary === previousSession.summary) {
    return previousSession;
  }

  return { ...previousSession, summary: nextSummary };
};
