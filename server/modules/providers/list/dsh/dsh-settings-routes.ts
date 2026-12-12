import express from 'express';

import { createDshSettingsOperations } from './dsh-settings-operations.js';
import {
  createDshSettingsSource,
  verifyDshLiteLlmEndpoint,
  type DshEndpointVerifier,
} from './dsh-settings-service.js';

function authenticatedUserId(req: express.Request): number {
  const userId = (req as express.Request & { user?: { id?: unknown } }).user?.id;
  if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error('Authenticated DSH settings request is missing its user id.');
  }
  return userId;
}

export function createDshSettingsRouter(
  operations: ReturnType<typeof createDshSettingsOperations>,
): express.Router {
  const router = express.Router();

  router.get('/profile', (_req, res, next) => {
    try {
      const reading = operations.getDshProfile();
      res.status(200).set('ETag', `"${reading.revision}"`).json(reading);
    } catch (error) {
      next(error);
    }
  });

  router.put('/profile', async (req, res, next) => {
    try {
      const reading = await operations.updateDshProfile({ body: req.body, headerRevision: req.get('if-match') });
      res.status(200).set('ETag', `"${reading.revision}"`).json(reading);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/** Production route: resolve the profile source only from authenticated request identity. */
export function createDshUserSettingsRouter(options: {
  homeDir?: string;
  onProfileSaved?: (userId: number) => void | Promise<void>;
  /**
   * Pre-save endpoint probe. Defaults to the real LiteLLM check; `null`
   * disables it (isolated fixtures), and tests may inject a stand-in.
   */
  verifyEndpoint?: DshEndpointVerifier | null;
} = {}): express.Router {
  const router = express.Router();
  const verifyEndpoint = options.verifyEndpoint === undefined
    ? verifyDshLiteLlmEndpoint
    : options.verifyEndpoint;
  const operationsFor = (req: express.Request) => createDshSettingsOperations(
    createDshSettingsSource({
      userId: authenticatedUserId(req),
      homeDir: options.homeDir,
      ...(verifyEndpoint === null ? {} : { verifyEndpoint }),
    }),
  );

  router.get('/profile', (req, res, next) => {
    try {
      const reading = operationsFor(req).getDshProfile();
      res.status(200).set('ETag', `"${reading.revision}"`).json(reading);
    } catch (error) {
      next(error);
    }
  });

  router.put('/profile', async (req, res, next) => {
    try {
      const userId = authenticatedUserId(req);
      const reading = await operationsFor(req).updateDshProfile({ body: req.body, headerRevision: req.get('if-match') });
      try {
        await options.onProfileSaved?.(userId);
      } catch (failure) {
        console.warn('[DshSettings] Profile saved but session watcher activation failed', {
          userId,
          error: failure instanceof Error ? failure.message : 'unknown error',
        });
      }
      res.status(200).set('ETag', `"${reading.revision}"`).json(reading);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
