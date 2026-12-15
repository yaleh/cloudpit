/**
 * `/api/settings/inference` — the HTTP face of Settings → Inference (v2).
 *
 * The router is a thin transport over `InferenceSettingsService`: it reads the request body,
 * the `If-Match` revision proof and nothing else, and echoes the reading's content hash as the
 * `ETag`. The service (not this file) decides conflicts, validation and redaction, so every
 * rule is reachable from a criterion without an HTTP socket.
 *
 * THREE ROUTES AND NO MORE. `GET /` reads, `PUT /` saves, `POST /test` probes one profile.
 * The generic profile list, the drafts and the legacy import routes are deleted: there is
 * nothing to create or rename, and no second source to import from.
 */
import express from 'express';

import { createInferenceSettingsService } from './inference-settings.service.js';
import type { InferenceSettingsService } from './inference-settings.types.js';

/** `If-Match: "abc"` / `W/"abc"` → `abc`; an absent header stays undefined. */
function headerRevision(req: express.Request): string | undefined {
  const header = req.get('if-match');
  return header === undefined ? undefined : header.replace(/^W\//, '').replace(/^"|"$/g, '');
}

function sendReading(res: express.Response, reading: { revision: string }): void {
  res.status(200).set('ETag', `"${reading.revision}"`).json(reading);
}

/** Creates the router; a criterion passes its own service, production gets the shipped one. */
export function createInferenceSettingsRouter(
  service: InferenceSettingsService = createInferenceSettingsService(),
): express.Router {
  const router = express.Router();

  router.get('/', (req, res, next) => {
    try {
      sendReading(res, service.read());
    } catch (error) { next(error); }
  });

  router.put('/', (req, res, next) => {
    void (async () => {
      try {
        sendReading(res, await service.write({ body: req.body ?? {}, headerRevision: headerRevision(req) }));
      } catch (error) { next(error); }
    })();
  });

  router.post('/test', (req, res, next) => {
    void (async () => {
      try {
        res.status(200).json(await service.test({ body: req.body ?? {} }));
      } catch (error) { next(error); }
    })();
  });

  return router;
}
