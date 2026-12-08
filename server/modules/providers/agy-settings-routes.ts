/**
 * The Settings → Agents → agy service-profiles HTTP surface.
 *
 * GET answers the reading (`serviceProfiles` with Google Official first, masked secrets and
 * the `revision`). PUT carries `{ expectedRevision, serviceProfiles }` (or `If-Match`) and
 * answers the new reading with an `ETag` set to its revision. A stale revision is the
 * service's readable 409, never an overwrite.
 *
 * Kept as a factory over the operations so a criterion mounts the PRODUCTION router on a real
 * express server with an injected source, rather than restating the routes. `agy.module.ts`
 * composes the production instance and mounts it under `/api/settings/agy/service-profiles`.
 */
import express from 'express';

import type { createAgySettingsOperations } from './agy-settings-operations.js';

/** Creates the agy service-profiles router over the operations. */
export function createAgySettingsRouter(
  operations: ReturnType<typeof createAgySettingsOperations>,
): express.Router {
  const router = express.Router();

  router.get('/', (req, res, next) => {
    try {
      res.status(200).json(operations.getAgyServiceProfiles());
    } catch (error) {
      next(error);
    }
  });

  router.put('/', async (req, res, next) => {
    try {
      const reading = await operations.updateAgyServiceProfiles({
        body: req.body,
        headerRevision: req.get('if-match'),
      });
      res.status(200).set('ETag', `"${reading.revision}"`).json(reading);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
