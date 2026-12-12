/**
 * The agy settings module: the one place that composes the named service-profile source,
 * its transport operations and the router the server mounts.
 *
 * WHY A MODULE FILE. `modules/settings/settings.module.ts` is the composition root for files
 * it owns; the new profiles live in `modules/providers` because they are agy provider state
 * (and because a providers → settings import would close the AC-394 directory cycle). This
 * factory is what the settings router mounts: it resolves the production paths once and hands
 * out the same source to the routes and to whatever reads it next (today: the criteria; later:
 * the profile-aware resident launch).
 *
 * The export is a FACTORY, not a singleton, so a criterion can point it at a temporary HOME
 * without touching the operator's files. `agySettingsRoutes` is the production instance.
 */
import { createAgySettingsOperations } from './agy-settings-operations.js';
import {
  createAgySettingsSource,
  type AgySettingsSource,
  type AgySettingsSourceOptions,
} from './agy-settings-service.js';
import { createAgySettingsRouter } from './agy-settings-routes.js';

/** One composed module: the source, its operations and the router over them. */
export type AgySettingsModule = {
  source: AgySettingsSource;
  operations: ReturnType<typeof createAgySettingsOperations>;
  router: ReturnType<typeof createAgySettingsRouter>;
};

/** Composes the profiles source, operations and router over the given paths. */
export function createAgySettingsModule(options: AgySettingsSourceOptions = {}): AgySettingsModule {
  const source = createAgySettingsSource(options);
  const operations = createAgySettingsOperations(source);
  return { source, operations, router: createAgySettingsRouter(operations) };
}

/**
 * The production router. `server/modules/settings/settings.routes.ts` mounts it at
 * `/api/settings/agy/service-profiles`; the source resolves the process HOME lazily enough
 * that importing this file has no filesystem side effect.
 */
export const agySettingsRoutes = createAgySettingsModule().router;
