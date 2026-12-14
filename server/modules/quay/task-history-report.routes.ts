import express from 'express';

import { asyncHandler } from '@/shared/utils.js';

import { createTaskHistoryRefreshService, type TaskHistoryRefreshService } from './task-history-report.refresh.service.js';
import type { TaskHistoryReportService } from './task-history-report.service.js';

/**
 * The Cockpit project view's task-history report routes (THSR-004 read, THSR-005 generate).
 *
 * Declared in its own module so `quay.routes.ts` — a pinned oversize file that may not grow —
 * only carries one import and one registration line. The reading route is read-only: it resolves
 * the project path through the caller's reader, asks the report service for the latest successful
 * run, and relays the value. The generation routes start / poll an asynchronous job; the POST
 * answers before the job finishes. Live status stays Quay's authority (`authority` names its board).
 */
export function registerTaskHistoryReportRoute(
  router: express.Router,
  deps: {
    resolveProjectPath: (projectId: string) => string | null;
    service: TaskHistoryReportService;
    cockpitOnly: express.RequestHandler;
    /** Injected by a criterion; absent composes the production spawner/lock under the project store. */
    refreshService?: TaskHistoryRefreshService;
  },
): void {
  const refresh = deps.refreshService ?? createTaskHistoryRefreshService();

  router.get(
    '/:projectId/task-history-report',
    deps.cockpitOnly,
    asyncHandler(async (req, res) => {
      const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
      const projectPath = deps.resolveProjectPath(projectId);
      if (projectPath === null) {
        return res.status(404).json({ ok: false, state: 'error', reason: 'project-not-found', projectId, readErrors: [] });
      }
      const reading = await deps.service.read({ projectId, projectPath });
      return res.json(reading);
    }),
  );

  // THSR-005: one click starts a background generation. 202 says "accepted, poll the status";
  // a second trigger while one is in flight is refused (409) without spawning a second process.
  router.post(
    '/:projectId/task-history-report/refresh',
    deps.cockpitOnly,
    asyncHandler(async (req, res) => {
      const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
      const projectPath = deps.resolveProjectPath(projectId);
      if (projectPath === null) {
        return res.status(404).json({ ok: false, reason: 'project-not-found', projectId });
      }
      const result = await refresh.start({ projectId, projectPath });
      if (!result.ok) {
        return res.status(409).json({ ok: false, reason: result.reason, projectId });
      }
      return res.status(202).json({ ok: true, runId: result.runId, status: 'running', startedAt: result.startedAt });
    }),
  );

  // The polling route: the panel reads the same state the POST started.
  router.get(
    '/:projectId/task-history-report/generation',
    deps.cockpitOnly,
    asyncHandler(async (req, res) => {
      const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
      const projectPath = deps.resolveProjectPath(projectId);
      if (projectPath === null) {
        return res.status(404).json({ ok: false, reason: 'project-not-found', projectId });
      }
      const generation = await refresh.status({ projectId, projectPath });
      return res.json({ ok: true, projectId, generation });
    }),
  );
}
