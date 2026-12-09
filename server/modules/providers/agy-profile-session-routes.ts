/**
 * The explicit agy service-profile rebind route.
 *
 * WHY A SEPARATE FILE. `provider.routes.ts` is over the architecture size pin
 * and may only shrink, so the one operation that is genuinely new gets its own
 * module and a single registration line there. It is still mounted on the same
 * providers router, under the same `/:provider/sessions/:sessionId/...`
 * family, so the transport contract is unchanged.
 *
 * THE OPERATION IS EXPLICIT AND CLOSED-HOST-ONLY. Changing a session's service
 * profile is not a model pick: the conversation was opened under one endpoint
 * and account. The service refuses while a resident host is live (the person
 * closes it first), validates the `(profile, model)` pair against the SAME
 * catalog the picker serves, and writes the model + profile as one row fact.
 */
import { type Request, type Response, type Router } from 'express';

import { sessionProfileBindingDb } from '@/modules/database/index.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

import { createAgySessionProfileBindingService } from './agy-session-profile-binding.js';

const SESSION_ID_PATTERN = /^[a-zA-Z0-9._-]{1,120}$/;

/**
 * The production binding service: the row read/write and the live-host probe.
 *
 * The host probe is a reading, not an action — this route never stops a host.
 * A live one is a 409 with the close instruction, because a profile change
 * underneath a running ACP conversation would silently spend the wrong account.
 */
const agySessionProfiles = createAgySessionProfileBindingService({
  readRow: (sessionId) => sessionProfileBindingDb.read(sessionId),
  writeBinding: (sessionId, binding) => sessionProfileBindingDb.write(sessionId, binding),
  isResidentHostLive: (sessionId) => sessionHostManager.liveHostForSession(sessionId) !== null,
});

/**
 * `POST /api/providers/:provider/sessions/:sessionId/service-profile`
 *
 * Body: `{ serviceProfileId, model }`, both required. The answer names the
 * stored pair so the composer can move its selection to it without a reload.
 */
export function registerAgyProfileSessionRoutes(router: Router): void {
  router.post(
    '/:provider/sessions/:sessionId/service-profile',
    asyncHandler(async (req: Request, res: Response) => {
      const provider = String(req.params.provider ?? '').trim().toLowerCase();
      if (provider !== 'agy') {
        throw new AppError('Service profiles are only supported for agy sessions.', {
          code: 'AGY_SERVICE_PROFILE_UNSUPPORTED',
          statusCode: 400,
        });
      }
      const sessionId = String(req.params.sessionId ?? '').trim();
      if (!SESSION_ID_PATTERN.test(sessionId)) {
        throw new AppError('Invalid sessionId.', {
          code: 'INVALID_SESSION_ID',
          statusCode: 400,
        });
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const serviceProfileId = typeof body.serviceProfileId === 'string'
        ? body.serviceProfileId.trim()
        : '';
      const model = typeof body.model === 'string' ? body.model.trim() : '';
      if (!serviceProfileId) {
        throw new AppError('serviceProfileId is required.', {
          code: 'AGY_SERVICE_PROFILE_REQUIRED',
          statusCode: 400,
        });
      }
      if (!model) {
        throw new AppError('model is required.', {
          code: 'MODEL_REQUIRED',
          statusCode: 400,
        });
      }
      const result = agySessionProfiles.rebind({
        sessionId,
        serviceProfileId,
        model,
        catalog: await providerModelsService.getProviderModels('agy'),
      });
      res.json(createApiSuccessResponse(result));
    }),
  );
}
