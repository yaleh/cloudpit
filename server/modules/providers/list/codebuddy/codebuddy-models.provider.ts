import type { IProviderModels } from '@/shared/interfaces.js';
import {
  readCodebuddyModelsPort,
  type CodebuddyModelsCatalogReading,
} from '@/shared/ports/codebuddy-models.port.js';
import type {
  AnyRecord,
  ProviderCurrentActiveModel,
  ProviderModelOption,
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

export type CodebuddyAvailableModel = {
  modelId: string;
  name: string;
  description?: string;
  /** The per-model `_meta` block (`maxInputTokens`, `effortOptions`, `credits`, …). */
  meta?: AnyRecord;
};

const readEffortOptions = (meta: AnyRecord | undefined): string[] => {
  if (!meta) {
    return [];
  }
  const effortOptions = meta.effortOptions;
  return Array.isArray(effortOptions)
    ? effortOptions.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    : [];
};

const readContextWindow = (meta: AnyRecord | undefined): number | undefined => {
  const maxInputTokens = meta?.maxInputTokens;
  return typeof maxInputTokens === 'number' && Number.isFinite(maxInputTokens)
    ? maxInputTokens
    : undefined;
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
    // The measured runtime catalog when one has been recorded; otherwise the
    // ONE measured default row. The fallback is not a second catalog: it names
    // exactly the model the composer already shows before the first turn, so
    // the gateway can select it. A recorded list replaces it whole.
    const runtimeOptions: ProviderModelOption[] = this.availableModels.map((model) => {
      const effortValues = readEffortOptions(model.meta);
      return {
        value: model.modelId,
        label: model.name,
        ...(model.description ? { description: model.description } : {}),
        ...(readContextWindow(model.meta) !== undefined
          ? { contextWindow: readContextWindow(model.meta) }
          : {}),
        ...(effortValues.length > 0
          ? { effort: { values: effortValues.map((value) => ({ value })) } }
          : {}),
      };
    });

    // The user-level `models.json` entries, offered at cold start and deduped
    // against the runtime list. The runtime advertises a configured entry as
    // `custom-<vendor>:<id>`; the facet MINTS that same form, because the resident
    // driver only forwards a `session/set_model` whose id is on the live advertised
    // catalog. A raw id would be refused and the turn would fall back silently.
    const configuredId = (model: { id: string; vendor?: string | null }): string =>
      model.vendor ? `custom-${model.vendor}:${model.id}` : model.id;
    const runtimeIds = new Set(this.availableModels.map((model) => model.modelId));
    const configuredOptions: ProviderModelOption[] = this.readConfiguredModels().models
      .filter((model) => !runtimeIds.has(configuredId(model)))
      .filter((model) => !runtimeIds.has(model.id))
      .filter((model) => ![...runtimeIds].some((runtimeId) => runtimeId.endsWith(`:${model.id}`)))
      .filter((model) => model.url.trim() !== '')
      .map((model) => ({
        value: configuredId(model),
        label: model.name.trim() === '' ? model.id : model.name,
        description: `Custom model from CodeBuddy models.json (${model.id} → ${model.url})`,
        isCustom: true,
        ...(model.maxInputTokens !== undefined ? { contextWindow: model.maxInputTokens } : {}),
      }));

    const options: ProviderModelOption[] = this.availableModels.length > 0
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
