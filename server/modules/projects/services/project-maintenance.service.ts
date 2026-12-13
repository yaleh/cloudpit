import fs from 'node:fs/promises';
import path from 'node:path';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';
import {
  registerProjectMaintenanceSelection,
  type ProjectMaintenanceSelection,
} from '@/modules/projects/services/project-maintenance-job.service.js';
import {
  classifyEphemeralProjectPath,
  type EphemeralProjectKind,
} from '@/shared/utils.js';

export type ProjectMaintenanceRule =
  | 'missing-dir'
  | 'ephemeral-path'
  | 'empty-project'
  | 'untitled-over-30d'
  | 'archived-over-30d';

export type ProjectMaintenanceProject = {
  projectId: string;
  path: string;
  displayName: string;
  ephemeralKind: EphemeralProjectKind | null;
  dirMissing: boolean;
  isStarred: boolean;
  isArchived: boolean;
  hiddenByUser: boolean;
  sessionCount: number;
  transcriptCount: number;
  bytes: number;
};

export type ProjectMaintenanceSkipped = { kind: 'project' | 'session'; id: string; reason: string };

export type ProjectMaintenancePreview = {
  selectionToken: string;
  rules: ProjectMaintenanceRule[];
  totals: { projects: number; sessions: number; transcripts: number; bytes: number };
  projects: ProjectMaintenanceProject[];
  sessions: Array<{ sessionId: string; provider: string; projectPath: string | null; lastActivity: string | null }>;
  skipped: ProjectMaintenanceSkipped[];
};

const PROJECT_RULES: ProjectMaintenanceRule[] = ['missing-dir', 'ephemeral-path', 'empty-project'];
const OLDER_THAN_DAYS = 30;

async function readDirectoryExistence(paths: string[]): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  const unique = [...new Set(paths)];
  for (let index = 0; index < unique.length; index += 64) {
    const chunk = unique.slice(index, index + 64);
    await Promise.all(chunk.map(async (projectPath) => {
      try {
        const stat = await fs.stat(projectPath);
        result.set(projectPath, !stat.isDirectory());
      } catch {
        result.set(projectPath, true);
      }
    }));
  }
  return result;
}

function readRules(rules: unknown): ProjectMaintenanceRule[] {
  const allowed = new Set<string>([...PROJECT_RULES, 'untitled-over-30d', 'archived-over-30d']);
  const raw = Array.isArray(rules) ? rules : [];
  return [...new Set(raw.filter((rule): rule is ProjectMaintenanceRule =>
    typeof rule === 'string' && allowed.has(rule)))];
}

function isOlderThanDays(lastActivity: string | null, days: number): boolean {
  if (!lastActivity) return true;
  const instant = Date.parse(lastActivity);
  return !Number.isFinite(instant) || instant < Date.now() - days * 86_400_000;
}

/** A project's census row, including the two readings the Temporary group shows. */
function projectCensus(
  rows: ReturnType<typeof projectsDb.getAllProjectPathsIncludingHidden>,
  dirMissingByPath: Map<string, boolean>,
  sessionCounts: Record<string, number>,
): ProjectMaintenanceProject[] {
  return rows.map((row) => ({
    projectId: row.project_id,
    path: row.project_path,
    displayName: row.custom_project_name?.trim() || path.basename(row.project_path) || row.project_path,
    ephemeralKind: classifyEphemeralProjectPath(row.project_path),
    dirMissing: dirMissingByPath.get(row.project_path) ?? true,
    isStarred: Boolean(row.isStarred),
    isArchived: Boolean(row.isArchived),
    hiddenByUser: Boolean(row.hidden_by_user),
    sessionCount: sessionCounts[row.project_path] ?? 0,
    transcriptCount: 0,
    bytes: 0,
  }));
}

export async function getProjectMaintenanceSummary(): Promise<{
  totalProjects: number;
  activeProjects: number;
  archivedProjects: number;
  hiddenProjects: number;
  temporaryProjects: number;
  missingOnDisk: number;
  totalSessions: number;
  temporarySessions: number;
}> {
  const rows = projectsDb.getAllProjectPathsIncludingHidden();
  const dirMissingByPath = await readDirectoryExistence(rows.map((row) => row.project_path));
  const sessionCounts = sessionsDb.countSessionsGroupedByProjectPath();
  const census = projectCensus(rows, dirMissingByPath, sessionCounts);
  const temporary = census.filter((project) => project.ephemeralKind !== null);
  return {
    totalProjects: census.length,
    activeProjects: census.filter((project) => !project.isArchived && !project.hiddenByUser).length,
    archivedProjects: census.filter((project) => project.isArchived && !project.hiddenByUser).length,
    hiddenProjects: census.filter((project) => project.hiddenByUser).length,
    temporaryProjects: temporary.length,
    missingOnDisk: census.filter((project) => project.dirMissing).length,
    totalSessions: Object.values(sessionCounts).reduce((sum, count) => sum + count, 0),
    temporarySessions: temporary.reduce((sum, project) => sum + project.sessionCount, 0),
  };
}

function collectTranscriptPaths(projectPath: string): string[] {
  const sessions = sessionsDb.getSessionsByProjectPathIncludingArchived(projectPath);
  const paths = new Set<string>();
  for (const session of sessions) {
    if (session.jsonl_path) paths.add(session.jsonl_path);
    for (const superseded of sessionsDb.getSupersededTranscriptPaths(session.session_id)) paths.add(superseded);
  }
  return [...paths];
}

async function statBytes(paths: string[]): Promise<number> {
  let bytes = 0;
  for (const filePath of paths) {
    try {
      bytes += (await fs.stat(filePath)).size;
    } catch {
      // A transcript already gone contributes no bytes; it is still counted.
    }
  }
  return bytes;
}

/**
 * Builds the deduped preview a cleanup job may act on.
 *
 * Project rules contribute whole projects (deduped by project_path, which the
 * `projects` table already guarantees). Session rules contribute rows, and a
 * session whose project is already selected as a whole is dropped so the same
 * transcript is never queued twice. Starred projects and resident sessions are
 * reported as skipped rather than silently included.
 */
export async function previewProjectMaintenance(input: {
  rules: unknown;
  limit?: number;
}): Promise<ProjectMaintenancePreview> {
  const rules = readRules(input.rules);
  const rows = projectsDb.getAllProjectPathsIncludingHidden();
  const dirMissingByPath = await readDirectoryExistence(rows.map((row) => row.project_path));
  const sessionCounts = sessionsDb.countSessionsGroupedByProjectPath();
  const census = projectCensus(rows, dirMissingByPath, sessionCounts);

  const selectedProjects = census.filter((project) => {
    if (project.hiddenByUser) return false;
    return rules.some((rule) =>
      (rule === 'missing-dir' && project.dirMissing)
      || (rule === 'ephemeral-path' && project.ephemeralKind !== null)
      || (rule === 'empty-project' && project.sessionCount === 0));
  });

  const skipped: ProjectMaintenanceSkipped[] = [];
  const projectIds: string[] = [];
  const selectedPaths = new Set<string>();
  for (const project of selectedProjects) {
    if (project.isStarred) {
      skipped.push({ kind: 'project', id: project.projectId, reason: 'starred' });
      continue;
    }
    projectIds.push(project.projectId);
    selectedPaths.add(project.path);
  }

  const sessionIds: string[] = [];
  const previewSessions: ProjectMaintenancePreview['sessions'] = [];
  const considerSession = (sessionId: string) => {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) return;
    if (session.project_path && selectedPaths.has(session.project_path)) return;
    if (session.lifecycle_mode === 'resident') {
      skipped.push({ kind: 'session', id: sessionId, reason: 'resident' });
      return;
    }
    if (sessionIds.includes(sessionId)) return;
    sessionIds.push(sessionId);
    previewSessions.push({
      sessionId,
      provider: session.provider,
      projectPath: session.project_path,
      lastActivity: session.updated_at ?? session.created_at ?? null,
    });
  };

  if (rules.includes('untitled-over-30d')) {
    sessionsDb.listSessionIdsForFacets({ untitled: true, olderThanDays: OLDER_THAN_DAYS })
      .forEach(considerSession);
  }
  if (rules.includes('archived-over-30d')) {
    for (const session of sessionsDb.getArchivedSessions()) {
      if (isOlderThanDays(session.updated_at ?? session.created_at ?? null, OLDER_THAN_DAYS)) {
        considerSession(session.session_id);
      }
    }
  }

  const transcriptPaths = new Set<string>();
  for (const path of selectedPaths) {
    for (const transcript of collectTranscriptPaths(path)) transcriptPaths.add(transcript);
  }
  for (const sessionId of sessionIds) {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) continue;
    if (session.jsonl_path) transcriptPaths.add(session.jsonl_path);
    for (const superseded of sessionsDb.getSupersededTranscriptPaths(sessionId)) transcriptPaths.add(superseded);
  }

  const selection: ProjectMaintenanceSelection = { projectIds, sessionIds };
  const selectionToken = registerProjectMaintenanceSelection(selection);
  const projects = census.filter((project) => projectIds.includes(project.projectId));
  for (const project of projects) {
    const paths = collectTranscriptPaths(project.path);
    project.transcriptCount = paths.length;
    project.bytes = await statBytes(paths);
  }

  return {
    selectionToken,
    rules,
    totals: {
      projects: projectIds.length,
      sessions: sessionIds.length,
      transcripts: transcriptPaths.size,
      bytes: await statBytes([...transcriptPaths]),
    },
    projects,
    sessions: previewSessions,
    skipped,
  };
}
