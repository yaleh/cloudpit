/**
 * CodeBuddy's OWN settings surface: the provider-owned half of
 * Settings → Agents → CodeBuddy → Models.
 *
 * WHY THIS FILE EXISTS. The file layer and its transport operations are
 * CodeBuddy state — the CLI's own user-level `models.json` — so they belong to
 * the provider package, not to the generic settings module. This file adapts
 * them to the neutral {@link IProviderSettingsSurface} seam the settings router
 * iterates: the surface states the mount path as DATA (`codebuddy`) and the
 * three operations, so `settings.routes.ts` mounts it without a provider-name
 * branch. Adding a second provider with a models file is one more registry row
 * declaring a surface; no settings file changes.
 *
 * WHAT STAYS OUT OF THE SETTINGS MODULE. The settings module owns auth, the
 * response envelope and the version/ETag convention. It knows nothing about
 * CodeBuddy's file path, validation rules or probe; those are here.
 *
 * THE CATALOG PORT. The model picker offers configured entries at cold start
 * through `@/shared/ports/codebuddy-models.port.js`. The production reading is
 * installed HERE, from this package's own source, so the port and the panel can
 * never drift onto two different file instances. A read failure is swallowed on
 * purpose: a malformed file is a visible 500 on the settings route, but it must
 * never break the picker of a provider that otherwise works.
 */
import {
  installCodebuddyModelsPort,
  type CodebuddyModelsCatalogReading,
} from '@/shared/ports/codebuddy-models.port.js';
import type { IProviderSettingsSurface } from '@/shared/interfaces.js';

import {
  createCodebuddyModelsOperations,
  type CodebuddyModelsPort,
} from './codebuddy-models.service.js';
import type { CodebuddyModelsReading, CodebuddyModelsSource } from './codebuddy-models.settings.js';

/** The path segment the settings API mounts this surface under. */
export const CODEBUDDY_MODELS_MOUNT_PATH = 'codebuddy';

/** Projects a file reading onto the picker-facing catalog (no secret, no unknown fields). */
export function toCodebuddyConfiguredCatalog(
  reading: CodebuddyModelsReading,
): CodebuddyModelsCatalogReading {
  return {
    version: reading.version,
    models: reading.models.map((model) => ({
      id: model.id,
      name: model.name,
      url: model.url,
      vendor: model.vendor,
      ...(model.maxInputTokens === undefined ? {} : { maxInputTokens: model.maxInputTokens }),
      ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
      ...(model.supportsToolCall === undefined ? {} : { supportsToolCall: model.supportsToolCall }),
      ...(model.supportsImages === undefined ? {} : { supportsImages: model.supportsImages }),
      ...(model.supportsReasoning === undefined ? {} : { supportsReasoning: model.supportsReasoning }),
    })),
  };
}

/**
 * Installs the picker-facing port over this provider's own file source. Called
 * once at provider construction; a focused criterion may re-install a fake.
 */
export function installCodebuddyModelsCatalogPort(source: CodebuddyModelsSource): void {
  installCodebuddyModelsPort({
    read: () => {
      try {
        return toCodebuddyConfiguredCatalog(source.read());
      } catch {
        return { version: 'unreadable', models: [] };
      }
    },
  });
}

/** The three operations the surface exposes; the settings port supplies them. */
export type CodebuddyModelsOperations = ReturnType<typeof createCodebuddyModelsOperations>;

/**
 * Builds the CodeBuddy surface over one file source.
 *
 * `mountPath` is the wire path the settings API mounts at (`/codebuddy`), and
 * the surface's reading carries the content `version` the generic router turns
 * into the ETag. A missing source is a visible 500, never an empty panel.
 */
export function createCodebuddyModelsSurface(
  port: CodebuddyModelsPort | undefined,
): IProviderSettingsSurface {
  const operations: CodebuddyModelsOperations = createCodebuddyModelsOperations(port);
  return {
    mountPath: CODEBUDDY_MODELS_MOUNT_PATH,
    read: () => operations.getCodebuddyModels(),
    write: (input) => operations.updateCodebuddyModels(input),
    test: (input) => operations.testCodebuddyModel(input),
  };
}
