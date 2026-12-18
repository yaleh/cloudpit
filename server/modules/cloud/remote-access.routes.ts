/**
 * The `/api/remote-access/*` HTTP face (M2 + gap-remote-access-hub-url-config).
 *
 * The Settings → Remote Access tab calls exactly these endpoints: `GET /status`,
 * `POST /connect`, `POST /poll`, `POST /disconnect`, plus the hub-address pair
 * `GET /config` and `PUT /config`. The router is mounted behind
 * `authenticateToken` by its consumer; this module never imports the auth module
 * (leaf discipline). The module factory is what the composition root calls, so a
 * stored enrollment starts cloudflared on boot without the operator opening
 * Settings first.
 *
 * Switching hubs follows Pitlane's contract: the connector base is the hub
 * origin plus the fixed connector path, reachability is `<hub-origin>/health`
 * (never a `POST /device/authorize`), the browser never talks to the hub, and one
 * instance has one hub. `PUT /config` therefore requires `disconnected`, probes
 * `/health` before persisting (unless the caller explicitly forces it), and only
 * then asks the coordinator to rebuild its client. Responses never carry a
 * credential.
 */
import express, { type NextFunction, type Request, type Response } from 'express';

import { AppError, asyncHandler } from '@/shared/utils.js';
import { createSharedInstanceSurfaceGate } from '@/modules/auth/shared-instance/entry-gate.js';

import { createCloudWiring, type CloudWiringOptions } from './cloud-wiring.service.js';
import {
  createRemoteAccessSettingsStore,
  resolveRemoteAccessHubConfig,
  type RemoteAccessSettingsStore,
} from './remote-access.settings.js';
import { createRemoteAccessService } from './remote-access.service.js';
import { normalizePitlaneHubUrl } from './hub-url.js';
import type {
  RemoteAccessAuthorization,
  RemoteAccessHubConfig,
  RemoteAccessService,
  RemoteAccessSnapshot,
} from './remote-access.types.js';

const DEFAULT_HEALTH_TIMEOUT_MS = 3000;

/** What the config endpoints need beyond the coordinator. */
export type RemoteAccessConfigDeps = {
  /** The saved instance setting; absent means this process cannot persist a switch. */
  settings?: RemoteAccessSettingsStore;
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: typeof fetch;
  healthTimeoutMs?: number;
};

/**
 * Probe `<hub-origin>/health` only. That is Pitlane's unauthenticated
 * reachability endpoint; a device-authorization POST is a side effect and must
 * never stand in for a health check.
 */
async function probeHubHealth(
  hubOrigin: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<boolean> {
  try {
    const response = await fetchImpl(`${hubOrigin}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.text().catch(() => '');
    return response.ok;
  } catch {
    return false;
  }
}

function hubUrlFromBody(body: unknown): string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AppError('The request body must be a JSON object.', {
      code: 'INVALID_HUB_URL',
      statusCode: 400,
    });
  }
  const raw = (body as Record<string, unknown>).hubUrl;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new AppError('A non-empty "hubUrl" string is required.', {
      code: 'INVALID_HUB_URL',
      statusCode: 400,
    });
  }
  return raw;
}

function normalizedOrThrow(raw: string): ReturnType<typeof normalizePitlaneHubUrl> {
  try {
    return normalizePitlaneHubUrl(raw);
  } catch (error) {
    throw new AppError(error instanceof Error ? error.message : String(error), {
      code: 'INVALID_HUB_URL',
      statusCode: 400,
    });
  }
}

export function createRemoteAccessRouter(
  service: RemoteAccessService,
  deps: RemoteAccessConfigDeps = {},
): express.Router {
  const router = express.Router();
  // MU-06: every remote-access/proxy entry is a write-class proxy request; Reader is refused.
  router.use(createSharedInstanceSurfaceGate(() => ({ operation: 'proxy.request', operationClass: 'write' })));
  const fetchImpl = deps.fetchImpl ?? fetch;
  const healthTimeoutMs = deps.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;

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

  router.get('/config', asyncHandler(async (_request: Request, response: Response) => {
    const config: RemoteAccessHubConfig = await service.config();
    response.json(config);
  }));

  router.post('/config/test', asyncHandler(async (request: Request, response: Response) => {
    const normalized = normalizedOrThrow(hubUrlFromBody(request.body));
    const reachable = await probeHubHealth(normalized.hubOrigin, fetchImpl, healthTimeoutMs);
    response.json({ hubOrigin: normalized.hubOrigin, hubUrl: normalized.hubUrl, reachable });
  }));

  router.put('/config', asyncHandler(async (request: Request, response: Response) => {
    const current = await service.config();
    if (current.source === 'env' || current.editable === false) {
      throw new AppError('The Pitlane hub URL is managed by PITLANE_BASE_URL on this deployment.', {
        code: 'HUB_URL_MANAGED_BY_ENV',
        statusCode: 409,
      });
    }
    const body = request.body as unknown;
    const normalized = normalizedOrThrow(hubUrlFromBody(body));
    const force = (body as Record<string, unknown>).force === true;

    const snapshot = await service.status();
    if (snapshot.status !== 'disconnected') {
      throw new AppError('Disconnect remote access before switching hubs.', {
        code: 'REMOTE_ACCESS_DISCONNECT_FIRST',
        statusCode: 409,
      });
    }
    if (!force) {
      const reachable = await probeHubHealth(normalized.hubOrigin, fetchImpl, healthTimeoutMs);
      if (!reachable) {
        throw new AppError(`Pitlane did not answer ${normalized.hubOrigin}/health.`, {
          code: 'HUB_UNREACHABLE',
          statusCode: 502,
        });
      }
    }
    if (!deps.settings) {
      throw new AppError('The hub setting cannot be persisted in this process.', {
        code: 'REMOTE_ACCESS_CONFIG_UNAVAILABLE',
        statusCode: 500,
      });
    }
    // Persist first: a crash between the write and the rebuild lands on the new
    // hub after restart, which is exactly what the operator asked for.
    deps.settings.save(normalized.hubUrl);
    const config = await service.setHubUrl(normalized.hubUrl);
    response.json(config);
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

/** What the composition root may hand `createRemoteAccessModule` beyond the client options. */
export type RemoteAccessModuleOptions = CloudWiringOptions & {
  /** Environment to read `PITLANE_BASE_URL` / the settings-path override from. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Explicit settings file; defaults to the instance file resolved from `env`. */
  settingsPath?: string;
  healthTimeoutMs?: number;
};

/** The composition-root entry: one bridge owning the process-local service. */
export function createRemoteAccessModule(options: RemoteAccessModuleOptions = {}): {
  router: express.Router;
  service: RemoteAccessService;
} {
  const env = options.env ?? process.env;
  const settings = createRemoteAccessSettingsStore({
    ...(options.settingsPath ? { filePath: options.settingsPath } : {}),
    env,
  });
  const reading = settings.read();
  for (const problem of reading.problems) {
    console.warn(`[WARN] Remote access hub setting: ${problem}`);
  }
  const hub = resolveRemoteAccessHubConfig({
    env,
    savedHubUrl: reading.savedHubUrl,
    problems: reading.problems,
  });
  const buildWiring = (baseUrl: string) => createCloudWiring({ ...options, baseUrl });
  const service = createRemoteAccessService({
    wiring: buildWiring(hub.hubUrl),
    createWiring: buildWiring,
    hub,
  });
  void service.start();
  const router = createRemoteAccessRouter(service, {
    settings,
    env,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.healthTimeoutMs !== undefined ? { healthTimeoutMs: options.healthTimeoutMs } : {}),
  });
  return { router, service };
}
