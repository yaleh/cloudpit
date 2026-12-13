/**
 * The agy (Antigravity) service-profile layer, in one subpackage.
 *
 * WHAT MOVED HERE. The settings store/schema/secrets/validation/projection/operations/
 * routes, the profile model catalog, the profile-session routes and the session binding
 * were thirteen flat files directly under `modules/providers/`, mixed in with the provider
 * registry (`provider.registry.ts` + `provider.routes.ts`). That made the package root
 * report 16 direct files / 38 entities while carrying two unrelated responsibilities. They
 * now live beside each other and the package root imports this one barrel.
 *
 * WHAT THE BARREL IS. The names `modules/providers/index.ts` and the package root's own
 * router already consumed (`agySettingsRoutes`, `createAgySettingsModule`,
 * `createAgySettingsOperations`, `createAgySettingsSource` and its reading types, the
 * session-binding writers `provider.routes.ts` drives, and the profile-session route
 * registration). Everything else stays internal to the subpackage — a helper that only
 * another file in `agy/` uses is not part of this interface.
 *
 * DIRECTION. The subpackage imports `server/shared/**`, `modules/database`,
 * `modules/session-hosts`, `modules/providers/services` and the existing
 * `list/agy/host/agy-profile-catalog` leaf one-way; nothing outside imports into it except
 * the package root's barrel and router. No SCC is added.
 */
export { agySettingsRoutes, createAgySettingsModule } from './agy.module.js';
export { createAgySettingsOperations } from './agy-settings-operations.js';
export { createAgySettingsSource } from './agy-settings-service.js';
export type { AgySettingsSource, AgySettingsSourceOptions } from './agy-settings-service.js';
export type {
  AgyServiceProfileReading,
  AgyServiceProfilesReading,
} from './agy-settings.schema.js';
export {
  prepareSessionLaunchSelection,
  readActiveAgyServiceProfileId,
  recordSessionModelSelection,
} from './agy-session-profile-binding.js';
export { registerAgyProfileSessionRoutes } from './agy-profile-session-routes.js';
