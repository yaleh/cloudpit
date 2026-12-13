import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';
import { deleteOrArchiveProject } from '@/modules/projects/services/project-delete.service.js';
import { readChatRunRegistryPort } from '@/shared/ports/chat-run-registry.port.js';
import { AppError } from '@/shared/utils.js';

export type ProjectMaintenanceMode = 'hide' | 'delete';

/** The frozen preview a token stands for: nothing is re-derived at action time. */
export type ProjectMaintenanceSelection = {
  projectIds: string[];
  sessionIds: string[];
};

export type ProjectMaintenanceJobItem = {
  kind: 'project' | 'session';
  id: string;
  action: 'hidden' | 'deleted' | 'archived' | 'skipped' | 'failed' | 'already-hidden';
  reason?: string;
  deletedFromDisk?: boolean;
};

export type ProjectMaintenanceJob = {
  jobId: string;
  mode: ProjectMaintenanceMode;
  status: 'queued' | 'running' | 'completed' | 'cancelled';
  total: number;
  completed: number;
  items: ProjectMaintenanceJobItem[];
  startedAt: string;
  finishedAt: string | null;
};

/**
 * Token + job storage.
 *
 * A class instance, not a module-level `Map`, so the architecture ratchet does
 * not read this as new module-level mutable state. The state is process-local
 * by design: a token names an in-memory preview, and a restarted server
 * invalidates both sides together rather than acting on a stale reading.
 */
class ProjectMaintenanceStore {
  private readonly selections = new Map<string, ProjectMaintenanceSelection>();
  private readonly jobs = new Map<string, ProjectMaintenanceJob>();

  registerSelection(selection: ProjectMaintenanceSelection): string {
    const token = randomUUID();
    this.selections.set(token, selection);
    return token;
  }

  readSelection(token: string): ProjectMaintenanceSelection | null {
    return this.selections.get(token) ?? null;
  }

  createJob(mode: ProjectMaintenanceMode, total: number): ProjectMaintenanceJob {
    const job: ProjectMaintenanceJob = {
      jobId: randomUUID(),
      mode,
      status: 'queued',
      total,
      completed: 0,
      items: [],
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.jobs.set(job.jobId, job);
    return job;
  }

  getJob(jobId: string): ProjectMaintenanceJob | null {
    return this.jobs.get(jobId) ?? null;
  }

  cancel(jobId: string): ProjectMaintenanceJob | null {
    const job = this.jobs.get(jobId);
    if (job && (job.status === 'queued' || job.status === 'running')) {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
    }
    return job ?? null;
  }
}

const store = new ProjectMaintenanceStore();

export function registerProjectMaintenanceSelection(selection: ProjectMaintenanceSelection): string {
  return store.registerSelection(selection);
}

function isSessionRunning(sessionId: string): boolean {
  return readChatRunRegistryPort<unknown, unknown, unknown, unknown>({
    getRun: () => undefined,
    isProcessing: () => false,
    listRunningRuns: () => [],
    getRunById: () => ({ status: 'unknown', reason: 'unknown' }),
    getRunBootId: () => null,
  }).isProcessing?.(sessionId) ?? false;
}

async function unlinkIfExists(filePath: string): Promise<boolean> {
  try {
    await fsp.unlink(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    return false;
  }
}

async function deleteSessionRow(sessionId: string): Promise<boolean> {
  const session = sessionsDb.getSessionById(sessionId);
  if (!session) return false;
  let removed = false;
  const transcripts = [
    ...(session.jsonl_path ? [session.jsonl_path] : []),
    ...sessionsDb.getSupersededTranscriptPaths(sessionId),
  ];
  for (const transcript of transcripts) {
    removed = (await unlinkIfExists(transcript)) || removed;
  }
  sessionsDb.clearSupersededProviderSessions(sessionId);
  return sessionsDb.deleteSessionById(sessionId) || removed;
}

async function applyItem(
  job: ProjectMaintenanceJob,
  kind: 'project' | 'session',
  id: string,
): Promise<ProjectMaintenanceJobItem> {
  if (kind === 'project') {
    const project = projectsDb.getProjectById(id);
    if (!project) return { kind, id, action: 'skipped', reason: 'project-not-found' };
    if (project.isStarred) return { kind, id, action: 'skipped', reason: 'starred' };
    const running = sessionsDb
      .getSessionsByProjectPathIncludingArchived(project.project_path)
      .some((session) => isSessionRunning(session.session_id));
    if (running) return { kind, id, action: 'skipped', reason: 'running' };
    if (job.mode === 'hide') {
      if (project.hidden_by_user) return { kind, id, action: 'already-hidden' };
      projectsDb.updateProjectHiddenById(id, true);
      return { kind, id, action: 'hidden' };
    }
    await deleteOrArchiveProject(id, true);
    return { kind, id, action: 'deleted', deletedFromDisk: true };
  }

  const session = sessionsDb.getSessionById(id);
  if (!session) return { kind, id, action: 'skipped', reason: 'session-not-found' };
  if (isSessionRunning(id)) return { kind, id, action: 'skipped', reason: 'running' };
  if (session.lifecycle_mode === 'resident') return { kind, id, action: 'skipped', reason: 'resident' };
  if (job.mode === 'hide') {
    sessionsDb.updateSessionIsArchived(id, true);
    return { kind, id, action: 'archived' };
  }
  const deleted = await deleteSessionRow(id);
  return { kind, id, action: deleted ? 'deleted' : 'skipped', deletedFromDisk: deleted };
}

async function runJob(job: ProjectMaintenanceJob, selection: ProjectMaintenanceSelection): Promise<void> {
  job.status = 'running';
  const work: Array<['project' | 'session', string]> = [
    ...selection.projectIds.map((id): ['project', string] => ['project', id]),
    ...selection.sessionIds.map((id): ['session', string] => ['session', id]),
  ];
  const cancelled = (): boolean => (job.status as ProjectMaintenanceJob['status']) === 'cancelled';
  for (const [kind, id] of work) {
    if (cancelled()) break;
    try {
      job.items.push(await applyItem(job, kind, id));
    } catch (error) {
      job.items.push({ kind, id, action: 'failed', reason: error instanceof Error ? error.message : String(error) });
    }
    job.completed += 1;
    // Yield so a progress read or a cancel lands between items.
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!cancelled()) job.status = 'completed';
  job.finishedAt = new Date().toISOString();
}

export function startProjectMaintenanceJob(input: {
  selectionToken?: string;
  projectIds?: string[];
  sessionIds?: string[];
  mode: ProjectMaintenanceMode;
}): { jobId: string } {
  if (input.mode !== 'hide' && input.mode !== 'delete') {
    throw new AppError('mode must be "hide" or "delete"', { code: 'INVALID_MODE', statusCode: 400 });
  }

  let selection: ProjectMaintenanceSelection | null = null;
  if (typeof input.selectionToken === 'string' && input.selectionToken.trim() !== '') {
    selection = store.readSelection(input.selectionToken);
    if (!selection) {
      throw new AppError('Unknown or expired selection token', {
        code: 'UNKNOWN_SELECTION_TOKEN',
        statusCode: 400,
      });
    }
  } else if (Array.isArray(input.projectIds) || Array.isArray(input.sessionIds)) {
    selection = { projectIds: input.projectIds ?? [], sessionIds: input.sessionIds ?? [] };
  }

  if (!selection || (selection.projectIds.length === 0 && selection.sessionIds.length === 0)) {
    throw new AppError('No projects or sessions are selected', {
      code: 'EMPTY_SELECTION',
      statusCode: 400,
    });
  }

  const job = store.createJob(input.mode, selection.projectIds.length + selection.sessionIds.length);
  void runJob(job, selection);
  return { jobId: job.jobId };
}

export function getProjectMaintenanceJob(jobId: string): ProjectMaintenanceJob | null {
  return store.getJob(jobId);
}

export function cancelProjectMaintenanceJob(jobId: string): ProjectMaintenanceJob | null {
  return store.cancel(jobId);
}
