/**
 * The neutral accessor for the user-level CodeBuddy `models.json` catalog.
 *
 * WHY THIS FILE EXISTS. The CodeBuddy model facet
 * (`modules/providers/list/codebuddy/codebuddy-models.provider.ts`) must offer the
 * models an operator saved to `~/.codebuddy/models.json` at COLD START, before a
 * live `session/new` has advertised them. Reading the file from the settings
 * module directly would close `providers -> settings -> mcp-gateway -> providers`,
 * the directory cycle AC-394 pins, so the reading is installed instead: the shared
 * layer imports no feature module, and the composition root wires the two ends.
 *
 * WHAT THE PORT ANSWERS. `read()` returns the configured models and the file's
 * content version. The version is the cache key the facet uses, so a save through
 * the settings API is visible to the very next picker read without a restart.
 *
 * NO SECRET CROSSES THIS PORT. A configured model carries its id, display fields
 * and token limits only; `apiKey` is deliberately absent because the picker never
 * needs it and the CodeBuddy CLI resolves the key itself at launch.
 *
 * A MISSING INSTALL IS NOT AN ERROR. A focused criterion that drives the facet over
 * an injected reading never installs this port; the facet treats an absent install
 * as "no configured models" and keeps serving its runtime catalog.
 *
 * Consumers: `modules/providers/list/codebuddy/codebuddy-models.provider.ts` and
 * `modules/settings/settings.module.ts` (installs the production reading).
 */

/** One configured model as the catalog may offer it: no secret, no unknown fields. */
export type CodebuddyConfiguredModel = {
  id: string;
  name: string;
  url: string;
  /**
   * The entry's `vendor`. CodeBuddy advertises a configured model as
   * `custom-<vendor>:<id>` in `session/new`, and that is the id the driver's
   * advertised-catalog guard accepts; the facet therefore mints the same form.
   */
  vendor?: string | null;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  supportsToolCall?: boolean;
  supportsImages?: boolean;
  supportsReasoning?: boolean;
};

/** One catalog reading: the file version and the models it declared. */
export type CodebuddyModelsCatalogReading = {
  /** The content hash of the file this reading came from (`missing` when absent). */
  version: string;
  models: CodebuddyConfiguredModel[];
};

/** The catalog surface the CodeBuddy provider facet reads. */
export type CodebuddyModelsPort = {
  read(): CodebuddyModelsCatalogReading;
};

/**
 * The installed port behind a lifecycle owner rather than a module-scope `let`, so
 * the process-wide wiring is explicit and the architecture ratchet sees no
 * module-level mutable binding.
 */
class CodebuddyModelsSlot {
  #installed: CodebuddyModelsPort | null = null;

  install(port: CodebuddyModelsPort): void {
    this.#installed = port;
  }

  read(): CodebuddyModelsPort | null {
    return this.#installed;
  }
}

const codebuddyModelsSlot = new CodebuddyModelsSlot();

/**
 * Installs the process's CodeBuddy configured-model reading. Called once by
 * `settings.module.ts` at boot; re-installing replaces the port, which is what a
 * criterion driving a fake relies on.
 */
export function installCodebuddyModelsPort(port: CodebuddyModelsPort): void {
  codebuddyModelsSlot.install(port);
}

/**
 * Reads the installed port, or null when the composition root has not wired one.
 * Callers treat null as "no configured models" rather than throwing, so evaluating
 * the provider facet never depends on settings-module order.
 */
export function readCodebuddyModelsPort(): CodebuddyModelsPort | null {
  return codebuddyModelsSlot.read();
}
