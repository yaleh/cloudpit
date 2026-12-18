/**
 * Provider approval routes (MU-09): the per-session digest read and the REST
 * decision.
 *
 * Split out of `provider.routes.ts` so that module's oversize ceiling is
 * unchanged. The decision path is a thin transport adapter — validation, the
 * shared-instance gate and the approval-ledger write live in
 * `services/provider-approvals.service.ts`.
 */

import express, { type Request, type Response } from 'express';

import { decideRestApproval, providerApprovalsService } from '@/modules/providers/services/provider-approvals.service.js';
import type { LLMProvider } from '@/shared/types.js';
import { AppError, asyncHandler, createApiSuccessResponse, readOptionalString } from '@/shared/utils.js';

import { providerCapabilitiesService } from './services/provider-capabilities.service.js';

const router = express.Router({ mergeParams: true });

const SESSION_ID_PATTERN = /^[a-zA-Z0-9._-]{1,120}$/;

function readPathParam(value: unknown, name: string): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  throw new AppError(`${name} path parameter is invalid.`, {
    code: 'INVALID_PATH_PARAMETER',
    statusCode: 400,
  });
}

function parseProvider(value: unknown): LLMProvider {
  const normalized = readPathParam(value, 'provider').trim().toLowerCase();
  const known = providerCapabilitiesService
    .listAllProviderCapabilities()
    .some((capabilities) => capabilities.provider === normalized);
  if (known) return normalized as LLMProvider;
  throw new AppError(`Unsupported provider "${normalized}".`, {
    code: 'UNSUPPORTED_PROVIDER',
    statusCode: 400,
  });
}

function parseSessionId(value: unknown): string {
  const sessionId = readPathParam(value, 'sessionId').trim();
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new AppError('Invalid sessionId.', { code: 'INVALID_SESSION_ID', statusCode: 400 });
  }
  return sessionId;
}

function authenticatedUserId(req: Request): number | null {
  const id = (req as Request & { user?: { id?: unknown } }).user?.id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Per-session approval digest: pending count, settled count and the
 * `decidedBy` distribution. `?sessionId=` narrows the answer; a provider or
 * session with no reading answers an empty `sessions` list, never an error.
 */
router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const rawSessionId = readOptionalString(req.query.sessionId);
    const sessionId = rawSessionId ? parseSessionId(rawSessionId) : null;
    res.json(createApiSuccessResponse(
      providerApprovalsService.readApprovals(provider, { sessionId }),
    ));
  }),
);

/**
 * Settles one pending approval over REST (MU-09).
 *
 * The authenticated Principal and the surface's approval operation go through
 * the ONE shared-instance gate inside `decideRestApproval`, which records the
 * decision before the provider runtime is asked to apply it. A Reader is
 * refused with `SHARED_INSTANCE_FORBIDDEN` and the runtime is never called; a
 * repeated idempotency key returns the first row's status instead of deciding
 * twice. In single-user mode the ledger is disabled and the decision lands
 * exactly as it did before this route existed.
 */
router.post(
  '/:requestId/decision',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const userId = authenticatedUserId(req);
    res.json(createApiSuccessResponse(
      await decideRestApproval(provider, req.params.requestId, req.body, userId),
    ));
  }),
);

export default router;
