import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

/**
 * The ACP profile's pinned model, measured in M0 (proposal §4: the `acp` row's
 * `config` carries `provider: deepseek-official`, `model: deepseek-v4-flash`).
 *
 * It is the STATIC FALLBACK, not a catalog: until a live ACP `session/new`
 * reports `configOptions`, this single measured pair stands in. A static list
 * of more models would be a claim no reading supports.
 */
export const DSH_STATIC_PROVIDER_ID = 'deepseek-official';
export const DSH_STATIC_MODEL_ID = 'deepseek-v4-flash';
export const DSH_STATIC_MODEL_LABEL = 'DeepSeek V4 Flash';

/** The measured `reasoning_effort` select values (`session/new` configOptions). */
export const DSH_STATIC_EFFORT_VALUES = ['off', 'low', 'high', 'max'] as const;

export type DshAvailableModel = {
  value: string;
  label: string;
  description?: string;
  effort?: ProviderModelOption['effort'];
};

const readEffortValues = (option: AnyRecord): string[] => {
  const rawOptions = Array.isArray(option.options) ? option.options : [];
  const values: string[] = [];
  for (const entry of rawOptions) {
    const record = readObjectRecord(entry);
    if (!record || Array.isArray(record.options)) {
      continue;
    }
    const value = readOptionalString(record.value);
    if (value) {
      values.push(value);
    }
  }
  return values;
};

/**
 * The model id a `configOptions` value names.
 *
 * The measured `model` option's `currentValue` is a JSON-encoded pair
 * (`["deepseek-official","deepseek-v4-flash"]`), not a display label. The last
 * element is the model id the profile pinned; anything else is used verbatim.
 */
export const readDshModelIdFromConfigValue = (value: unknown): string | null => {
  const text = readOptionalString(value)?.trim();
  if (!text) {
    return null;
  }
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        const ids = parsed.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '');
        return ids.length > 0 ? ids[ids.length - 1] : null;
      }
    } catch {
      return null;
    }
  }
  return text;
};

const collectModelOptions = (options: unknown, into: DshAvailableModel[], effortValues: readonly string[]): void => {
  if (!Array.isArray(options)) {
    return;
  }
  for (const entry of options) {
    const record = readObjectRecord(entry);
    if (!record) {
      continue;
    }
    // A select option may be a group of options; flatten one level, which is
    // the shape the measured `model` option uses (one `deepseek-official`
    // group holding the single pinned model).
    if (Array.isArray(record.options)) {
      collectModelOptions(record.options, into, effortValues);
      continue;
    }
    const modelId = readDshModelIdFromConfigValue(record.value)
      ?? readOptionalString(record.name);
    if (!modelId) {
      continue;
    }
    const name = readOptionalString(record.name) ?? modelId;
    into.push({
      value: modelId,
      label: name,
      ...(readOptionalString(record.description)
        ? { description: readOptionalString(record.description) as string }
        : {}),
      ...(effortValues.length > 0
        ? { effort: { values: effortValues.map((value) => ({ value })) } }
        : {}),
    });
  }
};

/**
 * DSH's model catalog facet.
 *
 * The catalog is RUNTIME DATA: a live ACP `session/new` (or `session/resume`)
 * returns the complete `configOptions` array, and this adapter caches the
 * `model` and `reasoning_effort` entries from it. Until that answer exists, the
 * measured ACP-profile pair is the fallback — which is the honest reading for
 * "the runtime has not answered yet", not a second catalog.
 *
 * There is deliberately no user-defined model write path: the measured
 * `set_config_option` accepts only values the option advertises, so a persisted
 * row this adapter could not select would be a picker entry that fails its
 * turn. The capability row states that fact for the model service.
 */
export class DshProviderModels implements IProviderModels {
  private availableModels: DshAvailableModel[] = [];

  private currentModelId: string = DSH_STATIC_MODEL_ID;

  /**
   * Records a `configOptions` array the runtime reported (from `session/new`,
   * `session/resume` or `session/set_config_option`).
   *
   * Last write wins: the measured contract says every one of those calls
   * answers the COMPLETE array, so the caller should replace the cache with the
   * response rather than merge it. `null`/malformed input clears the cache back
   * to the static fallback; it never leaves a half-parsed catalog behind.
   */
  recordConfigOptions(configOptions: unknown): void {
    this.clear();

    if (!Array.isArray(configOptions)) {
      return;
    }

    const records = configOptions
      .map((entry) => readObjectRecord(entry))
      .filter((entry): entry is AnyRecord => entry !== null);

    const effortOption = records.find((option) => (
      readOptionalString(option.category) === 'thought_level'
      || readOptionalString(option.id) === 'reasoning_effort'
    ));
    const effortValues = effortOption ? readEffortValues(effortOption) : [];

    const modelOption = records.find((option) => (
      readOptionalString(option.category) === 'model'
      || readOptionalString(option.id) === 'model'
    ));
    if (!modelOption) {
      return;
    }

    const models: DshAvailableModel[] = [];
    collectModelOptions(modelOption.options, models, effortValues);
    if (models.length === 0) {
      return;
    }

    this.availableModels = models;
    this.currentModelId = readDshModelIdFromConfigValue(modelOption.currentValue)
      ?? models[0].value;
  }

  /** Clears the runtime cache back to the measured static fallback. */
  clear(): void {
    this.availableModels = [];
    this.currentModelId = DSH_STATIC_MODEL_ID;
  }

  /** The cached runtime catalog as recorded; exposed for tests and the M2 driver. */
  readAvailableModels(): readonly DshAvailableModel[] {
    return this.availableModels;
  }

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    const options: ProviderModelOption[] = this.availableModels.length > 0
      ? this.availableModels.map((model) => ({
          value: model.value,
          label: model.label,
          ...(model.description ? { description: model.description } : {}),
          ...(model.effort ? { effort: model.effort } : {}),
        }))
      : [{
          value: DSH_STATIC_MODEL_ID,
          label: DSH_STATIC_MODEL_LABEL,
          description: `Static fallback from the pinned ACP profile (${DSH_STATIC_PROVIDER_ID}).`,
          effort: { values: DSH_STATIC_EFFORT_VALUES.map((value) => ({ value })) },
        }];

    return {
      OPTIONS: options,
      DEFAULT: this.currentModelId,
      ASSISTANT: { id: 'dsh', productLabel: 'DeepSeek', vendorLabel: 'DeepSeek' },
    };
  }

  async getCurrentActiveModel(_sessionId?: string): Promise<ProviderCurrentActiveModel> {
    return { model: this.currentModelId };
  }
}
