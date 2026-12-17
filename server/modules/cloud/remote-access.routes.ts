/**
 * The `/api/remote-access/*` HTTP face (M2).
 *
 * Four endpoints, exactly the ones the Settings → Remote Access tab calls:
 * `GET /status`, `POST /connect`, `POST /poll`, `POST /disconnect`. The router is
 * mounted behind `authenticateToken` by its consumer; this module never imports
 * the auth module (leaf discipline). The module factory is what the composition
 * root calls, so a stored enrollment starts cloudflared on boot without the
 * operator opening Settings first.
 */
import express, { type NextFunction, type Request, type Response } from 'express';

import { AppError, asyncHandler } from '@/shared/utils.js';

import { createCloudWiring, type CloudWiringOptions } from './cloud-wiring.service.js';
import { createRemoteAccessService } from './remote-access.service.js';
import type {
  RemoteAccessAuthorization,
  RemoteAccessService,
  RemoteAccessSnapshot,
} from './remote-access.types.js';

export function createRemoteAccessRouter(service: RemoteAccessService): express.Router {
  const router = express.Router();

  router.get('/status', asyncHandler(async (_request: Request, response: Response) => {
    const snapshot: RemoteAccessSnapshot = await service.status();
    response.json(snapshot);
  }));

  router.post('/connect', asyncHandler(async (_request: Request, response: Response) => {
    const authorization: RemoteAccessAuthorization = await service.connect();
    response.json(authorization);
  }));

  router.post('/poll', asyncHandler(async (_request: Request, response: Response) => {
    const snapshot: RemoteAccessSnapshot = await service.poll();
    response.json(snapshot);
  }));

  router.post('/disconnect', asyncHandler(async (_request: Request, response: Response) => {
    const snapshot: RemoteAccessSnapshot = await service.disconnect();
    response.json(snapshot);
  }));

  router.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      response.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
      return;
    }
    response.status(500).json({
      error: {
        code: 'REMOTE_ACCESS_FAILED',
        message: error instanceof Error ? error.message : 'Remote access request failed.',
      },
    });
  });

  return router;
}

/** The composition-root entry: one bridge owning the process-local service. */
export function createRemoteAccessModule(options: CloudWiringOptions = {}): {
  router: express.Router;
  service: RemoteAccessService;
} {
  const service = createRemoteAccessService({ wiring: createCloudWiring(options) });
  void service.start();
  return { router: createRemoteAccessRouter(service), service };
}
