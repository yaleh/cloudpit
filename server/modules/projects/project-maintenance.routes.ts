import express from 'express';

import {
  getProjectMaintenanceSummary,
  previewProjectMaintenance,
} from '@/modules/projects/services/project-maintenance.service.js';
import {
  cancelProjectMaintenanceJob,
  getProjectMaintenanceJob,
  startProjectMaintenanceJob,
  type ProjectMaintenanceMode,
} from '@/modules/projects/services/project-maintenance-job.service.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

const router = express.Router();

function readIdList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

router.get(
  '/summary',
  asyncHandler(async (_req, res) => {
    const summary = await getProjectMaintenanceSummary();
    res.json(createApiSuccessResponse(summary));
  }),
);

/**
 * Rule-driven, deduped preview. Nothing is mutated here: the returned token is
 * what a job acts on, so an un-previewed permanent delete cannot be started.
 */
router.post(
  '/preview',
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const preview = await previewProjectMaintenance({ rules: body.rules });
    res.json(createApiSuccessResponse({ preview }));
  }),
);

router.post(
  '/jobs',
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.mode as ProjectMaintenanceMode;
    const { jobId } = startProjectMaintenanceJob({
      selectionToken: typeof body.selectionToken === 'string' ? body.selectionToken : undefined,
      projectIds: readIdList(body.projectIds),
      sessionIds: readIdList(body.sessionIds),
      mode,
    });
    res.status(202).json(createApiSuccessResponse({ jobId }));
  }),
);

router.get(
  '/jobs/:jobId',
  asyncHandler(async (req, res) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId : '';
    const job = getProjectMaintenanceJob(jobId);
    if (!job) {
      throw new AppError(`Unknown job "${jobId}"`, { code: 'JOB_NOT_FOUND', statusCode: 404 });
    }
    res.json(createApiSuccessResponse({ job }));
  }),
);

router.post(
  '/jobs/:jobId/cancel',
  asyncHandler(async (req, res) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId : '';
    const job = cancelProjectMaintenanceJob(jobId);
    if (!job) {
      throw new AppError(`Unknown job "${jobId}"`, { code: 'JOB_NOT_FOUND', statusCode: 404 });
    }
    res.json(createApiSuccessResponse({ job }));
  }),
);

export default router;
