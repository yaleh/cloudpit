import express from 'express';

import {
  agySettingsRoutes,
  createDshSettingsRoutes,
  providerRegistry,
  registerDshOwnerSessionRoot,
} from '@/modules/providers/index.js';
import { createInferenceSettingsRouter } from '@/modules/llm-gateway/index.js';
import type { IProviderSettingsSurface } from '@/shared/interfaces.js';
const dshSettingsRoutes = createDshSettingsRoutes({ onProfileSaved: registerDshOwnerSessionRoot });
import type { createSettingsService } from './settings.service.js';
import { createTaskHistoryFeatureSettingsRouter } from './task-history-feature-settings.routes.js';
type AuthenticatedRequest = express.Request & { user?: { id?: number | string } };

function userId(req: express.Request): number {
  return Number((req as AuthenticatedRequest).user?.id);
}

function queryString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The origin this request arrived on, used as the MCP endpoint's base when the
 * deployment has not declared `PUBLIC_BASE_URL`. Express always populates the
 * Host header for an HTTP/1.1 request, so the fallback host is the one the
 * client actually dialed.
 */
function requestOrigin(req: express.Request): string {
  return `${req.protocol}://${req.get('host') ?? ''}`;
}

/** `If-Match: "abc"` / `W/"abc"` → `abc`; an absent header stays undefined. */
function ifMatchVersion(req: express.Request): string | undefined {
  const header = req.get('if-match');
  return header === undefined ? undefined : header.replace(/^W\//, '').replace(/^"|"$/g, '');
}

/** The mount segment must be one URL path segment; a provider cannot claim a nested path. */
const SETTINGS_MOUNT_PATH_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Sends one provider reading with its content version as the ETag. */
function sendProviderReading(
  res: express.Response,
  reading: { version: string },
): void {
  res.status(200).set('ETag', `"${reading.version}"`).json(reading);
}

/**
 * Mounts every provider-declared settings surface under its own `mountPath`.
 *
 * The loop is the whole provider-difference mechanism: the settings module never
 * names a provider. A surface states where its panel lives and the three
 * operations (`read`, `write`, optional `test`); adding a provider is one
 * registry row, not an edit here.
 */
function mountProviderSettingsSurfaces(
  router: express.Router,
  surfaces: readonly IProviderSettingsSurface[],
): void {
  for (const surface of surfaces) {
    if (!SETTINGS_MOUNT_PATH_RE.test(surface.mountPath)) {
      throw new Error(
        `provider settings surface mountPath "${surface.mountPath}" must be one lowercase URL path segment`,
      );
    }
    const surfaceRouter = express.Router();
    surfaceRouter.get('/models', (req, res, next) => {
      try {
        sendProviderReading(res, surface.read());
      } catch (error) { next(error); }
    });
    surfaceRouter.put('/models', (req, res, next) => {
      void (async () => {
        try {
          sendProviderReading(res, await surface.write({
            body: req.body ?? {},
            headerVersion: ifMatchVersion(req),
          }));
        } catch (error) { next(error); }
      })();
    });
    const test = surface.test;
    if (test !== undefined) {
      surfaceRouter.post('/models/test', (req, res, next) => {
        void (async () => {
          try {
            res.status(200).json(await test({ body: req.body ?? {} }));
          } catch (error) { next(error); }
        })();
      });
    }
    router.use(`/${surface.mountPath}`, surfaceRouter);
  }
}

/** Creates thin Settings transport handlers around the application service. */
export function createSettingsRouter(
  service: ReturnType<typeof createSettingsService>,
  providerSettingsSurfaces: readonly IProviderSettingsSurface[] =
    providerRegistry.listProviderSettingsSurfaces(),
): express.Router {
  const router = express.Router();
  const respond = (operation: (req: express.Request) => unknown | Promise<unknown>, status = 200) =>
    async (req: express.Request, res: express.Response, next: express.NextFunction) => {
      try { res.status(status).json(await operation(req)); } catch (error) { next(error); }
    };

  router.get('/credentials', respond((req) => service.listCredentials(
    userId(req), queryString(req.query.type),
  )));
  router.post('/credentials', respond((req) => service.createCredential(userId(req), req.body ?? {})));
  router.delete('/credentials/:credentialId', respond((req) => service.deleteCredential(
    userId(req), Number(req.params.credentialId),
  )));
  router.patch('/credentials/:credentialId/toggle', respond((req) => service.toggleCredential(
    userId(req), Number(req.params.credentialId), req.body?.isActive,
  )));
  router.get('/notification-preferences', respond((req) => service.getNotificationPreferences(userId(req))));
  router.put('/notification-preferences', respond((req) => service.updateNotificationPreferences(
    userId(req), req.body ?? {},
  )));
  router.get('/push/vapid-public-key', respond(() => service.getVapidPublicKey()));
  router.post('/push/subscribe', respond((req) => service.subscribeToPush(userId(req), req.body ?? {})));
  router.post('/push/unsubscribe', respond((req) => service.unsubscribeFromPush(
    userId(req), req.body?.endpoint,
  )));
  router.get('/mcp-gateway', respond((req) => service.getMcpGatewayStatus(requestOrigin(req))));
  // The recent MCP tool-call list (AC-304). `limit` / `includeReads` are passed
  // through as raw query values; the service's reader normalizes the limit and
  // reads `includeReads` as true only for `'true'`.
  router.get('/mcp-audit', respond((req) => service.listMcpAudit(userId(req), {
    limit: req.query.limit,
    includeReads: req.query.includeReads,
  })));
  router.get('/access-tokens', respond((req) => service.listAccessTokens(userId(req))));
  // The advanced read-only OAuth-token list. GET only: OAuth tokens are issued by
  // the OAuth flows and revoked through the grant/client cascades, so no POST or
  // DELETE handler exists here (both answer 404).
  router.get('/oauth-tokens', respond((req) => service.listOAuthTokens(userId(req))));
  router.post('/access-tokens', respond(
    (req) => service.createAccessToken(userId(req), req.body ?? {}),
    201,
  ));
  router.delete('/access-tokens/:tokenId', respond((req) => service.revokeAccessToken(
    userId(req), Number(req.params.tokenId),
  )));

  // The cockpit's new-conversation launch selection. GET reports the saved values beside the ones
  // THIS boot uses; PUT/PATCH edit `model`/`effort` under the file's content hash (a stale save is
  // a 409, never a silent overwrite).
  router.get('/cockpit/session-start', async (req, res, next) => {
    try {
      const reading = service.getCockpitSessionStart();
      res.status(200).set('ETag', `"${reading.version}"`).json(reading);
    } catch (error) { next(error); }
  });
  const writeCockpitSessionStart = (partial: boolean) =>
    async (req: express.Request, res: express.Response, next: express.NextFunction) => {
      try {
        const header = req.get('if-match');
        const headerVersion = header === undefined
          ? undefined
          : header.replace(/^W\//, '').replace(/^"|"$/g, '');
        const reading = await service.updateCockpitSessionStart({
          body: req.body,
          headerVersion,
          partial,
        });
        res.status(200).set('ETag', `"${reading.version}"`).json(reading);
      } catch (error) { next(error); }
    };
  router.put('/cockpit/session-start', writeCockpitSessionStart(false));
  router.patch('/cockpit/session-start', writeCockpitSessionStart(true));

  // The project-owned Codex upstream provider registry. GET reports each provider's fields and
  // only whether its token file holds a secret (`tokenSet`); PUT is a full replacement guarded by
  // the content hash it was based on (`expectedVersion` in the body, or `If-Match`), so a second
  // editor's stale save is a 409 rather than a silent overwrite.
  //
  // The user-profile import lives at a sub-path: GET only READS the operator's `~/.codex` TOML
  // blocks (never a secret value), and POST binds the named rows into the project file, carrying
  // the same version proof as a save so a stale bind cannot overwrite a newer registry.
  router.get('/codex/model-providers/import', respond(() => service.getCodexUserProviderImports()));
  router.post('/codex/model-providers/import', async (req, res, next) => {
    try {
      const header = req.get('if-match');
      const headerVersion = header === undefined
        ? undefined
        : header.replace(/^W\//, '').replace(/^"|"$/g, '');
      const reading = await service.importCodexUserProviders({
        body: req.body,
        headerVersion,
      });
      res.status(200).set('ETag', `"${reading.version}"`).json(reading);
    } catch (error) { next(error); }
  });
  router.get('/codex/model-providers', respond(() => service.getCodexModelProviders()));
  // One REAL probe of a SAVED provider's `/responses` endpoint. The body carries only the id:
  // the server resolves the entry and its token-file secret, and the reading says whether the
  // request was billable so the panel can keep that warning in front of the operator.
  router.post(
    '/codex/model-providers/test',
    respond((req) => service.testCodexProviderConnection({ body: req.body })),
  );
  router.put('/codex/model-providers', async (req, res, next) => {
    try {
      const header = req.get('if-match');
      const headerVersion = header === undefined
        ? undefined
        : header.replace(/^W\//, '').replace(/^"|"$/g, '');
      const reading = await service.updateCodexModelProviders({
        body: req.body,
        headerVersion,
      });
      res.status(200).set('ETag', `"${reading.version}"`).json(reading);
    } catch (error) { next(error); }
  });

  // The agy Gemini-compatible custom endpoint (Settings → Agents → agy). GET reports the
  // saved endpoint fields and only whether a `GEMINI_API_KEY` is stored (`secret.set`) — never
  // the value. PUT is guarded by the content hash it was based on (`expectedVersion` in the
  // body, or `If-Match`), so a stale save is a 409 rather than a silent overwrite. `secret`, when
  // present, is write-only: it lands in its own mode-600 file and never in the JSON document.
  router.get('/agy/custom-endpoint', respond(() => service.getAgyCustomEndpoint()));
  router.post(
    '/agy/custom-endpoint/test',
    respond((req) => service.testAgyCustomEndpointConnection({ body: req.body })),
  );
  router.put('/agy/custom-endpoint', async (req, res, next) => {
    try {
      const header = req.get('if-match');
      const headerVersion = header === undefined
        ? undefined
        : header.replace(/^W\//, '').replace(/^"|"$/g, '');
      const reading = await service.updateAgyCustomEndpoint({
        body: req.body,
        headerVersion,
      });
      res.status(200).set('ETag', `"${reading.version}"`).json(reading);
    } catch (error) { next(error); }
  });

  // Provider-owned models panels (today: CodeBuddy's user-level `models.json`). Each
  // registered provider states its own mount path and file rules as a settings surface;
  // this loop mounts them generically, so no provider id appears in the settings module.
  mountProviderSettingsSurfaces(router, providerSettingsSurfaces);

  // The named agy service profiles (the replacement for the single endpoint above). The
  // router is composed in `modules/providers/agy.module.ts` because the profiles are agy
  // provider state and the provider module must stay out of the settings barrel's cycle.
  // Google Official is implicit; the legacy endpoint above remains readable and is reported
  // by the profiles GET as a distinguishable `gemini-compatible` profile.
  router.use('/agy/service-profiles', agySettingsRoutes);
  // DSH profile settings are service-instance-wide and share the route group's existing auth.
  router.use('/dsh', dshSettingsRoutes);
  router.use('/inference', createInferenceSettingsRouter()); // Settings → Inference (THSR-007)
  // The task-history feature block: the file Settings edits.
  router.use('/inference/task-history', createTaskHistoryFeatureSettingsRouter());
  return router;
}
