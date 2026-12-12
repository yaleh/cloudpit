import type { IProviderModels } from '@/shared/interfaces.js';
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
 * There is intentionally no user-defined model write path: §6 measured
 * `supportsCustomModels:false` because the catalog is CodeBuddy's own and
 * `session/set_model` echoes an arbitrary id without accepting it.
 */
export class CodebuddyProviderModels implements IProviderModels {
  private availableModels: CodebuddyAvailableModel[] = [];

  private currentModelId: string = CODEBUDDY_DEFAULT_MODEL;

  /** How many times the runtime has reported a catalog to this facet. */
  private recordCalls = 0;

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
    const options: ProviderModelOption[] = this.availableModels.length > 0
      ? this.availableModels.map((model) => {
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
        })
      : [{
          value: CODEBUDDY_DEFAULT_MODEL,
          label: 'Hy4',
          description: 'Static fallback: the measured default model until a live session/new reports the catalog.',
        }];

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
