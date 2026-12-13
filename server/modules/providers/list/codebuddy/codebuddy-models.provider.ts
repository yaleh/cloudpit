import type { IProviderModels } from '@/shared/interfaces.js';
import {
  buildConfiguredModelOptions,
  buildRuntimeModelOptions,
  type CodebuddyAvailableModel,
} from '@/modules/providers/list/codebuddy/codebuddy-model-options.js';
import {
  CodebuddyCatalogProbePolicy,
  type CodebuddyCatalogProbe,
} from '@/modules/providers/list/codebuddy/codebuddy-catalog-probe-policy.js';
import {
  readCodebuddyModelsPort,
  type CodebuddyModelsCatalogReading,
} from '@/shared/ports/codebuddy-models.port.js';
import type {
  ProviderCurrentActiveModel,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

/**
 * The measured default model (proposal §2.2: `session/new` answers
 * `currentModelId:"hy4std"`, display name “Hy4”).
 *
 * This is a DEFAULT, not a catalog: the 17-item catalog is runtime data that
 * only a live `session/new` supplies. There is deliberately no static list here
 * — the goal is that the catalog is the agent's own runtime reading, and a
 * static copy would drift from it.
 */
export const CODEBUDDY_DEFAULT_MODEL = 'hy4std';

/**
 * The probe's timing policy (single-flight, TTL, backoff) lives in
 * `codebuddy-catalog-probe-policy.ts`; these options are forwarded to it.
 */
export type CodebuddyProviderModelsOptions = {
  /** Injectable clock, so the probe's TTL/backoff can be driven by a criterion. */
  now?: () => number;
  /** How long a successful probe is considered fresh. */
  probeTtlMs?: number;
  /** How long a failed probe suppresses the automatic cold-read retry. */
  probeFailureBackoffMs?: number;
  /** The floor between two probes, including an explicit user refresh. */
  probeMinIntervalMs?: number;
};

/**
 * CodeBuddy's model catalog facet.
 *
 * The catalog is read from the runtime's `session/new`/`session/load` result
 * (`models.availableModels`, each entry carrying a `_meta` block), never from a
 * static constant and never from a custom-endpoint write path. Until a real
 * `session/new` reply is recorded, the catalog offers ONE row — the measured
 * default — so a cold start can still select the model its composer shows
 * (M6: the session gateway's `assertSelectableModel` only accepts `OPTIONS`
 * values, so an empty list made `model:"hy4std"` a 400 while the runtime was
 * merely not asked yet). The recorded runtime list replaces that row as soon as
 * it exists.
 *
 * A cold process can now DISCOVER that list without waiting for a user turn:
 * `refreshCatalog()` runs the injected one-shot ACP probe (single-flight, TTL,
 * failure backoff), and the first cold `getSupportedModels` starts it in the
 * background. The probe lives under `host/`; this facet only owns its policy,
 * so a unit test that does not install a probe never spawns a CLI.
 *
 * There is intentionally no user-defined model write path THROUGH THIS FACET: §6
 * measured `supportsCustomModels:false` because the generic model library's rows
 * are Cloudpit's own, and `session/set_model` echoes an arbitrary id without
 * accepting it. CodeBuddy's OWN user-level `models.json` is a different mechanism
 * (managed by the Settings panel, `server/modules/providers/list/codebuddy/settings/`):
 * the CLI reads that file itself and advertises the entries as `custom-*` rows on
 * the next `session/new`. This facet DOES offer those configured entries at cold
 * start (through the installed port) so the picker is not empty before the first
 * reply; a configured entry is merged with the runtime list and marked `isCustom`.
 */
export class CodebuddyProviderModels implements IProviderModels {
  private availableModels: CodebuddyAvailableModel[] = [];

  private currentModelId: string = CODEBUDDY_DEFAULT_MODEL;

  /** How many times the runtime has reported a catalog to this facet. */
  private recordCalls = 0;

  /** The last configured-model reading, cached by the file's content version. */
  private configuredReading: CodebuddyModelsCatalogReading | null = null;

  /**
   * The live discovery policy. It has no probe installed unless a server entry
   * wired one, which is what keeps this facet side-effect free in unit tests.
   */
  private readonly catalogProbePolicy: CodebuddyCatalogProbePolicy;

  constructor(options: CodebuddyProviderModelsOptions = {}) {
    this.catalogProbePolicy = new CodebuddyCatalogProbePolicy({
      ...options,
      recordedCount: () => this.availableModels.length,
      record: (models) => this.recordAvailableModels(models, 'catalog-probe'),
    });
  }

  /**
   * Installs the live discovery seam. Called by the process that knows the
   * CodeBuddy launch environment (the server entry point), never by the facet
   * itself: the facet must not spawn a CLI from a unit test.
   */
  setCatalogProbe(probe: CodebuddyCatalogProbe): void {
    this.catalogProbePolicy.setProbe(probe);
  }

  /**
   * A bounded, single-flight discovery read.
   *
   * Triggered by every existing refresh path (`?refresh=1` from picker open,
   * provider switch, the manual button) and by the first cold catalog read.
   * `reason === 'user-refresh'` bypasses the success TTL and the failure
   * backoff, but never the minimum interval; a cold-read warm respects all
   * three. A failed probe keeps the previously recorded catalog untouched —
   * clearing it would turn a transient CLI failure into "only Hy4".
   */
  async refreshCatalog(_profileId?: string, reason: string = 'unknown'): Promise<void> {
    await this.catalogProbePolicy.refresh(reason);
  }

  /**
   * Records the `session/new` `models` object (or the `availableModels` array
   * alone) the runtime reported. Last write wins; `null`/malformed input clears
   * the list back to the default.
   *
   * Logs one line per call so the catalog's growth (and the time from process
   * start to the full runtime list) is measurable from `server.log` instead of
   * inferred from a later HTTP read. `source` is the reply that carried it:
   * `session-new` or `session-load`.
   */
  recordAvailableModels(models: unknown, source: string = 'unknown'): void {
    const record = readObjectRecord(models) ?? {};
    const rawList = Array.isArray((models as { availableModels?: unknown })?.availableModels)
      ? (models as { availableModels: unknown[] }).availableModels
      : Array.isArray(record.availableModels)
        ? record.availableModels
        : [];

    this.availableModels = rawList.flatMap((entry): CodebuddyAvailableModel[] => {
      const model = readObjectRecord(entry);
      const modelId = readOptionalString(model?.modelId) ?? readOptionalString(model?.id);
      if (!model || !modelId) {
        return [];
      }
      const meta = readObjectRecord(model._meta) ?? undefined;
      return [{
        modelId,
        name: readOptionalString(model.name) ?? modelId,
        ...(readOptionalString(model.description)
          ? { description: readOptionalString(model.description) as string }
          : {}),
        ...(meta ? { meta } : {}),
      }];
    });

    const currentModelId = readOptionalString(record.currentModelId);
    this.currentModelId = currentModelId ?? CODEBUDDY_DEFAULT_MODEL;

    this.recordCalls += 1;
    console.log(
      `[codebuddy-models] catalog recorded source=${source} calls=${this.recordCalls} models=${this.availableModels.length} current=${this.currentModelId}`,
    );
  }

  /** Clears the runtime catalog back to the measured default. */
  clear(): void {
    this.availableModels = [];
    this.currentModelId = CODEBUDDY_DEFAULT_MODEL;
    this.configuredReading = null;
    // A cleared catalog may be warmed again immediately; an in-flight probe is
    // left alone (it will replace the empty list if it answers).
    this.catalogProbePolicy.reset();
  }

  /**
   * Reads the installed configured-model port. The port is resolved at CALL time
   * (never at module load, where the composition root may not have installed it
   * yet) and its answer is cached by the file's content version, so the picker
   * re-reads the file only when a save changed it.
   */
  private readConfiguredModels(): CodebuddyModelsCatalogReading {
    const port = readCodebuddyModelsPort();
    if (port === null) {
      return { version: 'none', models: [] };
    }
    let reading: CodebuddyModelsCatalogReading;
    try {
      reading = port.read();
    } catch {
      return { version: 'unreadable', models: [] };
    }
    if (this.configuredReading !== null && this.configuredReading.version === reading.version) {
      return this.configuredReading;
    }
    this.configuredReading = reading;
    return reading;
  }

  /** The runtime catalog as recorded; exposed for tests and the M2 driver. */
  readAvailableModels(): readonly CodebuddyAvailableModel[] {
    return this.availableModels;
  }

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    // The first read of a cold process starts the live discovery in the
    // background; this response still carries the measured fallback so the page
    // paints immediately. Opening the picker issues `?refresh=1`, which awaits
    // the same single-flight probe and returns the full catalog.
    this.catalogProbePolicy.warm();
    // The measured runtime catalog when one has been recorded; otherwise the
    // ONE measured default row. The fallback is not a second catalog: it names
    // exactly the model the composer already shows before the first turn, so
    // the gateway can select it. A recorded list replaces it whole.
    const runtimeOptions = buildRuntimeModelOptions(this.availableModels);
    // The user-level `models.json` entries, offered at cold start and deduped
    // against the runtime list (the builder mints `custom-<vendor>:<id>`).
    const configuredOptions = buildConfiguredModelOptions(
      this.readConfiguredModels(),
      this.availableModels,
    );

    const options = this.availableModels.length > 0
      ? [...runtimeOptions, ...configuredOptions]
      : [{
          value: CODEBUDDY_DEFAULT_MODEL,
          label: 'Hy4',
          description: 'Static fallback: the measured default model until a live session/new reports the catalog.',
        }, ...configuredOptions];

    return {
      OPTIONS: options,
      DEFAULT: this.currentModelId,
      ASSISTANT: { id: 'codebuddy', productLabel: 'CodeBuddy', vendorLabel: 'Tencent' },
    };
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    return { model: this.currentModelId };
  }
}
