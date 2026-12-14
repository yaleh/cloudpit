import express from 'express';

import { asyncHandler } from '@/shared/utils.js';

import type { TaskHistoryReportService } from './task-history-report.service.js';

/**
 * The Cockpit project view's task-history report route (THSR-004).
 *
 * Declared in its own module so `quay.routes.ts` — a pinned oversize file that may not grow —
 * only carries one import and one registration line. The route is read-only: it resolves the
 * project path through the caller's reader, asks the report service for the latest successful
 * run, and relays the value. Live status stays Quay's authority (`authority` names its board).
 */
export function registerTaskHistoryReportRoute(
  router: express.Router,
  deps: {
    resolveProjectPath: (projectId: string) => string | null;
    service: TaskHistoryReportService;
    cockpitOnly: express.RequestHandler;
  },
): void {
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
}
