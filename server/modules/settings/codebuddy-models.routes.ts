/**
 * The Settings → Agents → CodeBuddy → Models transport surface.
 *
 * Three endpoints over one user-level file:
 *
 *   GET  /models       — the reading (path, mode, version, masked models) + its ETag
 *   PUT  /models       — a version-guarded full replacement of `models`
 *   POST /models/test  — ONE billable Chat Completions probe of a SAVED model
 *
 * WHY A SEPARATE ROUTER. `settings.routes.ts` is the assembled settings transport;
 * this surface is mounted beside it (`/codebuddy`) so its three contracts and the
 * `If-Match` parsing live together instead of growing the assembled file. The
 * handlers stay thin: every rule is in `codebuddy-models.service.ts` and the file
 * layer, and this file only maps HTTP to those calls.
 */
import express from 'express';

import type { CodebuddyModelProbe } from './codebuddy-models.service.js';
import type { CodebuddyModelsReading } from './codebuddy-models.settings.js';

/** The operations this router needs; `settings.service.ts` supplies them. */
export type CodebuddyModelsOperations = {
  getCodebuddyModels(): CodebuddyModelsReading;
  updateCodebuddyModels(input: {
    body: unknown;
    headerVersion?: string | undefined;
  }): CodebuddyModelsReading;
  testCodebuddyModel(input: { body: unknown }): Promise<CodebuddyModelProbe>;
};

/** `If-Match: "abc"` / `W/"abc"` → `abc`; an absent header stays undefined. */
function ifMatchVersion(req: express.Request): string | undefined {
  const header = req.get('if-match');
  return header === undefined ? undefined : header.replace(/^W\//, '').replace(/^"|"$/g, '');
}

export function createCodebuddyModelsRouter(
  operations: CodebuddyModelsOperations,
): express.Router {
  const router = express.Router();

  router.get('/models', (req, res, next) => {
    try {
      const reading = operations.getCodebuddyModels();
      res.status(200).set('ETag', `"${reading.version}"`).json(reading);
    } catch (error) { next(error); }
  });

  router.put('/models', (req, res, next) => {
    void (async () => {
      try {
        const reading = operations.updateCodebuddyModels({
          body: req.body ?? {},
          headerVersion: ifMatchVersion(req),
        });
        res.status(200).set('ETag', `"${reading.version}"`).json(reading);
      } catch (error) { next(error); }
    })();
  });

  router.post('/models/test', (req, res, next) => {
    void (async () => {
      try {
        res.status(200).json(await operations.testCodebuddyModel({ body: req.body ?? {} }));
      } catch (error) { next(error); }
    })();
  });

  return router;
}
