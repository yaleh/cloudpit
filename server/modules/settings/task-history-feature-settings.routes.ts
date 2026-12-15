/**
 * `/api/settings/inference/task-history` — the HTTP face of the feature block.
 *
 * Thin transport over `TaskHistoryFeatureSettingsService`: it reads the body, the `If-Match`
 * revision proof and the optional `projectId`, and echoes the reading's content hash as the
 * `ETag`. Conflicts, validation and precedence stay in the service, so every rule is reachable
 * from a criterion without an HTTP socket.
 */
import express from 'express';

import {
  createTaskHistoryFeatureSettingsService,
  type TaskHistoryFeatureSettingsService,
} from './task-history-feature-settings.service.js';

function headerRevision(req: express.Request): string | undefined {
  const header = req.get('if-match');
  return header === undefined ? undefined : header.replace(/^W\//, '').replace(/^"|"$/g, '');
}

function projectIdOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function sendReading(res: express.Response, reading: { revision: string }): void {
  res.status(200).set('ETag', `"${reading.revision}"`).json(reading);
}

/** Creates the router; a criterion passes its own service, production gets the shipped one. */
export function createTaskHistoryFeatureSettingsRouter(
  service: TaskHistoryFeatureSettingsService = createTaskHistoryFeatureSettingsService(),
): express.Router {
  const router = express.Router();

  router.get('/', (req, res, next) => {
    try {
      sendReading(res, service.read({ projectId: projectIdOf(req.query.projectId) }));
    } catch (error) { next(error); }
  });

  router.put('/', (req, res, next) => {
    void (async () => {
      try {
        sendReading(res, await service.write({
          body: req.body ?? {},
          headerRevision: headerRevision(req),
          projectId: projectIdOf(req.query.projectId),
        }));
      } catch (error) { next(error); }
    })();
  });

  return router;
}
